// 隐患/视频督查问题的人员角色明细服务
// 口径：人员必须先由安全员人工确认绑定，确认前不纳入重点关注人员统计。

const { pool } = require('../db/db')

const ROLE_TYPES = ['violator', 'guardian', 'leader']
const ROLE_LABELS = {
  violator: '违章人',
  guardian: '监护人',
  leader: '带班人',
}

const UNRECOGNIZED_TOKENS = [
  '无法识别', '看不清', '未出镜', '未明确', '无', '不适用', '暂无', '不清楚', '未知',
]

function splitPersons(value) {
  return String(value == null ? '' : value)
    .split(/[、,，;；\n\r\t]+/)
    .map((s) => s.trim())
    .filter(Boolean)
}

function isUnrecognized(token) {
  const s = String(token || '').trim()
  if (!s) return true
  return UNRECOGNIZED_TOKENS.some((x) => s === x || s.includes(x))
}

function normalizePersonCell(value) {
  const parts = splitPersons(value)
  if (!parts.length) return { names: [], unrecognized: false, note: '' }
  const names = parts.filter((p) => !isUnrecognized(p))
  const notes = parts.filter((p) => isUnrecognized(p))
  return {
    names,
    unrecognized: notes.length > 0,
    note: notes.join('、'),
  }
}

function buildPersonRows(rec = {}, sourceType = 'site') {
  const result = []
  const roleFields = {
    violator: { name: rec.violator_name, phone: rec.violator_phone },
    guardian: { name: rec.guardian_name, phone: rec.guardian_phone },
    leader: { name: rec.leader_name, phone: rec.leader_phone },
  }
  for (const role_type of ROLE_TYPES) {
    const raw = roleFields[role_type] || {}
    const normalized = normalizePersonCell(raw.name)
    const phone = String(raw.phone || '').trim()
    if (normalized.unrecognized) {
      result.push({
        role_type,
        person_name: '无法识别',
        phone: '',
        confirm_status: 'unrecognized',
        remark: normalized.note || '视频/照片无法识别',
        source_type: sourceType,
      })
    }
    for (const person_name of normalized.names) {
      result.push({
        role_type,
        person_name,
        phone,
        confirm_status: 'pending',
        remark: '',
        source_type: sourceType,
      })
    }
  }
  return result
}

async function insertPersonRows(conn, hazardId, rows = []) {
  if (!hazardId || !Array.isArray(rows) || !rows.length) return 0
  const sql = `INSERT INTO t_hazard_person
    (hazard_id, source_type, role_type, person_name, phone, confirm_status, remark, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, NOW(), NOW())`
  let n = 0
  for (const r of rows) {
    if (!ROLE_TYPES.includes(r.role_type)) continue
    await conn.execute(sql, [
      hazardId,
      r.source_type || 'site',
      r.role_type,
      String(r.person_name || '').slice(0, 100),
      String(r.phone || '').slice(0, 30),
      r.confirm_status || 'pending',
      String(r.remark || '').slice(0, 300),
    ])
    n++
  }
  return n
}

async function listPersonsByHazard(hazardId) {
  const [rows] = await pool.execute(
    `SELECT id, source_type, role_type, person_name, phone, person_id, unit_name, unit_sub, position,
            confirm_status, remark, confirmed_by, confirmed_at, created_at
       FROM t_hazard_person
      WHERE hazard_id = ? AND deleted_at IS NULL
      ORDER BY FIELD(role_type, 'violator', 'guardian', 'leader'), id`,
    [hazardId]
  )
  return rows
}

async function addPersonsForHazard(hazardId, payload, sourceType = 'site') {
  const rows = Array.isArray(payload) ? payload : []
  if (!rows.length) return 0
  const normalized = []
  for (const item of rows) {
    const role_type = String(item.role_type || '').trim()
    if (!ROLE_TYPES.includes(role_type)) throw new Error(`人员角色非法：${role_type}`)
    const cell = normalizePersonCell(item.person_name)
    if (cell.unrecognized) {
      normalized.push({
        role_type,
        person_name: '无法识别',
        phone: '',
        confirm_status: 'unrecognized',
        remark: cell.note || '人工补录为无法识别',
        source_type: sourceType,
      })
    }
    for (const person_name of cell.names) {
      normalized.push({
        role_type,
        person_name,
        phone: String(item.phone || '').trim(),
        confirm_status: 'pending',
        remark: '',
        source_type: sourceType,
      })
    }
  }
  const conn = await pool.getConnection()
  try {
    await conn.beginTransaction()
    const n = await insertPersonRows(conn, hazardId, normalized)
    await conn.commit()
    return n
  } catch (e) {
    await conn.rollback()
    throw e
  } finally {
    conn.release()
  }
}

async function confirmPersonBinding(personRowId, personId, admin) {
  const id = Number(personRowId)
  const pid = Number(personId)
  if (!id || !pid) throw new Error('人员记录 ID 和绑定人员不能为空')
  const [users] = await pool.execute(
    `SELECT id, name, phone, unit, unit_sub, position FROM t_user WHERE id = ? AND status = 1`,
    [pid]
  )
  if (!users.length) throw new Error('未找到可绑定的在册人员')
  const u = users[0]
  await pool.execute(
    `UPDATE t_hazard_person
        SET person_id = ?, person_name = ?, phone = CASE WHEN phone <> '' THEN phone ELSE ? END,
            unit_name = ?, unit_sub = ?, position = ?, confirm_status = 'confirmed',
            confirmed_by = ?, confirmed_at = NOW(), updated_at = NOW()
      WHERE id = ? AND deleted_at IS NULL`,
    [u.id, u.name, String(u.phone || ''), String(u.unit || ''), String(u.unit_sub || ''),
     String(u.position || ''), admin && admin.username ? admin.username : '', id]
  )
  return { id, person_id: u.id, person_name: u.name }
}

async function queryPendingPersons(params = {}) {
  const where = ["p.deleted_at IS NULL", "p.confirm_status = 'pending'"]
  const args = []
  if (params.source_type) { where.push('p.source_type = ?'); args.push(params.source_type) }
  if (params.role_type) { where.push('p.role_type = ?'); args.push(params.role_type) }
  if (params.keyword) {
    where.push('(p.person_name LIKE ? OR h.hazard_code LIKE ? OR h.unit_name LIKE ?)')
    const k = `%${params.keyword}%`
    args.push(k, k, k)
  }
  const [rows] = await pool.execute(
    `SELECT p.id, p.hazard_id, p.source_type, p.role_type, p.person_name, p.phone, p.created_at,
            h.hazard_code, h.unit_name, h.location, h.report_time, h.hazard_investigation_item
       FROM t_hazard_person p
       JOIN t_hazard h ON h.id = p.hazard_id AND h.deleted_at IS NULL
      WHERE ${where.join(' AND ')}
      ORDER BY p.id DESC
      LIMIT 300`,
    args
  )
  return rows
}

async function queryFocusPersons(params = {}) {
  // 主榜只认视频督查 + 已人工确认绑定 + 已绑定人员库 ID；先不打分。
  const where = [
    'p.deleted_at IS NULL',
    "p.confirm_status = 'confirmed'",
    'p.person_id IS NOT NULL',
    "h.deleted_at IS NULL",
    "h.source_type = 'video'",
  ]
  const args = []
  if (params.role_type) { where.push('p.role_type = ?'); args.push(params.role_type) }
  if (params.unit_keyword) {
    where.push('(p.unit_name LIKE ? OR p.unit_sub LIKE ?)')
    const k = `%${params.unit_keyword}%`
    args.push(k, k)
  }
  if (params.keyword) {
    where.push('(p.person_name LIKE ? OR p.phone LIKE ?)')
    const k = `%${params.keyword}%`
    args.push(k, k)
  }
  if (params.from) { where.push('DATE(h.report_time) >= ?'); args.push(params.from) }
  if (params.to) { where.push('DATE(h.report_time) <= ?'); args.push(params.to) }
  const [rows] = await pool.execute(
    `SELECT p.person_id, p.person_name, p.unit_name, p.unit_sub, p.position, p.role_type,
            COUNT(*) AS issue_count,
            COUNT(DISTINCT h.id) AS hazard_count,
            COUNT(DISTINCT h.hazard_investigation_item) AS category_count,
            GROUP_CONCAT(DISTINCT h.hazard_investigation_item ORDER BY h.hazard_investigation_item SEPARATOR '、') AS categories,
            MAX(h.report_time) AS last_issue_at
       FROM t_hazard_person p
       JOIN t_hazard h ON h.id = p.hazard_id
      WHERE ${where.join(' AND ')}
      GROUP BY p.person_id, p.person_name, p.unit_name, p.unit_sub, p.position, p.role_type
      ORDER BY issue_count DESC, last_issue_at DESC
      LIMIT 500`,
    args
  )
  return rows
}

async function queryFocusDetail(personId, roleType) {
  const pid = Number(personId)
  if (!pid) throw new Error('无效人员 ID')
  const where = [
    'p.deleted_at IS NULL',
    "p.confirm_status = 'confirmed'",
    'p.person_id = ?',
    "h.deleted_at IS NULL",
    "h.source_type = 'video'",
  ]
  const args = [pid]
  if (roleType) { where.push('p.role_type = ?'); args.push(roleType) }
  const [rows] = await pool.execute(
    `SELECT h.id, h.hazard_code, h.report_time, h.unit_name, h.location,
            h.hazard_investigation_item, h.description, h.photo_url, p.role_type, p.person_name
       FROM t_hazard_person p
       JOIN t_hazard h ON h.id = p.hazard_id
      WHERE ${where.join(' AND ')}
      ORDER BY h.report_time DESC, h.id DESC
      LIMIT 200`,
    args
  )
  return rows
}

async function searchCandidates(params = {}) {
  const where = ['status = 1']
  const args = []
  if (params.keyword) { where.push('(name LIKE ? OR phone LIKE ?)'); const k = `%${params.keyword}%`; args.push(k, k) }
  if (params.unit_keyword) { where.push('(unit LIKE ? OR unit_sub LIKE ?)'); const k = `%${params.unit_keyword}%`; args.push(k, k) }
  const [rows] = await pool.execute(
    `SELECT id, name, phone, unit, unit_sub, position
       FROM t_user
      WHERE ${where.join(' AND ')}
      ORDER BY id DESC
      LIMIT 50`,
    args
  )
  return rows
}

module.exports = {
  ROLE_TYPES,
  ROLE_LABELS,
  normalizePersonCell,
  buildPersonRows,
  insertPersonRows,
  listPersonsByHazard,
  addPersonsForHazard,
  confirmPersonBinding,
  queryPendingPersons,
  queryFocusPersons,
  queryFocusDetail,
  searchCandidates,
}

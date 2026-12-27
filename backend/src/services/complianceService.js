/**
 * 合规升级服务（Sprint A / 国务院令第853号）
 *
 * 覆盖：
 *  - 排查清单（第15条）
 *  - 月度重大隐患自查报告与签字归档≥3年（第19条）
 *  - 重大隐患治理方案五落实 + 3日监管报告倒计时（第17/18条）
 *  - 内部报告奖励台账 + 自然灾害标记（第22/23条）
 *  - 责任倒查预警引擎（第38条4条件中的可自动判定2项 + 报告逾期 + 人工登记）
 *
 * 已裁决边界：
 *  - 第38条倒查线只按重大隐患计数；5+9 严重违章另开 SEVERE_59 独立线，不混算；
 *  - 预警只写 t_accountability_alert，不自动推送钉钉；
 *  - 只做预警/建议/留痕，不自动执行清退、禁入、扣款、行政处罚；
 *  - 不做考核记分主账；奖励档位（重大10/一般1）仅单条线索登记。
 */
const crypto = require('crypto')
const { pool } = require('../db/db')
const {
  DICT_VERSION,
  REWARD_POINTS,
  GOVERN_PLAN_FIELDS,
  ALERT_LINES,
  ALERT_TYPES,
  MAJOR_LEVEL,
} = require('../constants/hazardCompliance')

function nowDateStr(offsetDays = 0) {
  return new Date(Date.now() + offsetDays * 86400000 + 8 * 3600000).toISOString().slice(0, 10)
}

function shortHash(str) {
  return crypto.createHash('md5').update(String(str || '')).digest('hex').slice(0, 12)
}

function buildBasisKey(row) {
  if (row.basis_ref_id) return `${row.basis_ref_type || 1}:${row.basis_ref_id}`
  const text = String(row.standard_basis || row.hazard_investigation_item || row.description || '').trim()
  return `txt:${shortHash(text.slice(0, 80))}`
}

/** 单次监督检查批次：显式传入优先，否则按「检查人+日期+单位」稳定生成 */
function buildInspectionBatch(id, payload = {}) {
  if (payload.inspection_batch_id) return String(payload.inspection_batch_id).slice(0, 64)
  const who = String(payload.reported_by_name || '').trim()
  const day = String(payload.report_time || nowDateStr()).slice(0, 10)
  const unit = String(payload.contractor_unit_id || payload.unit_name || '').trim()
  return `B|${shortHash(`${who}|${day}|${unit}`)}`
}

/** 预警幂等写入：同 trigger_type+line_type+unit+detail 只保留一条 open 记录 */
async function upsertAlert(db, data) {
  const {
    trigger_type, line_type = ALERT_LINES.MAJOR,
    unit_id = null, unit_name = '', window_start = null,
    major_count = 0, hazard_ids = [], detail = '',
  } = data
  const detailStr = String(detail).slice(0, 500)
  const idsJson = JSON.stringify(hazard_ids)
  const [exist] = await db.execute(
    `SELECT id FROM t_accountability_alert
      WHERE trigger_type = ? AND line_type = ? AND IFNULL(unit_id, 0) = ? AND detail = ? AND status = 'open'
      ORDER BY id DESC LIMIT 1`,
    [trigger_type, line_type, unit_id || 0, detailStr]
  )
  if (exist.length) {
    await db.execute(
      `UPDATE t_accountability_alert SET major_count = ?, hazard_ids_json = ? WHERE id = ?`,
      [major_count, idsJson, exist[0].id]
    )
    return exist[0].id
  }
  const [r] = await db.execute(
    `INSERT INTO t_accountability_alert
      (trigger_type, line_type, unit_id, unit_name, window_start, major_count, hazard_ids_json, detail, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open')`,
    [trigger_type, line_type, unit_id, unit_name, window_start, major_count, idsJson, detailStr]
  )
  return r.insertId
}

/**
 * 录入旁路：算重复指纹、批次、重大标记；命中阈值仅写预警台账（不告警）
 * 任何异常只 log，不阻断主录入流程。
 */
async function onHazardCreated(hazardId, payload = {}) {
  try {
    const [rows] = await pool.execute('SELECT * FROM t_hazard WHERE id = ?', [hazardId])
    if (!rows.length) return null
    const h = rows[0]
    const isMajor = h.hazard_level === MAJOR_LEVEL ? 1 : 0
    const basisKey = buildBasisKey(h)
    const repeatKey = isMajor ? `${h.contractor_unit_id || h.unit_name}|${basisKey}|MAJOR`.slice(0, 96) : null
    const batchId = buildInspectionBatch(hazardId, payload)
    const naturalDisaster = Number(payload.natural_disaster) ? 1 : 0

    // 180日内同一基本生产经营单元同类重大隐患次数（不含本条）
    let repeatFlag = 1
    let priorMajorCount = 0
    let priorIds = []
    let windowStart = null
    if (isMajor && repeatKey) {
      const [prior] = await pool.execute(
        `SELECT id, created_at FROM t_hazard
          WHERE repeat_key = ? AND id <> ? AND deleted_at IS NULL
            AND created_at >= DATE_SUB(NOW(), INTERVAL 180 DAY)
          ORDER BY created_at`,
        [repeatKey, hazardId]
      )
      priorMajorCount = prior.length
      priorIds = prior.map((x) => x.id)
      windowStart = prior.length ? prior[0].created_at : null
      repeatFlag = priorMajorCount >= 2 ? 3 : priorMajorCount >= 1 ? 2 : 1
    }

    await pool.execute(
      `UPDATE t_hazard SET
        dict_version = ?, is_major = ?, repeat_key = ?, repeat_flag = ?,
        inspection_batch_id = ?, natural_disaster = ?,
        aq_clause = COALESCE(?, aq_clause), severe_clause = COALESCE(?, severe_clause),
        violation_level = COALESCE(?, violation_level)
       WHERE id = ?`,
      [
        DICT_VERSION, isMajor, repeatKey, repeatFlag, batchId, naturalDisaster,
        payload.aq_clause || null, payload.severe_clause || null,
        payload.violation_level === undefined ? null : Number(payload.violation_level),
        hazardId,
      ]
    )

    const alerts = []
    // 第38条线①：180日内同一单元同类重大隐患 ≥3 次
    if (isMajor && priorMajorCount + 1 >= 3) {
      alerts.push(await upsertAlert(pool, {
        trigger_type: ALERT_TYPES.MAJOR_180D_3X,
        line_type: ALERT_LINES.MAJOR,
        unit_id: h.contractor_unit_id,
        unit_name: h.unit_name,
        window_start: windowStart,
        major_count: priorMajorCount + 1,
        hazard_ids: [...priorIds, hazardId],
        detail: `180日内同一单元同类重大隐患达${priorMajorCount + 1}次（第38条③）`,
      }))
    }
    // 第38条线②：单次监督检查同一单元 ≥3 项重大隐患
    if (isMajor) {
      const [batchRows] = await pool.execute(
        `SELECT id FROM t_hazard
          WHERE inspection_batch_id = ? AND IFNULL(contractor_unit_id, 0) = IFNULL(?, 0)
            AND hazard_level = ? AND deleted_at IS NULL`,
        [batchId, h.contractor_unit_id, MAJOR_LEVEL]
      )
      if (batchRows.length >= 3) {
        alerts.push(await upsertAlert(pool, {
          trigger_type: ALERT_TYPES.MAJOR_SINGLE_3,
          line_type: ALERT_LINES.MAJOR,
          unit_id: h.contractor_unit_id,
          unit_name: h.unit_name,
          major_count: batchRows.length,
          hazard_ids: batchRows.map((x) => x.id),
          detail: `单次监督检查同一单元发现${batchRows.length}项重大隐患（第38条④）`,
        }))
      }
    }
    // 5+9 独立线：同一单元 180日内同类严重违章 ≥3 次（不并入第38条计数）
    if (Number(payload.violation_level) === 3 && payload.severe_clause) {
      const clause = String(payload.severe_clause).slice(0, 64)
      const [sv] = await pool.execute(
        `SELECT id FROM t_hazard
          WHERE violation_level = 3 AND severe_clause = ?
            AND IFNULL(contractor_unit_id, 0) = IFNULL(?, 0)
            AND id <> ? AND deleted_at IS NULL
            AND created_at >= DATE_SUB(NOW(), INTERVAL 180 DAY)`,
        [clause, h.contractor_unit_id, hazardId]
      )
      if (sv.length >= 2) {
        alerts.push(await upsertAlert(pool, {
          trigger_type: ALERT_TYPES.SEVERE_59_180D_3X,
          line_type: ALERT_LINES.SEVERE_59,
          unit_id: h.contractor_unit_id,
          unit_name: h.unit_name,
          major_count: sv.length + 1,
          hazard_ids: [...sv.map((x) => x.id), hazardId],
          detail: `180日内同一单元同类(5+9)严重违章达${sv.length + 1}次（独立预警线）`,
        }))
      }
    }
    return { repeatKey, repeatFlag, batchId, alerts }
  } catch (err) {
    console.error('[compliance onHazardCreated]', err.message)
    return null
  }
}

/** 验收通过旁路：重大隐患写入 3 日监管报告截止 */
async function onHazardVerified(hazardId, h) {
  try {
    if (h.hazard_level !== MAJOR_LEVEL) return null
    const [r] = await pool.execute(
      `UPDATE t_hazard SET report_due_at = DATE_ADD(NOW(), INTERVAL 3 DAY)
        WHERE id = ? AND report_due_at IS NULL`,
      [hazardId]
    )
    return r.affectedRows
  } catch (err) {
    console.error('[compliance onHazardVerified]', err.message)
    return null
  }
}

/** 每日扫描：重算第38条两条自动触发项 + 5+9 独立线 + 3日报告逾期（仅记录） */
async function scanAll() {
  const db = pool
  const summary = { major180: 0, majorSingle: 0, severe59: 0, reportOverdue: 0 }

  // ① 180日3次同类重大
  const [r180] = await db.query(
    `SELECT repeat_key, contractor_unit_id, unit_name,
            MIN(created_at) AS window_start, COUNT(*) AS cnt,
            GROUP_CONCAT(id ORDER BY id) AS ids
       FROM t_hazard
      WHERE repeat_key IS NOT NULL AND deleted_at IS NULL
        AND created_at >= DATE_SUB(NOW(), INTERVAL 180 DAY)
      GROUP BY repeat_key, contractor_unit_id, unit_name
      HAVING COUNT(*) >= 3`
  )
  for (const r of r180) {
    await upsertAlert(db, {
      trigger_type: ALERT_TYPES.MAJOR_180D_3X,
      line_type: ALERT_LINES.MAJOR,
      unit_id: r.contractor_unit_id,
      unit_name: r.unit_name,
      window_start: r.window_start,
      major_count: Number(r.cnt),
      hazard_ids: String(r.ids || '').split(',').map(Number),
      detail: `180日内同一单元同类重大隐患达${r.cnt}次（第38条③）`,
    })
    summary.major180++
  }

  // ② 单次检查≥3项重大
  const [rSingle] = await db.query(
    `SELECT inspection_batch_id, contractor_unit_id, unit_name, COUNT(*) AS cnt,
            GROUP_CONCAT(id ORDER BY id) AS ids
       FROM t_hazard
      WHERE inspection_batch_id IS NOT NULL AND hazard_level = ? AND deleted_at IS NULL
      GROUP BY inspection_batch_id, contractor_unit_id, unit_name
      HAVING COUNT(*) >= 3`,
    [MAJOR_LEVEL]
  )
  for (const r of rSingle) {
    await upsertAlert(db, {
      trigger_type: ALERT_TYPES.MAJOR_SINGLE_3,
      line_type: ALERT_LINES.MAJOR,
      unit_id: r.contractor_unit_id,
      unit_name: r.unit_name,
      major_count: Number(r.cnt),
      hazard_ids: String(r.ids || '').split(',').map(Number),
      detail: `单次监督检查同一单元发现${r.cnt}项重大隐患（第38条④）`,
    })
    summary.majorSingle++
  }

  // ③ 5+9 严重违章独立线
  const [r59] = await db.query(
    `SELECT contractor_unit_id, unit_name, severe_clause, COUNT(*) AS cnt,
            MIN(created_at) AS window_start, GROUP_CONCAT(id ORDER BY id) AS ids
       FROM t_hazard
      WHERE violation_level = 3 AND severe_clause IS NOT NULL AND deleted_at IS NULL
        AND created_at >= DATE_SUB(NOW(), INTERVAL 180 DAY)
      GROUP BY contractor_unit_id, unit_name, severe_clause
      HAVING COUNT(*) >= 3`
  )
  for (const r of r59) {
    await upsertAlert(db, {
      trigger_type: ALERT_TYPES.SEVERE_59_180D_3X,
      line_type: ALERT_LINES.SEVERE_59,
      unit_id: r.contractor_unit_id,
      unit_name: r.unit_name,
      window_start: r.window_start,
      major_count: Number(r.cnt),
      hazard_ids: String(r.ids || '').split(',').map(Number),
      detail: `180日内同一单元同类(5+9)严重违章[${r.severe_clause}]达${r.cnt}次（独立预警线）`,
    })
    summary.severe59++
  }

  // ④ 3日监管报告逾期
  const [rOverdue] = await db.query(
    `SELECT id, contractor_unit_id, unit_name, hazard_code, report_due_at
       FROM t_hazard
      WHERE hazard_level = ? AND status = 'closed'
        AND report_due_at IS NOT NULL AND report_due_at < NOW()
        AND report_done_at IS NULL AND deleted_at IS NULL`,
    [MAJOR_LEVEL]
  )
  for (const r of rOverdue) {
    const detail = `重大隐患 ${r.hazard_code} 验收通过已超3日未登记监管报告（第18条）`
    const [exist] = await db.execute(
      `SELECT id FROM t_accountability_alert WHERE trigger_type = ? AND detail = ? AND status = 'open' LIMIT 1`,
      [ALERT_TYPES.REPORT_OVERDUE, detail]
    )
    if (!exist.length) {
      await upsertAlert(db, {
        trigger_type: ALERT_TYPES.REPORT_OVERDUE,
        line_type: ALERT_LINES.MAJOR,
        unit_id: r.contractor_unit_id,
        unit_name: r.unit_name,
        window_start: r.report_due_at,
        major_count: 1,
        hazard_ids: [r.id],
        detail,
      })
    }
    summary.reportOverdue++
  }
  return summary
}

// ── A2 排查清单（第15条）──────────────────────────────────────────────────────
async function listChecklist(params = {}) {
  const where = []
  const args = []
  if (params.enabled !== undefined && params.enabled !== '') {
    where.push('enabled = ?'); args.push(Number(params.enabled))
  }
  if (params.keyword) {
    where.push('(unit_name LIKE ? OR scope LIKE ? OR content LIKE ?)')
    const k = `%${params.keyword}%`; args.push(k, k, k)
  }
  const [rows] = await pool.query(
    `SELECT * FROM t_inspection_checklist ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
      ORDER BY enabled DESC, id DESC LIMIT 500`,
    args
  )
  return rows
}

async function createChecklist(data, admin) {
  const { unit_id = null, unit_name = '', scope = '', content = '', method = '', frequency = '', effective_from = null } = data || {}
  if (!String(scope).trim() && !String(content).trim()) throw new Error('排查范围与排查内容至少填写一项')
  const [r] = await pool.execute(
    `INSERT INTO t_inspection_checklist
      (unit_id, unit_name, scope, content, method, frequency, effective_from, enabled, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)`,
    [unit_id || null, String(unit_name).trim(), String(scope).trim(), String(content).trim(),
      String(method).trim(), String(frequency).trim(), effective_from || null, admin?.id || null]
  )
  return r.insertId
}

async function updateChecklist(id, data) {
  const allowed = ['unit_id', 'unit_name', 'scope', 'content', 'method', 'frequency', 'effective_from', 'enabled']
  const sets = []
  const args = []
  for (const k of allowed) {
    if (data[k] !== undefined) { sets.push(`${k} = ?`); args.push(data[k]) }
  }
  if (!sets.length) throw new Error('没有需要更新的字段')
  args.push(id)
  const [r] = await pool.execute(`UPDATE t_inspection_checklist SET ${sets.join(', ')} WHERE id = ?`, args)
  return r.affectedRows
}

// ── A2 月度自查报告（第19条）───────────────────────────────────────────────────
async function listSelfcheck() {
  const [rows] = await pool.query('SELECT * FROM t_monthly_selfcheck ORDER BY period DESC LIMIT 120')
  return rows
}

async function createSelfcheck(data, admin) {
  const { period, inspector_leader, members_json = null, check_date = null, major_count = 0, report_summary = '', sign_file_url = '' } = data || {}
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(String(period || ''))) throw new Error('自查月份格式应为 YYYY-MM')
  if (!String(inspector_leader || '').trim()) throw new Error('主要负责人（带队人）不能为空，条例第19条要求签字归档')
  const signer = admin?.username || String(inspector_leader).trim()
  await pool.execute(
    `INSERT INTO t_monthly_selfcheck
      (period, inspector_leader, members_json, check_date, major_count, report_summary,
       sign_admin_id, sign_admin_name, sign_file_url)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON DUPLICATE KEY UPDATE
       inspector_leader = VALUES(inspector_leader), members_json = VALUES(members_json),
       check_date = VALUES(check_date), major_count = VALUES(major_count),
       report_summary = VALUES(report_summary), sign_admin_id = VALUES(sign_admin_id),
       sign_admin_name = VALUES(sign_admin_name), sign_file_url = VALUES(sign_file_url)`,
    [period, String(inspector_leader).trim(),
      members_json ? JSON.stringify(members_json) : null,
      check_date || null, Number(major_count) || 0, String(report_summary).trim(),
      admin?.id || null, signer, String(sign_file_url).trim()]
  )
  return period
}

function escapeCsv(v) {
  const s = v === null || v === undefined ? '' : String(v)
  return `"${s.replace(/"/g, '""')}"`
}

async function exportSelfcheckCsv() {
  const rows = await listSelfcheck()
  const headers = ['自查月份', '主要负责人/带队人', '参与人员', '自查日期', '重大隐患数', '自查情况说明', '签字人', '签字附件', '归档要求']
  const lines = [headers.map(escapeCsv).join(',')]
  for (const r of rows) {
    lines.push([
      r.period, r.inspector_leader,
      Array.isArray(r.members_json) ? r.members_json.join('、') : (r.members_json ? JSON.stringify(r.members_json) : ''),
      r.check_date ? String(r.check_date).slice(0, 10) : '',
      r.major_count, r.report_summary, r.sign_admin_name, r.sign_file_url, '归档保存≥3年（条例19条）',
    ].map(escapeCsv).join(','))
  }
  return '\uFEFF' + lines.join('\r\n')
}

// ── A3 重大隐患治理方案五落实 + 3日监管报告（第17/18条）────────────────────────
function validateGovernPlan(plan) {
  const missing = []
  for (const [key, label] of GOVERN_PLAN_FIELDS) {
    if (!plan || plan[key] === undefined || plan[key] === null || !String(plan[key]).trim()) missing.push(label)
  }
  if (missing.length) throw new Error(`治理方案五落实缺项：${missing.join('、')}`)
  return Object.fromEntries(GOVERN_PLAN_FIELDS.map(([k]) => [k, String(plan[k]).trim()]))
}

async function saveGovernPlan(hazardId, plan, admin) {
  const [rows] = await pool.execute('SELECT id, hazard_level, hazard_code FROM t_hazard WHERE id = ? AND deleted_at IS NULL', [hazardId])
  if (!rows.length) throw new Error('隐患不存在')
  if (rows[0].hazard_level !== MAJOR_LEVEL) throw new Error('仅重大隐患需要填写治理方案五落实')
  const clean = validateGovernPlan(plan)
  clean.updated_by = admin?.id || null
  clean.updated_by_name = admin?.username || ''
  clean.updated_at = new Date().toISOString()
  await pool.execute('UPDATE t_hazard SET govern_plan_json = ?, is_major = 1 WHERE id = ?', [JSON.stringify(clean), hazardId])
  return { hazard_id: hazardId, hazard_code: rows[0].hazard_code, plan: clean }
}

async function registerMajorReport(hazardId, data, admin) {
  const [rows] = await pool.execute(
    'SELECT id, hazard_level, hazard_code, report_due_at, report_done_at FROM t_hazard WHERE id = ? AND deleted_at IS NULL',
    [hazardId]
  )
  if (!rows.length) throw new Error('隐患不存在')
  if (rows[0].hazard_level !== MAJOR_LEVEL) throw new Error('仅重大隐患需登记监管报告')
  const overdue = rows[0].report_due_at && new Date(rows[0].report_due_at).getTime() < Date.now()
  await pool.execute(
    `UPDATE t_hazard SET report_done_at = COALESCE(report_done_at, NOW()),
      report_registry_no = ?, report_remark = ?, report_registered_by = ?
      WHERE id = ?`,
    [String(data?.report_no || '').slice(0, 100), String(data?.remark || '').slice(0, 500), admin?.id || null, hazardId]
  )
  return { hazard_id: hazardId, hazard_code: rows[0].hazard_code, overdue: !!overdue, report_due_at: rows[0].report_due_at }
}

async function listMajorHazards() {
  const [rows] = await pool.query(
    `SELECT id, hazard_code, unit_name, location, center_station_name, gas_station_name,
            description, hazard_level, status, reported_by_name, report_time,
            responsible_person, plan_finish_time, rectify_measures,
            hazard_investigation_item, closed_at, govern_plan_json,
            report_due_at, report_done_at, report_registry_no, report_remark
       FROM t_hazard
      WHERE hazard_level = ? AND deleted_at IS NULL
      ORDER BY id DESC LIMIT 300`,
    [MAJOR_LEVEL]
  )
  return rows
}

// ── A4 内部报告奖励台账（第22条）───────────────────────────────────────────────
async function listRewards() {
  const [rows] = await pool.query(
    `SELECT r.*, h.hazard_code, h.hazard_level, h.description
       FROM t_internal_report_reward r
       LEFT JOIN t_hazard h ON h.id = r.hazard_id
      ORDER BY r.id DESC LIMIT 300`
  )
  return rows
}

async function createReward(data, admin) {
  const { hazard_id = null, reporter_name = '', reporter_unit = '', report_channel = '随手拍',
    verified = 0, reward_type = '线索奖励', reward_amount = null, remark = '' } = data || {}
  if (!String(reporter_name).trim()) throw new Error('报告人姓名不能为空')
  let level = null
  if (hazard_id) {
    const [h] = await pool.execute('SELECT hazard_level FROM t_hazard WHERE id = ?', [hazard_id])
    level = h.length ? h[0].hazard_level : null
  }
  const points = REWARD_POINTS[level] ?? 0
  const [r] = await pool.execute(
    `INSERT INTO t_internal_report_reward
      (hazard_id, reporter_name, reporter_unit, report_channel, verified,
       reward_type, reward_points, reward_amount, approved_by, approved_at, remark)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [hazard_id || null, String(reporter_name).trim(), String(reporter_unit).trim(),
      String(report_channel).trim(), Number(verified) ? 1 : 0, String(reward_type).trim(),
      points, reward_amount === '' || reward_amount === undefined ? null : reward_amount,
      Number(verified) ? (admin?.id || null) : null,
      Number(verified) ? new Date() : null,
      String(remark).trim()]
  )
  return { id: r.insertId, reward_points: points, note: '仅线索奖励登记，不计入考核记分' }
}

// ── A5 倒查预警台账（第38条）───────────────────────────────────────────────────
async function listAlerts(params = {}) {
  const where = []
  const args = []
  if (params.status) { where.push('status = ?'); args.push(params.status) }
  if (params.line_type) { where.push('line_type = ?'); args.push(params.line_type) }
  const [rows] = await pool.query(
    `SELECT * FROM t_accountability_alert ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
      ORDER BY id DESC LIMIT 300`,
    args
  )
  return rows
}

async function createManualAlert(data, admin) {
  const { trigger_reason = '', unit_id = null, unit_name = '', hazard_ids = [], line_type = ALERT_LINES.MAJOR } = data || {}
  if (!String(trigger_reason).trim()) throw new Error('请填写人工登记预警原因（第38条①②项）')
  return upsertAlert(pool, {
    trigger_type: ALERT_TYPES.MANUAL,
    line_type,
    unit_id,
    unit_name,
    major_count: Array.isArray(hazard_ids) ? hazard_ids.length : 0,
    hazard_ids: Array.isArray(hazard_ids) ? hazard_ids : [],
    detail: `人工登记：${String(trigger_reason).trim()}（登记人 ${admin?.username || ''}）`,
  })
}

async function handleAlert(id, status, admin) {
  if (!['open', 'handled', 'ignored'].includes(status)) throw new Error('预警状态非法')
  const [r] = await pool.execute(
    `UPDATE t_accountability_alert SET status = ?, handled_by = ?, handled_at = NOW() WHERE id = ?`,
    [status, admin?.id || null, id]
  )
  return r.affectedRows
}

async function getSummary() {
  const [[checklist], [selfcheck], [major], [rewards], [alerts], [pendingReport]] = await Promise.all([
    pool.query('SELECT COUNT(*) n FROM t_inspection_checklist WHERE enabled = 1'),
    pool.query('SELECT COUNT(*) n FROM t_monthly_selfcheck'),
    pool.query(`SELECT COUNT(*) n FROM t_hazard WHERE hazard_level = ? AND deleted_at IS NULL`, [MAJOR_LEVEL]),
    pool.query('SELECT COUNT(*) n FROM t_internal_report_reward'),
    pool.query(`SELECT COUNT(*) n FROM t_accountability_alert WHERE status = 'open'`),
    pool.query(`SELECT COUNT(*) n FROM t_hazard WHERE hazard_level = ? AND status = 'closed' AND report_due_at IS NOT NULL AND report_done_at IS NULL AND deleted_at IS NULL`, [MAJOR_LEVEL]),
  ])
  return {
    checklist_enabled: checklist[0].n,
    selfcheck_reports: selfcheck[0].n,
    major_hazards: major[0].n,
    internal_rewards: rewards[0].n,
    open_alerts: alerts[0].n,
    pending_major_reports: pendingReport[0].n,
  }
}

module.exports = {
  DICT_VERSION,
  onHazardCreated,
  onHazardVerified,
  scanAll,
  listChecklist,
  createChecklist,
  updateChecklist,
  listSelfcheck,
  createSelfcheck,
  exportSelfcheckCsv,
  validateGovernPlan,
  saveGovernPlan,
  registerMajorReport,
  listMajorHazards,
  listRewards,
  createReward,
  listAlerts,
  createManualAlert,
  handleAlert,
  getSummary,
  buildInspectionBatch,
}

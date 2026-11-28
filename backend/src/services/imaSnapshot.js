/**
 * IMA 知识库数据快照服务
 *
 * 供两类消费方复用：
 *   1) /api/ima/* 只读接口（机器对机器）
 *   2) exportImaSnapshot.js 导出的 Markdown/JSON 分析包（IMA 知识库直接导入）
 *
 * 数据口径必须与系统现有页面一致：
 *   · 隐患：deleted_at IS NULL（软删除）；重大/一般两级；四中心站只统计 unit_name LIKE '%产销厂%'
 *   · 培训：学时人工录入；参认定 mode='exam'；培训日期取 t_training_session.session_date
 *   · 人员：主管单位 supervising_unit='通南巴项目部'；大库 status=1
 *   · 作业预约：is_active=1（软失效）
 */
const { pool } = require('../db/db')
const training = require('./trainingArchiveService')
const { APP_VERSION } = require('../version')

const TNB = '通南巴项目部'

function clampInt(v, def, max) {
  const n = Number.parseInt(v, 10)
  if (!Number.isFinite(n) || n <= 0) return def
  return Math.min(n, max)
}
function dateOrNull(v) {
  const s = String(v || '').trim()
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null
}
function num(v) { return Number(v || 0) }

/* ───────────────────────── 隐患闭环 ───────────────────────── */

async function hazards({ start, end, status, level, unit, limit, offset } = {}) {
  const lim = clampInt(limit, 200, 1000)
  const off = Math.max(0, Number.parseInt(offset, 10) || 0)
  const where = ['h.deleted_at IS NULL']
  const params = []
  const d1 = dateOrNull(start)
  const d2 = dateOrNull(end)
  if (d1) { where.push('h.report_time >= ?'); params.push(`${d1} 00:00:00`) }
  if (d2) { where.push('h.report_time <= ?'); params.push(`${d2} 23:59:59`) }
  if (status) { where.push('h.status = ?'); params.push(String(status)) }
  if (level) { where.push('h.hazard_level LIKE ?'); params.push(`%${String(level)}%`) }
  if (unit) { where.push('h.unit_name LIKE ?'); params.push(`%${String(unit)}%`) }
  const clause = where.join(' AND ')

  const [rows] = await pool.query(
    `SELECT h.id, h.hazard_code, h.unit_name, h.location, h.category,
            h.hazard_investigation_item, h.description, h.hazard_level,
            h.status, h.rectify_status, h.is_overdue, h.closed_at,
            h.report_time, h.plan_finish_time, h.responsible_person, h.responsible_phone,
            h.rectify_unit, h.business_dept, h.standard_basis, h.recorder_name,
            h.center_station_name, h.gas_station_name
       FROM t_hazard h
      WHERE ${clause}
      ORDER BY h.report_time DESC, h.id DESC
      LIMIT ${lim} OFFSET ${off}`,
    params
  )
  const [[{ total }]] = await pool.query(
    `SELECT COUNT(*) AS total FROM t_hazard h WHERE ${clause}`, params
  )
  return { total: num(total), limit: lim, offset: off, list: rows }
}

async function hazardStats({ start, end } = {}) {
  const where = ['deleted_at IS NULL']
  const params = []
  const d1 = dateOrNull(start)
  const d2 = dateOrNull(end)
  if (d1) { where.push('report_time >= ?'); params.push(`${d1} 00:00:00`) }
  if (d2) { where.push('report_time <= ?'); params.push(`${d2} 23:59:59`) }
  const clause = where.join(' AND ')

  const [[s]] = await pool.query(
    `SELECT COUNT(*) AS total,
            SUM(status = 'closed') AS closed,
            SUM(is_overdue = 1) AS overdue,
            SUM(hazard_level LIKE '%重大%') AS major,
            SUM(hazard_level LIKE '%一般%') AS normal
       FROM t_hazard WHERE ${clause}`, params
  )
  const [byUnit] = await pool.query(
    `SELECT IFNULL(unit_name,'未填') AS unit_name, COUNT(*) AS cnt,
            SUM(status='closed') AS closed, SUM(is_overdue=1) AS overdue
       FROM t_hazard WHERE ${clause}
      GROUP BY unit_name ORDER BY cnt DESC LIMIT 30`, params
  )
  const [byStatus] = await pool.query(
    `SELECT IFNULL(status,'未填') AS status, COUNT(*) AS cnt
       FROM t_hazard WHERE ${clause}
      GROUP BY status ORDER BY cnt DESC`, params
  )
  const [byLevel] = await pool.query(
    `SELECT CASE WHEN hazard_level LIKE '%重大%' THEN '重大隐患'
                 WHEN hazard_level LIKE '%一般%' THEN '一般隐患'
                 ELSE '未分级' END AS level, COUNT(*) AS cnt
       FROM t_hazard WHERE ${clause}
      GROUP BY level ORDER BY cnt DESC`, params
  )

  // 四中心站口径：只统计产销厂属地（与 hazardLoop.js centerStationScope 一致）
  const centerClause = `${clause} AND IFNULL(unit_name,'') LIKE '%产销厂%'`
  const [centers] = await pool.query(
    `SELECT IFNULL(center_station_name,'未归属') AS center_station_name,
            COUNT(*) AS cnt, SUM(status='closed') AS closed, SUM(is_overdue=1) AS overdue
       FROM t_hazard WHERE ${centerClause}
      GROUP BY center_station_name ORDER BY cnt DESC`, params
  )
  const [[cs]] = await pool.query(
    `SELECT COUNT(*) AS total FROM t_hazard WHERE ${centerClause}`, params
  )

  const total = num(s.total)
  return {
    total,
    closed: num(s.closed),
    overdue: num(s.overdue),
    major: num(s.major),
    normal: num(s.normal),
    closeRate: total ? Math.round(num(s.closed) / total * 1000) / 10 : 0,
    byStatus, byLevel, byUnit,
    centerStations: { scope: "unit_name LIKE '%产销厂%'", total: num(cs.total), list: centers },
  }
}

/* ───────────────────────── 培训档案 ───────────────────────── */

async function trainingSessions({ year, limit } = {}) {
  const lim = clampInt(limit, 200, 1000)
  const y = Number.parseInt(year, 10) || new Date().getFullYear()
  const [rows] = await pool.query(
    `SELECT s.id, s.title, s.session_date, s.time_range, s.location,
            s.lecturer, s.lecturer_unit, s.hours, s.train_mode, s.organizer,
            s.target_desc, s.expected_count, s.assessment_type, s.status, s.remark,
            c.name AS category_name,
            (SELECT COUNT(*) FROM t_training_session_material sm WHERE sm.session_id=s.id) AS material_cnt,
            (SELECT COUNT(*) FROM t_training_session_attachment a WHERE a.session_id=s.id) AS attachment_cnt
       FROM t_training_session s LEFT JOIN t_material_category c ON c.id=s.category_id
      WHERE YEAR(s.session_date) = ?
      ORDER BY s.session_date DESC, s.id DESC LIMIT ${lim}`,
    [y]
  )
  return { year: y, limit: lim, list: rows }
}

async function trainingHours({ year, limit } = {}) {
  const lim = clampInt(limit, 1000, 10000)
  const y = Number.parseInt(year, 10) || new Date().getFullYear()
  const all = await training.annualStats({ year: y })
  return { year: y, total: all.length, limit: lim, list: all.slice(0, lim) }
}

/* ───────────────────────── 人员网格 ───────────────────────── */

async function persons({ unit, supervising, status, limit, offset } = {}) {
  const lim = clampInt(limit, 200, 1000)
  const off = Math.max(0, Number.parseInt(offset, 10) || 0)
  const where = ['1=1']
  const params = []
  if (unit) { where.push('u.unit LIKE ?'); params.push(`%${String(unit)}%`) }
  if (supervising) { where.push('u.supervising_unit = ?'); params.push(String(supervising)) }
  if (status !== undefined && status !== '') { where.push('u.status = ?'); params.push(Number(status)) }
  const clause = where.join(' AND ')
  const [rows] = await pool.query(
    `SELECT u.id, u.name, u.id_card, u.unit, u.supervising_unit, u.position,
            u.phone, u.status, u.contractor_unit_id, u.unit_verify_status, u.self_registered,
            cu.unit_name AS contractor_unit_name, cu.grid_level
       FROM t_user u LEFT JOIN t_contractor_unit cu ON cu.id = u.contractor_unit_id
      WHERE ${clause}
      ORDER BY u.supervising_unit, u.unit, u.name
      LIMIT ${lim} OFFSET ${off}`,
    params
  )
  const [[{ total }]] = await pool.query(
    `SELECT COUNT(*) AS total FROM t_user u WHERE ${clause}`, params
  )
  return { total: num(total), limit: lim, offset: off, list: rows }
}

async function units() {
  const [rows] = await pool.query(
    `SELECT id, unit_name, supervising_unit, grid_level, is_active,
            contact_name, contact_phone, safety_officer_name, safety_officer_phone
       FROM t_contractor_unit
      ORDER BY is_active DESC, unit_name`
  )
  return { total: rows.length, list: rows }
}

/* ───────────────────────── 作业预约 ───────────────────────── */

async function permits({ start, end, workType, unit, limit, offset } = {}) {
  const lim = clampInt(limit, 200, 1000)
  const off = Math.max(0, Number.parseInt(offset, 10) || 0)
  const where = ['p.is_active = 1']
  const params = []
  const d1 = dateOrNull(start)
  const d2 = dateOrNull(end)
  if (d1) { where.push('p.plan_date >= ?'); params.push(d1) }
  if (d2) { where.push('p.plan_date <= ?'); params.push(d2) }
  if (workType) { where.push('p.work_type LIKE ?'); params.push(`%${String(workType)}%`) }
  if (unit) { where.push('(p.apply_unit LIKE ? OR p.work_unit LIKE ?)'); params.push(`%${String(unit)}%`, `%${String(unit)}%`) }
  const clause = where.join(' AND ')
  const [rows] = await pool.query(
    `SELECT p.id, p.plan_date, p.plan_start, p.sheet_name, p.apply_unit, p.work_unit,
            p.work_type, p.risk_level, p.dual_op, p.place, p.content, p.measures,
            p.leader, p.supervisor, p.camera, p.auditor, p.reporter, p.report_date
       FROM t_site_permit p
      WHERE ${clause}
      ORDER BY p.plan_date DESC, p.id DESC
      LIMIT ${lim} OFFSET ${off}`,
    params
  )
  const [[{ total }]] = await pool.query(
    `SELECT COUNT(*) AS total FROM t_site_permit p WHERE ${clause}`, params
  )
  const [byRisk] = await pool.query(
    `SELECT IFNULL(risk_level,'未分级') AS risk_level, COUNT(*) AS cnt
       FROM t_site_permit p WHERE ${clause}
      GROUP BY risk_level ORDER BY cnt DESC`, params
  )
  return { total: num(total), limit: lim, offset: off, byRisk, list: rows }
}

/* ───────────────────────── 汇总快照 ───────────────────────── */

async function buildSnapshot({ year, limit } = {}) {
  const lim = clampInt(limit, 100, 500)
  const y = Number.parseInt(year, 10) || new Date().getFullYear()
  const [hazard, sessions, hours, staff, contractorUnits, permit] = await Promise.all([
    hazardStats({}),
    trainingSessions({ year: y, limit: lim }),
    trainingHours({ year: y, limit: lim }),
    persons({ supervising: TNB, status: 1, limit: lim }),
    units(),
    permits({ limit: lim }),
  ])
  return {
    meta: {
      title: '通南巴承包商系统数据快照',
      generatedAt: new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' }),
      year: y,
      systemVersion: APP_VERSION,
      scope: '通南巴项目部',
      sensitivity: '完整数据：含身份证号、手机号，仅限授权使用',
      limits: { detailRows: lim },
    },
    hazard,
    training: {
      sessions,
      hours: {
        year: y,
        total: hours.total,
        unqualified: hours.list.filter((r) => !r.qualified).slice(0, lim),
        qualifiedCount: hours.list.filter((r) => r.qualified).length,
      },
    },
    personnel: { tnbTotal: staff.total, sample: staff.list, contractorUnits },
    permits: { total: permit.total, byRisk: permit.byRisk, sample: permit.list },
  }
}

function mdTable(headers, rows) {
  const esc = (v) => String(v == null ? '' : v).replace(/\|/g, '\\|').replace(/\n/g, ' ')
  const head = `| ${headers.map(esc).join(' | ')} |`
  const sep = `| ${headers.map(() => '---').join(' | ')} |`
  const body = rows.map((r) => `| ${r.map(esc).join(' | ')} |`)
  return [head, sep, ...body].join('\n')
}

function toMarkdown(s) {
  const m = s.meta
  const lines = []
  lines.push(`# ${m.title}`)
  lines.push('')
  lines.push(`- 生成时间：${m.generatedAt}`)
  lines.push(`- 统计年度：${m.year}`)
  lines.push(`- 系统版本：${m.systemVersion}`)
  lines.push(`- 数据范围：${m.scope}`)
  lines.push(`- **敏感提示：${m.sensitivity}**`)
  lines.push('')
  lines.push('## 一、隐患闭环')
  lines.push('')
  lines.push(mdTable(
    ['指标', '数值'],
    [
      ['隐患总数', s.hazard.total],
      ['已闭环', s.hazard.closed],
      ['闭环率', s.hazard.closeRate + '%'],
      ['重大隐患', s.hazard.major],
      ['一般隐患', s.hazard.normal],
      ['超期隐患', s.hazard.overdue],
      ['四中心站口径隐患', s.hazard.centerStations.total],
    ]
  ))
  lines.push('')
  lines.push('### 按单位分布（前 30）')
  lines.push('')
  lines.push(mdTable(['单位', '隐患数', '已闭环', '超期'],
    s.hazard.byUnit.map((r) => [r.unit_name, r.cnt, r.closed, r.overdue])))
  lines.push('')
  lines.push('### 四中心站（产销厂属地）')
  lines.push('')
  lines.push(mdTable(['中心站', '隐患数', '已闭环', '超期'],
    s.hazard.centerStations.list.map((r) => [r.center_station_name, r.cnt, r.closed, r.overdue])))
  lines.push('')
  lines.push('## 二、培训档案')
  lines.push('')
  lines.push(mdTable(['场次', '日期', '主题', '学时', '培训方式', '考核方式', '主讲人'],
    s.training.sessions.list.map((r) => [
      r.id, String(r.session_date).slice(0, 10), r.title, r.hours,
      r.train_mode, r.assessment_type, r.lecturer,
    ])))
  lines.push('')
  lines.push(`年度学时统计人数 ${s.training.hours.total}，达标 ${s.training.hours.qualifiedCount} 人；未达标名单：`)
  lines.push('')
  lines.push(mdTable(['姓名', '单位', '岗位', '已获学时', '标准', '缺口'],
    s.training.hours.unqualified.map((r) => [r.name, r.unit, r.position, r.total_hours, r.standard, r.gap])))
  lines.push('')
  lines.push('## 三、人员网格')
  lines.push('')
  lines.push(`通南巴项目部在册人员 ${s.personnel.tnbTotal} 人；网格化单位 ${s.personnel.contractorUnits.total} 家。`)
  lines.push('')
  lines.push(mdTable(['姓名', '身份证号', '单位', '岗位', '手机号', '主管单位', '核验状态'],
    s.personnel.sample.map((r) => [
      r.name, r.id_card, r.unit, r.position, r.phone, r.supervising_unit, r.unit_verify_status,
    ])))
  lines.push('')
  lines.push('## 四、作业预约')
  lines.push('')
  lines.push(`当前有效作业预约 ${s.permits.total} 条。`)
  lines.push('')
  lines.push(mdTable(['施工日期', '申请单位', '施工单位', '作业类别', '风险级', '地点', '施工内容'],
    s.permits.sample.map((r) => [
      r.plan_date, r.apply_unit, r.work_unit, r.work_type, r.risk_level, r.place, r.content,
    ])))
  lines.push('')
  lines.push('---')
  lines.push('')
  lines.push('数据来源：通南巴承包商安全培训与隐患整改闭环系统。未经授权不得外传。')
  return lines.join('\n')
}

module.exports = {
  TNB,
  hazards, hazardStats,
  trainingSessions, trainingHours,
  persons, units, permits,
  buildSnapshot, toMarkdown,
}

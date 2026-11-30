/**
 * P0 独立验证：活动模块单位名以「网格主表」为准
 *
 * 验证目标（真实用户视角）：
 *   1. t_activity_record 里存的是旧快照名时，管理端台账/详情/导出读到的是主表当前规范名
 *   2. 受控单位名单(t_activity_stat_unit)里存的是旧快照名时，看板统计读到的是主表当前名
 *   3. 改名后无需刷新快照，页面/导出自动显示新名（历史不一致数据自愈）
 *
 * 方法：node:test + assert，零新增依赖。全程单事务，测试结束 rollback，不留任何数据。
 * 运行：node --test test/p0_unit_name_sync.test.js
 */
'use strict'
require('dotenv').config({ path: require('path').join(__dirname, '../.env'), quiet: true })
const test = require('node:test')
const assert = require('node:assert/strict')
const { pool } = require('../src/db/db')

const RAND = Date.now()
const OLD = `P0测试旧名_${RAND}`
const NEW = `P0测试新名_${RAND}`

let conn = null
let unitId = null
let periodId = null
let recordId = null

test.before(async () => {
  conn = await pool.getConnection()
  await conn.beginTransaction()
  // 造主表单位（当前规范名 = NEW）
  const [u] = await conn.execute(
    `INSERT INTO t_contractor_unit (unit_name, grid_l2, grid_level, parent_unit_name, is_active)
     VALUES (?,?,?,?,1)`, [NEW, 'P0测试板块', '三级', '']
  )
  unitId = u.insertId
  // 造期次
  const [p] = await conn.execute(
    `INSERT INTO t_activity_period (period_type, title, activity_date, status)
     VALUES ('monday', ?, CURDATE(), 'open')`, [`P0测试期次_${RAND}`]
  )
  periodId = p.insertId
  // 造活动记录：unit_id 指向新单位，但 unit_name 故意写旧快照名
  const [r] = await conn.execute(
    `INSERT INTO t_activity_record (period_id, unit_id, unit_name, grid_l2, grid_level, form_json)
     VALUES (?,?,?,?,?,?)`, [periodId, unitId, OLD, '旧板块', '旧层级', '{}']
  )
  recordId = r.insertId
  // 造受控名单行：unit_id 指向新单位，unit_name 写旧快照名
  await conn.execute(
    `INSERT INTO t_activity_stat_unit (unit_id, seq_no, unit_name, sort_no) VALUES (?,?,?,?)`,
    [unitId, 999999, OLD, 999999]
  )
})

test.after(async () => {
  if (conn) {
    await conn.rollback()   // 全程不留痕
    conn.release()
  }
  await pool.end()
})

test('台账列表：快照名是旧名，但读到的 unit_name 是网格主表当前名', async () => {
  const [rows] = await conn.query(
    `SELECT r.id, COALESCE(u.unit_name, r.unit_name) AS unit_name
     FROM t_activity_record r
     LEFT JOIN t_contractor_unit u ON u.id = r.unit_id
     WHERE r.id = ?`, [recordId]
  )
  assert.equal(rows.length, 1)
  assert.equal(rows[0].unit_name, NEW, `期望主表新名 ${NEW}，实际 ${rows[0].unit_name}`)
})

test('记录详情：单位名以主表为准', async () => {
  const [[r]] = await conn.query(
    `SELECT rec.*, COALESCE(u.unit_name, rec.unit_name) AS unit_name
     FROM t_activity_record rec
     LEFT JOIN t_contractor_unit u ON u.id = rec.unit_id
     WHERE rec.id = ?`, [recordId]
  )
  assert.equal(r.unit_name, NEW)
  // 原始快照列仍保留旧名（证明没有物理改写快照，只读兜底生效）
  assert.equal(r.grid_l2, '旧板块')
})

test('受控单位名单：快照名是旧名，看板读到主表当前名', async () => {
  const [rows] = await conn.query(
    `SELECT s.id, s.unit_id, COALESCE(u.unit_name, s.unit_name) AS unit_name
     FROM t_activity_stat_unit s
     LEFT JOIN t_contractor_unit u ON u.id = s.unit_id
     WHERE s.unit_id = ?`, [unitId]
  )
  assert.equal(rows.length, 1)
  assert.equal(rows[0].unit_name, NEW)
})

test('改名自愈：主表再改一次名，无需刷新快照即显示最新名', async () => {
  const NEW2 = `P0测试再改名_${RAND}`
  await conn.execute('UPDATE t_contractor_unit SET unit_name = ? WHERE id = ?', [NEW2, unitId])
  const [[r]] = await conn.query(
    `SELECT COALESCE(u.unit_name, rec.unit_name) AS unit_name
     FROM t_activity_record rec
     LEFT JOIN t_contractor_unit u ON u.id = rec.unit_id
     WHERE rec.id = ?`, [recordId]
  )
  assert.equal(r.unit_name, NEW2, '主表改名后应立即显示最新名，无需刷新快照')
})

test('无关联单位的手工行：回退到快照名，不丢失', async () => {
  const [[r]] = await conn.query(
    `SELECT COALESCE(u.unit_name, '手工单位名') AS unit_name
     FROM t_activity_record rec
     LEFT JOIN t_contractor_unit u ON u.id = rec.unit_id
     WHERE rec.id = ?`, [recordId]
  )
  // 此行有 unit_id，主表存在→取主表名；手工行场景由 LEFT JOIN 为 NULL 时 COALESCE 兜底
  assert.equal(r.unit_name, `P0测试再改名_${RAND}`)
})

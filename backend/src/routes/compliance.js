/**
 * 合规管理 API（Sprint A / 国务院令第853号）
 *
 * 挂载于 /api/compliance；管理员鉴权与 hazardLoop.js 同款 JWT。
 * 主要面向甲方管理员（排查清单、月度自查报告、监管报告登记、奖励台账、倒查预警）。
 */
const express = require('express')
const { verifyAdminToken } = require('../services/adminAuth')
const service = require('../services/complianceService')

const router = express.Router()

function adminAuth(req, res, next) {
  const authHeader = req.headers['authorization']
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ success: false, error: '未登录，请先登录管理员账号' })
  }
  const payload = verifyAdminToken(authHeader.slice(7))
  if (!payload) {
    return res.status(401).json({ success: false, error: '登录已过期，请重新登录' })
  }
  req.admin = payload
  next()
}

router.get('/summary', adminAuth, async (req, res) => {
  try { res.json({ success: true, data: await service.getSummary() }) }
  catch (e) { res.status(500).json({ success: false, error: e.message }) }
})

// ── 排查清单（第15条）─────────────────────────────────────────────────────────
router.get('/checklist', adminAuth, async (req, res) => {
  try { res.json({ success: true, data: await service.listChecklist(req.query) }) }
  catch (e) { res.status(500).json({ success: false, error: e.message }) }
})
router.post('/checklist', adminAuth, async (req, res) => {
  try { res.json({ success: true, data: { id: await service.createChecklist(req.body, req.admin) } }) }
  catch (e) { res.status(400).json({ success: false, error: e.message }) }
})
router.put('/checklist/:id', adminAuth, async (req, res) => {
  try { res.json({ success: true, affectedRows: await service.updateChecklist(Number(req.params.id), req.body) }) }
  catch (e) { res.status(400).json({ success: false, error: e.message }) }
})

// ── 月度自查报告（第19条，保存≥3年）────────────────────────────────────────────
router.get('/selfcheck', adminAuth, async (req, res) => {
  try { res.json({ success: true, data: await service.listSelfcheck() }) }
  catch (e) { res.status(500).json({ success: false, error: e.message }) }
})
router.get('/selfcheck/export', adminAuth, async (req, res) => {
  try {
    const csv = await service.exportSelfcheckCsv()
    res.setHeader('Content-Type', 'text/csv; charset=utf-8')
    res.setHeader('Content-Disposition', 'attachment; filename="monthly-selfcheck.csv"')
    res.send(csv)
  } catch (e) { res.status(500).json({ success: false, error: e.message }) }
})
router.post('/selfcheck', adminAuth, async (req, res) => {
  try { res.json({ success: true, data: { period: await service.createSelfcheck(req.body, req.admin) } }) }
  catch (e) { res.status(400).json({ success: false, error: e.message }) }
})

// ── 重大隐患治理方案与 3 日监管报告（第17/18条）────────────────────────────────
router.get('/major-hazards', adminAuth, async (req, res) => {
  try { res.json({ success: true, data: await service.listMajorHazards() }) }
  catch (e) { res.status(500).json({ success: false, error: e.message }) }
})
router.post('/major-hazards/:id/report', adminAuth, async (req, res) => {
  try { res.json({ success: true, data: await service.registerMajorReport(Number(req.params.id), req.body, req.admin) }) }
  catch (e) { res.status(400).json({ success: false, error: e.message }) }
})

// ── 内部报告奖励台账（第22条，不计分）──────────────────────────────────────────
router.get('/rewards', adminAuth, async (req, res) => {
  try { res.json({ success: true, data: await service.listRewards() }) }
  catch (e) { res.status(500).json({ success: false, error: e.message }) }
})
router.post('/rewards', adminAuth, async (req, res) => {
  try { res.json({ success: true, data: await service.createReward(req.body, req.admin) }) }
  catch (e) { res.status(400).json({ success: false, error: e.message }) }
})

// ── 责任倒查预警台账（第38条，仅记录不告警）────────────────────────────────────
router.get('/alerts', adminAuth, async (req, res) => {
  try { res.json({ success: true, data: await service.listAlerts(req.query) }) }
  catch (e) { res.status(500).json({ success: false, error: e.message }) }
})
router.post('/alerts', adminAuth, async (req, res) => {
  try { res.json({ success: true, data: { id: await service.createManualAlert(req.body, req.admin) } }) }
  catch (e) { res.status(400).json({ success: false, error: e.message }) }
})
router.patch('/alerts/:id', adminAuth, async (req, res) => {
  try { res.json({ success: true, affectedRows: await service.handleAlert(Number(req.params.id), req.body.status, req.admin) }) }
  catch (e) { res.status(400).json({ success: false, error: e.message }) }
})

// ── 手动触发一次合规扫描（管理员核对用）───────────────────────────────────────
router.post('/scan', adminAuth, async (req, res) => {
  try { res.json({ success: true, data: await service.scanAll() }) }
  catch (e) { res.status(500).json({ success: false, error: e.message }) }
})

module.exports = router

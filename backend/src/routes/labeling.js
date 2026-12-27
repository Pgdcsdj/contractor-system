/**
 * Sprint B2：依据库试点预标注与人工审核队列 API
 *
 * 挂载于 /api/labeling；管理员鉴权（定级权归甲方管理员）。
 * AI 只写建议值，正式标签必须经审核接口写入。
 */
const express = require('express')
const { pool } = require('../db/db')
const { verifyAdminToken } = require('../services/adminAuth')
const svc = require('../services/labelingService')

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

// 静态路由先于 /:id
router.get('/stats', adminAuth, async (req, res) => {
  try { res.json({ success: true, data: await svc.getStats(pool) }) }
  catch (e) { res.status(500).json({ success: false, error: e.message }) }
})

router.get('/queue', adminAuth, async (req, res) => {
  try { res.json({ success: true, data: await svc.listReviewQueue(pool, req.query) }) }
  catch (e) { res.status(500).json({ success: false, error: e.message }) }
})

router.get('/options', adminAuth, (req, res) => {
  res.json({ success: true, data: {
    work_categories: svc.WORK_CATEGORIES,
    mgmt_elements: svc.MGMT_ELEMENTS,
    violation_levels: ['0 不适用', '1 一般低老坏', '2 典型低老坏', '3 (5+9)严重违章'],
  } })
})

router.get('/export', adminAuth, async (req, res) => {
  try {
    const csv = await svc.exportReviewCsv(pool)
    res.setHeader('Content-Type', 'text/csv; charset=utf-8')
    res.setHeader('Content-Disposition', 'attachment; filename="labeling-pilot-review.csv"')
    res.send(csv)
  } catch (e) { res.status(500).json({ success: false, error: e.message }) }
})

router.post('/run-pilot', adminAuth, async (req, res) => {
  try { res.json({ success: true, data: await svc.startPilotLabeling(pool) }) }
  catch (e) { res.status(500).json({ success: false, error: e.message }) }
})

router.post('/review-batch', adminAuth, async (req, res) => {
  try { res.json({ success: true, data: await svc.reviewBatchApprove(pool, req.body?.ids, req.admin) }) }
  catch (e) { res.status(400).json({ success: false, error: e.message }) }
})

router.post('/review/:id', adminAuth, async (req, res) => {
  try { res.json({ success: true, data: await svc.reviewLabel(pool, req.params.id, req.body || {}, req.admin) }) }
  catch (e) { res.status(400).json({ success: false, error: e.message }) }
})

module.exports = router

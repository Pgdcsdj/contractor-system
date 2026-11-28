/**
 * IMA 知识库只读数据接口
 *
 * 全部 GET，独立 API Key 鉴权（x-ima-key 或 ?key=），与管理员 JWT 完全隔离。
 * 返回完整数据（含身份证/手机号），仅限授权环境，所有调用落 t_ima_api_log 审计。
 *
 * 端点：
 *   GET /api/ima/health
 *   GET /api/ima/catalog
 *   GET /api/ima/hazards?start=&end=&status=&level=&unit=&limit=&offset=
 *   GET /api/ima/hazards/stats?start=&end=
 *   GET /api/ima/training/sessions?year=&limit=
 *   GET /api/ima/training/hours?year=&limit=
 *   GET /api/ima/persons?unit=&supervising=&status=&limit=&offset=
 *   GET /api/ima/units
 *   GET /api/ima/permits?start=&end=&workType=&unit=&limit=&offset=
 *   GET /api/ima/snapshot?year=&limit=
 *   GET /api/ima/snapshot.md?year=&limit=
 */
const express = require('express')
const rateLimit = require('express-rate-limit')
const { imaAuth } = require('../services/imaAuth')
const snap = require('../services/imaSnapshot')
const { APP_VERSION, BUILD_DATE } = require('../version')

const router = express.Router()

const limiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 60,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { success: false, error: '请求过于频繁，请稍后再试（60 次/分钟）' },
})

router.use(imaAuth)
router.use(limiter)

function wrap(fn) {
  return async (req, res) => {
    try {
      const data = await fn(req, res)
      if (data && !res.headersSent) {
        const rows = Number(data.total || (Array.isArray(data.list) ? data.list.length : 0)) || 0
        req.imaRows = rows
        res.json({ success: true, data })
      }
    } catch (e) {
      req.imaError = e.message
      if (!res.headersSent) res.status(500).json({ success: false, error: e.message })
    }
  }
}
const q = (v) => (v === undefined ? undefined : String(v))

router.get('/health', wrap(async () => ({
  ok: true,
  version: APP_VERSION,
  buildDate: BUILD_DATE,
  serverTime: new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' }),
  note: '只读接口；返回完整数据，含身份证/手机号',
})))

router.get('/catalog', wrap(async () => ({
  version: APP_VERSION,
  auth: 'Header x-ima-key 或查询参数 key',
  sensitivity: '完整数据：含身份证号、手机号，禁止外传',
  datasets: [
    { key: 'hazards', label: '隐患明细', path: '/hazards', filter: 'start,end,status,level,unit,limit,offset' },
    { key: 'hazardStats', label: '隐患统计/四中心站', path: '/hazards/stats', filter: 'start,end' },
    { key: 'trainingSessions', label: '培训场次', path: '/training/sessions', filter: 'year,limit' },
    { key: 'trainingHours', label: '年度学时', path: '/training/hours', filter: 'year,limit' },
    { key: 'persons', label: '人员清单（含身份证/手机号）', path: '/persons', filter: 'unit,supervising,status,limit,offset' },
    { key: 'units', label: '承包商单位网格', path: '/units', filter: '无' },
    { key: 'permits', label: '作业预约报备', path: '/permits', filter: 'start,end,workType,unit,limit,offset' },
    { key: 'snapshot', label: '四类汇总快照', path: '/snapshot', filter: 'year,limit' },
    { key: 'snapshot.md', label: 'Markdown 分析包', path: '/snapshot.md', filter: 'year,limit' },
  ],
})))

router.get('/hazards', wrap(async (req) => snap.hazards({
  start: q(req.query.start), end: q(req.query.end),
  status: q(req.query.status), level: q(req.query.level), unit: q(req.query.unit),
  limit: req.query.limit, offset: req.query.offset,
})))

router.get('/hazards/stats', wrap(async (req) => snap.hazardStats({
  start: q(req.query.start), end: q(req.query.end),
})))

router.get('/training/sessions', wrap(async (req) => snap.trainingSessions({
  year: q(req.query.year), limit: req.query.limit,
})))

router.get('/training/hours', wrap(async (req) => snap.trainingHours({
  year: q(req.query.year), limit: req.query.limit,
})))

router.get('/persons', wrap(async (req) => snap.persons({
  unit: q(req.query.unit), supervising: q(req.query.supervising),
  status: q(req.query.status), limit: req.query.limit, offset: req.query.offset,
})))

router.get('/units', wrap(async () => snap.units()))

router.get('/permits', wrap(async (req) => snap.permits({
  start: q(req.query.start), end: q(req.query.end),
  workType: q(req.query.workType), unit: q(req.query.unit),
  limit: req.query.limit, offset: req.query.offset,
})))

router.get('/snapshot', wrap(async (req) => snap.buildSnapshot({
  year: q(req.query.year), limit: req.query.limit,
})))

router.get('/snapshot.md', async (req, res) => {
  try {
    const data = await snap.buildSnapshot({ year: q(req.query.year), limit: req.query.limit })
    const md = snap.toMarkdown(data)
    req.imaRows = 0
    res.setHeader('Content-Type', 'text/markdown; charset=utf-8')
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(`通南巴数据快照_${data.meta.year}.md`)}`)
    res.send(md)
  } catch (e) {
    req.imaError = e.message
    if (!res.headersSent) res.status(500).json({ success: false, error: e.message })
  }
})

module.exports = router

/**
 * TNB-Training Express 服务入口
 */

require('dotenv').config({ path: require('path').join(__dirname, '../.env') })
const express   = require('express')
const path      = require('path')
const fs        = require('fs')
const https     = require('https')
const os        = require('os')
const cors      = require('cors')
const rateLimit = require('express-rate-limit')
const cron      = require('node-cron')

// ─── 路由 ────────────────────────────────────────────────────────────────────
const questionRoutes    = require('./routes/question')
const authRoutes        = require('./routes/auth')
const adminRoutes       = require('./routes/admin')
const quizRoutes        = require('./routes/quiz')
const recordRoutes      = require('./routes/record')
const materialRoutes    = require('./routes/material')
const categoryRoutes    = require('./routes/category')
const quizImportRoutes  = require('./routes/quizImport')
const notifyRoutes      = require('./routes/notify')
const contractorUnitRoutes = require('./routes/contractorUnit')
const hazardRoutes       = require('./routes/hazard')
const hazardDictRoutes   = require('./routes/hazardDict')
const hazardLoopRoutes   = require('./routes/hazardLoop')
const rectifyUnitBizRoutes = require('./routes/rectifyUnitBiz')
const safetyAuthRoutes     = require('./routes/safetyAuth')
const accountRoutes        = require('./routes/accountManage')
const dataManageRoutes     = require('./routes/dataManage')
const { startSchedulers } = require('./services/hazardScheduler')
const { refreshCache: refreshNotifyCache } = require('./services/notifyConfig')
const notifyConfigRoutes  = require('./routes/notifyConfig')
const backupService       = require('./services/backupService')
const dingtalkRoutes       = require('./routes/dingtalk')        // 钉钉 OAuth 桥接 → Memos 个人工作日志
const contractorDocRoutes   = require('./routes/contractorDoc')   // 承包商开工资料电子化上报（需求 C）
const qualityRoutes         = require('./routes/quality')         // 出题质量量化校验与追踪
const standardBasisRoutes   = require('./routes/standardBasis')    // 问题依据库（底层=安全违章库 t_violation）
const hazardStandardRoutes   = require('./routes/hazardStandard')  // 隐患排查标准库（底层=t_hazard_check_standard）
const activityRoutes         = require('./routes/activity')         // 承包商安全活动（管理端：周一周三/类比排查）
const activityOpenRoutes     = require('./routes/activityOpen')     // 承包商安全活动（公开免登录填报端）
const sitePermitRoutes       = require('./routes/sitePermit')       // 直接作业预约报备（钉钉表格同步）
const trainingArchiveRoutes  = require('./routes/trainingArchive')  // 培训档案（一期一档/一人一档导出）
const staffRosterRoutes      = require('./routes/staffRoster')      // 承包商人员清单报送与安全员/管理员审核
const imaRoutes              = require('./routes/ima')              // IMA 知识库只读数据接口（独立 API Key）
const complianceRoutes       = require('./routes/compliance')       // 合规管理（国务院令第853号，Sprint A）
const labelingRoutes         = require('./routes/labeling')         // 依据库500条试点预标注与人工审核（Sprint B2）

// ─── 系统版本常量（与前端 src/version.js 保持一致）─────────────────────
const { APP_VERSION, BUILD_DATE } = require('./version')

const app  = express()
const PORT = process.env.PORT || 3000

// ─── 启动时自动迁移（检查并添加缺失字段/表）──────────────────────────────
// ─── 自动迁移：已拆至 scripts/autoMigrate.js（保持 fire-and-forget 调用时序）───
require('./scripts/autoMigrate').autoMigrate()

// ─── 中间件 ──────────────────────────────────────────────────────────────────
app.use(cors())
app.use(express.json({ limit: '10mb' }))

// 限流：AI接口每IP每分钟30次
const aiLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders:   false,
  message: { error: '请求过于频繁，请稍后再试' },
})

// ─── 路由挂载 ────────────────────────────────────────────────────────────────
app.use('/api/ai',     aiLimiter, questionRoutes)  // AI出题/评分
app.use('/api/auth',   authRoutes)                  // 登录认证
app.use('/api/admin',  adminRoutes)                 // 管理员（人员导入等）
app.use('/api/quiz',   quizRoutes)                  // 员工答题
app.use('/api/record',   recordRoutes)                // 答题记录（管理员）
app.use('/api/material', materialRoutes)              // 素材上传与题库管理
app.use('/api/admin/categories', categoryRoutes)      // 题库分类管理
app.use('/api/admin/quiz-import', quizImportRoutes)   // 题库导入/导出
app.use('/api/notify', notifyRoutes)                  // 钉钉通知（Sprint 1 / Tier 0）
app.use('/api/contractor-units', contractorUnitRoutes)  // 承包商单位 CRUD + 导入（S1-3）
app.use('/api/hazard', hazardRoutes)                    // 隐患照片上传（S1-4）
app.use('/api/hazard-dict', hazardDictRoutes)            // 隐患分类/等级字典（S2 / P1-1）
app.use('/api/hazards/standard-basis', standardBasisRoutes)  // 问题依据库（底层=安全违章库 t_violation，必须早于 /api/hazards，否则被 /:id 吞掉）
app.use('/api/hazards/hazard-standard', hazardStandardRoutes)  // 隐患排查标准库（底层=t_hazard_check_standard，必须早于 /api/hazards）
app.use('/api/hazards', hazardLoopRoutes)                // 隐患闭环状态机（S2 / P0）
app.use('/api/rectify-unit-biz', rectifyUnitBizRoutes)   // 整改单位→业务口关联（S2 / 关联维护）
app.use('/api/safety',  safetyAuthRoutes)                 // 安全员登录（公开，无需鉴权）
app.use('/api/account', accountRoutes)                    // 账号管理（admin/superadmin）
app.use('/api/data',    dataManageRoutes)                 // 数据备份/导出（admin/superadmin）
app.use('/api/dingtalk', dingtalkRoutes)                   // 钉钉 OAuth 桥接 → Memos 个人工作日志（T01/T02）
app.use('/api/contractor-docs', contractorDocRoutes)        // 承包商开工资料电子化上报（需求 C）
app.use('/api/activity', activityRoutes)                    // 承包商安全活动（管理端，需 admin token）
app.use('/api/open/activity', activityOpenRoutes)           // 承包商安全活动（公开免登录填报端）
app.use('/api/quality', qualityRoutes)                      // 出题质量量化校验与追踪
app.use('/api/notify-config', notifyConfigRoutes)            // 钉钉通知开关配置（后台可设）
app.use('/api/site-permit', sitePermitRoutes)                // 直接作业预约报备（钉钉表格同步）
app.use('/api/training-archive', trainingArchiveRoutes)      // 培训档案（一期一档/一人一档）
app.use('/api/staff-roster', staffRosterRoutes)             // 承包商人员清单报送/审核
app.use('/api/ima', imaRoutes)                              // IMA 知识库只读接口（独立 API Key，非 JWT）
app.use('/api/compliance', complianceRoutes)                // 合规管理（条例853号，Sprint A）
app.use('/api/labeling', labelingRoutes)                    // 依据库试点预标注与人工审核（Sprint B2）

// ─── 进程内定时任务：已拆至 scripts/schedulers.js ──────────────────────────
require('./scripts/schedulers').registerSchedulers()

// 健康检查
app.get('/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString(), version: APP_VERSION })
})

// 系统版本（公开，无需鉴权）
app.get('/api/version', (req, res) => {
  res.json({ version: APP_VERSION, buildDate: BUILD_DATE })
})

// ─── 域名落地页（根路径指向 landing.html）────────────────────────
const landingHtml = path.resolve(__dirname, '../../frontend/public/landing.html')
app.get('/', (req, res) => {
  res.sendFile(landingHtml, (err) => {
    if (err) {
      console.error('[landing] 首页文件未找到，请确认 frontend/public/landing.html 存在:', err.message)
      // 兜底：返回 404 或自动跳转到 /tnb/
      res.redirect('/tnb/')
    }
  })
})

// ─── 前端静态文件（打包后的 dist） ─────────────────────────────
// 相对 backend 根目录解析：backend/../frontend/dist = <项目根>/frontend/dist
const backendRoot = path.resolve(__dirname, '..')
const frontendDist = path.resolve(
  process.env.FRONTEND_DIST || path.join(backendRoot, '../frontend/dist')
)
// 前端构建 base 为 /tnb/，故同时挂载根与 /tnb 前缀，保证资源与入口均可访问
// 注意：开头的 / 路由已被 landing 页占用，此处只服务静态资源，不覆盖 /
app.use(express.static(frontendDist))
app.use('/tnb', express.static(frontendDist))

// ─── 错误处理 ────────────────────────────────────────────────────────────────
// 全局 async 错误捕获
app.use((err, req, res, next) => {
  console.error('[Server Error]', err.message)
  if (err.code === 'LIMIT_FILE_SIZE') {
    return res.status(413).json({ error: '文件超过 5MB 限制' })
  }
  res.status(500).json({
    error:  '服务器内部错误',
    detail: process.env.NODE_ENV === 'development' ? err.message : undefined,
  })
})

// ── SPA 回退：非 /api 的 GET 请求返回前端入口文件（覆盖 / 与 /tnb/*）──
app.use((req, res, next) => {
  if (req.path.startsWith('/api/') || req.path === '/health') {
    return res.status(404).json({ error: '接口不存在' })
  }
  res.sendFile(path.join(frontendDist, 'index.html'))
})

// ─── 启动 ────────────────────────────────────────────────────────────────────
app.listen(PORT, () => {
  console.log(`✅ TNB-Training 后端服务已启动`)
  console.log(`   端口:     http://localhost:${PORT}`)
  console.log(`   健康检查: http://localhost:${PORT}/health`)
  console.log(`   路由清单:`)
  console.log(`     /api/ai      AI出题与评分`)
  console.log(`     /api/auth    登录认证`)
  console.log(`     /api/admin   管理员操作`)
  console.log(`     /api/quiz    员工答题`)
  console.log(`     /api/record  答题记录`)
})

// ─── HTTPS（自签证书，仅测试用，不引入新依赖，复用同一 express app）──────────
/**
 * 是否启用 HTTPS：
 *   - ENABLE_HTTPS=false  → 强制关闭
 *   - ENABLE_HTTPS=true   → 强制开启（证书缺失会报错跳过）
 *   - 未设置              → 若 backend/certs/{cert.pem,key.pem} 存在则自动启用
 */
function resolveCertPaths() {
  const certPath = path.resolve(backendRoot, process.env.SSL_CERT_PATH || 'certs/cert.pem')
  const keyPath  = path.resolve(backendRoot, process.env.SSL_KEY_PATH  || 'certs/key.pem')
  return { certPath, keyPath }
}

function httpsShouldEnable() {
  const flag = process.env.ENABLE_HTTPS
  if (flag === 'false') return false
  if (flag === 'true') return true
  const { certPath, keyPath } = resolveCertPaths()
  return fs.existsSync(certPath) && fs.existsSync(keyPath)
}

/** 取一个非内环 IPv4 地址，用于提示局域网访问地址（可选） */
function getLanIp() {
  const ifaces = os.networkInterfaces()
  for (const name of Object.keys(ifaces)) {
    for (const iface of ifaces[name] || []) {
      if (iface.family === 'IPv4' && !iface.internal) return iface.address
    }
  }
  return '127.0.0.1'
}

if (httpsShouldEnable()) {
  const { certPath, keyPath } = resolveCertPaths()
  const HTTPS_PORT = parseInt(process.env.HTTPS_PORT || '3443', 10)
  try {
    const httpsOptions = {
      cert: fs.readFileSync(certPath),
      key:  fs.readFileSync(keyPath),
    }
    https.createServer(httpsOptions, app).listen(HTTPS_PORT, () => {
      const lanIp = getLanIp()
      console.log(`🔐 HTTPS 已启用（自签证书，仅测试用）:`)
      console.log(`   本机访问:   https://localhost:${HTTPS_PORT}`)
      console.log(`   局域网访问: https://${lanIp}:${HTTPS_PORT}`)
      console.log(`   健康检查:   https://localhost:${HTTPS_PORT}/health`)
      console.log(`   ⚠️ 生产环境请替换为 CA 签发证书并完成 ICP 备案`)
    })
  } catch (err) {
    console.warn(`⚠️  HTTPS 启动失败，已跳过（不影响 HTTP 开发流）: ${err.message}`)
  }
} else {
  console.log(
    `ℹ️  HTTPS 未启用（未检测到 ${path.join(backendRoot, 'certs')} 下证书；` +
    `运行 node scripts/gen-selfsigned-cert.mjs 生成后自动启用）`
  )
}

module.exports = app

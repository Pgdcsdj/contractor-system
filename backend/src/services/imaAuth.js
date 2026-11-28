/**
 * IMA 知识库专用只读接口鉴权
 *
 * 设计红线：
 *   · 独立 API Key，与管理员/安全员/员工 JWT 完全隔离；
 *   · 恒定时间比对（timingSafeEqual），防时序侧信道；
 *   · 只读 GET，限频在路由层；
 *   · 每次调用落审计表 t_ima_api_log（含 IP、路径、返回行数、状态码）；
 *   · 可选 IP 白名单 IMA_ALLOWED_IPS（逗号分隔），为空表示不限制。
 *
 * 环境变量：
 *   IMA_API_KEY       必填，未配置时接口整体返回 503
 *   IMA_ALLOWED_IPS   可选，如 "118.24.79.230,127.0.0.1"
 */
const crypto = require('crypto')
const { pool } = require('../db/db')

const IMA_API_KEY = String(process.env.IMA_API_KEY || '')
const ALLOWED_IPS = String(process.env.IMA_ALLOWED_IPS || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean)

function clientIp(req) {
  const forwarded = String(req.get('x-forwarded-for') || '').split(',')[0].trim()
  return forwarded || req.ip || (req.socket && req.socket.remoteAddress) || ''
}

function keyHint(key) {
  const s = String(key || '')
  if (s.length <= 8) return '****'
  return `${s.slice(0, 4)}***${s.slice(-4)}`
}

function safeEqual(a, b) {
  const ba = Buffer.from(String(a))
  const bb = Buffer.from(String(b))
  if (ba.length !== bb.length) return false
  return crypto.timingSafeEqual(ba, bb)
}

function stripKey(query) {
  const out = { ...(query || {}) }
  delete out.key
  delete out.api_key
  return out
}

async function writeAudit({ req, status, rows, error }) {
  try {
    await pool.execute(
      `INSERT INTO t_ima_api_log
         (api_key_hint, method, path, query_json, ip, rows_count, http_status, error_msg)
       VALUES (?,?,?,?,?,?,?,?)`,
      [
        (req.ima && req.ima.keyHint) || '-',
        req.method || '',
        (req.originalUrl || req.path || '').split('?')[0].slice(0, 200),
        JSON.stringify(stripKey(req.query)).slice(0, 1000),
        clientIp(req).slice(0, 64),
        Number(rows || 0),
        Number(status || 200),
        String(error || '').slice(0, 300),
      ]
    )
  } catch (e) {
    console.error('[ima-audit] 写审计失败:', e.message)
  }
}

function imaAuth(req, res, next) {
  if (!IMA_API_KEY) {
    return res.status(503).json({ success: false, error: 'IMA 接口未启用：服务器未配置 IMA_API_KEY' })
  }

  const supplied = String(req.get('x-ima-key') || req.query.key || req.query.api_key || '')
  if (!supplied) {
    writeAudit({ req, status: 401, rows: 0, error: 'missing key' })
    return res.status(401).json({ success: false, error: '缺少 API Key（请求头 x-ima-key）' })
  }
  if (!safeEqual(supplied, IMA_API_KEY)) {
    writeAudit({ req, status: 401, rows: 0, error: 'invalid key' })
    return res.status(401).json({ success: false, error: 'API Key 无效' })
  }

  const ip = clientIp(req)
  const bareIp = ip.replace(/^::ffff:/, '')
  if (ALLOWED_IPS.length && !ALLOWED_IPS.includes(ip) && !ALLOWED_IPS.includes(bareIp)) {
    writeAudit({ req, status: 403, rows: 0, error: 'ip not allowed' })
    return res.status(403).json({ success: false, error: '来源 IP 不在白名单内' })
  }

  req.ima = { keyHint: keyHint(IMA_API_KEY), ip }
  res.on('finish', () => {
    writeAudit({
      req,
      status: res.statusCode,
      rows: req.imaRows || 0,
      error: req.imaError || '',
    })
  })
  next()
}

module.exports = { imaAuth, writeAudit, clientIp, keyHint }

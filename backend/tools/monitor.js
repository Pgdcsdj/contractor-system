#!/usr/bin/env node
'use strict'
/**
 * 通南巴承包商系统 - 服务器基础监控告警（P1 第 3 项）
 *
 * 设计原则：
 *  1. 复用服务器已有的钉钉机器人 services/dingtalk/groupRobot.js（sendGroupRobot），
 *     不重复实现加签/关键词逻辑，零新依赖（只用 Node 内置模块）。
 *  2. 采集 5 项：磁盘、内存、容器健康、接口 5xx、备份新鲜度。
 *  3. 去重状态机：每项独立记录 健康/告警；只在「健康→告警」「告警项变化」「告警→恢复」
 *     时发钉钉，持续告警不刷屏；发送失败不推进状态，下次重试（防告警被自己锁死）。
 *  4. 安全：不回显 webhook/密钥；只发聚合结果；日志脱敏。
 *
 * 用法（在服务器 /root/backend 目录下）：
 *   node /root/backend/tools/monitor.js --check   # 只采集+判定，不发送不写状态
 *   node /root/backend/tools/monitor.js --test    # 发一条「链路测试」消息，不写状态
 *   node /root/backend/tools/monitor.js           # 正常检查（按需发钉钉、更新状态）
 *
 * cron（每小时一次）：
 *   0 * * * * cd /root/backend && node tools/monitor.js >> /root/backend/tools/monitor.log 2>&1
 */
const fs = require('fs')
const path = require('path')
const os = require('os')
const { execFileSync } = require('child_process')

// 宿主直接运行时 dotenv 不会自动注入，需手动加载 /root/.env（钉钉机器人从这里读配置）。
// 用已安装的 dotenv；若缺失则退化为手工解析 KEY=VALUE（保持零硬编码密钥）。
;(function loadEnv() {
  const envPath = '/root/.env'
  if (!fs.existsSync(envPath)) return
  try {
    require(path.join(__dirname, '..', 'node_modules', 'dotenv')).config({ path: envPath })
  } catch (_) {
    for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)=(.*)\s*$/)
      if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^['"]|['"]$/g, '')
    }
  }
})()

const BASE = path.resolve(__dirname)
const STATE_FILE = path.join(BASE, 'monitor_state.json')
const LOG = path.join(BASE, 'monitor.log')
const PREFIX = '【通南巴系统·监控告警】'

// ---- 阈值（集中配置；支持环境变量覆盖，便于演练/调参）----
function envNum(name, def) {
  const raw = process.env[name]
  if (raw === undefined || raw === '') return def
  const v = Number(raw)
  return Number.isFinite(v) ? v : def
}
const TH = {
  diskPct: envNum('MON_DISK_PCT', 85),           // 磁盘使用率告警线（%）
  memPct: envNum('MON_MEM_PCT', 95),             // 内存使用率告警线（%）
  fivexxCount: envNum('MON_5XX_COUNT', 10),      // nginx 近 N 行中真实 5xx 告警线
  fivexxWindow: 1000,                             // 检查的日志行数
  backupMaxAgeHours: envNum('MON_BACKUP_MAXH', 36), // 最新 dump 最大年龄（小时）
  backupDir: '/root/dbbackup/daily',
  nginxLog: '/var/log/nginx/access.log',
  container: 'tnb-backend',
}
const CHECKS = ['disk', 'mem', 'container', 'fivexx', 'backup']

function log(msg) {
  const line = `[${new Date().toISOString()}] ${msg}`
  console.log(line)
  try { fs.appendFileSync(LOG, line + '\n') } catch (_) {}
}

function run(cmd, args) {
  try {
    return execFileSync(cmd, args, { encoding: 'utf8', timeout: 15000 }).trim()
  } catch (e) {
    return null
  }
}

// ---- 采集各指标，返回 { value, alert, detail } ----
function checkDisk() {
  const out = run('df', ['-P', '/'])
  const m = out && out.match(/\s(\d+)%\s/)
  const pct = m ? Number(m[1]) : -1
  return { value: pct, alert: pct >= TH.diskPct, detail: `磁盘使用率 ${pct}%（阈值 ${TH.diskPct}%）` }
}

function checkMem() {
  const out = run('free', ['-m'])
  let pct = -1
  if (out) {
    const line = out.split('\n').find((l) => /^Mem:/.test(l))
    if (line) {
      const p = line.trim().split(/\s+/)
      const total = Number(p[1]), used = Number(p[2])
      if (total > 0) pct = Math.round((used / total) * 100)
    }
  }
  return { value: pct, alert: pct >= TH.memPct, detail: `内存使用率 ${pct}%（阈值 ${TH.memPct}%）` }
}

function checkContainer() {
  // 读取 RestartCount 与运行状态；用状态文件记录基线，重启数增加即告警
  const fmt = '{{.State.Running}}|{{.RestartCount}}'
  const out = run('docker', ['inspect', '-f', fmt, TH.container])
  let running = null, restarts = -1
  if (out && out.includes('|')) {
    const [r, c] = out.split('|')
    running = r === 'true'
    restarts = Number(c)
  }
  if (running === null) {
    return { value: null, alert: true, detail: `容器 ${TH.container} 检查失败（可能未运行）` }
  }
  const prev = readState().baseline && readState().baseline.containerRestarts
  const increased = typeof prev === 'number' && restarts > prev
  const alert = !running || increased
  let detail = `容器 ${TH.container} 运行中=${running}，累计重启=${restarts}`
  if (increased) detail += `（较上次 +${restarts - prev}，疑似发生重启）`
  if (!running) detail += '（未运行！）'
  return { value: restarts, alert, detail, baseline: { containerRestarts: restarts } }
}

function checkFivexx() {
  // 精确匹配 nginx access.log 第 9 字段（状态码），避免把响应字节数误判为 5xx
  let count = -1
  try {
    const buf = execFileSync('tail', ['-n', String(TH.fivexxWindow), TH.nginxLog],
      { encoding: 'utf8', timeout: 15000, maxBuffer: 8 * 1024 * 1024 })
    count = 0
    for (const line of buf.split('\n')) {
      const m = line.match(/"[A-Z]+ [^"]*"\s+(\d{3})\s/)
      if (m && /^5\d\d$/.test(m[1])) count++
    }
  } catch (_) {}
  if (count < 0) return { value: -1, alert: false, detail: '接口5xx：日志不可读，跳过' }
  return {
    value: count,
    alert: count >= TH.fivexxCount,
    detail: `近 ${TH.fivexxWindow} 行日志中真实 5xx = ${count}（阈值 ${TH.fivexxCount}）`,
  }
}

function checkBackup() {
  let newest = 0, newestName = ''
  try {
    for (const f of fs.readdirSync(TH.backupDir)) {
      if (/^tnb_daily_.*\.sql\.gz$/.test(f)) {
        const st = fs.statSync(path.join(TH.backupDir, f))
        if (st.mtimeMs > newest) { newest = st.mtimeMs; newestName = f }
      }
    }
  } catch (_) {}
  if (!newest) return { value: -1, alert: true, detail: '备份：未找到任何每日 dump' }
  const ageH = (Date.now() - newest) / 3600000
  return {
    value: Math.round(ageH * 10) / 10,
    alert: ageH > TH.backupMaxAgeHours,
    detail: `最新备份 ${newestName}，距今 ${ageH.toFixed(1)} 小时（阈值 ${TH.backupMaxAgeHours}h）`,
  }
}

function readState() {
  try { return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) } catch (_) { return {} }
}
function writeState(s) {
  try { fs.writeFileSync(STATE_FILE, JSON.stringify(s, null, 2) + '\n') } catch (e) {
    log(`写状态文件失败（不影响本轮判定）: ${e.message}`)
  }
}

function collect() {
  const r = {}
  r.disk = checkDisk()
  r.mem = checkMem()
  r.container = checkContainer()
  r.fivexx = checkFivexx()
  r.backup = checkBackup()
  return r
}

function buildMessage(results, prev, transitions) {
  const lines = [PREFIX + ' 监控巡检']
  const alerting = CHECKS.filter((k) => results[k].alert)
  if (alerting.length === 0) {
    if (transitions.length) {
      lines.push('✅ 全部指标恢复正常：')
      for (const t of transitions) lines.push(`  · ${t} 已恢复`)
    } else {
      lines.push('✅ 磁盘 / 内存 / 容器 / 接口5xx / 备份 均正常')
    }
  } else {
    lines.push(`⚠️ 发现 ${alerting.length} 项异常：`)
    for (const k of alerting) lines.push(`  · ${results[k].detail}`)
    const recovered = transitions.filter((t) => !results[t].alert)
    if (recovered.length) lines.push('恢复：' + recovered.join('、'))
  }
  return lines.join('\n')
}

async function main() {
  const args = process.argv.slice(2)
  const checkOnly = args.includes('--check')
  const testOnly = args.includes('--test')

  // 加载钉钉机器人（正常模式下才需要）
  let sendGroupRobot = null
  if (!checkOnly) {
    try {
      ;({ sendGroupRobot } = require(path.join(__dirname, '..', 'src', 'services', 'dingtalk', 'groupRobot')))
    } catch (e) {
      log(`加载钉钉机器人失败: ${e.message}`)
      if (!testOnly) process.exitCode = 2
    }
  }

  if (testOnly) {
    if (sendGroupRobot) {
      try {
        const res = await sendGroupRobot({ content: PREFIX + ' 链路测试：监控告警脚本已就绪，本条为演练消息。' })
        log('链路测试发送结果: ' + JSON.stringify(res))
      } catch (e) {
        log('链路测试发送失败: ' + e.message)
        process.exitCode = 3
      }
    }
    return
  }

  const results = collect()
  const prev = readState()
  log('采集: ' + CHECKS.map((k) => `${k}=${results[k].detail}`).join(' | '))

  // 计算状态翻转：任一检查项 健康↔告警 变化即需要通知
  const transitions = []
  for (const k of CHECKS) {
    const wasAlert = !!(prev.state && prev.state[k])
    const isAlert = !!results[k].alert
    if (wasAlert !== isAlert) transitions.push(k)
  }
  // 首轮：若全健康且无历史状态，不必发「全正常」，只建立基线
  const firstRun = !prev.state
  const needNotify = transitions.length > 0 && !(firstRun && transitions.every((k) => !results[k].alert))

  if (checkOnly) {
    log(`[--check] 告警项=${CHECKS.filter((k) => results[k].alert).join(',') || '无'}；状态翻转=${transitions.join(',') || '无'}；需通知=${needNotify}`)
    return
  }

  if (needNotify) {
    const msg = buildMessage(results, prev, transitions)
    try {
      const res = await sendGroupRobot({ content: msg })
      if (res && res.skipped) {
        log('机器人未启用，跳过发送；不推进状态')
        return
      }
      log('告警消息已发送')
    } catch (e) {
      log(`告警发送失败，本次不推进状态: ${e.message}`)
      process.exitCode = 4
      return
    }
  } else {
    log('状态无变化，未发送（避免刷屏）')
  }

  // 发送成功（或无需发送）后推进状态；baseline 单独记录容器重启数
  const newState = {
    state: {},
    baseline: Object.assign({}, prev.baseline || {}, results.container.baseline || {}),
    updatedAt: new Date().toISOString(),
  }
  for (const k of CHECKS) newState.state[k] = !!results[k].alert
  writeState(newState)
}

main().catch((e) => { log('未捕获异常: ' + e.message); process.exitCode = 5 })

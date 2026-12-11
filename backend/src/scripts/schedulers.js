/**
 * 进程内定时任务（P2-1 从 server.js 拆出）：作业预约同步 + 每周备份。
 * server.js 挂载路由后调用 registerSchedulers()，注册行为与原内联代码一致。
 */
const cron = require('node-cron')
const backupService = require('../services/backupService')

function registerSchedulers() {
// ─── 直接作业预约报备：每天 22:00 从钉钉表格同步 ─────────────────────────────
// 时区 Asia/Shanghai（容器 ENV 已设）；配置开关在 /api/site-permit/config。
try {
  const sitePermitSync = require('../services/sitePermitSync')
  const job = async () => {
    try {
      const cfg = await sitePermitSync.loadConfig()
      if (!cfg.enabled) { console.log('[site-permit] 同步未启用，跳过'); return }
      const r = await sitePermitSync.syncNow('cron')
      console.log(`[site-permit] 定时同步${r.ok ? '成功' : '失败'}：${r.message}`)
    } catch (e) {
      console.error('[site-permit] 定时同步异常:', e && e.message ? e.message : e)
    }
  }
  // 每小时整点检查一次，命中配置的 22:xx 才真正执行（配置改了不用重启）
  cron.schedule('0 * * * *', async () => {
    const cfg = await sitePermitSync.loadConfig()
    const h = Number(cfg.cronHour)
    const now = new Date()
    if (now.getHours() === h) await job()
  })
  console.log('[cron] ✅ 直接作业预约报备同步已注册（每小时检查，默认 22:00 执行）')
} catch (e) {
  console.error('[cron] 直接作业预约报备同步注册失败（不影响主服务）:', e.message)
}

// ─── 定时备份（每周日 23:00）────────────────────────────────────────────────
// P1：服务进程内 node-cron；失败仅 console.error + 写审计日志（未建），不阻塞主进程。
// 备份后执行保留策略（删除 >30 天文件）。
try {
  cron.schedule('0 23 * * 0', () => {
    backupService.backupNow()
      .then(() => backupService.pruneBackups(30))
      .catch((e) => console.error('[backup]', e && e.message ? e.message : e))
  })
  console.log('[cron] ✅ 定时备份已注册（每周日 23:00）')
} catch (e) {
  console.error('[cron] 定时备份注册失败（不影响主服务）:', e.message)
}
}
module.exports = { registerSchedulers }

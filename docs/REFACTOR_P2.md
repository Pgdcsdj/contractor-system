# P2-1 大文件渐进拆分说明

> 完成日期：2026-12-10 ｜ 对应评估报告 P2 第 1 项「渐进拆分大文件，保持接口签名不变」
> 原则：**逐字搬移、逻辑零改动、依赖显式注入、路由顺序不变**。所有 API 路径与行为保持一致。

## 一、拆分结果

| 文件 | 拆分前 | 拆分后 | 说明 |
|---|---|---|---|
| `src/server.js` | 1546 行 | 231 行 | 自动迁移 + 定时任务搬出 |
| `src/routes/hazardLoop.js` | 1759 行 | 1406 行 | 中心站排名统计与下钻搬出 |
| `src/scripts/autoMigrate.js` | — | 1288 行（新增） | 启动时自动迁移，逐字搬移 |
| `src/scripts/schedulers.js` | — | 49 行（新增） | 作业预约同步 + 每周备份 cron |
| `src/services/stationRanking.js` | — | 367 行（新增） | 排名统计 + 下钻明细 + 清单导出 |

净效果：两个超大文件各瘦身 85% / 20%，职责更单一；核心业务逻辑一行未改。

## 二、三个新模块的边界与依赖

### 2.1 autoMigrate.js
- 导出 `{ autoMigrate }`，server.js 以原 fire-and-forget 时序调用 `require('./scripts/autoMigrate').autoMigrate()`。
- 依赖：`db/db` 的 `pool`（函数内 require）、`services/notifyConfig` 的 `refreshCache`、`services/hazardScheduler` 的 `startSchedulers`（模块顶部 require）。
- 函数体 1279 行与原文件**逐字一致**，仅 `require('./db/db')` 按新位置改为 `../db/db`。

### 2.2 schedulers.js
- 导出 `{ registerSchedulers }`，server.js 在路由挂载后调用。
- 依赖 `node-cron`、`services/backupService`、`services/sitePermitSync` 均在模块内 require（路径按新位置调整为 `../services/...`）。
- 注册 2 个 cron：`0 * * * *`（作业预约同步，命中配置的 22 点才执行）、`0 23 * * 0`（每周备份）。与原内联代码逐字一致。

### 2.3 stationRanking.js
- 导出 `{ registerStationRankingRoutes(router, deps) }`，deps = `{ pool, requireAdminOrSafety, centerStationScope, CENTER_STATIONS, OVERDUE_EXPR }`。
- **依赖注入而非复制定义**，避免"排名口径"在多处维护导致漂移（四中心站白名单口径是业务关键）。
- 注册 3 个路由：`/center-station-ranking`、`/center-station-ranking/details`、`/center-station-ranking/export`。
- ⚠ 调用方必须在 `router.get('/:id')` 之前调用，否则静态路径被占位符吞掉——已在 hazardLoop.js 原位置注册，顺序不变。
- 356 行路由/辅助代码与原文件逐字一致。

## 三、验证证据（行为等价）

| 验证 | 方法 | 结果 |
|---|---|---|
| 函数体/代码块逐字等价 | Python 逐行比对原件与搬移后（含空行） | 3 处全部 0 差异 |
| server.js / hazardLoop.js 剩余内容 | 期望 = 原件减块加注册行，逐行比对 | 完全等价 |
| 依赖可解析 | 从各文件所在目录 `require.resolve` | 全部可解析 |
| 定时任务注册 | stub 隔离测试 | 2 个 cron 表达式正确 |
| 排名路由注册 | stub 隔离测试 | 3 个路由正确注册 |
| 排名 SQL 实查 | 服务器真实 DB 调用新模块 handler | success:true，4 个中心站，数据正常 |
| 迁移与调度启动 | 部署后日志 | 迁移全部就绪、`[scheduler] 已启动`、两个 cron 已注册 |
| 健康与版本 | 线上接口 | version 2026.12.09.1、health 200 |
| 回归门禁 | `npm test` | 后端 82 + 前端 8 文件全绿 |
| ENOENT / 错误日志 | `docker logs` 扫描 | 0 |

## 四、踩坑记录（供后续重构参考）

1. **只比函数体不够**：首次搬移 autoMigrate 只做了函数体逐字比对，漏掉它引用的顶层 `refreshNotifyCache` / `startSchedulers`——部署后日志报 `refreshNotifyCache is not defined`，自动迁移中断。修复：新模块顶部补这两个 require。
2. **相对路径随文件位置变**：schedulers.js 里 `require('./services/sitePermitSync')` 从 `scripts/` 目录解析失败，须改为 `../services/...`。
3. **切片边界要精确**：首次把健康检查、版本路由误包进定时任务块，导致新模块引用不存在的 `app`/`APP_VERSION`。以逐行内容定位边界，不要凭行号估算。
4. **验证必须到运行时**：语法检查 + 逐字比对都过了，仍有 2 个运行时错误。最终以"部署后日志 + 真实 DB 调用"为准。

## 五、回滚点

- 服务器：`/root/backend/src/server.js.bak.p2-20261210_180451`、`routes/hazardLoop.js.bak.p2-refactor-*`、`/root/tnb-backend-inspect-before-p2-*.json`（容器配置快照）。
- 镜像：上一版镜像可通过 `docker images` 找到并重新 tag；源码回滚后重建即可。
- Git：本次重构前的最新提交 `a9d744d`（P1 三项）为稳定基线。

## 六、结论

P2-1 完成，两个大文件显著瘦身，接口签名与路由顺序零变化，全部验证通过。后续若继续拆分，建议沿用本模式：**逐字搬移 → 顶层依赖显式补齐 → 逐行等价验证 → 隔离 stub 测试 → 部署后日志与真实数据复核**。

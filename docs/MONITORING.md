# 通南巴承包商系统 · 基础监控告警说明

> 更新：2026-12-10 ｜ 对应 P1 第 3 项「建立基础监控与告警」
> 目标：从"用户发现问题"转为"系统先发现问题"。服务器上每小时巡检一次，异常时经钉钉群机器人告警，恢复时通知，正常不刷屏。

## 一、监控什么

| 检查项 | 采集方式 | 告警阈值 | 说明 |
|---|---|---|---|
| 磁盘 | `df -P /` 第 5 列 | 使用率 ≥ 85% | P0-2 历史风险（曾达 91%），重点盯防 |
| 内存 | `free -m` 已用/总量 | 使用率 ≥ 95% | 同机多容器，防 OOM |
| 容器健康 | `docker inspect` 的 `Running` / `RestartCount` | 未运行，或重启数较基线增加 | 捕捉静默重启/崩溃 |
| 接口 5xx | nginx `access.log` 近 1000 行的**第 9 字段状态码** | 真实 5xx ≥ 10 条 | 精确匹配状态码，不把响应字节数误判为 5xx |
| 备份新鲜度 | `/root/dbbackup/daily/` 最新 `tnb_daily_*.sql.gz` 的 mtime | 距今 > 36 小时 | cron 03:30 + 缓冲；与备份看门人互补 |

阈值可用环境变量覆盖以便演练/调参：`MON_DISK_PCT`、`MON_MEM_PCT`、`MON_5XX_COUNT`、`MON_BACKUP_MAXH`（仅在手动运行时传入，cron 未传即用默认值）。

## 二、架构与复用

- 脚本：`/root/backend/tools/monitor.js`（本地副本 `backup/monitor.js`），Node 18+ 零新依赖。
- **复用**服务器已有的钉钉机器人 `src/services/dingtalk/groupRobot.js` 的 `sendGroupRobot()`——加签/关键词/开关逻辑不重复实现。
- 脚本启动时读取 `/root/.env` 注入环境变量（宿主直接跑时 dotenv 不会自动加载），机器人配置从中取。
- 安全：不硬编码任何密钥、不回显 webhook、日志脱敏；只发聚合结果。

## 三、状态机（防刷屏、防锁死）

每项检查独立维护 健康/告警 状态（`tools/monitor_state.json`）：

- 只在 **健康→告警**、**告警→恢复** 时发钉钉；持续告警不重复发。
- 首轮全健康只建立基线，不发"全正常"消息。
- 告警**发送失败不推进状态**（下次继续重试），避免告警被自己锁死。
- 容器重启数单独记基线，重启数增加即视为异常。

## 四、调度与日志

```bash
# crontab（每小时第 5 分）
5 * * * * cd /root/backend && node tools/monitor.js >> /root/backend/tools/monitor.log 2>&1
```

- 日志：`/root/backend/tools/monitor.log`（采集明细 + 判定结果）。
- 状态：`/root/backend/tools/monitor_state.json`。
- crontab 备份：`/root/crontab.before_tnb_monitor_<时间戳>`。
- cron 服务 `active`；原有腾讯云监控、ETF 采集、每日 dump 条目均保留。

## 五、日常用法

```bash
cd /root/backend
node tools/monitor.js --check   # 只采集+判定，不发送不写状态（只读体检）
node tools/monitor.js --test    # 发一条「链路测试」消息（验证钉钉可达）
node tools/monitor.js           # 正常巡检（cron 走这条）
```

调阈值演练（不改变脚本）：
```bash
MON_DISK_PCT=1 node tools/monitor.js   # 强制触发磁盘告警，验证告警链路
```

## 六、上线验证记录（2026-12-10）

| 验证项 | 结果 |
|---|---|
| 语法检查 `node --check` | 通过 |
| `--check` 采集 | 磁盘71%/内存74%/容器运行中·重启0/5xx=0/备份距今3.1h，判定全健康 |
| 钉钉链路 `--test` | `errcode:0 errmsg:ok`，群内收到演练消息 |
| 状态机基线 | 首轮建基线、次轮不刷屏 |
| 告警翻转 | `MON_DISK_PCT=1` 触发告警并发送，状态 disk=true |
| 去重 | 同阈值再跑，"状态无变化，未发送" |
| 恢复通知 | 恢复默认阈值后发送恢复消息，状态全部复位 false |
| cron | 已装、active，每小时第 5 分 |

> 注：验证过程向钉钉群发了 3 条演练消息（1 条链路测试 + 1 条磁盘告警 + 1 条恢复），均为演练，可忽略。

## 七、边界与建议

- 仅告警不自愈：脚本只发现问题并通知，不自动清理磁盘/重启容器，处置仍需人工判断。
- 5xx 采样近 1000 行，访问量低时窗口可能覆盖数小时；访问量高时约十几分钟。若需更精确可改用按时间窗口。
- 磁盘/内存为瞬时值；如需趋势建议接腾讯云监控历史数据。
- 备份看门人（本机 automation `e1043d00`，每日 09:00）与本脚本的备份检查互补：前者管"周归档到 NAS"，后者管"服务器每日 dump"。

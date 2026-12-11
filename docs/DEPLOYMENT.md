# 通南巴承包商系统 · 部署与运维手册

> 适用版本：v2026.12.09.1 ｜ 最后更新：2026-12-10
> 事实来源：工作区源码正源 `root/`、生产主机 `118.24.79.230` 实测（容器参数、nginx 配置、crontab、`.env` 键名）。
> 本手册面向单人维护场景，目标是"照着能重建、出问题能定位"。凡与生产实测不一致的历史描述，以本文为准。

## 风险前置（做任何操作前先读）

| 风险 | 后果 | 规避 |
|---|---|---|
| 版本号前后端不一致 | 版本守卫循环刷新，页面打不开 | 改版本必改两处 `version.js`，同值同发 |
| 前端在服务器构建 | 服务器无 node22 / 依赖，构建失败或产物错 | 前端只在本地 Node 22 构建 |
| 直接删除 `/root/frontend/dist` | 该目录是 bind mount，删后容器与 nginx 同时 404 | 只原地替换 `assets/` 与 `index.html` |
| 生产库直接写 SQL | 误删/误改不可逆 | 先备份、先在测试库演练；备份机制见第五章 |
| 密钥明文进入日志/告警/文档 | 凭据泄露 | 所有日志/告警只报键名或数量，绝不回显值 |
| `pkill -f` 用了完整 pattern | 命令会匹配到自己并自杀 | 用 `[x]xx` 写法，如 `pkill -9 -f "[n]ode src/server.js"` |

---

## 一、环境与前置条件

| 项 | 生产实际 | 说明 |
|---|---|---|
| 主机 | 腾讯云轻量云 `118.24.79.230`，root 登录 | SSH key：`C:/Users/Administrator/Desktop/yhzg.pem` |
| SSH | `ssh -i <key> root@118.24.79.230` | 沙箱到该主机可达；GitHub push 必须走 SSH（`git@github.com:...`），HTTPS push 会被重置 |
| Git 正源 | `git@github.com:Pgdcsdj/contractor-system.git` | 本地仓库在 `root/`，独立 `.git` |
| 本地构建 | Node 22（nvm） | 前端构建必须用此版本 |
| 容器 | Docker `tnb-backend`，`--network host`，`--restart unless-stopped` | 详见第三章 |
| 数据库 | MySQL 8.0.45 宿主机原生，`log_bin=ON` | 业务账号 `tnbuser` 仅有 `tnb_training` 权限 |
| 密钥文件 | 服务器 `/root/.env`（37 个键，模板见 `.env.example`） | 已被 `.gitignore` 忽略，禁止提交 |

**核对点**：登机后先 `curl -sk -H "Host: choiceeffect.store" https://127.0.0.1/api/version`，返回 `{"version":"2026.12.09.1",...}` 说明后端正常。注意必须带 `Host` 头，否则 nginx 匹配到默认站点返回 404，是测试方法问题不是服务故障。

---

## 二、前端构建与部署（只在本地做）

**风险**：服务器不能构建前端；`dist` 是 bind mount，不能整目录删。

1. 本地切到 Node 22，进入 `root/frontend/`。
2. 修改发布版本：同步改 `src/version.js` 的 `APP_VERSION` 与 `BUILD_DATE`（必须与后端同值）。
3. 构建：`node node_modules/vite/bin/vite.js build`
   - 若沙箱删除守卫拦截，改用新目录：`vite build --outDir dist.pN`。
   - `vite.config.js` 中 `base` 在 build 时自动为 `/tnb/`，不要手改。
4. 打 tar：`tar -czf dist.tgz -C dist .`，scp 到服务器 `/tmp/`。
5. 服务器原地替换（**逐条执行，不要合并成 `rm -rf dist`**）：
   ```bash
   cd /root/frontend/dist && rm -rf assets index.html
   cp -a /tmp/dist.tmp/. .
   chmod 755 assets && chmod 644 assets/* index.html
   ```
6. 校验：`grep -rl '<新版本字面串>' /root/frontend/dist/` 有命中；浏览器强刷确认版本号。

**核对点**：产物校验要用在页面里真实出现的字面串（如版本号），不要 grep 变量名。

---

## 三、后端镜像重建与部署

**风险**：后端运行正源在服务器 `/root/backend/src`，不在 git 仓库。若只改本地而不改服务器，改动不会生效。
另注：工作区 `root/backend/Dockerfile` 缺少 npmmirror 源配置，服务器 `/root/backend/Dockerfile` 已加；以服务器版本为准，改后端 Dockerfile 时两者都要顾及。

1. 改后端代码：直接改服务器 `/root/backend/src`（`activityService.js`、`routes/activity.js` 为 LF，`version.js` 为 CRLF，**逐文件保持原换行风格**）。
2. 同步版本号：改 `/root/backend/src/version.js`，与前端同值。
3. 回写 git：把服务器改动 scp 回本地 `root/backend/src`，提交并 SSH push，保持仓库与生产一致。
4. 重建镜像（在 `/root/backend` 下）：
   ```bash
   DOCKER_BUILDKIT=0 docker build --no-cache -t tnb-backend .
   ```
   服务器无法直连 Docker Hub，镜像走腾讯云源；Dockerfile 内已设 `npm config set registry https://registry.npmmirror.com`。
5. 重建容器（参数务必与现网一致）：
   ```bash
   docker rm -f tnb-backend
   docker run -d --name tnb-backend --network host --restart unless-stopped \
     -v /root/frontend/dist:/app/frontend/dist \
     -v /root/.env:/app/.env \
     -e FRONTEND_DIST=/app/frontend/dist \
     tnb-backend
   ```
   `-e FRONTEND_DIST=/app/frontend/dist` 不可省——缺了会复现 P0-3 的 ENOENT 日志。
   回滚配置快照：`/root/tnb-backend-inspect-before-frontenddist.json`（`docker inspect` 备份）。
6. 验证：
   ```bash
   curl -sk -H "Host: choiceeffect.store" https://127.0.0.1/api/version
   docker logs --tail=200 tnb-backend | grep -c ENOENT   # 应为 0
   curl -sk -H "Host: choiceeffect.store" -o /dev/null -w "%{http_code}" https://127.0.0.1/tnb/  # 200
   ```

**核对点**：`docker image prune -af` 会删掉 `node:22-alpine` 基础镜像，重建前确认镜像在；不在则从 `mirror.ccs.tencentyun.com` 重拉。

---

## 四、Nginx 与站点

宿主机 `/etc/nginx/sites-enabled/violation-learning`，改前先备份。`nginx -t` 通过后再 `systemctl reload nginx`（或 `nginx -s reload`）。

| 路径 | 行为 |
|---|---|
| `/tnb/` | `alias /root/frontend/dist/`，`try_files` 回退 `/tnb/index.html`；index 强制 no-cache，assets 缓存 1 年 |
| `/api/` | 反代 `http://127.0.0.1:3000`，读超时 300s |
| `/health` | 反代 `http://127.0.0.1:3000` |
| HTTPS | 证书 `/etc/nginx/ssl/choiceeffect.store.san.crt`（有效期至 2028-10-22） |
| 上传上限 | `client_max_body_size 50M` |

首页真源是 `/var/www/tnb-home/index.html`，**不在 git 内**，改动前务必单独备份。

---

## 五、备份与恢复（P0 已建立，来自 2026-12-10 实测）

### 5.1 两级备份体系

| 层级 | 机制 | 频率 | 位置 | RPO |
|---|---|---|---|---|
| 服务器本地 | cron `30 3 * * *` → `/root/dbbackup/daily_local_dump.sh` | 每日 03:30 | `/root/dbbackup/daily/`，保留 7 天 | 24 小时 |
| 异地归档 | automation `7f939bdf` → `weekly_archive.py` | 每周日 02:00 | 绿联 NAS `/home/djheda/通南巴/系统备份/<日期>/` | 7 天 |
| 看门人 | automation `e1043d00` → `watchdog.py` | 每日 09:00 | 失败发钉钉 | — |

- 每周归档含 5 类产物：数据库 dump、COS 对象清单、manifest、`system_<TS>.tar.gz`（脱敏代码+配置快照+恢复说明）、校验文件；上传后核对 SHA-256，最近批次 6/6 一致。
- 快照 `.env.example` 只有键名和占位符；脚本会读服务器真实密钥值逐个在包内搜索，零命中才允许上传。
- `log_bin=ON`，具备基于 binlog 的时间点恢复条件。
- **边界**：COS 附件实体未纳入备份，只备清单；灾难恢复需按清单从 COS 反向拉取。

### 5.2 每日 dump 做了什么

`/root/dbbackup/daily_local_dump.sh`：`mysqldump --single-transaction --quick --routines --triggers --no-tablespaces | gzip`，随后 `gzip -t` 完整性校验、`CREATE TABLE` 计数 ≥40 才通过，只清理自己生成的、超过 7 天的 `tnb_daily_*.sql.gz`。成功输出 `DAILY_DUMP_OK file=... tables=46`。日志 `/root/dbbackup/daily_cron.log`。

### 5.3 恢复演练（每季度一次）

**风险**：只在独立测试库做，绝不写生产库 `tnb_training`。

```bash
bash /root/dbbackup/restore_drill.sh                          # 用最新 dump
bash /root/dbbackup/restore_drill.sh /path/to/tnb_xxx.sql.gz  # 指定批次
```

脚本安全边界：只写 `tnb_restore_drill_<时间戳>`；导入前确认库不存在；`trap cleanup EXIT` 保证成败都删库；用 `sudo mysql`（root 走 auth_socket）建删库，业务账号只做导入、仅临时授权测试库。成功输出 `RESTORE_DRILL_OK`，失败 `RESTORE_DRILL_FAIL` 并返回非零。

2026-12-10 实测：46 表全恢复，9 张关键表行数一致（t_user 6418、t_hazard 465、t_question 5118、t_record 859、t_violation 5834、t_wrong_question 9625、t_hazard_check_standard 3058、t_contractor_unit 67、t_import_log 140），抽样 MD5 一致，测试库残留 0。详见 `RESTORE_DRILL_README.md`（服务器 `/root/dbbackup/` 下）。

**核对点**：MySQL root 是 auth_socket，不能用密码登录；恢复演练用 `sudo -n mysql`。抽样 SQL 不要用 `id` 列排序（`t_user` 无该列），用 `name`。

### 5.4 真正恢复生产（灾难场景，谨慎）

1. 确认目标库名与当前生产不同名，先做一次上述演练。
2. `zcat dump.sql.gz | mysql -h127.0.0.1 -u<user> -p <目标库>`（dump 不含 `USE`/`CREATE DATABASE`，不会切库）。
3. 比对表数与关键表行数，确认无误后再切换应用连接或重命名库。
4. 全程记录时间点；如需时间点恢复，配合 binlog。

---

## 六、定时任务清单

| 任务 | 位置 | 频率 | 观察点 |
|---|---|---|---|
| 基础监控告警 | 服务器 crontab | 每小时第 5 分 | `/root/backend/tools/monitor.log`，异常发钉钉，详见 `docs/MONITORING.md` |
| 每日本地 dump | 服务器 crontab | 03:30 | `/root/dbbackup/daily_cron.log` 有 `DAILY_DUMP_OK` |
| 腾讯云监控 | 服务器 crontab | 每 5 分钟 | 系统自带，勿删 |
| ETF 采集 | 服务器 crontab | 工作日 17:30 | 其他项目，勿删 |
| 周归档 NAS | WorkBuddy automation `7f939bdf` | 周日 02:00 | `backup/last_success.json`、`backup/archive.log` |
| 归档看门人 | WorkBuddy automation `e1043d00` | 每日 09:00 | 漏跑 >7.25 天发钉钉 |
| 作业预约自动入账 | WorkBuddy automation `1381b77c` | 每日 18:00 | `RESULT=OK｜入库N｜跳过M` |

备份 crontab 原始快照：`/root/crontab.before_tnb_backup_20261210_0947`。

---

## 七、常见故障处置

| 现象 | 根因 | 处置 | 核对点 |
|---|---|---|---|
| 页面循环刷新打不开 | 前后端版本号不一致 | 同步两处 `version.js`，重新构建前端 + 重建后端 | `/api/version` 与页面显示版本相同 |
| 日志刷 `/frontend/dist/index.html` ENOENT | 容器缺 `FRONTEND_DIST` 或路径错误 | 重建容器加 `-e FRONTEND_DIST=/app/frontend/dist` | `docker logs --tail=200` 中 ENOENT=0 |
| 本地 curl `/tnb/` 返回 404 | 未带 Host 头，nginx 匹配默认站点 | `curl -sk -H "Host: choiceeffect.store" ...` | 带 Host 后 200 |
| 磁盘水位 >85% | 悬空镜像、日志、/tmp 旧构建产物 | `docker image prune -f`、`journalctl --vacuum-time`、`/tmp` 旧产物清理 | `df -h` 回到 80% 以下 |
| 归档失败且日志含明文密钥 | 脱敏校验脚本异常回显 | 检查 `verify_system_snapshot()` 的 ssh 输出处理，命令末尾加 `true`；scrub 日志 | `grep` 密钥值在 `archive.log` 零命中；已发钉钉需人工删除 |
| `unc file ls` 报 `Access not allowed` | Git Bash 把 `/home/...` 转成 Windows 盘符 | 用 Python `subprocess.run()` 直接调用 `unc.exe` 传参 | 中文路径用 `--format json --output <file>` |
| 恢复演练报 `Access denied for root` | root 走 auth_socket | 用 `sudo -n mysql` 建删库 | 业务账号仅临时授权测试库 |
| 归档 PRECHECK 失败、日志是 `text/html` | 绿联中继节点轮换导致 auth 失效 | `unc.exe doctor --format json` → `unc auth refresh-host` 后重试 | 勿擅自 `auth reset`；仍失败降级本机直达 |
| 作业预约连续多日入库 0 | `--no-upload`/去重状态或中继问题 | 查 `permit_import_state.json`、近 7 天 xlsx sha256 | `RESULT=OK｜入库0｜跳过N` 属幂等正常 |

---

## 八、回滚点

- 容器配置：`/root/tnb-backend-inspect-before-frontenddist.json`
- 备份脚本：`/root/dbbackup/make_backup.sh.before_sys_*`
- crontab：`/root/crontab.before_tnb_backup_20261210_0947`
- 前端 dist：升级前先 `cp -a /root/frontend/dist /root/frontend/dist.bak<日期>`
- Git：每次发布有 tag/提交，回退用 `git revert` 或切到上一个版本提交后重新构建部署

## 九、待裁决项（不属技术故障，需业务方拍板）

- 单机单容器无冗余、内存空闲偏紧：是否扩容或加节点。
- COS 附件实体是否纳入离线备份（当前只备清单）。
- `t_record` 单表约 25 MB 的归档/分区策略：已出策略文档 `docs/ARCHIVAL.md`，当前未达阈值、不执行归档。
- 类比排查 `rowTotal` 口径、培训档案 17 场历史回填。

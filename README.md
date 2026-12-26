# 通南巴项目部 · 承包商安全培训与隐患整改闭环系统

中石化中原油田普光分公司通南巴项目部内部安全管理系统。线上地址：<https://choiceeffect.store/tnb/>

> 本仓库是**源码正源之一**：前端源码（`/frontend/src`）以本仓库为准；后端源码（`/backend/src`）的**运行正源在服务器 `/root/backend/src`**，本仓库为镜像，改动后端须先改服务器再回写本仓库（详见 `docs/DEPLOYMENT.md`）。不要在本仓库之外的临时目录长期维护代码。

## 一、系统能做什么

覆盖九个业务域：隐患整改闭环（上报—派单—整改—复查—关闭）、承包商安全培训与考试、安全活动（周一/周三）、上级检查问题类比排查、视频督查、直接作业预约报备、网格化人员管理、培训档案、对外数据接口（IMA 只读 API）。

设计上把现场口径固化进代码：隐患仅"重大/一般"两级、49 家活跃承包商白名单、四中心站排名、视频督查五角色、补录按提交时点打标。细节见 `docs/system_design.md`。

## 二、技术栈与运行架构

| 层 | 技术 | 部署位置 |
|---|---|---|
| 前端 | Vue 3 + Vite + Pinia + Vue Router + Axios + Dexie + xlsx | 本地 Node 22 构建，产物由 nginx 托管于 `/root/frontend/dist` |
| 后端 | Node 20 + Express 4 + mysql2 + Multer + xlsx + adm-zip + COS SDK + node-cron + PDFKit | Docker 容器 `tnb-backend`，`--network host` |
| 数据库 | MySQL 8.0.45（`log_bin=ON`） | 宿主机原生安装，`127.0.0.1:3306` |
| 反向代理 | Nginx（HTTPS 终止、上传上限 50M） | 宿主机，`/etc/nginx/sites-enabled/violation-learning` |
| 对象存储 | 腾讯云 COS（ap-nanjing） | 公网域名访问，**内网域名不可用** |
| 外部依赖 | DeepSeek（AI 出题/精排）、钉钉机器人（通知） | 通过环境变量注入，见 `.env.example` |

访问路径：`/tnb/` → 前端静态；`/api/` → 反代 `127.0.0.1:3000`；`/health` → 后端健康检查。

## 三、目录说明

```
root/
├── backend/         后端源码（服务器 /root/backend/src 为运行正源）
│   ├── Dockerfile   纯后端镜像；前端由宿主机 dist bind-mount 提供
│   ├── src/         routes / services / constants / server.js
│   └── test/        node:test 测试
├── frontend/        前端源码（本仓库为唯一正源）
│   ├── src/         views / components / api / utils / version.js
│   ├── tests/       Vitest 测试
│   └── vite.config.js   base 在 build 时为 /tnb/
├── docs/            设计文档、部署运维手册（DEPLOYMENT.md）
├── .env.example     环境变量模板（**只有键名与占位符，无真实值**）
├── docker-compose.yml  后端服务的等价编排声明（生产当前用 docker run，见手册）
└── README.md        本文件
```

## 四、先看这几份文档

| 文档 | 用途 |
|---|---|
| `docs/DEPLOYMENT.md` | **部署与运维手册**：环境准备、前端构建、后端镜像重建、版本守卫、备份与恢复、定时任务、常见故障处置、回滚 |
| `docs/TESTING.md` | 测试分层与 CI：统一 `npm test` 门禁、集成层隔离、漂移用例修复记录 |
| `docs/MONITORING.md` | 基础监控告警：磁盘/内存/容器/5xx/备份的阈值、状态机、cron、演练记录 |
| `docs/REFACTOR_P2.md` | P2-1 大文件拆分说明：server.js / hazardLoop.js 瘦身、依赖注入、等价验证与回滚点 |
| `docs/ARCHIVAL.md` | P2-3 数据归档策略：触发阈值、t_record/dingtalk_notify_log 归档 SOP、回滚与验证清单（当前不执行） |
| `docs/COMPLIANCE.md` | 合规升级 Sprint A（国务院令第853号）：裁决口径、新增表/列、合规接口、倒查预警规则、验证与回滚点 |
| `docs/system_design.md` | 隐患导入字段匹配与管理员编辑的增量设计 |
| `docs/system_design_video_import_media.md` | 视频督查导入与多媒体的设计说明 |
| `.env.example` | 需要配置哪些环境变量（复制为 `.env` 后填真实值，**切勿提交 `.env`**） |

## 五、最低限度的操作红线

1. **版本号必须前后端同值同发**：`frontend/src/version.js` 与 `backend/src/version.js` 的 `APP_VERSION` 不一致会导致版本守卫循环刷新，页面打不开。
2. **前端只在本地 Node 22 构建**，禁止在服务器构建；`/root/frontend/dist` 是 bind mount，只能原地替换，不能 `rm -rf` 整个目录后重建。
3. **生产库写操作前先备份**；`.env` 含密钥，任何日志、告警、文档、聊天消息都不得出现明文密钥值。
4. 完整的风险清单与处置步骤见 `docs/DEPLOYMENT.md` 第八章"常见故障处置"。

## 六、版本

当前线上版本：`v2026.12.09.1`（构建日期 2026-12-08）。每次发布只需同时改两处 `APP_VERSION` 与 `BUILD_DATE`，并同步部署前后端。

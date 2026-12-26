# 合规升级 Sprint A（国务院令第853号）

版本：`v2026.12.26.2` ｜ 依据：《生产安全事故隐患排查治理条例》（2026-12-09 公布，**2027-01-01 施行**）
方案全文：`output/通南巴隐患管理系统合规升级方案_20261226.md`

## 1. 已裁决口径（2026-12-26 邓工）

| 决策点 | 裁决 | 落地方式 |
|---|---|---|
| 5+9 严重违章与第38条倒查 | 并列但分两条线不混算 | 第38条只按「重大隐患」计数；5+9 另开 `line_type='SEVERE_59'` 独立线 |
| 内部报告奖励档位 | 重大10 / 一般1 | 仅单条线索奖励登记，**不计入考核记分** |
| 「单次检查≥3项重大」钉钉告警 | 仅记录不告警 | 写 `t_accountability_alert`，不推送钉钉 |
| P2 五维标签 | 初期不强制必填 | 新增标签列一律 nullable，不阻断提交 |
| 记分周期主账 / 考核记分 | **不计分** | 不建 `t_contractor_score` / `t_person_score` 与积分兑现；Sprint C 记分整体取消 |
| Sprint A 启动 | 先启动 | 立即上线最小合规底线 |

## 2. 数据变更（autoMigrate 幂等）

`t_hazard` 新增 22 列（全部 nullable，存量豁免 `dict_version` 为空）：

- 合规过程：`govern_plan_json`、`report_due_at`、`report_done_at`、`report_registry_no`、`report_remark`、`report_registered_by`
- 倒查引擎：`is_major`、`repeat_key`、`repeat_flag`、`inspection_batch_id`
- 五维预留（不强制）：`work_category`、`mgmt_element`、`problem_type`、`violation_level`、`check_source`、`aq_clause`、`severe_clause`、`root_cause_level`、`basis_ref_type`、`basis_ref_id`
- 其他：`dict_version`、`natural_disaster`
- 索引：`idx_repeat_key`、`idx_dict_version`、`idx_inspection_batch`、`idx_report_due`

新建 6 表：`t_inspection_checklist`、`t_monthly_selfcheck`、`t_internal_report_reward`、`t_accountability_alert`、`t_blacklist_proposal`、`t_aq_clause_map`。

## 3. 模块与接口

- 常量：`src/constants/hazardCompliance.js`（`DICT_VERSION='2026.12A'`、奖励档位、五落实字段、预警线）
- 服务：`src/services/complianceService.js`
- 路由：`src/routes/compliance.js`（挂载 `/api/compliance`），另在 `hazardLoop.js` 增加 `PUT /api/hazards/:id/govern-plan`
- 旁路：`POST /api/hazards` 录入后写指纹/批次/重大标记与预警；`PATCH /api/hazards/:id/verify` 通过时校验重大隐患五落实并写入 3 日报告截止
- 定时：`schedulers.js` 每日 08:00 合规扫描（`t_accountability_alert` 仅记录）、每月 1 日 09:00 月度自查提示

| 接口 | 说明 |
|---|---|
| `GET /api/compliance/summary` | 合规台账计数 |
| `GET/POST/PUT /api/compliance/checklist` | 排查清单（条例15条） |
| `GET/POST /api/compliance/selfcheck`、`GET /selfcheck/export` | 月度自查报告（条例19条，CSV 归档≥3年） |
| `GET /api/compliance/major-hazards`、`POST /major-hazards/:id/report` | 重大隐患与3日监管报告（条例17/18条） |
| `PUT /api/hazards/:id/govern-plan` | 重大隐患治理方案五落实 |
| `GET/POST /api/compliance/rewards` | 内部报告奖励台账（条例22条） |
| `GET/POST /api/compliance/alerts`、`PATCH /alerts/:id` | 责任倒查预警台账（条例38条，仅记录不告警） |
| `POST /api/compliance/scan` | 手动触发合规扫描 |

## 4. 预警规则

- `MAJOR_180D_3X`：180 日内同一单元（`contractor_unit_id`）+ 同类重大隐患（`repeat_key`）≥3 次
- `MAJOR_SINGLE_3`：同一 `inspection_batch_id`（检查人+日期+单元，或显式传入）同一单元 ≥3 项重大
- `SEVERE_59_180D_3X`：180 日内同一单元同类 `violation_level=3` 严重违章 ≥3 次（独立线）
- `REPORT_OVERDUE`：重大隐患验收通过后超 3 日未登记监管报告
- `MANUAL`：第38条①②项等无法自动判定的情形由管理员人工登记

## 5. 验证（2026-12-26）

- `npm test`：后端 82 通过，前端 54 通过
- 线上 E2E（20 PASS / 0 FAIL，清理后复核）：版本、summary、清单 CRUD、自查报告+导出、奖励档位（重大=10）、人工预警登记+处理、手动扫描、五落实校验与保存、3 条临时重大隐患触发 `MAJOR_SINGLE_3`、验收通过后 `report_due_at` 写入
- 真实录入验证：20:19–20:58 现场新录入 4 条隐患自动写入 `dict_version=2026.12A`、`is_major=0`、`inspection_batch_id`
- 存量：隐患总数随真实业务增长至 441 条，依据库 6041 条，零丢失

## 6. 回滚点

- 部署前备份：`/root/dbbackup/tnb_20261226_1932.sql.gz`（线上）、`backup/2026-12-26/`（本地+NAS 脱敏副本）
- 代码回滚：`git revert` 提交或恢复 `autoMigrate.js.bak.20261226_sprinta` 等 `.bak.20261226_sprinta` 文件
- 容器回滚：保留上一版镜像 tag 或重新构建原提交；`version.js` 前后端同值同发

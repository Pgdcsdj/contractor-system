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

## 7. Sprint B1：五维字典与 AQ 2085-2025 条款映射（v2026.12.27.2）

### 7.1 口径勘误（重要）

原升级方案与 IMA 建议中「70 条已匹配 AQ2085 反推映射」系口径混淆：

- 「70 条」实为 2026-12-26 录入两份标准时，Excel 248 条与线上依据库**完全一致的去重数**，覆盖 AQ 2085、AQ 3067、GB 45067 等多个标准，**不是 AQ 2085 映射条目数**。
- 线上 `t_violation` 中 `code LIKE 'AQ2085%'` 共 35 条（`AQ2085-001~035`，id 572–606），其中 27 条在 `basis` 列明确标注了 AQ 2085-2025 的 `5.1.x / 5.2.x` 条款号；其余 8 条为海洋石油设施等条款，依据栏未标 5.x 号。
- 真正的 AQ 2085-2025 判定条款为 **5.1.1–5.1.15（15 条）+ 5.2.1–5.2.12（12 条）= 27 条**，与依据库 `basis` 中的条款号完全自洽。

B1 按真实数据落地：**从 `t_violation.basis` 正则反推 45 组 `(basis_ref_id, aq_clause)` 映射，覆盖 27 个条款**，不臆造任何条款号。`ensured_by` 标注「依据库basis反推(2026-12-27，待安全环保室核对)」，人工核对通过后再改核对人。

### 7.2 六类五维字典（`t_hazard_dict`）

字典 `type` 列由 9 值 ENUM 扩容为 15 值；新增 41 条种子数据，`INSERT IGNORE` 幂等、不覆盖人工维护（2026-12-27 晚管理要素与严重性分级已按第 9 章裁决替换）：

| type | 中文 Tab | 条目数 | 编码口径 | 对应字段 |
|---|---|---|---|---|
| `work_category` | 作业类别 | 11 | `WC01`–`WC10`、`WC99` | `t_hazard.work_category` |
| `mgmt_element` | 管理要素 | 18（裁决后） | 普光 HSE 体系二级编号 `2.2`–`4.21` + `99` | `t_hazard.mgmt_element` |
| `problem_type` | 问题类型 | 3 | `1`物 / `2`人 / `3`管理 | `t_hazard.problem_type` |
| `violation_level` | 严重性分级 | 4 | `0`不适用 / `1`一般 / `2`严重 / `3`重大·禁令（裁决后） | `t_hazard.violation_level` |
| `check_source` | 检查来源 | 8 | `1`–`8`（项目部日常/专项/视频/分公司通报/油田及以上/集团或政府/类比/随手拍） | `t_hazard.check_source` |
| `responsible_role` | 责任角色 | 5 | `violator`/`guardian`/`leader`/`grid_member`/`grid_leader` | `t_hazard_person.role_type` |

- 遵循裁决「P2 五维标签初期不强制必填」：全部字段仍 nullable，不阻断录入，仅作推荐与预标注。
- 责任角色编码与 `services/hazardPersonService.js` 的 `ROLE_TYPES` 严格对齐，不改视频督查解析枚举。
- 前端「隐患模块设置」页新增 6 个 Tab；后端 `hazardDict.js` 错误信息改为动态拼 `VALID_TYPES`，避免新增字典类型后提示滞后。

### 7.3 映射表填充策略

`t_aq_clause_map` 仅在**空表时**反推填充一次，之后由人工核对维护，重启动不会自动覆盖或补回人工删除的映射。唯一键 `(basis_ref_id, aq_clause)`，`level` 统一置「重大隐患」（AQ 2085 为重大事故隐患判定准则）。

### 7.4 验证与回滚

- 验证：`GET /api/hazard-dict?type=<六类之一>` 均有数据；`t_aq_clause_map` 45 行 / 27 个 distinct `aq_clause`；前端设置页 11 个 Tab 均可加载；版本 `/api/version` 前后端同值 `2026.12.27.2`。
- 回滚：`t_hazard_dict.type` ENUM 扩容只增不减，向下兼容；如需回退字典数据，按 type 删除 B1 种子行即可；映射表清空后重启会按 basis 重新反推。

## 8. Sprint B2：依据库 500 条试点预标注与人工审核队列（v2026.12.27.3）

### 8.1 试点集合（恰好 500 条，规则可复现）

1. 核心 418 条：新入库 207 条（`ZY-%`/`ZGSH-%`/`TL-%`）+ 重大判定类与条例义务/5+9 共 211 条（AQ 2085 35、AQ 3067 53、中国石化指南 9、重大火灾隐患判定 65、条例义务 23、保命条款 16、安全生产禁令 10）。
2. 高风险补足 82 条：在剩余条目中按 `deduct_level` 属于高风险集合（严重违章/重大隐患判定/否决项/从严问责/扣50分/扣150分等）按 `id ASC` 取足 500。

### 8.2 字段硬隔离（AI 不可直接定级）

`t_violation` 幂等新增 11 列，全部 nullable，不影响既有导入导出：

| 组 | 列 | 说明 |
|---|---|---|
| AI 建议 | `ai_work_category`、`ai_mgmt_element`、`ai_violation_level` | 仅由 AI 写入，值必须在 B1 字典范围内 |
| 人工正式 | `work_category`、`mgmt_element`、`violation_level` | **只能由审核接口写入**，SQL 层与 AI 列分离 |
| 审核留痕 | `label_status`、`label_source`、`label_batch`、`label_reviewed_by`、`label_reviewed_at` | `unlabeled/pending/approved/corrected/rejected`，批次 `B2-PILOT-500` |

### 8.3 审核与扩量门槛

- 审核决定：`approved` 原样采纳 AI 建议（计入准确率分子）；`corrected` 人工改值（计入分母，不算准确）；`rejected` 驳回并清空正式列。
- 抽样准确率 = `逐条采纳 / (逐条采纳 + 逐条纠正)`；**逐条审核 ≥100 且准确率 ≥95%** 才允许扩量到剩余 5541 条。
- **防刷口径（v2026.12.27.4）**：`label_review_mode` 区分 `single`（逐条审核）与 `batch`（批量采纳本页）；批量采纳只写正式列、不计入准确率分子/分母，避免「一键采纳 5 页」把抽样准确率虚做成 100%。页面实时显示门槛与批量采纳计数，`GET /api/labeling/export` 导出含审核方式的留痕 CSV。
- 接口（`/api/labeling`，管理员鉴权，已在 `ADMIN_API_PREFIXES` 登记）：`GET /stats`、`/queue`、`/options`、`/export`，`POST /run-pilot`、`/review/:id`、`/review-batch`。
- 前端：`StandardBasisLibraryPage.vue` 工具栏加「预标注审核」入口，弹窗含统计卡、扩量门槛、筛选、采纳/纠正/驳回、批量采纳、导出；3 秒轮询后台进度，避免网关超时。

### 8.4 AI 口径修正记录（重要）

首轮预标注把 265/500 条标成 `violation_level=3`，包含 AQ 2085 重大隐患判定与选址距离技术标准——把「5+9 严重违章」与「第38条重大隐患倒查」两条独立线混算，违背已裁决口径。收紧 Prompt 后重跑（500 条全成功、0 失败）：

- `violation_level=3` 由 265 降至 **26**，`0` 由 151 升至 **462**（仅明确命中 5 禁令/9 保命条款原文才给 3）
- `ai_mgmt_element='其他'` 仍有 234 条（47%），属管理要素粒度偏粗，**必须人工审核纠正**，不可直接扩量

### 8.5 验证与回滚

- 线上 E2E：17 PASS / 0 FAIL（试点集合 500、AI 500/500 成功、队列、采纳/纠正/驳回/批量采纳正式列写入与硬隔离、准确率与门槛计算、CSV 导出、既有依据库接口回归、E2E 审核痕迹精确清理）
- 回滚：只重置 `label_batch='B2-PILOT-500'` 的 11 列，不影响依据库原 8 列；`POST /run-pilot` 幂等，仅处理 `label_status='unlabeled'` 的试点条目。

## 9. 抽审后口径裁决与体系对齐（v2026.12.27.5，2026-12-27 邓工拍板）

### 9.1 手标结果（100 条分层抽审清单，已标 58 条）

- 采纳 23 / 纠正 32 / 驳回 3，逐条原样采纳率 **41.8%**，远低于 95% 扩量门槛。
- 「正确作业类别」「正确管理要素」两列全空，表明问题在分类体系本身而非逐条改值；35 条手填值集中在「正确等级」。

### 9.2 标准现行性与适用性核验

| 标准/体系 | 核验结论 | 用途 |
|---|---|---|
| GB/T 13861-2022《生产过程危险和有害因素分类与代码》 | 现行（2022-10-01 实施，代替已废止的 GB/T 13861-2009） | 对应「问题类型」维度（1物/2人/3管理），**不作管理要素** |
| GB/T 6441-1986《企业职工伤亡事故分类》 | **已废止（2026-07-01）**，由强制性国标 **GB 6441-2025《生产安全事故分类与编码》**全部代替 | 事故致害类型分类，非隐患管理要素 |
| 《普光分公司HSE管理体系手册（2024版）》 | 现行有效，6 个一级要素、41 个二级要素，上级督查清单与体系审核均按「要素」统计 | **管理要素唯一对标依据** |

### 9.3 两项裁决

1. **管理要素改用普光 HSE 体系要素对齐版**：17 个二级要素（`2.2 安全风险评估与控制`、`2.4 隐患排查治理`、`3.2 能力、意识和培训`、`4.2 生产运行管理`、`4.4 井控管理`、`4.5 设备设施管理`、`4.6 泄漏管理`、`4.7 危险化学品（重大危险源）管理`、`4.9 承包商管理`、`4.10 施工作业管理`、`4.11 检维修管理`、`4.15 环境保护管理`、`4.16 现场标准化管理`、`4.17 变更管理`、`4.18 应急管理`、`4.19 消防管理`、`4.21 三基管理`）+ `99 其他`，编码直接用体系编号；`t_hazard_dict` 经 `dict_mgmt_hse_v1` 配置键一次性切换，之后仍幂等。
2. **`violation_level` 统一严重性分级**：`0 不适用 / 1 一般 / 2 严重 / 3 重大·禁令`（重大事故隐患判定条款与 5+9 禁令/保命条款均归 3）。Sprint A 的 `SEVERE_59_180D_3X` 独立预警线仍以 `severe_clause IS NOT NULL` 为判据，**不因等级语义扩展而混算两条线**。

### 9.4 落地与回滚

- 同步更新 `hazardCompliance.js`、`hazardStates.js`、`autoMigrate.js`、`labelingService.js`（Prompt 与候选集）、`routes/labeling.js`、前端审核队列文案；重置 `B2-PILOT-500` 后按新口径重跑 500 条，原手标文件保留不覆盖，另出 v2 抽审清单。
- 回滚：删除 `t_system_config` 键 `dict_mgmt_hse_v1` 并恢复对应字典种子；`t_violation` 的 11 列与 AI 建议可整体重置重跑。


# 数据归档策略（P2-3）

> 制定日期：2026-12-11 ｜ 对应评估报告 P2 第 3 项「制定数据归档策略：对 `t_record`、`dingtalk_notify_log` 做按年归档或冷热分离」
> 定位：**策略文档，不立即执行归档**。当前磁盘与数据量均未达触发阈值，实际归档收益极小且 `t_record` 归档有业务风险。本文档规定「何时触发、怎么归档、怎么回滚、怎么验证」，待阈值达到时按 SOP 执行。

## 一、当前现状（2026-12-11 实测）

| 项 | 实测值 | 说明 |
|---|---|---|
| 宿主磁盘 | 50G，已用 35G，**剩 13G（73%）** | 已从报告时 91% 降至 73% |
| 全库体积 | **568 MB** | 远未到需要归档的量级 |
| `t_record` | **25.44 MB / 859 行** | 全部为 2026 年（7–12 月），系统 2026-07 上线，**无往年数据可归** |
| `t_record.answers` | 合计 16.35 MB（均 19.5KB / 最大 128KB） | 体积主要来自 JSON 答题明细 |
| `dingtalk_notify_log` | **1.64 MB / 1202 行**（2026-07~10） | 纯审计表，**只写不读**，无任何业务查询点 |
| 备份现状 | 每日全量 dump（留 7 天）+ 每周日绿联云归档 | 已覆盖两表，数据可恢复 |

`t_record` 逐月体量（answers 字节）：2026-07 0.09M、08 0.47M、09 0.72M、**10 月 11.61M（605 条高峰）**、11 月 3.43M、12 月 0.02M。单月峰值集中在有集中考试/培训的月份。

## 二、为什么不现在归档

1. **无跨年数据**：`t_record` 最早 2026-07-25，按年归档要等 2027 年才有第一个可归档年度。
2. **收益极小**：两张表合计不到 27 MB，磁盘还剩 13G，归档不改变运行状况。
3. **`t_record` 归档风险高**：看板统计、培训档案、成绩导出、答题明细 PDF 全查此表，且**没有统一时间分层**（多按 `user_id`/`material_id` 查）。挪走历史记录会断掉累计统计与培训档案合规链（一期一档/一人一档要求历史可追溯）。
4. **备份已兜底**：每日全量 dump + 每周冷备，数据安全性不依赖归档。

## 三、触发阈值（满足任一才启动归档评估）

| 触发条件 | 阈值 | 检查方式 |
|---|---|---|
| 单表体积 | `t_record` 或 `dingtalk_notify_log` > **100 MB** | `information_schema.TABLES` 的 `DATA_LENGTH+INDEX_LENGTH` |
| 跨年数据 | 主库存在 ≥ 2 个自然年的 `t_record` | `SELECT YEAR(submitted_at), COUNT(*) FROM t_record GROUP BY YEAR` |
| 磁盘水位 | 宿主 `/` 使用率 > **85%** | `df -h /`（现有磁盘告警已在 85% 触发钉钉） |
| 查询性能 | 成绩/档案类查询 P95 明显劣化且确认与表体积相关 | 慢查询日志 + `EXPLAIN` |

未达阈值：**不归档**。达到阈值：按第四节 SOP 执行，并先经业务方拍板范围。

## 四、归档 SOP（达到阈值时执行）

### 4.1 `dingtalk_notify_log`（低风险，可优先）

纯审计表、只写不读，归档不影响任何业务查询。

```sql
-- 1) 备份（归档前必做，见 DEPLOYMENT.md 备份章节）
-- mysqldump --single-transaction --quick ... > /root/dbbackup/tnb_before_archive_<日期>.sql.gz

-- 2) 建归档表（结构一致）
CREATE TABLE IF NOT EXISTS dingtalk_notify_log_archive LIKE dingtalk_notify_log;

-- 3) 迁移指定年份之前的数据（示例：2026 年之前，实际按阈值年份调整）
INSERT INTO dingtalk_notify_log_archive
  SELECT * FROM dingtalk_notify_log WHERE created_at < '2027-01-01';

-- 4) 核对迁移行数
SELECT COUNT(*) FROM dingtalk_notify_log_archive WHERE created_at < '2027-01-01';

-- 5) 确认无误后再从主表删除（分批，避免长事务）
DELETE FROM dingtalk_notify_log WHERE created_at < '2027-01-01' LIMIT 1000; -- 循环至 0 行
```

### 4.2 `t_record`（高风险，需业务方确认后执行）

**不删数据、做冷热分离**，保证历史仍可查、统计口径不变。

```sql
-- 1) 建归档表（结构一致，保留全部字段含 answers/essay_graded）
CREATE TABLE IF NOT EXISTS t_record_archive LIKE t_record;

-- 2) 仅迁移「有明确归档年份且不影响合规追溯」的记录。
--    ⚠ 培训档案要求历史可追溯，建议只归档「已作废试卷 / 非 exam 模式」的历史记录，
--      或经业务方确认后按年归档；exam 记录默认保留在主表。
INSERT INTO t_record_archive
  SELECT * FROM t_record
  WHERE mode <> 'exam' AND submitted_at < '2027-01-01';

-- 3) 核对行数与 answers 总字节
SELECT COUNT(*), SUM(LENGTH(answers)) FROM t_record_archive;

-- 4) 业务代码改造（必须在删除主表数据前完成并部署验证）：
--    a. 所有统计/导出/档案查询改为 UNION ALL 主表+归档表，或建视图 v_record 统一查询入口；
--    b. 逐文件核对：routes/record.js、services/recordService.js、
--       services/trainingArchiveService.js、services/exportRecordDetailPdf.js、
--       routes/quiz.js、services/backupService.js；
--    c. 与 P1 测试门禁（npm test）回归，确认统计数字与归档前一致。

-- 5) 仅在 a~c 全部通过、且业务方确认后，才分批删除主表已迁移记录。
```

**硬性红线**：未完成查询入口改造与回归验证前，**禁止**从主表删除任何 `t_record` 行。培训档案（一期一档/一人一档）的历史记录必须保持可查，否则触碰《生产经营单位安全培训规定》合规要求。

## 五、回滚

- 归档前全量 dump 是回滚依据：`/root/dbbackup/tnb_before_archive_<日期>.sql.gz`。
- 回滚 = 从 dump 导入归档表数据回主表（`INSERT INTO ... SELECT` 或整库恢复到测试库核对后回灌）。
- 归档表本身**只增不删**，作为冷存长期保留，不做物理删除。

## 六、验证清单（每次归档后）

- [ ] 归档前行数与归档后「主表+归档表」行数一致。
- [ ] `answers` 总字节数守恒。
- [ ] `npm test` 全绿（尤其成绩、培训档案、导出相关用例）。
- [ ] 线上抽查：成绩看板、培训档案年度学时、答题明细 PDF 与归档前一致。
- [ ] 每日 dump 与每周绿联云归档仍正常（`DAILY_DUMP_OK`）。
- [ ] 磁盘水位下降符合预期。

## 七、当前执行结论

**本次（2026-12-11）不执行任何归档**：未达触发阈值，风险收益不划算。已建立监控（磁盘 85% 钉钉告警）、每日全量备份、每周冷备三道防线。待阈值触发时按本 SOP 评估执行。

# 通南巴承包商系统 · 测试分层与 CI 说明

> 更新：2026-12-10（漂移专项修复后回并）｜ 对应 P1 第 2 项「统一测试入口并接入 CI」
> 目标：把分散的测试收敛成一个 `npm test` 入口，让本轮多次出现的回归类缺陷（导入列错位、答案标记错误等）能被自动拦截；同时诚实标注尚不能进门禁的测试，避免 CI 长期红灯而失去价值。

## 一、为什么要分层

盘点发现测试文件分三类，不能一刀切塞进 CI：

| 类别 | 代表 | 现状 | 处理 |
|---|---|---|---|
| 纯离线单元测试 | AI 出题请求体、图片题、图片提取、答案三态、进度存储、组件交互 | 稳定全过 | **进 CI 门禁** |
| 需真实 MySQL 的集成测试 | `p0_unit_name_sync`、`hazard_person` 的业务断言 | 本地无 DB 必失败 | 隔离到 `test:integration` |
| ~~测试与源码漂移~~ | ~~`QuizPage`、`ResultPage`、`QuizPage.multi`~~ | **已于 12-10 专项修复并回并门禁** | 见第四节 |

结论：**门禁放全部离线测试**（当前 136 用例全绿：后端 82 + 前端 54）；只有需 DB 的集成测试隔离到 `test:integration`。原先隔离的 10 个漂移用例已修复回并，不再有 known-failing 层。

## 二、统一入口（在仓库根目录 `root/` 执行）

| 命令 | 跑什么 | 用途 |
|---|---|---|
| `npm test` | 后端 `test:unit` + 前端 `test:unit`（全部离线测试） | **CI 门禁 / 提交前检查**，应全绿 |
| `npm run test:integration` | 后端需 DB 测试 | 在有 MySQL 的环境手动跑 |
| `npm run test:all` | 门禁层 + 集成层 | 本地全面体检，集成层需 DB 环境 |

子目录等价命令：后端 `npm --prefix backend run test:unit`，前端 `npm --prefix frontend run test:unit`。`npm test` 在两端均保留为 `test:unit` 的别名，兼容旧习惯。

## 三、门禁层清单（npm test）

**后端（82 用例，`node --test`，零外部服务）**

| 文件 | 覆盖点 |
|---|---|
| `test/aiQuestion.callAIVision.test.js` | `response_format: json_object` 修复（图片题返回散文缺陷） |
| `test/qa.qualityService.test.js` | 出题质量评分与一致性校验 |
| `tests/qa.imageQuestion.test.js` | 图片出题改造（63 用例） |
| `src/services/__tests__/memosBridge.test.js` | Memos 桥接缺配置时优雅降级 |
| `src/services/__tests__/xlsxImageExtractor.test.js` | xlsx 内嵌图片解析（路径 A/B） |

**前端（54 用例，8 文件，Vitest）**

| 文件 | 覆盖点 |
|---|---|
| `tests/unit/*`（3 文件） | 答题模式规整、进度存储、quiz store |
| `tests/components/AIPreviewModal.test.js` | AI 预览弹窗 |
| `tests/components/QuizListPage.test.js` | 三态入口与跳转 |
| `tests/components/QuizPage.test.js` | 运行模式来自 query、trainingId 来源、fetchQuiz 参数 |
| `tests/components/QuizPage.multi.test.js` | 多选题交互（选中/取消/切换、计数、store 写入） |
| `tests/components/ResultPage.test.js` | 结果模式取自 result.mode、重考跳转、缺失回退 exam |

## 四、隔离层与已修复债务

### 4.1 需 DB 的集成测试（仍隔离）

- `test/p0_unit_name_sync.test.js`：验证活动模块单位名以网格主表为准，需真实 MySQL。
- `test/hazard_person.test.js` 中的业务断言（如视频督查三类人员 pending），需真实库。
- 运行前提：服务器环境或本地有 `tnb_training` 库且 `.env` 就位；测试全程单事务、结束 rollback，不留数据。
- 本地无 DB 时报 `Access denied for user 'root'@'localhost'` 属环境缺失，不是功能失败。

### 4.2 前端漂移用例：已修复并回并门禁（2026-12-10 专项）

原 10 个失败用例**只改测试、未改产品源码**，逐一修复后回并 `npm test`：

| 文件 | 原失败原因 | 修复方式 |
|---|---|---|
| `ResultPage.test.js`（3 用例） | 源码新增 `useQuizStore()` 与进度清理，测试未 mock，报 `no active Pinia`；跳转断言漏 `&restart=1` | 补 `vi.mock('@/stores/quiz')` 与 `vi.mock('@/utils/progressStorage')`；断言改为 `/quiz/5?mode=practice&restart=1` |
| `QuizPage.test.js`（2 用例） | 断言 `trainingId` 为 number，源码取 `route.params.id` 是 string；`fetchQuiz` 期望两参 | 按源码校正：`trainingId='123'`、`fetchQuiz('123','study',{})`；无 mode 时源码传 `undefined` 交由素材默认解析 |
| `QuizPage.multi.test.js`（5 用例） | 未 mock `progressStorage`，真实 `fetchServerProgress` 发网络请求干扰加载，`currentQuestion` 为空、`isMultiple=false` | 补 `@/utils/progressStorage` 全套 mock，探针确认加载后 `isMultiple=true`、4 个选项正常渲染 |

修复后三文件 10/10 通过，已回并 `test:unit`，`test:known-failing` 入口移除。前端门禁用例由 44 增至 54，完整门禁 136 用例全绿。

## 五、CI 与提交前钩子

**GitHub Actions**（`.github/workflows/test.yml`）：push / PR 到 `main`、`feat/**` 时跑 `npm test`。用 Node 22，依赖走 `package-lock.json` 缓存。不连 DB、不发外部请求。

**本地 pre-commit**（`.githooks/pre-commit`）：默认**不启用**，按需开启：
```bash
cd <仓库根目录 root>
git config core.hooksPath .githooks      # 启用
git config --unset core.hooksPath        # 关闭
```
启用后每次提交前跑 `npm test`（约 10 秒），失败即拒绝提交。

## 六、依赖说明

- 后端测试依赖 `package.json` 全部依赖（曾缺 `mysql2`/`dotenv` 导致误判为测试失败），新环境先 `npm --prefix backend ci`。
- 前端测试依赖 `vitest`/`@vue/test-utils`/`jsdom`/`pinia`，先 `npm --prefix frontend ci`。
- `pdfkit` 固定 `0.15.2` 勿升级（新版 ESM fontkit 在 Node 18 CJS require 失败）。
- Windows 下 vitest 多 worker 并发写临时目录会偶发 `EPERM`，导致用例全过但退出码非零（CI 门禁会误判失败）。前端 `test:unit` 已固化 `--minWorkers=1 --maxWorkers=1`（两者必须同时设，只设 max 会报 `minThreads and maxThreads must not conflict`），连跑 3 次 EXIT=0、零异常。门禁层仅 44 用例，单 worker 约 5 秒，可接受。

/**
 * Sprint B2：安全检查依据库 500 条试点预标注 + 人工审核队列
 *
 * 口径（2026-12-26 升级方案裁决）：
 *  - 放弃一次性 AI 全量预标注 6041 条；改为「新入库 207 条 + 重大判定/条例义务/5+9 相关约 500 条」试点
 *  - AI 预标注只作建议值（ai_* 列），定级权归甲方管理员：正式列（work_category/mgmt_element/
 *    violation_level）只能由人工审核写入，技术层面硬隔离
 *  - 抽样准确率 = approved / (approved + corrected)，已审核 ≥100 且准确率 ≥95% 才允许扩量
 *  - 全部字段 nullable / 不强制必填，不阻断既有依据库导入导出
 */

const PILOT_BATCH = 'B2-PILOT-500'
const PILOT_SIZE = 500
const BATCH_API_SIZE = 10
const MIN_REVIEW_SAMPLE = 100
const MIN_ACCURACY = 95

// 与 B1 字典种子严格一致
const WORK_CATEGORIES = [
  '临时用电', '动火作业', '高处作业', '吊装作业', '受限空间',
  '监护与许可', '承包商资质', '制度与应急', '井控与钻修井', '生产运行与设备设施', '其他',
]
// 2026-12-27 邓工裁决：管理要素对齐《普光分公司HSE管理体系手册（2024版）》17 个二级要素 + 其他
const MGMT_ELEMENTS = [
  '安全风险评估与控制', '隐患排查治理', '能力、意识和培训', '生产运行管理',
  '井控管理', '设备设施管理', '泄漏管理', '危险化学品（重大危险源）管理',
  '承包商管理', '施工作业管理', '检维修管理', '环境保护管理',
  '现场标准化管理', '变更管理', '应急管理', '消防管理', '三基管理', '其他',
]
const VIOLATION_LEVELS = [0, 1, 2, 3]

const HIGH_RISK_DEDUCT = [
  '严重违章', '重大隐患判定', '重大事故隐患（否决项）', '重大火灾隐患（判定要素）',
  '否决项', '从严问责', '扣50分', '扣150分', '扣20分', '扣 20 分', '法规义务·2027-01-01施行',
]

const AI_PROVIDERS = {
  deepseek: { url: 'https://api.deepseek.com/chat/completions', model: 'deepseek-chat' },
  moonshot: { url: 'https://api.moonshot.cn/v1/chat/completions', model: 'moonshot-v1-32k' },
}

let runState = { running: false, total: 0, done: 0, ok: 0, failed: 0, startedAt: null, finishedAt: null, error: '' }

function getRunState() {
  return { ...runState }
}

function httpPostJson(url, headers, body, timeoutMs) {
  return new Promise((resolve) => {
    try {
      const https = require('https')
      const u = new URL(url)
      const data = JSON.stringify(body)
      const req = https.request(
        {
          host: u.host,
          path: u.pathname + (u.search || ''),
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data), ...headers },
          timeout: timeoutMs,
        },
        (res) => {
          let s = ''
          res.on('data', (c) => (s += c))
          res.on('end', () => { try { resolve({ status: res.statusCode, json: JSON.parse(s) }) } catch (e) { resolve({ status: res.statusCode, json: null }) } })
        }
      )
      req.on('error', () => resolve({ status: 0, json: null }))
      req.on('timeout', () => { req.destroy(); resolve({ status: 0, json: null }) })
      req.write(data)
      req.end()
    } catch (e) {
      resolve({ status: 0, json: null })
    }
  })
}

async function loadAiConfig(p) {
  const [rows] = await p.execute("SELECT config_value FROM t_system_config WHERE config_key = 'ai_config' LIMIT 1")
  if (!rows || !rows.length) return null
  try { return JSON.parse(rows[0].config_value) } catch (e) { return null }
}

/** 选出恰好 500 条试点条目：核心 418 + 高风险补足 82（规则确定，可复现） */
async function loadPilotIds(p) {
  const [core] = await p.query(`
    SELECT id FROM t_violation
     WHERE code LIKE 'ZY-%' OR code LIKE 'ZGSH-%' OR code LIKE 'TL-%'
        OR category IN (
          '重大事故隐患判定(AQ 2085)','化工危化品重大隐患判定(AQ 3067)',
          '中国石化重大隐患判定指南','重大火灾隐患判定','隐患排查治理条例义务',
          '保命条款','安全生产禁令'
        )
     ORDER BY id ASC
  `)
  const ids = core.map((r) => r.id)
  const inClause = ids.length ? `AND id NOT IN (${ids.map(() => '?').join(',')})` : ''
  if (ids.length < PILOT_SIZE) {
    const ph = HIGH_RISK_DEDUCT.map(() => '?').join(',')
    const [extra] = await p.query(
      `SELECT id FROM t_violation WHERE enabled = 1 ${inClause} AND deduct_level IN (${ph}) ORDER BY id ASC LIMIT ?`,
      [...ids, ...HIGH_RISK_DEDUCT, PILOT_SIZE - ids.length]
    )
    for (const r of extra) if (!ids.includes(r.id)) ids.push(r.id)
  }
  if (ids.length < PILOT_SIZE) {
    const [rest] = await p.query(
      `SELECT id FROM t_violation WHERE enabled = 1 ${inClause} ORDER BY id ASC LIMIT ?`,
      [...ids, PILOT_SIZE - ids.length]
    )
    for (const r of rest) if (!ids.includes(r.id)) ids.push(r.id)
  }
  return ids.slice(0, PILOT_SIZE)
}

function buildPrompt(items) {
  const list = items.map((r, i) => {
    const text = [r.category, r.sub_segment, r.inspect_object, r.content, r.basis]
      .filter(Boolean).join('｜').replace(/\s+/g, ' ').slice(0, 320)
    return `${i + 1}. [${r.code}] ${text}`
  }).join('\n')
  return `你是石油天然气现场 HSE 分类专家。请为下列问题依据条目打三个分类标签，只输出 JSON 数组，不要解释。

【作业类别 work_category（只能从以下 11 个中文值中选一个）】
${WORK_CATEGORIES.join(' / ')}
判定提示：涉及临电/配电箱/接地→临时用电；动火/焊接/切割→动火作业；脚手架/安全带/临边→高处作业；起重/吊具/吊装→吊装作业；受限空间/气体检测/通风→受限空间；监护缺失/作业许可→监护与许可；资质/入场审查/分包→承包商资质；制度/培训/预案/记录→制度与应急；井控/防喷/钻井液/井架→井控与钻修井；储罐/管道/压缩机/报警系统/防火堤→生产运行与设备设施；确实不属上述→其他。

【管理要素 mgmt_element（对应《普光分公司HSE管理体系手册（2024版）》二级要素，只能从以下 18 个中文值中选一个）】
${MGMT_ELEMENTS.join(' / ')}
判定提示（回答「哪个体系要素失效」，与作业类别区分开）：
2.2 风险辨识/JSA/分级管控→安全风险评估与控制；2.4 隐患排查/台账/整改验收→隐患排查治理；
3.2 培训/取证/考核/意识→能力、意识和培训；4.2 生产运行/工艺/报警联锁/供用电→生产运行管理；
4.4 井控装置/防喷/钻井液→井控管理；4.5 设备/管道/储罐/压缩机本体→设备设施管理；
4.6 泄漏检测/密封→泄漏管理；4.7 危化品储运/重大危险源→危险化学品（重大危险源）管理；
4.9 承包商资质/入场审查/协议/交底/考核→承包商管理；
4.10 作业票证/许可/监护/能量隔离/动火高处吊装受限空间临电作业管控→施工作业管理；
4.11 检维修/停复工/装置维修→检维修管理；4.15 环保/危废/排污/防污染→环境保护管理；
4.16 现场标识/标准化/视频监控→现场标准化管理；4.17 变更审批/变更程序→变更管理；
4.18 应急预案/演练/施救/应急设施→应急管理；4.19 消防/防火/灭火设施→消防管理；
4.21 基层基础基本功/班组管理→三基管理；确实不属上述→其他。

【严重性分级 violation_level（只能输出数字 0/1/2/3，按项目部统一严重性口径）】
0=不适用（纯技术标准参数、无明确违章或重大情形）
1=一般（常见轻微现场不规范、一般低老坏）
2=严重（明显违章、管理缺位、工程建设/直接作业类严重情形、典型低老坏）
3=重大/禁令（AQ 2085 / AQ 3067 / 重大火灾隐患等重大事故隐患判定条款，或明确命中5条安全生产禁令、9条保命条款）
注意：AI 仅为建议值，最终定级由甲方管理员审核决定。

【待标注条目】
${list}

输出格式：[{"i":1,"work_category":"...","mgmt_element":"...","violation_level":0}, ...]，i 必须与上面序号一一对应。`
}

function normalizeSuggestion(raw) {
  const wc = String(raw.work_category || '').trim()
  const me = String(raw.mgmt_element || '').trim()
  const vl = Number(raw.violation_level)
  if (!WORK_CATEGORIES.includes(wc) || !MGMT_ELEMENTS.includes(me) || !VIOLATION_LEVELS.includes(vl)) return null
  return { work_category: wc, mgmt_element: me, violation_level: vl }
}

async function callAiBatch(p, items) {
  const cfg = await loadAiConfig(p)
  if (!cfg) return { error: '未配置 ai_config' }
  const order = [cfg.provider, 'deepseek', 'moonshot'].filter(Boolean)
  for (const name of order) {
    const prov = AI_PROVIDERS[name]
    const key = cfg.apiKeys && cfg.apiKeys[name]
    if (!prov || !key) continue
    const resp = await httpPostJson(
      prov.url,
      { Authorization: `Bearer ${key}` },
      {
        model: prov.model,
        temperature: 0,
        response_format: { type: 'json_object' },
        messages: [{ role: 'user', content: buildPrompt(items) }],
      },
      30000
    )
    if (resp.status !== 200 || !resp.json || !resp.json.choices || !resp.json.choices.length) continue
    let parsed = null
    try { parsed = JSON.parse(resp.json.choices[0].message.content) } catch (e) { parsed = null }
    const arr = Array.isArray(parsed) ? parsed : (parsed && Array.isArray(parsed.items) ? parsed.items : null)
    if (!arr) continue
    const byIndex = new Map()
    for (const one of arr) {
      const i = Number(one && one.i)
      if (!Number.isInteger(i) || i < 1 || i > items.length) continue
      const norm = normalizeSuggestion(one)
      if (norm) byIndex.set(i, norm)
    }
    if (byIndex.size) return { byIndex, provider: name }
  }
  return { error: 'AI 无有效返回' }
}

/** 启动后台 500 条试点预标注（立即返回进度，避免网关超时） */
async function startPilotLabeling(p) {
  if (runState.running) return { started: false, alreadyRunning: true, ...getRunState() }
  const ids = await loadPilotIds(p)
  runState = { running: true, total: ids.length, done: 0, ok: 0, failed: 0, startedAt: new Date().toISOString(), finishedAt: null, error: '' }

  // 后台串行执行；失败不阻断后续批次，只累计 failed
  ;(async () => {
    try {
      for (let offset = 0; offset < ids.length; offset += BATCH_API_SIZE) {
        const batchIds = ids.slice(offset, offset + BATCH_API_SIZE)
        const ph = batchIds.map(() => '?').join(',')
        const [rows] = await p.query(
          `SELECT id, code, category, sub_segment, inspect_object, content, basis
             FROM t_violation WHERE id IN (${ph}) AND label_status = 'unlabeled' ORDER BY id ASC`,
          batchIds
        )
        if (rows.length) {
          const res = await callAiBatch(p, rows)
          if (res.byIndex) {
            for (let i = 0; i < rows.length; i++) {
              const sug = res.byIndex.get(i + 1)
              if (!sug) { runState.failed++; continue }
              await p.execute(
                `UPDATE t_violation
                    SET ai_work_category = ?, ai_mgmt_element = ?, ai_violation_level = ?,
                        label_status = 'pending', label_source = 'ai', label_batch = ?
                  WHERE id = ? AND label_status = 'unlabeled'`,
                [sug.work_category, sug.mgmt_element, sug.violation_level, PILOT_BATCH, rows[i].id]
              )
              runState.ok++
            }
          } else {
            runState.failed += rows.length
          }
        }
        runState.done += batchIds.length
      }
    } catch (e) {
      runState.error = e && e.message ? e.message : String(e)
    } finally {
      runState.running = false
      runState.finishedAt = new Date().toISOString()
    }
  })()

  return { started: true, ...getRunState() }
}

/** 审核队列（默认 pending） */
async function listReviewQueue(p, query = {}) {
  const status = String(query.status || 'pending')
  const key = String(query.keyword || '').trim()
  const page = Math.max(1, Number(query.page) || 1)
  const pageSize = Math.min(100, Math.max(1, Number(query.pageSize) || 20))
  const where = ['label_batch = ?']
  const args = [PILOT_BATCH]
  if (status !== 'all') { where.push('label_status = ?'); args.push(status) }
  if (key) {
    where.push('(code LIKE ? OR category LIKE ? OR content LIKE ? OR basis LIKE ?)')
    const kw = `%${key}%`
    args.push(kw, kw, kw, kw)
  }
  const w = where.join(' AND ')
  const [[cnt]] = await p.query(`SELECT COUNT(*) n FROM t_violation WHERE ${w}`, args)
  const [rows] = await p.query(
    `SELECT id, code, place, category, sub_segment, inspect_object, content, basis, deduct_level,
            ai_work_category, ai_mgmt_element, ai_violation_level,
            work_category, mgmt_element, violation_level,
            label_status, label_source, label_batch, label_reviewed_by, label_reviewed_at, label_review_mode
       FROM t_violation WHERE ${w} ORDER BY id ASC LIMIT ? OFFSET ?`,
    [...args, pageSize, (page - 1) * pageSize]
  )
  return { total: cnt.n, page, pageSize, rows }
}

/** 统计与扩量门槛 */
async function getStats(p) {
  // 抽样准确率只统计逐条审核（label_review_mode='single'）；批量采纳不计入分子/分母，防一键刷满
  const [[s]] = await p.query(
    `SELECT
       COUNT(*) total,
       COALESCE(SUM(label_status = 'unlabeled'), 0) unlabeled,
       COALESCE(SUM(label_status = 'pending'), 0) pending,
       COALESCE(SUM(label_status = 'approved' AND label_review_mode = 'single'), 0) approved,
       COALESCE(SUM(label_status = 'corrected' AND label_review_mode = 'single'), 0) corrected,
       COALESCE(SUM(label_status = 'rejected' AND label_review_mode = 'single'), 0) rejected,
       COALESCE(SUM(label_status = 'approved' AND label_review_mode = 'batch'), 0) batch_approved
     FROM t_violation WHERE label_batch = ?`,
    [PILOT_BATCH]
  )
  const num = (v) => Number(v || 0)
  const approved = num(s.approved)
  const corrected = num(s.corrected)
  const rejected = num(s.rejected)
  const reviewed = approved + corrected
  const accuracy = reviewed ? Number((approved * 100 / reviewed).toFixed(2)) : null
  const readyToScale = reviewed >= MIN_REVIEW_SAMPLE && accuracy !== null && accuracy >= MIN_ACCURACY
  return {
    batch: PILOT_BATCH,
    total: num(s.total),
    unlabeled: num(s.unlabeled),
    pending: num(s.pending),
    approved,
    corrected,
    rejected,
    batchApproved: num(s.batch_approved),
    reviewed,
    accuracy,
    minReviewSample: MIN_REVIEW_SAMPLE,
    minAccuracy: MIN_ACCURACY,
    readyToScale,
    running: getRunState(),
  }
}

/** 单条审核：approved 采纳 AI 建议；corrected 人工给值；rejected 驳回 */
async function reviewLabel(p, id, body, admin) {
  const dec = String(body.decision || '').trim()
  if (!['approved', 'corrected', 'rejected'].includes(dec)) throw new Error('审核决定须为 approved / corrected / rejected')
  const [rows] = await p.query(
    `SELECT id, ai_work_category, ai_mgmt_element, ai_violation_level, label_status
       FROM t_violation WHERE id = ?`,
    [Number(id)]
  )
  if (!rows.length) throw new Error('依据条目不存在')
  const r = rows[0]
  let wc = null, me = null, vl = null
  if (dec === 'approved') {
    wc = r.ai_work_category; me = r.ai_mgmt_element; vl = r.ai_violation_level
    if (!WORK_CATEGORIES.includes(wc) || !MGMT_ELEMENTS.includes(me) || !VIOLATION_LEVELS.includes(Number(vl))) {
      throw new Error('AI 建议值不完整或不在字典内，请改为纠正后提交')
    }
    vl = Number(vl)
  } else if (dec === 'corrected') {
    wc = String(body.work_category || '').trim()
    me = String(body.mgmt_element || '').trim()
    vl = Number(body.violation_level)
    if (!WORK_CATEGORIES.includes(wc) || !MGMT_ELEMENTS.includes(me) || !VIOLATION_LEVELS.includes(vl)) {
      throw new Error('纠正值须在 B1 五维字典范围内（作业类别 / 管理要素 / 问题性质等级 0-3）')
    }
  }
  const reviewer = String((admin && (admin.username || admin.name)) || 'admin').slice(0, 100)
  await p.execute(
    `UPDATE t_violation
        SET work_category = ?, mgmt_element = ?, violation_level = ?,
            label_status = ?, label_source = 'ai', label_review_mode = 'single',
            label_reviewed_by = ?, label_reviewed_at = NOW()
      WHERE id = ?`,
    [wc, me, vl, dec === 'rejected' ? 'rejected' : dec, reviewer, r.id]
  )
  return { id: r.id, decision: dec, work_category: wc, mgmt_element: me, violation_level: vl }
}

/** 批量采纳当前筛选结果中的 pending 项（上限 100 条，防误操作） */
async function reviewBatchApprove(p, ids, admin) {
  const arr = (Array.isArray(ids) ? ids : []).map(Number).filter((x) => Number.isInteger(x) && x > 0).slice(0, 100)
  if (!arr.length) throw new Error('请提供待采纳的条目 ID')
  const ph = arr.map(() => '?').join(',')
  const reviewer = String((admin && (admin.username || admin.name)) || 'admin').slice(0, 100)
  const [res] = await p.execute(
    `UPDATE t_violation
        SET work_category = ai_work_category,
            mgmt_element = ai_mgmt_element,
            violation_level = ai_violation_level,
            label_status = 'approved', label_source = 'ai', label_review_mode = 'batch',
            label_reviewed_by = ?, label_reviewed_at = NOW()
      WHERE id IN (${ph}) AND label_batch = ? AND label_status = 'pending'
        AND ai_work_category IS NOT NULL AND ai_mgmt_element IS NOT NULL AND ai_violation_level IS NOT NULL`,
    [reviewer, ...arr, PILOT_BATCH]
  )
  return { affectedRows: res.affectedRows }
}

/** 审核结果 CSV 导出（留痕） */
async function exportReviewCsv(p) {
  const [rows] = await p.query(
    `SELECT id, code, category, content, ai_work_category, ai_mgmt_element, ai_violation_level,
            work_category, mgmt_element, violation_level, label_status, label_review_mode,
            label_reviewed_by, label_reviewed_at
       FROM t_violation WHERE label_batch = ? ORDER BY id ASC`,
    [PILOT_BATCH]
  )
  const head = ['ID', '问题编号', '问题分类', '问题具体内容', 'AI作业类别', 'AI管理要素', 'AI问题性质等级',
    '审核作业类别', '审核管理要素', '审核问题性质等级', '审核状态', '审核方式', '审核人', '审核时间']
  const cell = (v) => `"${String(v == null ? '' : v).replace(/"/g, '""')}"`
  const lines = [head.map(cell).join(',')]
  for (const r of rows) {
    lines.push([r.id, r.code, r.category, r.content, r.ai_work_category, r.ai_mgmt_element, r.ai_violation_level,
      r.work_category, r.mgmt_element, r.violation_level, r.label_status, r.label_review_mode,
      r.label_reviewed_by, r.label_reviewed_at].map(cell).join(','))
  }
  return '\uFEFF' + lines.join('\r\n')
}

module.exports = {
  PILOT_BATCH,
  WORK_CATEGORIES,
  MGMT_ELEMENTS,
  VIOLATION_LEVELS,
  getRunState,
  loadPilotIds,
  startPilotLabeling,
  listReviewQueue,
  getStats,
  reviewLabel,
  reviewBatchApprove,
  exportReviewCsv,
}

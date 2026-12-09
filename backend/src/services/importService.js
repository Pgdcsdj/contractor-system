/**
 * 隐患 Excel 标准导入引擎（T01–T03）
 *
 * 职责（Service 纯解析 / 校验 / 落库，Router 仅做薄 HTTP 层）：
 *  - generateTemplate(buffer?)  生成标准导入模板（xlsx buffer）
 *  - previewImport(buffer, admin) 多 sheet 读取 → 清洗 → 行级校验 → 预览（不落库）
 *  - commitImport(buffer, admin, filename) 事务批量落库（失败整批回退）
 *
 * 复用既有清洗函数（原 hazardLoop.js 内联实现，已抽到本服务统一复用）：
 *  pad2 / formatDateTime / cleanPhone / normalizeLevel /
 *  editDistance / matchDictOption / autoMatchPhone / parseDate /
 *  locateHeaderRow / buildMapping / mapProgressToStatus。
 *
 * 关键约定（设计 §H）：
 *  - 状态三态 reported / rectifying / closed（本次导入只用这三态）
 *  - 每个 sheet 标题 = 隐患排查项目（hazard_investigation_item）
 *  - D4 进度文本 → 初始状态；映射出 closed 视为已闭环 → 跳过不导（skippedClosed）
 *  - 计划完成时间无法解析 → 置空 + 警告（按 D7，不默认 +7 天）
 */

const xlsx = require('xlsx')
const AdmZip = require('adm-zip')
const path = require('path')
const { pool } = require('../db/db')
const { resolveRecorderContext } = require('./permission')
const { LEVELS } = require('../constants/hazardStates')
const { loadRules, resolveStation } = require('./stationResolver')
const { extractImages, matchImagesToRows } = require('./xlsxImageExtractor')
const { uploadAndBind } = require('./hazardPhotoImport')
const { loadBasisLibrary, matchStandardBasis } = require('./standardBasisService')
const { lookupAlias } = require('./unitAlias')
const { INTERNAL_ORG_NAMES } = require('../constants/internalUnits')
const { buildPersonRows, insertPersonRows, parseResponsibleCell, matchPersonsReported, ROLE_LABELS, ROLE_TYPES, ISSUE_TYPES, TYPE_ROLES } = require('./hazardPersonService')

// ─── 规范字段 → 列名别名（命中优先级：越靠前越优先；buildMapping 中长别名优先）──
const IMPORT_FIELDS = [
  { key: 'unit_name', aliases: ['单位', '承包商单位', '直属单位', '参建单位', '施工单位', '责任单位', '所属单位', '隐患单位', '承包单位', '作业单位', '施工方', '承包方'] },
  { key: 'location', aliases: ['场所站点', '位置', '站点', '场所', '地点', '部位', '区域', '点位', '施工部位', '点位名称', '站点名', '位置点', '井场', '检查地点', '检查位置', '施工位置', '井场位置', '检查点位', '检查场站'] },
  { key: 'hazard_level', aliases: ['隐患等级', '等级', '危险等级', '风险等级', '隐患级别', '不符合等级', '不符合级别', '问题等级'] },
  { key: 'description', aliases: ['问题描述', '隐患描述', '存在问题', '描述', '隐患内容', '隐患情况', '问题', '情况说明', '隐患简述', '不符合描述', '问题隐患', '不符合项', '隐患表述', '存在问题描述', '问题说明', '不符合情况', '隐患事实'] },
  { key: 'rectify_measures', aliases: ['整改措施', '整改方案', '防范措施', '治理措施', '整改要求', '整改内容', '整改举措', '治理方案', '整改办法'] },
  { key: 'responsible_person', aliases: ['整改责任人', '责任人', '负责人', '责任人员', '整改责任', '整改负责人', '迎审人员', '整改人', '承办人', '整改责任', '整改落实人'] },
  { key: 'responsible_phone', aliases: ['责任人电话', '联系电话', '手机', '手机号', '联系方式', '电话', '联系手机'] },
  { key: 'plan_finish_time', aliases: ['计划完成时间', '计划完成日期', '完成时限', '整改时限', '整改期限', '截止时间', '截止日期', '完成时间', '要求完成时间', '完成节点', '截止日', '应完成时间', '建议完成时限', '计划完成', '计划完工', '完工期限', '完工时间', '计划完工时间'] },
  { key: 'business_dept', aliases: ['业务归口', '发现业务室/基层单位', '业务室', '基层单位', '业务部门', '归口部门', '业务主管', '归口单位', '业务/基层单位', '业务口', '归口业务', '业务归口部门'] },
  { key: 'hazard_investigation_item', aliases: ['隐患排查项目', '排查项目', '隐患项目', '排查内容', '排查项目名称'] },
  { key: 'business_dept_head', aliases: ['业务部门负责人', '部门负责人', '业务负责人', '归口部门负责人', '业务归口负责人', '业务口负责人', '归口领导'] },
  { key: 'is_reject_item', aliases: ['是否否决项', '否决项', '是否否决', '否决', '是否否决'] },
  { key: 'deduct_score', aliases: ['扣分', '扣分数', '扣分值', '扣分项'] },
  { key: 'progress', aliases: ['整改进度', '进度', '整改情况', '整改状态', '完成情况', '治理进度', '整改进度', '状态'] },
  { key: 'standard_basis', aliases: ['标准依据', '依据', '条款', '违反条款', '标准条款', '依据标准'] },
  { key: 'violator_name', aliases: ['违章人姓名', '违章人', '违章人员', '违规人', '违规人员', '当事人姓名', '当事人'] },
  { key: 'guardian_name', aliases: ['监护人姓名', '监护人', '监护人员', '现场监护人'] },
  { key: 'leader_name', aliases: ['带班人姓名', '带班人', '带班人员', '带班负责人', '现场带班人'] },
  // 2026-12-08 视频督查：问题类型 + 问题责任人（一格内多行「角色：姓名」）
  { key: 'issue_type', aliases: ['问题类型', '问题类别', '督查问题类型', '隐患问题类型'] },
  { key: 'responsible_cell', aliases: ['问题责任人', '责任人角色', '问题责任人员', '责任人员及角色'] },
  // 2026-12-08 隐患分类（模板 D 列，字典 type='category'，软校验：不在字典内保留原值并告警）
  { key: 'category', aliases: ['隐患分类', '隐患类别'] },
]

// 字段 key → 中文名（用于表头模糊识别告警展示）
const FIELD_LABELS = {
  unit_name: '责任单位',
  location: '场所',
  hazard_level: '隐患等级',
  description: '问题描述',
  rectify_measures: '整改措施',
  responsible_person: '整改责任人',
  responsible_phone: '责任人电话',
  plan_finish_time: '计划完成时间',
  business_dept: '业务归口部门',
  hazard_investigation_item: '隐患排查项目',
  business_dept_head: '业务部门负责人',
  is_reject_item: '是否否决项',
  deduct_score: '扣分',
  progress: '整改进度',
  standard_basis: '标准依据',
  violator_name: '违章人',
  guardian_name: '监护人',
  leader_name: '带班人',
  issue_type: '问题类型',
  responsible_cell: '问题责任人',
  category: '隐患分类',
}

// 数字补零
function pad2(n) {
  return String(n).padStart(2, '0')
}

// Date → 'YYYY-MM-DD HH:mm:ss'
function formatDateTime(d) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`
}

// 手机号清洗（按 / 、,; 拆分，仅保留数字，/ 拼接）
function cleanPhone(s) {
  const v = String(s == null ? '' : s).trim()
  if (!v || v === '-') return ''
  return v
    .split(/[\/ 、,;]/)
    .map((seg) => seg.replace(/[^\d]/g, ''))
    .filter(Boolean)
    .join('/')
}

// 隐患等级归一化：返回 { level, defaulted, merged? }
// 等级名称与字典/库保持一致（code==name 约定），业务上只两级：
//   重大隐患 / 一般隐患
// 决策 C（2026-11-09 用户口径）：原「较大隐患」下线，「较大 / 二级」统一并入「一般隐患」，
//   并通过 merged 回传原等级，调用方据此给出可追溯告警（不静默改判）。
// 决策 B：历史「低」等级并入「一般隐患」，故低/较小/四级/轻微 统一归一为「一般隐患」。
function normalizeLevel(v) {
  const s = String(v == null ? '' : v).trim()
  // 等级缺失（如真实台账无「隐患等级」列）→ 默认「一般隐患」，不阻断导入（设计§I9 仅计划时间为硬约束）
  if (!s) return { level: '一般隐患', defaulted: true }
  if (/严重不符合/.test(s)) return { level: '重大隐患', defaulted: false }
  if (/一般不符合/.test(s)) return { level: '一般隐患', defaulted: false }
  if (/不符合/.test(s)) return { level: '一般隐患', defaulted: false }
  if (/重大|特大|一级/.test(s)) return { level: '重大隐患', defaulted: false }
  // 「较大隐患」已下线 → 并入一般隐患（保留 merged 供告警追溯）
  if (/较大|二级/.test(s)) return { level: '一般隐患', defaulted: false, merged: '较大隐患' }
  if (/一般|三级|普通/.test(s)) return { level: '一般隐患', defaulted: false }
  // 决策 B：历史「低」等级并入「一般隐患」
  if (/低|较小|四级|轻微/.test(s)) return { level: '一般隐患', defaulted: false }
  return { level: '一般隐患', defaulted: true }
}

// 编辑距离（Levenshtein，DP 实现，一次滚动数组）
function editDistance(a, b) {
  const m = a.length
  const n = b.length
  if (m === 0) return n
  if (n === 0) return m
  const dp = new Array(n + 1)
  for (let j = 0; j <= n; j++) dp[j] = j
  for (let i = 1; i <= m; i++) {
    let prev = dp[0]
    dp[0] = i
    for (let j = 1; j <= n; j++) {
      const tmp = dp[j]
      dp[j] = Math.min(
        dp[j] + 1,
        dp[j - 1] + 1,
        prev + (a[i - 1] === b[j - 1] ? 0 : 1)
      )
      prev = tmp
    }
  }
  return dp[n]
}

// 字典选项智能匹配：原始值 → 设置项 name（精确 / 包含 / 编辑距离 / 原值）
function matchDictOption(rawValue, options) {
  const raw = String(rawValue == null ? '' : rawValue).trim()
  if (!raw || !Array.isArray(options) || options.length === 0) {
    return { value: raw, matched: false, note: 'no-option' }
  }
  const rawKey = raw.toLowerCase()

  for (const opt of options) {
    const nameKey = String(opt.name ?? '').toLowerCase()
    const codeKey = String(opt.code ?? '').toLowerCase()
    if (rawKey === nameKey || rawKey === codeKey) {
      return { value: String(opt.name ?? ''), matched: true, note: 'exact' }
    }
  }

  let containedName = null
  for (const opt of options) {
    const name = String(opt.name ?? '')
    const nameKey = name.toLowerCase()
    if (!nameKey) continue
    if (rawKey.includes(nameKey) || nameKey.includes(rawKey)) {
      if (containedName === null || name.length > containedName.length) containedName = name
    }
  }
  if (containedName !== null) return { value: containedName, matched: true, note: 'contains' }

  if (raw.length <= 8) {
    let best = null
    let bestDist = 3
    for (const opt of options) {
      const name = String(opt.name ?? '')
      if (name.length === 0 || name.length > 8) continue
      const dd = editDistance(rawKey, name.toLowerCase())
      if (dd > 0 && dd <= 2 && dd < bestDist) {
        bestDist = dd
        best = name
      }
    }
    if (best !== null) return { value: best, matched: true, note: 'edit' }
  }

  return { value: raw, matched: false, note: 'none' }
}

/**
 * 严格字典匹配（硬拦截用）：只接受「规范值」的精确命中。
 * 归一规则：NFKC（全角→半角）+ 去除所有空白 + 小写；不去掉括号、不做别名/简称/包含/编辑距离。
 * 即用户必须从下拉选择数据库里的规范全称，写简称/旧名/自由文本一律判为不匹配。
 * @returns {{matched:boolean, value:string}} matched 时 value 为规范值原文
 */
function strictMatch(rawValue, names) {
  const strictKey = (v) => String(v == null ? '' : v).normalize('NFKC').replace(/\s+/g, '').toLowerCase()
  const raw = String(rawValue == null ? '' : rawValue)
  const key = strictKey(raw)
  if (!key || !Array.isArray(names)) return { matched: false, value: raw.trim() }
  for (const n of names) {
    if (strictKey(n) === key) return { matched: true, value: String(n) }
  }
  return { matched: false, value: raw.trim() }
}

// 硬拦截改正建议：宽松比对给出最接近的规范值候选（仅用于提示，不用于放行）
function strictSuggest(rawValue, names, limit = 3) {
  const opts = (names || []).map((name) => ({ name }))
  const loose = matchDictOption(rawValue, opts)
  if (loose.matched) return [loose.value]
  // 包含关系兜底候选
  const key = String(rawValue == null ? '' : rawValue).normalize('NFKC').replace(/\s+/g, '').toLowerCase()
  if (!key) return []
  return opts.map((o) => o.name).filter((n) => {
    const nk = String(n).normalize('NFKC').replace(/\s+/g, '').toLowerCase()
    return nk.includes(key) || key.includes(nk)
  }).slice(0, limit)
}

// 责任人手机号自动匹配（responsible_phone 为空时，从 t_user 按姓名/单位匹配）
async function autoMatchPhone(pool, personName, unitName) {
  if (!personName) return ''
  const [rows] = await pool.execute(
    `SELECT phone FROM t_user WHERE name = ? AND (unit = ? OR supervising_unit = ?) AND phone IS NOT NULL AND phone != '' LIMIT 1`,
    [personName, unitName || '', unitName || '']
  )
  if (rows.length > 0 && rows[0].phone) return rows[0].phone
  const [rows2] = await pool.execute(
    `SELECT phone FROM t_user WHERE name LIKE ? AND phone IS NOT NULL AND phone != '' LIMIT 1`,
    [`%${personName}%`]
  )
  if (rows2.length > 0 && rows2[0].phone) return rows2[0].phone
  return ''
}

// 日期解析 → 'YYYY-MM-DD HH:mm:ss' 或 null
// Excel 序列号（数值 >40000，按 1899-12-30 元年换算，避免依赖 SSF）
function parseDate(v) {
  if (v == null || v === '') return null
  if (v instanceof Date || typeof v.getFullYear === 'function') {
    return isNaN(v.getTime()) ? null : formatDateTime(v)
  }
  if (typeof v === 'number') {
    if (v > 40000) {
      const ms = Math.round((v - 25569) * 86400000)
      const d = new Date(ms)
      if (isNaN(d.getTime())) return null
      return formatDateTime(d)
    }
    return null
  }
  const s = String(v).trim()
  if (!s) return null
  const nowYear = new Date().getFullYear()
  const m = s.match(/^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})(?:[日\sT]*(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?/)
  if (m) {
    const y = Number(m[1])
    const mo = Number(m[2])
    const d = Number(m[3])
    if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
      const hh = m[4] ? Number(m[4]) : 0
      const mi = m[5] ? Number(m[5]) : 0
      const ss = m[6] ? Number(m[6]) : 0
      return `${y}-${pad2(mo)}-${pad2(d)} ${pad2(hh)}:${pad2(mi)}:${pad2(ss)}`
    }
  }
  const m2 = s.match(/^(\d{1,2})月(\d{1,2})日?$/)
  if (m2) {
    const mo = Number(m2[1])
    const d = Number(m2[2])
    if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
      return `${nowYear}-${pad2(mo)}-${pad2(d)} 00:00:00`
    }
  }
  const dt = new Date(s)
  if (!isNaN(dt.getTime()) && dt.getFullYear() > 1900 && dt.getFullYear() < 9999) {
    return formatDateTime(dt)
  }
  return null
}

// 前 15 行内定位表头行：统计每行命中关键词（含别名子串）的单元格数，取最多者
function locateHeaderRow(rows) {
  const aliases = []
  IMPORT_FIELDS.forEach((f) => f.aliases.forEach((a) => aliases.push(a.replace(/\s/g, '').toLowerCase())))
  let bestIdx = -1
  let bestScore = 0
  for (let i = 0; i < Math.min(15, rows.length); i++) {
    let score = 0
    for (const cell of rows[i] || []) {
      const norm = String(cell ?? '').replace(/\s/g, '').toLowerCase()
      if (aliases.some((a) => norm.includes(a))) score++
    }
    if (score > bestScore) {
      bestScore = score
      bestIdx = i
    }
  }
  return bestIdx
}

// 列映射：对每个规范字段，扫描表头单元格，按最长别名命中确定列号（第一遍静态子串匹配）；
// 第一遍结束后，对「第一遍完全没认出」的表头单元格追加编辑距离模糊兜底（保守阈值，宁可不匹配）。
// 返回 { mapping, notes }（notes 为智能识别告警，供预览 warnings 通道展示）。
function buildMapping(headerRow) {
  const mapping = {}
  const assignedCols = new Set()
  // 第一遍：静态别名子串包含匹配（最长别名优先）
  for (let ci = 0; ci < headerRow.length; ci++) {
    const norm = String(headerRow[ci] ?? '').replace(/\s/g, '').toLowerCase()
    if (!norm) continue
    let bestField = null
    let bestLen = 0
    for (const f of IMPORT_FIELDS) {
      if (mapping[f.key] !== undefined) continue
      for (const alias of f.aliases) {
        const aNorm = alias.replace(/\s/g, '').toLowerCase()
        if (norm.includes(aNorm) && aNorm.length > bestLen) {
          bestLen = aNorm.length
          bestField = f.key
        }
      }
    }
    // 复合表头分词增强（T5）：整单元格未命中时，按分隔符切分逐 token 复用子串最长优先匹配
    if (!bestField) {
      const tokens = norm.split(/[\/、\s\-·]+/).filter(Boolean)
      for (const token of tokens) {
        let bestFieldT = null
        let bestLenT = 0
        for (const f of IMPORT_FIELDS) {
          if (mapping[f.key] !== undefined) continue
          for (const alias of f.aliases) {
            const aNorm = alias.replace(/\s/g, '').toLowerCase()
            if (token.includes(aNorm) && aNorm.length > bestLenT) {
              bestLenT = aNorm.length
              bestFieldT = f.key
            }
          }
        }
        if (bestFieldT) {
          bestField = bestFieldT
          break
        }
      }
    }
    if (bestField) {
      mapping[bestField] = ci
      assignedCols.add(ci)
    }
  }

  // 第二遍：对第一遍未分配任何字段的表头单元格，做编辑距离模糊兜底
  const notes = []
  for (let ci = 0; ci < headerRow.length; ci++) {
    if (assignedCols.has(ci)) continue // 已确认高置信匹配，不覆盖
    const rawText = String(headerRow[ci] ?? '').trim()
    const norm = rawText.replace(/\s/g, '').toLowerCase()
    if (!norm) continue
    let bestField = null
    let bestDist = Infinity
    for (const f of IMPORT_FIELDS) {
      if (mapping[f.key] !== undefined) continue // 该字段已被别的列占用
      for (const alias of f.aliases) {
        const aNorm = alias.replace(/\s/g, '').toLowerCase()
        if (!aNorm) continue
        const d = editDistance(norm, aNorm)
        if (d < bestDist) {
          bestDist = d
          bestField = f.key
        }
      }
    }
    if (bestField !== null) {
      // 阈值保守：短别名（≤4 字）只允许 1 编辑距离，否则 2，宁可不匹配也不误匹配
      const threshold = norm.length <= 4 ? 1 : 2
      if (bestDist <= threshold) {
        mapping[bestField] = ci
        assignedCols.add(ci)
        notes.push(`表头「${rawText}」智能识别为「${FIELD_LABELS[bestField] || bestField}」`)
      }
    }
  }

  IMPORT_FIELDS.forEach((f) => {
    if (mapping[f.key] === undefined) mapping[f.key] = -1
  })
  return { mapping, notes }
}

// 进度文本 → 初始状态（D4）：已整改/完成/已闭环 → closed；整改中/施工中/进行 → rectifying；无法/缺列 → reported
function mapProgressToStatus(text) {
  const s = String(text == null ? '' : text).trim()
  if (!s) return 'reported'
  if (/已整改|完成整改|已完成|已闭环|整改完成|闭环|验收通过|已销项|销项/.test(s)) return 'closed'
  if (/整改中|施工中|进行中|正在整改|正在施工|整改过程|进行|治理中/.test(s)) return 'rectifying'
  if (/无法整改|无法判断|不能整改|暂不整改|未整改|未开始|未启动|未开展/.test(s)) return 'reported'
  // 未命中的未知整改进度：保守落入 reported（待核实），不误判为已闭环
  return 'reported'
}

// 责任人拆分（\n / 顿号 / 空格 / 逗号切分），返回数组
function splitResponsible(raw) {
  return String(raw == null ? '' : raw)
    .split(/[\n、,，\s]+/)
    .map((s) => s.trim())
    .filter(Boolean)
}

// 签名行识别（含 项目部领导：/业务部门：/责任单位：/编制：/审核：/批准： 等）
function isSignatureRow(row) {
  const joined = row.map((c) => String(c ?? '')).join(' ')
  return /项目部领导|业务部门：|责任单位：|编制：|审核：|批准：|填报人|填报单位/.test(joined)
}

// ─── 读取工作簿为 Workbook（xlsx / xls / csv 统一）────────────────────────────
function readWorkbook(buffer, originalname = '') {
  const ext = path.extname(originalname).toLowerCase()
  if (ext === '.csv') {
    const text = buffer.toString('utf8').replace(/^﻿/, '')
    return xlsx.read(text, { type: 'string', cellDates: true })
  }
  return xlsx.read(buffer, { type: 'buffer', cellDates: true })
}

// ─── 责任单位归一化（仅用于比对，不用于落库展示）───────────────────────────
// 抹平「括号后缀 / 空白换行 / 集团前缀 / 常见异写 / 末尾标点」差异：
//   「中原建工（普光项目部）」与「中原建工」→ 归一后同为「中原建工」
function normUnit(s) {
  let t = String(s == null ? '' : s).normalize('NFKC')
  // 去括号及括号内容
  t = t.replace(/[（(【\[〔][^）)】\]〕]*[）)】\]〕]/g, '')
  // 去所有空白（含换行）
  t = t.replace(/\s+/g, '')
  // 去集团前缀
  t = t.replace(/^(中石化|中国石化|石化)/, '')
  // 常见异写归一
  t = t.replace(/技术监测/g, '技术检测').replace(/石油气保障/g, '试油气保障')
  // 去末尾标点
  t = t.replace(/[。．.、,，;；:：!！?？~～—_-]+$/, '')
  return t.toUpperCase()
}

// 内部机构（一/二级网格）归一化集合：不是承包商单位，匹配入口先拦截
// 注：normUnit 是函数声明（hoisted），此处可安全调用
const INTERNAL_ORG_NORMS = new Set(INTERNAL_ORG_NAMES.map((n) => normUnit(n)))

// ═══ 导入下拉选项：模板下拉与导入校验共用同一数据源，保证口径一致 ═══
// 场所站点 = 生产场站(center_station) + 施工点(well_site)；责任单位 = 网格化三/四级在册单位
async function loadDropdownOptions() {
  const [stationRows] = await pool.execute(
    "SELECT name FROM t_hazard_dict WHERE type IN ('center_station','well_site') AND enabled=1 ORDER BY type, sort_order, id"
  )
  const [itemRows] = await pool.execute(
    "SELECT name FROM t_hazard_dict WHERE type='hazard_investigation_item' AND enabled=1 ORDER BY sort_order, id"
  )
  const [unitRows] = await pool.execute(
    "SELECT unit_name FROM t_contractor_unit WHERE grid_level IN ('三级','四级') AND is_active=1 ORDER BY unit_name"
  )
  const [levelRows] = await pool.execute(
    "SELECT name FROM t_hazard_dict WHERE type='level' AND enabled=1 ORDER BY sort_order, id"
  )
  // 2026-12-08 隐患分类（字典 type='category'；字典为空时返回空数组，模板该列不做下拉）
  let categoryRows = []
  try {
    const [rows] = await pool.execute(
      "SELECT name FROM t_hazard_dict WHERE type='category' AND enabled=1 ORDER BY sort_order, id"
    )
    categoryRows = rows
  } catch (e) {
    categoryRows = []
  }
  const uniq = (arr) => [...new Set(arr.map((v) => String(v == null ? '' : v).trim()).filter(Boolean))]
  return {
    location: uniq(stationRows.map((r) => r.name)),
    item: uniq(itemRows.map((r) => r.name)),
    unit: uniq(unitRows.map((r) => r.unit_name)),
    level: uniq(levelRows.map((r) => r.name)),
    category: uniq(categoryRows.map((r) => r.name)),
  }
}

function xmlEscape(v) {
  return String(v == null ? '' : v)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&apos;')
}
function colLetter(n) { return String.fromCharCode(64 + n) }

// 归一化后的标准单位名（缓存到 unitList 元素上，避免逐行重复计算）
function unitNorm(u) {
  if (!u) return ''
  if (!u.norm) u.norm = normUnit(u.unit_name)
  return u.norm
}

// 责任单位智能匹配：原始值（简称/别名/包含全称的子串/近似写法）→ 解析出 t_contractor_unit 全称与 id
// unitList 元素：{ id, full, short, unit_name, norm? }（full/short 已归一化小写去空格）
// 返回 { matched, id, unit_name, method? }，method ∈ 'exact'|'alias'|'norm'|'num'|'short'|'contains'|'edit'
function resolveUnit(raw, unitList) {
  const norm = String(raw ?? '').trim().replace(/\s/g, '').toLowerCase()
  if (!norm || !Array.isArray(unitList) || !unitList.length) {
    return { matched: false, id: null, unit_name: String(raw ?? '').trim() }
  }
  // 1) 精确全称
  for (const u of unitList) {
    if (u.full && u.full === norm) return { matched: true, id: u.id, unit_name: u.unit_name, method: 'exact' }
  }
  // 2) 归一化后相等且唯一（抹平括号后缀 / 空白 / 集团前缀 / 异写）
  //    例：中原建工 → 中原建工（普光项目部）；中原井下 → 中原井下（普光项目部）
  const nRaw = normUnit(raw)
  // 0) 内部机构（一/二级网格）不是承包商单位，直接判未匹配
  //    否则「通南巴项目部」会被下面的「名称包含」命中「天然气产销厂通南巴项目部」
  if (nRaw && INTERNAL_ORG_NORMS.has(nRaw)) {
    return { matched: false, id: null, unit_name: String(raw ?? '').trim(), internal: true }
  }
  // 1.5) 别名表：历史简称 / 旧名 / 冗余写法 → 在册标准全称
  //      例（2026-12-07 清单标准名）：「天然气产销厂通南巴项目组」→「天然气产销厂」
  //          「中原井下ZY-812队」「中原井下\nSY812队」→「中原井下812队」
  //      别名表见 services/unitAlias.js，仅在目标确为在册单位时生效
  const aliasName = lookupAlias(nRaw, 'hazard')
  if (aliasName) {
    const hit = unitList.find((u) => u.unit_name === aliasName)
    if (hit) return { matched: true, id: hit.id, unit_name: hit.unit_name, method: 'alias' }
  }
  if (nRaw) {
    const eq = unitList.filter((u) => unitNorm(u) === nRaw)
    if (eq.length === 1) return { matched: true, id: eq[0].id, unit_name: eq[0].unit_name, method: 'norm' }
    // 3) 队号唯一匹配：取原值中的 3 位以上数字，标准名归一后包含该队号且仅 1 家
    //    例：中原井下\nSY810队 / SY810 → 中原井下810队
    const nums = String(raw).match(/\d{3,}/g) || []
    if (nums.length) {
      const numHits = unitList.filter((u) => {
        const n = unitNorm(u)
        return n && nums.some((d) => n.includes(d))
      })
      if (numHits.length === 1) {
        return { matched: true, id: numHits[0].id, unit_name: numHits[0].unit_name, method: 'num' }
      }
      if (numHits.length > 1) {
        // 队号命中多家（如 812 → ZY-812队 / 试气812队）判为歧义，直接返回未匹配，
        // 禁止继续走「名称包含 / 编辑距离」兜底，否则会被误配到相近队号（如 810队）
        return { matched: false, id: null, unit_name: String(raw ?? '').trim() }
      }
    }
  }
  // 4) 精确简称
  for (const u of unitList) {
    if (u.short && u.short === norm) return { matched: true, id: u.id, unit_name: u.unit_name, method: 'short' }
  }
  // 5) 名称包含：候选必须唯一，且长度比例合理（避免「钻井」「产销厂」类泛匹配误中）
  const containsHits = []
  const containsIds = new Set()
  for (const u of unitList) {
    let hit = false
    for (const cand of [u.full, u.short]) {
      if (!cand || cand === norm) continue
      if (cand.includes(norm)) {
        // 原值是标准名的子串：1 个字太容易误中
        if (norm.length >= 2) hit = true
      } else if (norm.includes(cand)) {
        // 标准名是原值的子串：要求覆盖度 ≥ 60%
        if (cand.length >= norm.length * 0.6) hit = true
      }
    }
    if (hit && !containsIds.has(u.id)) {
      containsIds.add(u.id)
      containsHits.push(u)
    }
  }
  if (containsHits.length === 1) {
    return { matched: true, id: containsHits[0].id, unit_name: containsHits[0].unit_name, method: 'contains' }
  }
  // 6) 编辑距离兜底（仅短串，阈值 2，避免长全称被误匹配）
  if (norm.length <= 8) {
    let best = null
    let bestDist = 3
    for (const u of unitList) {
      for (const cand of [u.full, u.short]) {
        if (!cand || cand.length === 0 || cand.length > 8) continue
        const d = editDistance(norm, cand)
        if (d > 0 && d <= 2 && d < bestDist) {
          bestDist = d
          best = u
        }
      }
    }
    if (best) return { matched: true, id: best.id, unit_name: best.unit_name, method: 'edit' }
  }
  return { matched: false, id: null, unit_name: String(raw ?? '').trim() }
}

// 近似候选建议：按「归一化相等 > 双向包含 > 编辑距离」打分，返回最相近的 limit 个标准全称。
// 用于「责任单位不在在册名单」时的改正建议（前端/错误提示展示）。
function suggestUnits(raw, unitList, limit = 3) {
  const base = normUnit(raw)
  if (!base || !Array.isArray(unitList) || !unitList.length) return []
  // 内部机构（项目部/组室）不是承包商单位，不给「XX项目部」类误导性候选
  if (INTERNAL_ORG_NORMS.has(base)) return []
  const scored = []
  for (const u of unitList) {
    const n = unitNorm(u)
    if (!n) continue
    let score = Infinity
    if (n === base) {
      score = 0
    } else if (n.includes(base) || base.includes(n)) {
      // 包含关系：长度差越小越像
      score = 1 + Math.abs(n.length - base.length) / Math.max(n.length, base.length)
    } else {
      const d = editDistance(base, n)
      const tol = Math.max(2, Math.ceil(base.length * 0.34))
      if (d <= tol) score = 2 + d
    }
    if (score < Infinity) scored.push({ u, score })
  }
  scored.sort((a, b) => a.score - b.score || a.u.unit_name.length - b.u.unit_name.length)
  const out = []
  const seen = new Set()
  for (const s of scored) {
    if (seen.has(s.u.id)) continue
    seen.add(s.u.id)
    out.push(s.u.unit_name)
    if (out.length >= limit) break
  }
  return out
}

// ─── 单行清洗 + 校验（异步：含责任人电话自动匹配）────────────────────────────
async function cleanRow(row, mapping, ctx) {
  const { unitMap, unitList, bdRows, bhRows, sheetName, sheetNames } = ctx
  const getVal = (field) => {
    const idx = mapping[field]
    return idx >= 0 ? String(row[idx] ?? '').trim() : ''
  }
  const getRawVal = (field) => {
    const idx = mapping[field]
    return idx >= 0 ? row[idx] ?? '' : ''
  }

  const errors = []
  const warnings = []
  // 三列硬拦截（责任单位/场所/隐患排查项目）：不合规登记到此，整表门禁统一拒绝
  const dictMismatches = []
  const rec = {}

  const rawDesc = getVal('description')
  const rawLevel = getVal('hazard_level')
  const rawPerson = getVal('responsible_person')
  const rawPhone = getVal('responsible_phone')
  const rawPlan = getRawVal('plan_finish_time')
  const rawViolator = getVal('violator_name')
  const rawGuardian = getVal('guardian_name')
  const rawLeader = getVal('leader_name')
  const rawIssueType = getVal('issue_type')
  const rawResponsibleCell = getVal('responsible_cell')
  const isVideoImport = ctx.importType === 'video_supervision'

  // 2026-12-08 视频督查：问题类型（违章问题/隐患问题）+ 问题责任人单元格（一格内多行「角色：姓名」）
  // 2026-12-09 普通导入同样支持：填了就入库（问题类型 + 人员角色），不填不强制、不阻断。
  // 兼容旧三列：没有「问题责任人」列时回退读违章人/监护人/带班人三列。
  let issueType = ''
  let personRoles = []
  const ignoredRoles = []

  // ① 先解析人员（先按「允许全部角色」解析，问题类型确定后再按类型过滤）
  if (rawResponsibleCell) {
    const parsed = parseResponsibleCell(rawResponsibleCell, '')
    personRoles = parsed.roles
    ignoredRoles.push(...parsed.ignored)
  } else {
    // 兼容旧三列：违章问题的三类人员
    if (rawViolator) personRoles.push({ role_type: 'violator', person_name: rawViolator })
    if (rawGuardian) personRoles.push({ role_type: 'guardian', person_name: rawGuardian })
    if (rawLeader) personRoles.push({ role_type: 'leader', person_name: rawLeader })
  }

  // ② 问题类型：单元格值优先
  const typeHit = ISSUE_TYPES.find((t) => rawIssueType && rawIssueType.replace(/\s/g, '').includes(t))
  issueType = typeHit || ''
  if (!issueType && rawIssueType) {
    errors.push(`问题类型「${rawIssueType}」无效，只能填「违章问题」或「隐患问题」`)
  }
  // ③ 未填问题类型时按已解析出的角色推断（有网格角色→隐患问题，有违章角色→违章问题）
  if (!issueType && personRoles.length) {
    const hasGrid = personRoles.some((r) => r.role_type === 'grid_member' || r.role_type === 'grid_leader')
    const hasViol = personRoles.some((r) => ['violator', 'guardian', 'leader'].includes(r.role_type))
    if (hasGrid) issueType = '隐患问题'
    else if (hasViol) issueType = '违章问题'
    if (issueType) warnings.push(`问题类型未填，已按责任人角色推断为「${issueType}」`)
  }
  // 视频督查仍未定类型：兜底按 sheet 名（老表无人员列时用）
  if (!issueType && isVideoImport) {
    issueType = /隐患/.test(sheetName || '') ? '隐患问题' : '违章问题'
    warnings.push(`问题类型未填，已按表名推断为「${issueType}」`)
  }

  // ④ 按问题类型过滤角色（不属于本类型的角色忽略并告警）
  if (issueType) {
    const allowed = TYPE_ROLES[issueType] || []
    const kept = []
    for (const r of personRoles) {
      if (!allowed.length || allowed.includes(r.role_type)) kept.push(r)
      else ignoredRoles.push(`${ROLE_LABELS[r.role_type] || r.role_type}：${r.person_name}`)
    }
    personRoles = kept
  }
  if (ignoredRoles.length) {
    warnings.push(`「问题责任人」有 ${ignoredRoles.length} 项角色与问题类型不符已忽略：${ignoredRoles.slice(0, 3).join('；')}`)
  }

  // ⑤ 必填校验：仅视频督查强制（违章三类 / 隐患两网格）；普通导入「有则入库、缺则不阻断」
  if (isVideoImport) {
    const requiredRoles = issueType === '隐患问题'
      ? [{ key: 'grid_member', label: '网格员' }, { key: 'grid_leader', label: '网格长' }]
      : [{ key: 'violator', label: '违章人' }, { key: 'guardian', label: '监护人' }, { key: 'leader', label: '带班人' }]
    const gotRoles = new Set(personRoles.map((r) => r.role_type))
    for (const req of requiredRoles) {
      if (!gotRoles.has(req.key)) errors.push(`视频督查${issueType}必须录入${req.label}`)
    }
  } else if (issueType && !personRoles.length) {
    warnings.push(`已填问题类型「${issueType}」但未录入任何责任人（${issueType === '隐患问题' ? '网格员/网格长' : '违章人/监护人/带班人'}），可后续在隐患详情补录`)
  }

  // 责任单位：列值为空时，尝试从责任人单元格切出「单位前缀」
  let rawUnit = getVal('unit_name')
  if (!rawUnit) {
    const parts = splitResponsible(rawPerson)
    for (const p of parts) {
      const key = p.replace(/\s/g, '').toLowerCase()
      if (unitMap.has(key)) {
        rawUnit = unitMap.get(key).unit_name
        warnings.push(`已从责任人单元格识别责任单位：${rawUnit}`)
        break
      }
    }
  }

  // 必填校验：问题描述 / 责任人为硬必填；隐患等级缺失→默认「一般」，责任单位缺失→置空软告警，均不阻断导入
  // （设计§A.1：系统即为导入通南巴整改台账而设计，真实台账 9 个 sheet 无「隐患等级」列、4 个 sheet 无「责任单位」列）
  if (!rawDesc) errors.push('缺少问题描述')
  if (!rawPerson) errors.push('缺少整改责任人')
  if (!rawUnit) warnings.push('缺少责任单位，已置空待人工补')

  // 单位解析（硬拦截 v2026.11.16.4：必须精确等于网格化在册单位全称，不再自动归一简称/别名/模糊值）
  let contractor_unit_id = null
  let unit_name = rawUnit
  let unitMismatch = null
  if (rawUnit) {
    const unitNames = unitList.map((u) => u.unit_name)
    const exact = strictMatch(rawUnit, unitNames)
    if (exact.matched) {
      const hit = unitList.find((u) => u.unit_name === exact.value)
      contractor_unit_id = hit ? hit.id : null
      unit_name = exact.value
    } else {
      // 内部机构（项目部/组室）不是承包商单位，给专门提示
      const mInternal = resolveUnit(rawUnit, unitList)
      if (mInternal.matched && mInternal.internal) {
        errors.push(
          `责任单位「${rawUnit}」是项目部内部机构（甲方），不是承包商单位，请填写具体施工单位全称（可在「承包商准入→网格化管理」查看）`
        )
        const rec0 = { raw: rawUnit, suggests: [], reason: 'internal' }
        unitMismatch = rec0
        dictMismatches.push({ field: '责任单位', ...rec0 })
      } else {
        const sug = strictSuggest(rawUnit, unitNames)
        errors.push(
          `责任单位「${rawUnit}」不是网格化管理库在册单位的规范全称（必须从下拉选择）` +
            (sug.length ? `，规范值可能是：${sug.map((s) => '「' + s + '」').join(' 或 ')}` : '') +
            '（可在「承包商准入→网格化管理」查看在册单位全称，或下载最新模板从下拉选择）'
        )
        const rec0 = { raw: rawUnit, suggests: sug, reason: 'unmatched' }
        unitMismatch = rec0
        dictMismatches.push({ field: '责任单位', ...rec0 })
      }
    }
  }

  // 等级归一化
  const { level, defaulted, merged } = normalizeLevel(rawLevel)
  if (merged) {
    // 「较大隐患」已下线并入一般隐患：显式告警，便于回溯原值
    warnings.push(`等级「${merged}」已并入「一般隐患」（系统现只保留重大/一般两级）：${rawLevel}`)
  } else if (defaulted && rawLevel) {
    warnings.push(`等级无法识别，已默认一般：${rawLevel}`)
  }
  rec.hazard_level = level

  // 责任人与电话
  const personParts = splitResponsible(rawPerson)
  rec.responsible_person = personParts.join('、')
  let phone = cleanPhone(rawPhone)
  if (!phone) {
    phone = await autoMatchPhone(pool, rec.responsible_person, unit_name)
    if (!phone) warnings.push(`责任人电话未填且未匹配到：${rec.responsible_person}`)
  }
  rec.responsible_phone = phone

  // 计划完成时间（I9：无法解析 → 置空 + 警告，不默认 +7 天）
  let planTime = parseDate(rawPlan)
  if (!planTime) {
    if (String(rawPlan).trim()) warnings.push(`计划完成时间无法解析：${String(rawPlan).trim()}，已置空待人工补`)
    planTime = ''
  }
  rec.plan_finish_time = planTime

  // 场所站点（硬拦截 v2026.11.16.4）：必须精确等于「生产场站 / 施工点」字典规范值（下拉选项），
  // 自由文本 / 简称 / 旧写法一律判为不匹配并整表拒绝。
  let rawLocation = getVal('location')
  if (ctx.dd) {
    if (!rawLocation) {
      errors.push('场所站点为空：必须从下拉选择「生产场站/施工点」的规范值')
      dictMismatches.push({ field: '场所站点', raw: '', suggests: [], reason: 'empty' })
    } else {
      const mLoc = strictMatch(rawLocation, ctx.dd.location)
      if (mLoc.matched) {
        rawLocation = mLoc.value
      } else {
        const sug = strictSuggest(rawLocation, ctx.dd.location)
        errors.push(
          `场所「${rawLocation}」不在「生产场站/施工点」字典规范值内（必须从下拉选择）` +
            (sug.length ? `，规范值可能是：${sug.map((s) => '「' + s + '」').join(' 或 ')}` : '')
        )
        dictMismatches.push({ field: '场所站点', raw: rawLocation, suggests: sug, reason: 'unmatched' })
      }
    }
  }
  rec.location = rawLocation
  rec.rectify_measures = getVal('rectify_measures')

  // 隐患分类（2026-12-08）：软校验——不在字典内保留原值并告警，不阻断导入
  // （老台账该列自由填写，硬拦截会导致整表 DICT_UNMATCH 拒收）
  let rawCategory = getVal('category')
  if (rawCategory && ctx.dd && ctx.dd.category && ctx.dd.category.length) {
    const mCat = strictMatch(rawCategory, ctx.dd.category)
    if (mCat.matched) {
      rawCategory = mCat.value
    } else {
      const sug = strictSuggest(rawCategory, ctx.dd.category)
      warnings.push(
        `隐患分类「${rawCategory}」不在设置项字典内，已保留原值` +
          (sug.length ? `（规范值可能是：${sug.map((s) => '「' + s + '」').join(' 或 ')}）` : '')
      )
    }
  }
  rec.category = rawCategory

  // 场所为硬必填（2026-11-07 业务要求：隐患必须能定位到具体场所/点位）
  if (!rec.location) errors.push('缺少场所')

  // 业务部门 / 业务部门负责人（字典智能匹配，未命中保留原值并告警）
  const rawBizDeptPart = getVal('business_dept')
  const mBizDept = matchDictOption(rawBizDeptPart, bdRows)
  let businessDeptValue = mBizDept.matched ? mBizDept.value : rawBizDeptPart
  if (rawBizDeptPart && !mBizDept.matched) {
    warnings.push(`业务部门未匹配到设置项，已保留原值：${rawBizDeptPart}`)
  }
  rec.business_dept = businessDeptValue

  const mBizHead = matchDictOption(getVal('business_dept_head'), bhRows)
  if (getVal('business_dept_head') && !mBizHead.matched) {
    warnings.push(`业务部门负责人未匹配到设置项，已保留原值：${getVal('business_dept_head')}`)
  }
  rec.business_dept_head = mBizHead.value

  // 是否否决项 / 扣分
  const rawReject = getVal('is_reject_item')
  rec.is_reject_item = /^(是|1|true|yes|对|y)$/i.test(rawReject.trim()) ? 1 : 0
  rec.deduct_score = getVal('deduct_score')

  // 进度 → 状态（D4）
  const progress = getVal('progress')
  const status = mapProgressToStatus(progress)
  rec.progress = progress
  rec.status = status
  rec.rectify_status = status === 'closed' ? '已完成' : status === 'rectifying' ? '整改中' : '未整改'

  // 视频督查导入：录入即自动触发闭环流程，默认已完成整改并自动闭环（无需人工干预）。
  // 需求：所有经视频督查导入的问题，落库时 status='closed' 且 closed_at=NOW()，保证可追溯。
  if (ctx.importType === 'video_supervision') {
    rec.status = 'closed'
    rec.rectify_status = '已完成'
  }

  // 隐患排查项目
  let invItem = getVal('hazard_investigation_item')
  // 视频督查导入：列值为空时默认填「视频督查」（优先于 sheet 名回退；行内已显式填写则保留行内值）
  if (ctx.importType === 'video_supervision') {
    if (!invItem) invItem = '视频督查'
  } else if (sheetNames.length === 1) {
    // 普通导入：单 sheet 优先列值，空回退 sheet 名
    if (!invItem) invItem = sheetName
  } else {
    // 多 sheet：直接取 sheet 名
    invItem = sheetName
  }
  // 隐患排查项目（硬拦截 v2026.11.16.4）：必须精确等于设置项字典规范值（下拉选项）。
  if (ctx.dd) {
    if (!invItem) {
      errors.push('隐患排查项目为空：必须从下拉选择设置项中的规范名称')
      dictMismatches.push({ field: '隐患排查项目', raw: '', suggests: [], reason: 'empty' })
    } else {
      const mItem = strictMatch(invItem, ctx.dd.item)
      if (mItem.matched) {
        invItem = mItem.value
      } else {
        const sug = strictSuggest(invItem, ctx.dd.item)
        errors.push(
          `隐患排查项目「${invItem}」不在设置项字典规范值内（必须从下拉选择）` +
            (sug.length ? `，规范值可能是：${sug.map((s) => '「' + s + '」').join(' 或 ')}` : '')
        )
        dictMismatches.push({ field: '隐患排查项目', raw: invItem, suggests: sug, reason: 'unmatched' })
      }
    }
  }
  rec.hazard_investigation_item = invItem

  rec.description = rawDesc

  // 标准依据：Excel 已填「标准依据」列则优先用之；否则按排查项目（hazard_investigation_item）从问题依据库自动匹配
  const rawBasis = getVal('standard_basis')
  if (rawBasis) {
    rec.standard_basis = rawBasis
  } else if (ctx.basisLib && (rec.hazard_investigation_item || rec.description)) {
    const m = matchStandardBasis(ctx.basisLib, {
      category: rec.hazard_investigation_item,
      description: rec.description,
    })
    rec.standard_basis = m.matched ? m.standard_basis : ''
  } else {
    rec.standard_basis = ''
  }

  // 责任单位解析结果写回（修复 Bug B：unit_name / contractor_unit_id 计算后未落库）
  rec.unit_name = unit_name
  rec.contractor_unit_id = contractor_unit_id

  // 问题来源 + 人员角色明细（导入人员一律 pending，安全员确认绑定后才纳入统计）
  // 2026-12-09：普通导入与视频督查统一走 parseResponsibleCell 解析出的角色（问题类型同样入库）
  rec.source_type = isVideoImport ? 'video' : 'site'
  rec.issue_type = issueType || ''
  rec.persons = personRoles.map((r) => ({
    role_type: r.role_type,
    person_name: r.person_name,
    confirm_status: 'pending',
    remark: '',
    source_type: rec.source_type,
  }))
  // 待做「姓名+单位」未报备判定的姓名（parseWorkbook 末尾统一异步匹配，两种导入都做）
  rec._unreportedNames = personRoles.map((r) => r.person_name)

  return { rec, errors, warnings, unitMismatch, dictMismatches }
}

/**
 * 解析整个工作簿为结构化预览数据（preview / commit 共用，保证两次解析一致）。
 * @returns {Promise<{summary,sheets,rows,mapping,warnings}>}
 */
async function parseWorkbook(buffer, originalname = '', opts = {}) {
  // 导入类型（''=普通台账导入，'video_supervision'=视频督查导入），透传给 cleanRow 做默认值兜底
  const importType = (opts && opts.importType) || ''
  const wb = readWorkbook(buffer, originalname)
  const sheetNames = wb.SheetNames || []

  // 预加载：承包商单位（仅「在册三/四级」，排除退场与历史脏数据）、业务部门 / 负责人字典（智能匹配）
  const [unitRows] = await pool.execute(
    "SELECT id, unit_name, short_name FROM t_contractor_unit WHERE grid_level IN ('三级','四级') AND is_active = 1"
  )
  const unitMap = new Map()
  const unitList = unitRows.map((u) => ({
    id: u.id,
    full: String(u.unit_name ?? '').replace(/\s/g, '').toLowerCase(),
    short: String(u.short_name ?? '').replace(/\s/g, '').toLowerCase(),
    unit_name: u.unit_name,
    norm: normUnit(u.unit_name),
  }))
  unitList.forEach((u) => {
    if (u.full) unitMap.set(u.full, { id: u.id, unit_name: u.unit_name })
  })
  const [bdRows] = await pool.execute("SELECT code,name FROM t_hazard_dict WHERE type='business_dept' AND enabled=1")
  const [bhRows] = await pool.execute("SELECT code,name FROM t_hazard_dict WHERE type='business_dept_head' AND enabled=1")
  // 预载问题依据库（标准依据自动匹配，按排查项目 category 相等）
  const basisLib = await loadBasisLibrary(pool)
  // 预载下拉字典（场所 / 排查项目 / 单位 / 等级），供行级智能归一校验
  const dd = await loadDropdownOptions()

  const sheets = []
  const rows = []
  const warnings = []
  const allNotes = []
  let totalRows = 0
  let valid = 0
  let error = 0
  let skippedClosed = 0
  let firstMapping = {}
  // 场所必填门禁：记录是否有 sheet 识别到「场所」列、以及非空场所单元格数
  let locationColumnSeen = false
  let locationFilled = 0

  for (const sheetName of sheetNames) {
    const ws = wb.Sheets[sheetName]
    if (!ws) continue
    // 模板自带的「填写说明」页不参与解析（其正文含列名，会被误判为数据行）
    if (/^(填写说明|填表说明|说明|导入说明|_选项字典)$/.test(String(sheetName).trim())) {
      sheets.push({ sheetName, rowCount: 0, valid: 0, error: 0, skippedClosed: 0, skipped: true })
      continue
    }
    const sheetRows = xlsx.utils.sheet_to_json(ws, { header: 1, defval: '' })
    const headerIdx = locateHeaderRow(sheetRows)
    if (headerIdx < 0) {
      warnings.push(`工作表「${sheetName}」未识别到表头行，已跳过`)
      sheets.push({ sheetName, rowCount: 0, valid: 0, error: 0, skippedClosed: 0 })
      continue
    }
    const headerRow = sheetRows[headerIdx].map((c) => String(c ?? '').trim())
    const { mapping, notes } = buildMapping(headerRow)
    if (mapping.location >= 0) locationColumnSeen = true
    if (!firstMapping || !Object.keys(firstMapping).length) firstMapping = mapping
    if (notes && notes.length) {
      for (const n of notes) {
        if (warnings.length < 100 && !warnings.includes(n)) warnings.push(n)
        if (allNotes.length < 100 && !allNotes.includes(n)) allNotes.push(n)
      }
    }

    const dataRows = sheetRows.slice(headerIdx + 1)
    let sheetValid = 0
    let sheetError = 0
    let sheetSkipped = 0

    for (let i = 0; i < dataRows.length; i++) {
      const row = dataRows[i]
      if (!Array.isArray(row) || row.every((c) => !String(c ?? '').trim())) continue
      if (isSignatureRow(row)) continue

      const rowNo = headerIdx + i + 2 // 1-based 绝对行号
      if (mapping.location >= 0 && String(row[mapping.location] ?? '').trim()) locationFilled++
      const { rec, errors, warnings: rowWarnings, unitMismatch, dictMismatches } = await cleanRow(row, mapping, {
        unitMap, unitList, bdRows, bhRows, sheetName, sheetNames, importType, basisLib, dd,
      })

      let rowStatus
      // 普通导入的「已闭环」行视为历史已闭环，跳过不重复导入；
      // 视频督查导入强制 status='closed' 但需正常落库（自动闭环），故不跳过
      if (rec.status === 'closed' && importType !== 'video_supervision') {
        rowStatus = 'skippedClosed'
        sheetSkipped++
        skippedClosed++
      } else if (errors.length > 0) {
        rowStatus = 'error'
        sheetError++
        error++
      } else {
        rowStatus = 'valid'
        sheetValid++
        valid++
      }

      // 行级警告并入全局（限长避免响应过大）
      if (rowWarnings.length) {
        for (const w of rowWarnings) {
          if (warnings.length < 100 && !warnings.includes(w)) warnings.push(w)
        }
      }

      rows.push({
        index: rows.length,
        sheetName,
        rowNo,
        status: rowStatus,
        data: {
          hazard_investigation_item: rec.hazard_investigation_item,
          unit_name: rec.unit_name,
          contractor_unit_id: rec.contractor_unit_id || null,
          location: rec.location,
          hazard_level: rec.hazard_level,
          category: rec.category || '',
          description: rec.description,
          rectify_measures: rec.rectify_measures,
          responsible_person: rec.responsible_person,
          responsible_phone: rec.responsible_phone,
          plan_finish_time: rec.plan_finish_time,
          status: rec.status,
          business_dept: rec.business_dept,
          business_dept_head: rec.business_dept_head,
          is_reject_item: rec.is_reject_item,
          deduct_score: rec.deduct_score,
          rectify_status: rec.rectify_status,
          standard_basis: rec.standard_basis || '',
          source_type: rec.source_type || '',
          issue_type: rec.issue_type || '',
          persons: rec.persons || [],
        },
        // 视频督查：待做「姓名+单位」未报备判定的姓名（parseWorkbook 末尾统一异步匹配）
        _unreportedNames: rec._unreportedNames || [],
        _dutyUnit: rec.unit_name || '',
        errors,
        warnings: rowWarnings,
        // 责任单位与网格化管理库不一致的明细（整表门禁 UNIT_UNMATCH 用；无差异为 null）
        unitMismatch: unitMismatch || null,
        // 三列硬拦截明细（责任单位/场所/隐患排查项目）
        dictMismatches: dictMismatches || [],
      })
    }

    totalRows += sheetValid + sheetError + sheetSkipped
    sheets.push({
      sheetName,
      rowCount: sheetValid + sheetError + sheetSkipped,
      valid: sheetValid,
      error: sheetError,
      skippedClosed: sheetSkipped,
    })
  }

  // ─── 场所必填门禁（2026-11-07 业务要求）─────────────────────────────────
  // 判定标准：所有 sheet 都没有识别到「场所」列，或识别到了但整列为空 → 整份文件判为不合格，
  // 直接终止（不进入预览/落库），由路由层返回 400 + 模板下载指引，请用户补列后重传。
  if (totalRows > 0 && (!locationColumnSeen || locationFilled === 0)) {
    const err = new Error(
      '导入失败：文件中缺少「场所」列内容（未找到该列，或该列全部为空）。' +
        '隐患录入要求必须填写场所/点位，请先在表格中补充「场所站点」列并逐行填写后重新上传，' +
        '或下载最新导入模板按模板填写。'
    )
    err.code = 'MISSING_LOCATION'
    err.missing = ['场所']
    err.templateUrl = '/api/hazards/import/template'
    throw err
  }

  // ─── 责任单位比对门禁（2026-11-09 业务要求）─────────────────────────────
  // 责任单位必须与「网格化管理」在册单位一致：能唯一匹配的已在 cleanRow 中自动规范化并放行，
  // 此处汇总匹配不上的行，整份文件拒绝导入，并回传明细供前端逐行给出改正建议。
  // 注意：场所门禁（MISSING_LOCATION）优先判定，保持在上方。
  // 逐行收集三列硬拦截明细（责任单位 / 场所站点 / 隐患排查项目）
  const dictMiss = []
  for (const r of rows) {
    for (const m of (r.dictMismatches || [])) {
      dictMiss.push({
        sheetName: r.sheetName,
        rowNo: r.rowNo,
        field: m.field,
        raw: m.raw,
        suggests: m.suggests || [],
        reason: m.reason || 'unmatched',
      })
    }
  }
  if (dictMiss.length > 0) {
    const err = new Error(
      `导入失败：共 ${dictMiss.length} 处字段值不符合数据库规范（责任单位/场所站点/隐患排查项目必须从下拉选择），请改正后重新上传`
    )
    err.code = 'DICT_UNMATCH'
    // 同时保留 UNIT_UNMATCH 别名，兼容旧版前端
    err.mismatches = dictMiss.slice(0, 40)
    err.templateUrl = '/api/hazards/import/template'
    throw err
  }

  // 回显映射（仅返回曾识别到的字段名）
  const echo = {}
  Object.keys(firstMapping).forEach((k) => {
    echo[k] = firstMapping[k] >= 0 ? k : null
  })

  // ─── 视频督查导入：解析 xlsx 内嵌截图锚点（纯内存，快；不传 COS）───
  // 仅在 video_supervision + .xlsx 时启用（设计 §7.3 / D5 / D6）：
  //   ledger / .xls / .csv 走原逻辑，零行为变更。
  let imageStats = null
  let imageBinding = null
  if (importType === 'video_supervision' && /\.xlsx$/i.test(originalname)) {
    try {
      const extracted = await extractImages(buffer, sheetNames)
      const { byRowKey, orphans, warnings: matchWarnings } = matchImagesToRows(
        extracted.images,
        rows
      )
      const perRow = {}
      let matched = 0
      for (const [rowKey, imgs] of byRowKey) {
        perRow[rowKey] = imgs.length
        matched += imgs.length
      }
      imageStats = {
        total: extracted.images.length,
        matched,
        orphan: orphans.length,
        anchorMode: extracted.anchorMode,
        perRow,
      }
      if (matchWarnings.length) {
        for (const w of matchWarnings) {
          if (warnings.length < 100 && !warnings.includes(w)) warnings.push(w)
        }
      }
      if (orphans.length) {
        const msg = `有 ${orphans.length} 张截图未能定位到隐患行，已忽略（不入库）`
        if (warnings.length < 100 && !warnings.includes(msg)) warnings.push(msg)
      }
      imageBinding = { byRowKey, orphans }
    } catch (e) {
      const msg = '截图解析失败（已忽略，不影响隐患导入）：' + (e && e.message ? e.message : '未知错误')
      if (warnings.length < 100 && !warnings.includes(msg)) warnings.push(msg)
      imageStats = { total: 0, matched: 0, orphan: 0, anchorMode: 'none', perRow: {} }
      imageBinding = { byRowKey: new Map(), orphans: [] }
    }
  }

  // 2026-12-08 未报备人员汇总：按「姓名+责任单位」匹配 t_user。
  // 2026-12-09 起普通导入也做（只要行内解析出了责任人），仅提示不阻断。
  let unreportedPersons = []
  {
    try {
      // 逐行匹配（保证单位口径正确）：同一姓名在不同责任单位分别判定
      const seen = new Set()
      for (const r of rows) {
        const names = r._unreportedNames || []
        if (!names.length) continue
        const unit = r._dutyUnit || ''
        const persons = names.map((person_name) => ({ role_type: '', person_name }))
        const m = await matchPersonsReported(persons, unit)
        for (const u of m.unreported) {
          const key = `${u.person_name}|${u.unit_name}`
          if (!seen.has(key)) {
            seen.add(key)
            unreportedPersons.push({ person_name: u.person_name, unit_name: u.unit_name })
          }
        }
      }
      if (unreportedPersons.length) {
        const msg = `存在人员未报备：${unreportedPersons.map((p) => `${p.person_name}${p.unit_name ? '（' + p.unit_name + '）' : ''}`).join('、')}。请核对人员清单报送。`
        if (warnings.length < 100 && !warnings.includes(msg)) warnings.push(msg)
      }
    } catch (e) {
      const msg = '未报备人员校验失败（不影响导入）：' + (e && e.message ? e.message : '未知错误')
      if (warnings.length < 100) warnings.push(msg)
    }
  }

  return {
    summary: { totalSheets: sheetNames.length, totalRows, valid, error, skippedClosed },
    sheets,
    rows,
    mapping: echo,
    warnings,
    notes: allNotes,
    // 2026-12-08 视频督查未报备人员（姓名+责任单位在 t_user 未命中）
    unreportedPersons,
    // 视频督查截图解析结果（普通导入为 null）
    imageStats,
    imageBinding,
  }
}

/**
 * 上传并返回预览（不落库）。
 * @param {Buffer} buffer 文件 buffer
 * @param {object} admin  JWT 解析出的 admin（preview 暂不需要，保留签名一致）
 */
async function previewImport(buffer, admin, opts = {}) {
  // D7：把 originalname 透传下去，parseWorkbook 才能按扩展名判断是否走截图解析
  const parsed = await parseWorkbook(buffer, (opts && opts.originalname) || '', opts)
  return {
    previewToken: 'ignored',
    summary: parsed.summary,
    sheets: parsed.sheets,
    rows: parsed.rows,
    mapping: parsed.mapping,
    warnings: parsed.warnings,
    notes: parsed.notes || [],
    // 2026-12-08 视频督查未报备人员（预览也透传，兼容老前端：不读不报错）
    unreportedPersons: parsed.unreportedPersons || [],
    // 视频督查截图统计（普通导入为 null；老前端不读不报错，向后兼容 §7.9）
    imageStats: parsed.imageStats || null,
  }
}

// 连接级生成下一个隐患编号（事务内使用同一连接，保证一致性）
async function genCode(conn) {
  const year = new Date().getFullYear()
  const [rows] = await conn.execute(
    `SELECT MAX(CAST(SUBSTRING_INDEX(hazard_code, '-', -1) AS UNSIGNED)) AS maxSeq
       FROM t_hazard
      WHERE YEAR(report_time) = ? AND hazard_code LIKE ?`,
    [year, `YH-${year}-%`]
  )
  const maxSeq = Number(rows[0]?.maxSeq || 0)
  return `YH-${year}-${String(maxSeq + 1).padStart(4, '0')}`
}

/**
 * 事务批量落库（仅 valid 行；closed 已跳过；error 不导）。
 * 任一 INSERT 失败 → 整批 ROLLBACK，库零变更。
 * @param {Buffer} buffer
 * @param {object} admin
 * @param {string} filename
 */
async function commitImport(buffer, admin, filename = '', opts = {}) {
  // filename 即 req.file.originalname（multer 传入），用于扩展名判断（D7）
  const parsed = await parseWorkbook(buffer, filename, opts)
  // 视频督查导入：自动闭环，落库时写入 closed_at = 当前时间（录入即闭环，保证可追溯）
  const importType = (opts && opts.importType) || ''
  const videoAutoClosed = importType === 'video_supervision'
  const nowIso = new Date().toISOString().slice(0, 19).replace('T', ' ')
  // D3 修复：保留完整行对象（含 sheetName/rowNo），以便回收 insertId 并关联截图
  const validRowObjs = parsed.rows.filter((r) => r.status === 'valid')
  const failList = parsed.rows
    .filter((r) => r.status !== 'valid')
    .map((r) => ({
      sheetName: r.sheetName,
      rowNo: r.rowNo,
      reason:
        r.status === 'error'
          ? r.errors.join('；') || '校验失败'
          : '已闭环（D3），跳过导入',
    }))

  // 容错策略（D-FIX）：跳过校验错误行，只导入有效行（status === 'valid'）。
  // 已闭环行（skippedClosed）仍不导入，并计入 failList 供日志与前端展示。
  // 不再整批拒绝：error 行进入 failList，valid 行正常落库，库发生有效变更。

  let conn = null
  let inserted = 0
  let failAtRow = null
  // D3：事务内回收 rowKey -> 新隐患 id，供事务提交后截图关联使用
  const rowKeyToHazardId = new Map()
  try {
    conn = await pool.getConnection()
    await conn.beginTransaction()
    const recorderCtx = await resolveRecorderContext(admin)
    // 归属规则缓存（批量导入按 location 自动归属）
    await loadRules()

    const INSERT_SQL = `INSERT INTO t_hazard
        (hazard_code, contractor_unit_id, unit_name, location, center_station_name, gas_station_name, description, standard_basis, hazard_level, issue_type, category,
         rectify_measures, responsible_person,
         plan_finish_time, business_dept, hazard_investigation_item, business_dept_head, source_type, status,
         reported_by, reported_by_name, report_time, photo_url, rectify_status, closed_at,
         recorder_id, recorder_name, recorder_unit_id, recorder_unit_name, deleted_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), ?, ?, ?, ?, ?, ?, ?, NULL)`

    for (const r of validRowObjs) {
      const rec = r.data
      const hazard_code = await genCode(conn)
      const st = resolveStation(rec.location) || { center_station_name: '', gas_station_name: '' }
      const planFinish = rec.plan_finish_time ? rec.plan_finish_time : null
      const [ins] = await conn.execute(INSERT_SQL, [
        hazard_code,
        rec.contractor_unit_id ? Number(rec.contractor_unit_id) : null,
        rec.unit_name || '',
        rec.location || '',
        st.center_station_name,
        st.gas_station_name,
        rec.description || '',
        rec.standard_basis || '',
        rec.hazard_level || '',
        rec.issue_type || '',
        rec.category || '',
        rec.rectify_measures || '',
        rec.responsible_person || '',
        planFinish,
        rec.business_dept || '',
        rec.hazard_investigation_item || '',
        rec.business_dept_head || '',
        rec.source_type || (videoAutoClosed ? 'video' : 'site'),
        rec.status || 'reported',
        admin && admin.id != null ? admin.id : null,
        admin && admin.username ? admin.username : '',
        '',
        rec.rectify_status || '未整改',
        videoAutoClosed ? nowIso : null,
        recorderCtx.recorder_id,
        recorderCtx.recorder_name,
        recorderCtx.recorder_unit_id,
        recorderCtx.recorder_unit_name,
      ])
      // ★ 回收 insertId，按 rowKey 关联（与 parseWorkbook 的 rowNo 同基准 §7.1）
      rowKeyToHazardId.set(`${r.sheetName}#${r.rowNo}`, ins.insertId)

      // 人员角色明细：导入人员默认 pending，必须由安全员人工绑定后才计入重点关注人员
      if (Array.isArray(rec.persons) && rec.persons.length) {
        await insertPersonRows(conn, ins.insertId, rec.persons)
      }
      inserted++
    }

    // 写导入日志
    const [logRes] = await conn.execute(
      `INSERT INTO t_import_log (filename, total_rows, success_rows, fail_rows, fail_detail, imported_by)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [
        filename || '',
        parsed.summary.totalRows,
        inserted,
        failList.length,
        JSON.stringify(failList),
        admin && admin.id != null ? admin.id : 0,
      ]
    )

    await conn.commit()

    // ★ 事务已提交；以下截图上传 + 落库失败绝不回退隐患（弱一致 / 尽力而为，设计 §3.5）。
    // 隐患成功导入是主价值，截图可后续用现有 POST /api/hazard/photo/upload 手工补。
    let photoResult = { uploaded: 0, failed: 0, orphan: 0, warnings: [] }
    try {
      if (parsed.imageBinding && parsed.imageBinding.byRowKey && parsed.imageBinding.byRowKey.size > 0) {
        const r = await uploadAndBind(
          parsed.imageBinding.byRowKey,
          rowKeyToHazardId,
          { orphan: parsed.imageStats ? parsed.imageStats.orphan : 0 }
        )
        photoResult = {
          uploaded: r.uploaded,
          failed: r.failed,
          orphan: r.orphan,
          warnings: r.warnings,
        }
      } else if (parsed.imageStats) {
        photoResult.orphan = parsed.imageStats.orphan || 0
      }
    } catch (e) {
      photoResult = {
        uploaded: 0,
        failed: 0,
        orphan: parsed.imageStats ? parsed.imageStats.orphan : 0,
        warnings: ['截图关联失败（不影响隐患导入）：' + (e && e.message ? e.message : '未知错误')],
      }
    }

    return {
      importLogId: logRes.insertId,
      summary: {
        total: parsed.summary.totalRows,
        inserted,
        error: parsed.summary.error,
        skippedClosed: parsed.summary.skippedClosed,
      },
      failList,
      warnings: parsed.warnings,
      rollback: false,
      // 2026-12-08 视频督查未报备人员（仅汇总告警，不阻断导入）
      unreportedPersons: parsed.unreportedPersons || [],
      // 视频督查截图关联结果（普通导入为 {uploaded:0,...}，向后兼容 §7.9）
      photoResult,
    }
  } catch (e) {
    failAtRow = e && e.rowNo != null ? e.rowNo : null
    try {
      if (conn) await conn.rollback()
    } catch (_) {
      /* 忽略回滚异常 */
    }
    const err = new Error('导入失败，已整批回退，库未变更。原因：' + (e && e.message ? e.message : '未知错误'))
    err.rollback = true
    err.failAtRow = failAtRow
    err.original = e
    // 门禁拒绝（err.rejected）由本函数上方的 throw 直接抛出到路由层 catch，
    // 不会进入此事务回退分支；此分支仅处理真实的 DB 事务异常。
    throw err
  } finally {
    if (conn) conn.release()
  }
}

/**
 * 生成标准导入模板（三 sheet：隐患导入模板 + 填写说明 + 隐藏字典表 _选项字典）。
 * 2026-11-16：场所站点 / 责任单位 / 隐患排查项目 / 隐患等级 四列改为 Excel 单元格下拉，
 * 选项取自系统设置（生产场站、施工点、隐患排查项目、网格化在册单位、隐患等级），
 * 与导入校验共用 loadDropdownOptions，保证模板下拉与校验口径一致。
 * SheetJS 社区版不支持写 dataValidations，故生成后用 adm-zip 注入 XML。
 * @param {object} options 可选：已加载的下拉选项（省略则内部查询）
 * @returns {Promise<Buffer>} xlsx buffer
 */
async function generateTemplate(options = null) {
  const dd = options || await loadDropdownOptions()
  const headers = [
    '隐患排查项目', '责任单位', '场所站点', '隐患分类', '隐患等级', '问题描述',
    '整改措施', '整改责任人', '责任人电话', '计划完成时间', '业务归口',
    '业务部门负责人', '是否否决项', '扣分', '初始状态', '标准依据',
    // 2026-12-08 视频督查：问题类型（下拉）+ 问题责任人（一格多行「角色：姓名」）
    // 旧版「违章人姓名 / 监护人姓名 / 带班人姓名」三列已从模板移除，人员统一写进「问题责任人」。
    '问题类型', '问题责任人',
  ]
  // 两行示例：第 1 行违章问题（三类人员），第 2 行隐患问题（网格员 / 网格长）
  const sampleViolation = [
    dd.item[0] || '现场检查', dd.unit[0] || '', dd.location[0] || '',
    (dd.category && dd.category[0]) || '设备设施',
    dd.level.find((x) => /一般/.test(x)) || '一般隐患',
    '示例：阀门法兰渗漏，需更换密封垫', '更换密封垫，紧固螺栓', '田海川',
    '13800000000', '2026-07-20', '', '', '否', '', '整改中',
    '（可选：留空则按「隐患排查项目」自动匹配依据库）',
    '违章问题', '违章人：王洪明\n监护人：王洪明\n带班人：刁俊彦',
  ]
  const sampleHazard = [
    dd.item[1] || dd.item[0] || '现场检查', dd.unit[1] || dd.unit[0] || '', dd.location[1] || dd.location[0] || '',
    (dd.category && dd.category[1]) || (dd.category && dd.category[0]) || '设备设施',
    dd.level.find((x) => /一般/.test(x)) || '一般隐患',
    '示例：井口防护罩未安装固定', '补装防护罩并紧固螺栓', '张三',
    '13900000000', '2026-07-25', '', '', '否', '', '整改中',
    '',
    '隐患问题', '网格员：**\n网格长：**',
  ]
  const ws = xlsx.utils.aoa_to_sheet([headers, sampleViolation, sampleHazard])
  ws['!cols'] = headers.map((h) => ({ wch: h === '问题描述' || h === '整改措施' || h === '问题责任人' ? 34 : Math.max(12, h.length * 2 + 4) }))

  const wb = xlsx.utils.book_new()
  xlsx.utils.book_append_sheet(wb, ws, '隐患导入模板')

  // 填写说明页：明确必填列与下拉用法
  const guide = [
    ['列名', '是否必填', '填写说明'],
    ['场所站点', '必填（★）', '必须从单元格下拉选择「生产场站 / 施工点」之一，如「马101TNB」「马305-2HTNB」。缺列或整列为空时整份文件会被拒绝导入。'],
    ['问题描述', '必填（★）', '隐患的具体表现，一行一条，不要合并单元格。'],
    ['整改责任人', '必填（★）', '可多人，用「、」分隔。'],
    ['隐患排查项目', '建议填', '必须从单元格下拉选择设置项中的规范名称；决定标准依据自动匹配。'],
    ['责任单位', '必填（★）', '必须从单元格下拉选择「网格化管理」在册三/四级单位全称；填写其它值会被拒绝导入并给出建议。'],
    ['隐患等级', '选填', '必须从单元格下拉选择，当前仅「重大隐患 / 一般隐患」两级；留空按「一般隐患」处理。'],
    ['隐患分类', '选填', '从单元格下拉选择（设备设施 / 电气 / 仪表自动化 / 消防 / 特种设备 / 作业行为 / 安全管理 / 环境保护 / 其他）；选项可在「隐患设置 → 隐患分类」维护。不在字典内的值不会拒绝导入，会保留原值并给出提示。'],
    ['计划完成时间', '建议填', '支持 2026-07-20 / 2026年7月20日 等写法；无法解析时置空并提示。'],
    ['业务归口 / 业务部门负责人', '选填', '按系统字典智能匹配，未命中保留原值。'],
    ['整改进度 / 初始状态', '选填', '填写「已整改/已闭环」的行视为历史闭环，导入时自动跳过。'],
    ['标准依据', '选填', '留空则按「隐患排查项目」自动匹配依据库。'],
    ['问题类型', '视频督查必填 / 普通导入选填', '从下拉选择「违章问题」或「隐患问题」。违章问题对应：违章人/监护人/带班人；隐患问题对应：网格员/网格长。普通导入（现场检查台账）填了同样会入库；留空则按「问题责任人」里出现的角色自动推断，两种都没有就留空。'],
    ['问题责任人', '视频督查必填 / 普通导入选填', '一格内多行填写，每行「角色：姓名」。违章问题示例：违章人：王洪明（换行）监护人：王洪明（换行）带班人：刁俊彦；隐患问题示例：网格员：**（换行）网格长：**（** 需替换为真实姓名）。也支持分号分隔、多条挤在同一行。系统按角色分别入库，并核对「姓名+责任单位」是否已在人员清单报送；未报备的会在导入结果中汇总提示（不阻断导入）。普通导入缺人员不报错，可后续在隐患详情补录。'],
    ['（旧三列）违章人姓名/监护人姓名/带班人姓名', '已取消', '新版模板不再有这三列，人员统一写进「问题责任人」。历史旧表仍可导入：没有「问题责任人」列时，系统会自动回退读取这三列。'],
    ['', '', ''],
    ['重要', '', '表内下拉选项来自系统设置；若下拉为空或需更新，请到对应设置页维护后，重新下载本模板。'],
    ['说明', '', '每个 sheet 的第一行须为表头；sheet 名视为「隐患排查项目」时以表内该列为准。'],
    ['说明', '', '本模板由系统「隐患闭环 → 隐患录入 → 批量导入 → 下载标准模板」生成，请勿增删列名。'],
  ]
  const ws2 = xlsx.utils.aoa_to_sheet(guide)
  ws2['!cols'] = [{ wch: 26 }, { wch: 12 }, { wch: 78 }]
  xlsx.utils.book_append_sheet(wb, ws2, '填写说明')

  // 隐藏字典 sheet：A=隐患排查项目 B=责任单位 C=场所站点 D=隐患等级 E=隐患分类
  const catList = dd.category || []
  const cols = [dd.item, dd.unit, dd.location, dd.level, catList]
  const dictAoa = [['隐患排查项目', '责任单位', '场所站点', '隐患等级', '隐患分类']]
  const maxLen = Math.max(...cols.map((c) => c.length), 1)
  for (let i = 0; i < maxLen; i++) dictAoa.push(cols.map((c) => c[i] || ''))
  const ws3 = xlsx.utils.aoa_to_sheet(dictAoa)
  ws3['!cols'] = [{ wch: 26 }, { wch: 38 }, { wch: 24 }, { wch: 14 }, { wch: 16 }]
  xlsx.utils.book_append_sheet(wb, ws3, '_选项字典')

  const raw = xlsx.write(wb, { type: 'buffer', bookType: 'xlsx' })
  const zip = new AdmZip(raw)

  // definedNames：指向隐藏字典表各列数据区（第2行起）
  const dnDefs = [
    ['DD_ITEM', 1, dd.item.length],
    ['DD_UNIT', 2, dd.unit.length],
    ['DD_LOCATION', 3, dd.location.length],
    ['DD_LEVEL', 4, dd.level.length],
  ]
  if (catList.length) dnDefs.push(['DD_CATEGORY', 5, catList.length])
  const definedNamesXml = '<definedNames>' + dnDefs
    .map(([nm, col, n]) => `<definedName name="${nm}">'_选项字典'!$${colLetter(col)}$2:$${colLetter(col)}$${Math.max(2, n + 1)}</definedName>`)
    .join('') + '</definedNames>'

  let workbookXml = zip.readAsText('xl/workbook.xml')
  if (!/<\/sheets>/.test(workbookXml)) throw new Error('workbook.xml 缺少 </sheets>')
  workbookXml = workbookXml.replace('</sheets>', '</sheets>' + definedNamesXml)
  // 隐藏字典 sheet
  if (!/<sheet name="_选项字典"/.test(workbookXml)) throw new Error('workbook.xml 缺少 _选项字典 sheet')
  workbookXml = workbookXml.replace(/(<sheet name="_选项字典"[^>]*?)(\/>)/, '$1 state="hidden"$2')
  zip.updateFile('xl/workbook.xml', Buffer.from(workbookXml, 'utf8'))

  // dataValidations：A/B/C/D/E 五列字典下拉 + Q 列问题类型内联下拉，第 2~1200 行
  const rules = [
    ['A', 'DD_ITEM', '请从下拉选择「隐患排查项目」'],
    ['B', 'DD_UNIT', '请从下拉选择「责任单位」（网格化在册单位）'],
    ['C', 'DD_LOCATION', '请从下拉选择「场所站点」（生产场站/施工点）'],
    ['E', 'DD_LEVEL', '请从下拉选择「隐患等级」'],
    // 2026-12-08 视频督查问题类型（Q列，内联列表，不依赖字典表）
    ['Q', '"违章问题,隐患问题"', '请从下拉选择「违章问题」或「隐患问题」'],
  ]
  // 隐患分类（D列）：字典为空时不注入下拉，避免出现空下拉误导用户
  if (catList.length) rules.push(['D', 'DD_CATEGORY', '请从下拉选择「隐患分类」'])
  const dvXml = '<dataValidations count="' + rules.length + '">' + rules
    .map(([col, nm, tip]) => `<dataValidation type="list" allowBlank="1" showInputMessage="1" showErrorMessage="1" errorTitle="取值不在字典内" error="${xmlEscape(tip)}" promptTitle="规范录入" prompt="${xmlEscape(tip)}" sqref="${col}2:${col}1200"><formula1>${nm}</formula1></dataValidation>`)
    .join('') + '</dataValidations>'
  let sheet1 = zip.readAsText('xl/worksheets/sheet1.xml')
  if (!/<\/sheetData>/.test(sheet1)) throw new Error('sheet1.xml 缺少 </sheetData>')
  sheet1 = sheet1.replace('</sheetData>', '</sheetData>' + dvXml)
  zip.updateFile('xl/worksheets/sheet1.xml', Buffer.from(sheet1, 'utf8'))

  return zip.toBuffer()
}

module.exports = {
  generateTemplate,
  loadDropdownOptions,
  previewImport,
  commitImport,
  // 导出纯函数便于单元测试 / 复用
  parseDate,
  normalizeLevel,
  matchDictOption,
  mapProgressToStatus,
  resolveUnit,
  normUnit,
  suggestUnits,
  buildMapping,
  editDistance,
}

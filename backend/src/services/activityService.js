/**
 * 承包商安全活动 · 公共服务层
 *
 * 关键设计：管理员上传的「标准表」格式每期不同 → 系统不写死列名，
 * 而是在创建期次时解析出 columns_json = { columns, headerRowIndex, templateRows }：
 *   - columns        标准表列头（动态列定义）
 *   - templateRows   标准表原始数据行（下发问题库，用于识别「未修改行」）
 * 承包商回填上传时，按 columns 定位表头，逐行读取；跳过全空行、跳过与
 * templateRows 完全一致的行（即各队上传完整清单但只填了几行的情况）。
 * 汇总时按 columns 列序把全部单位的明细 UNION 成一张表。
 */
const xlsx = require('xlsx')

// ─── 单元格/表头清洗 ───────────────────────────────────────────────────────
/**
 * 日期样式文本归一化：把各队五花八门的日期写法统一成 YYYY-MM-DD。
 *
 * 背景：承包商回填的表格里，「整改（计划）完成时间」这类日期列，
 * 一部分是 Excel 真正的日期单元格（SheetJS 按单元格格式输出成 11/9/26），
 * 一部分是手打文本（2026.11.8），导出后会混在一列里，很难看也很难排序。
 *
 * 只识别「整格就是一个日期」的情况，命中才转换，否则原样返回：
 *   A) 年前置：2026.11.8 / 2026-11-8 / 2026/11/8 / 2026年11月8日（允许尾部 00:00:00）
 *   B) Excel 美式：11/9/26、11/9/2026（只认斜杠，避免把条款号 2.5.10 误判成日期）
 */
function normDateText(s) {
  if (!s || typeof s !== 'string') return s
  const t = s.trim()
  // 太长的肯定不是纯日期，先挡掉，省得白跑正则
  if (t.length > 24) return s

  let y, m, d
  let mm = t.match(/^(\d{4})[.\-/年](\d{1,2})[.\-/月](\d{1,2})日?(?:\s+00:00(?::00)?)?$/)
  if (mm) {
    y = Number(mm[1]); m = Number(mm[2]); d = Number(mm[3])
  } else {
    mm = t.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/)
    if (!mm) return s
    let a = Number(mm[1]); let b = Number(mm[2]); const yy = Number(mm[3])
    // 11/9/26 这类默认「月/日/年」；若第一段 >12 说明是「日/月/年」写法
    if (a > 12 && b <= 12) { const tmp = a; a = b; b = tmp }
    m = a; d = b
    y = yy < 100 ? (yy <= 79 ? 2000 + yy : 1900 + yy) : yy
  }
  if (!(m >= 1 && m <= 12) || !(d >= 1 && d <= 31) || y < 1900 || y > 2999) return s
  const p = (n) => String(n).padStart(2, '0')
  return `${y}-${p(m)}-${p(d)}`
}

function cleanCell(v) {
  if (v === null || v === undefined) return ''
  if (v instanceof Date) return fmtDT(v).slice(0, 10)
  const s = String(v).replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim()
  return normDateText(s)
}

/**
 * 日期统一展示（避免 mysql2 Date → JSON UTC 字符串导致的 8 小时偏移）。
 * Date 对象按 Node 本地时区取墙上时间（与 mysql2 timezone=local 的解释一致）；
 * 已是 'YYYY-MM-DD HH:mm:ss' 的字符串直接截断；ISO 串按本地时区还原。
 */
function fmtDT(v, withSec = true) {
  if (!v) return ''
  const p = (n) => String(n).padStart(2, '0')
  const fromDate = (d) => `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}${withSec ? ':' + p(d.getSeconds()) : ''}`
  if (v instanceof Date) return fromDate(v)
  const s = String(v)
  if (/^\d{4}-\d{2}-\d{2} /.test(s)) return s.slice(0, withSec ? 19 : 16)
  const d = new Date(s)
  if (Number.isNaN(d.getTime())) return s.slice(0, withSec ? 19 : 16)
  return fromDate(d)
}
function cleanHeader(v) {
  return cleanCell(v).replace(/\s/g, '')
}

/** 探测表头行：前 12 行里找「文本列最多 + 含表头关键词」的一行 */
function detectHeaderRow(aoa) {
  const limit = Math.min(aoa.length, 12)
  let best = -1
  let bestScore = 0
  for (let i = 0; i < limit; i++) {
    const row = (aoa[i] || []).map(cleanHeader).filter(Boolean)
    if (row.length < 2) continue
    const joined = row.join('|')
    let score = row.length
    if (/序号|编号|序/.test(joined)) score += 5
    if (/问题|描述|内容|单位|时间|责任|专业|要素|整改|验收|程度|排查/.test(joined)) score += 3
    if (row.every((c) => /^\d+$/.test(c))) score -= 8
    if (score > bestScore) { bestScore = score; best = i }
  }
  return best
}

/** 列名去重（同名追加序号），返回 [{ key, label }] */
function normalizeColumns(rawHeaders) {
  const used = {}
  return rawHeaders.map((h, i) => {
    let label = cleanHeader(h) || `列${i + 1}`
    if (used[label]) { used[label] += 1; label = `${label}(${used[label]})` }
    else used[label] = 1
    return { key: label, label }
  })
}

/**
 * 解析管理员上传的标准表
 * @returns {{ columns: string[], headerRowIndex: number, templateRows: string[][] }}
 */
function parseStandardWorkbook(buffer) {
  const wb = xlsx.read(buffer, { type: 'buffer', cellDates: true })
  const ws = wb.Sheets[wb.SheetNames[0]]
  if (!ws) throw new Error('标准表没有可读取的工作表')
  const aoa = xlsx.utils.sheet_to_json(ws, { header: 1, defval: '', raw: false })
  if (!aoa.length) throw new Error('标准表为空')

  const headerRowIndex = detectHeaderRow(aoa)
  if (headerRowIndex < 0) throw new Error('未能识别标准表表头行，请检查文件格式')

  const raw = aoa[headerRowIndex] || []
  // 去掉尾部空列
  let last = raw.length - 1
  while (last >= 0 && !cleanHeader(raw[last])) last -= 1
  const headers = raw.slice(0, last + 1)
  if (headers.length < 2) throw new Error('标准表列数不足（至少需要 2 列）')
  const columns = normalizeColumns(headers).map((c) => c.key)

  const templateRows = []
  for (let i = headerRowIndex + 1; i < aoa.length; i++) {
    const arr = []
    for (let j = 0; j < columns.length; j++) arr.push(cleanCell((aoa[i] || [])[j]))
    if (arr.some(Boolean)) templateRows.push(arr)
  }
  return { columns, headerRowIndex, templateRows }
}

/** 把一行数组规整成固定长度字符串数组 */
function normalizeRow(arr, n) {
  const out = []
  for (let i = 0; i < n; i++) out.push(cleanCell((arr || [])[i]))
  return out
}

/**
 * 解析承包商回填的 Excel
 * @param {Buffer} buffer
 * @param {{ columns, headerRowIndex, templateRows }} def 标准表定义
 * @returns {{ rows: object[], skipped: number, headerMatched: boolean }}
 */
function parseFilledWorkbook(buffer, def) {
  const wb = xlsx.read(buffer, { type: 'buffer', cellDates: true })
  const ws = wb.Sheets[wb.SheetNames[0]]
  if (!ws) throw new Error('上传文件没有可读取的工作表')
  const aoa = xlsx.utils.sheet_to_json(ws, { header: 1, defval: '', raw: false })

  const columns = def.columns || []
  const n = columns.length
  // 定位表头行：优先按列名全匹配，退化为关键词探测
  let headerIdx = -1
  for (let i = 0; i < Math.min(aoa.length, 15); i++) {
    const row = (aoa[i] || []).map(cleanHeader)
    const hit = columns.filter((c) => row.includes(c)).length
    if (hit >= Math.max(2, Math.ceil(n * 0.6))) { headerIdx = i; break }
  }
  const headerMatched = headerIdx >= 0
  if (headerIdx < 0) headerIdx = detectHeaderRow(aoa)
  if (headerIdx < 0) throw new Error('未能定位填报表头，请下载系统模板后填写再上传')

  // 若上传表的列名与标准表一致（只是顺序不同），建立列映射；否则按位置取
  const upHeaders = (aoa[headerIdx] || []).map(cleanHeader)
  const colMap = columns.map((c, idx) => {
    const at = upHeaders.indexOf(c)
    return at >= 0 ? at : idx
  })

  const tplSet = new Set((def.templateRows || []).map((r) => normalizeRow(r, n).join('\u0001')))
  const rows = []
  let skipped = 0
  for (let i = headerIdx + 1; i < aoa.length; i++) {
    const raw = aoa[i] || []
    const arr = colMap.map((at) => cleanCell(raw[at]))
    if (!arr.some(Boolean)) { skipped += 1; continue }
    // 与标准表原始问题库完全一致 = 该队没填这一行 → 跳过
    if (tplSet.has(arr.join('\u0001'))) { skipped += 1; continue }
    // 表头重复行（各队复制粘贴时会带）→ 跳过
    if (columns.filter((c, idx) => arr[idx] === c).length >= Math.max(2, Math.ceil(n * 0.6))) { skipped += 1; continue }
    const obj = {}
    columns.forEach((c, idx) => { obj[c] = arr[idx] })
    // 未排查出问题（自查问题列写「无」类占位值）→ 不添加排查记录
    if (isNoProblemRow(obj, def)) { skipped += 1; continue }
    rows.push(obj)
  }
  return { rows, skipped, headerMatched }
}

/** 生成「下发标准表」（表头 + 原始问题库行），供承包商对照填写 */
function buildTemplateWorkbook(def, title) {
  const aoa = []
  if (title) aoa.push([title])
  aoa.push(def.columns)
  ;(def.templateRows || []).forEach((r) => aoa.push(r))
  const ws = xlsx.utils.aoa_to_sheet(aoa)
  ws['!cols'] = def.columns.map((c) => ({ wch: Math.min(46, Math.max(12, c.length * 2 + 8)) }))
  const wb = xlsx.utils.book_new()
  xlsx.utils.book_append_sheet(wb, ws, '排查填报')
  return xlsx.write(wb, { type: 'buffer', bookType: 'xlsx' })
}

/** 生成「空白填报模板」（仅表头），供在线/线下少量填报 */
function buildBlankWorkbook(def, title) {
  return buildTemplateWorkbook({ columns: def.columns, templateRows: [] }, title)
}

/**
 * 汇总导出：所有单位明细 UNION 成一张表，追加系统列
 * @param {Array} rows [{ unit_name, grid_l2, uploader_name, submitted_at, source, row_json }]
 */
function buildSummaryWorkbook(def, rows, periodTitle) {
  const columns = def.columns || []
  const sysCols = ['填报单位', '二级板块', '上报人', '上报时间', '来源']
  const header = [...sysCols, ...columns]
  const aoa = []
  if (periodTitle) aoa.push([`${periodTitle} · 类比排查汇总表`])
  aoa.push(header)
  rows.forEach((r) => {
    let obj = {}
    try { obj = typeof r.row_json === 'string' ? JSON.parse(r.row_json || '{}') : (r.row_json || {}) } catch (e) { obj = {} }
    aoa.push([
      r.unit_name || '', r.grid_l2 || '', r.uploader_name || '',
      fmtDT(r.submitted_at),
      r.source === 'import' ? '表格回填' : (r.source === 'online' ? '在线补录' : '表单录入'),
      ...columns.map((c) => cleanCell(obj[c])),
    ])
  })
  const ws = xlsx.utils.aoa_to_sheet(aoa)
  ws['!cols'] = header.map((c) => ({ wch: Math.min(50, Math.max(12, String(c).length * 2 + 8)) }))
  const wb = xlsx.utils.book_new()
  xlsx.utils.book_append_sheet(wb, ws, '汇总')
  return xlsx.write(wb, { type: 'buffer', bookType: 'xlsx' })
}

// ─── 「按上传的原表格式」汇总导出 ───────────────────────────────────────────
/**
 * 背景：管理端上传的标准表通常是一张带红头标题、填报单位行、合并单元格、
 * 边框字体列宽的正式表格。原来的汇总导出另起炉灶（标题+5 个系统列+数据），
 * 和原表对不上，导出来还得再排版一次。
 *
 * 这里的做法：直接拿**上传的那张标准表**当模板，只把表头以下的数据行换掉，
 * 其余（工作表名、标题、填报单位行、表头换行、边框、字体、列宽、行高、
 * 合并单元格、冻结）一概不动，因此导出件与上传件版式完全一致。
 * 用 adm-zip 改 sheet XML 而不是 SheetJS 重写工作簿 —— 社区版 SheetJS
 * 写出时会丢掉全部样式（实测 styles.xml 从 2570 字节缩到 1114 字节）。
 */
function colLetter(n) {
  let s = ''
  let x = n + 1
  while (x > 0) { const r = (x - 1) % 26; s = String.fromCharCode(65 + r) + s; x = Math.floor((x - 1) / 26) }
  return s
}
function escXml(v) {
  // 过滤 XML 1.0 非法控制字符（Excel 遇到会直接报「文件已损坏」）
  return String(v)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}
/**
 * 重建 sheet XML 里的 <mergeCells>：
 *  - 保留 endRow <= headerNo 的前置区合并（红头标题、表头跨列等）
 *  - 丢弃落在数据区的旧合并（汇总后行数变了，旧合并区会错位）
 *  - 追加本次汇总的垂直合并块（extraMerges，r 相对数据区首行）
 * 若新旧都没有合并，直接清掉 <mergeCells> 节点。
 */
function replaceMergeCells(xml, headerNo, extraMerges) {
  const refs = []
  const old = /<mergeCells\b[^>]*\/>|<mergeCells\b[^>]*>([\s\S]*?)<\/mergeCells>/.exec(xml)
  if (old && old[1]) {
    const re = /<mergeCell\b[^>]*\bref="([A-Z]+\d+):([A-Z]+\d+)"[^>]*\/?>/g
    let m
    while ((m = re.exec(old[1]))) {
      const endRow = Number((/(\d+)$/.exec(m[2]) || [])[1] || 0)
      if (endRow <= headerNo) refs.push(`${m[1]}:${m[2]}`)
    }
  }
  ;(extraMerges || []).forEach((mg) => {
    const r1 = headerNo + 1 + (mg.s.r || 0)
    const r2 = headerNo + 1 + (mg.e.r || 0)
    if (mg.s.c === mg.e.c && r1 === r2) return
    refs.push(`${colLetter(mg.s.c)}${r1}:${colLetter(mg.e.c)}${r2}`)
  })
  const node = refs.length
    ? `<mergeCells count="${refs.length}">${refs.map((r) => `<mergeCell ref="${r}"/>`).join('')}</mergeCells>`
    : ''
  return xml.replace(/<mergeCells\b[^>]*\/>|<mergeCells\b[^>]*>[\s\S]*?<\/mergeCells>/, () => node)
}

/** 从一行 <row> 里抽 { 列字母: 样式号 s } */
function rowCellStyles(rowXml) {
  const map = {}
  const re = /<c\b[^>]*\sr="([A-Z]+)\d+"([^>]*)/g
  let m
  while ((m = re.exec(rowXml || ''))) {
    const s = /\bs="(\d+)"/.exec(m[2] || '')
    if (s) map[m[1]] = s[1]
  }
  return map
}

/**
 * @param {Buffer} templateBuffer 管理员上传的标准表原文件
 * @param {{columns:string[],headerRowIndex:number}} def
 * @param {Array} rows 汇总行（含 row_json）
 * @returns {Buffer} 与上传件同版式的 xlsx
 */
/**
 * 把给定的数据行写回「上传的标准表」模板：只换表头以下的数据行，
 * 标题/填报单位行/表头换行/边框/字体/列宽/行高/合并单元格/冻结一概不动。
 * 这是原版式导出的公共底座：明细平铺、按问题汇总、按单位汇总共用。
 * @param {Buffer} templateBuffer 管理员上传的标准表原文件
 * @param {{columns:string[],headerRowIndex:number}} def
 * @param {string[][]} bodyRows 与 def.columns 等长的二维数组
 */
/** 判断 OLE2 复合文档（老 .xls / BIFF8）：魔数 D0 CF 11 E0 A1 B1 1A E1 */
function isOle2Xls(buf) {
  return Buffer.isBuffer(buf) && buf.length >= 8 &&
    buf[0] === 0xd0 && buf[1] === 0xcf && buf[2] === 0x11 && buf[3] === 0xe0
}

/** 字符串显示宽度（中文/全角按 2，半角按 1），用于估算列宽与行高 */
function displayWidth(s) {
  let w = 0
  for (const ch of String(s || '')) w += ch.charCodeAt(0) > 255 ? 2 : 1
  return w
}

/**
 * 给 SheetJS 生成的 xlsx 骨架注入「正式表格」样式。
 *
 * 为什么必须自己改 XML：社区版 SheetJS 写不出单元格样式（实测 cellStyles:true
 * 与 false 产物字节数完全一致），且 aoa_to_sheet 对空字符串不生成 <c> 节点，
 * 直接导出会出现边框断线、长文本不换行。这里直接改 styles.xml 追加
 * 「标题 / 表头 / 数据」三种 xf，并重建 sheetData 补齐所有单元格。
 */
function injectXlsxStyles(base, cfg) {
  const AdmZip = require('adm-zip')
  const { outAoa, n, headerNo, colWidths, rowHeights, merges } = cfg
  const zip = new AdmZip(base)
  const sheetEntry = zip.getEntries()
    .map((e) => e.entryName)
    .filter((x) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(x))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))[0]
  if (!sheetEntry) throw new Error('标准表缺少工作表')

  // ── styles.xml：追加字体 / 边框 / 3 个 xf ────────────────────────────
  let styles = zip.readAsText('xl/styles.xml') || ''
  const fontsN = Number((/<fonts\b[^>]*\bcount="(\d+)"/.exec(styles) || [])[1] || 1)
  const bordersN = Number((/<borders\b[^>]*\bcount="(\d+)"/.exec(styles) || [])[1] || 1)
  const xfsN = Number((/<cellXfs\b[^>]*\bcount="(\d+)"/.exec(styles) || [])[1] || 1)
  const fTitle = fontsN, fHeader = fontsN + 1
  const bThin = bordersN
  const sTitle = xfsN, sHeader = xfsN + 1, sBody = xfsN + 2
  const edge = '<left style="thin"><color rgb="FF000000"/></left>' +
    '<right style="thin"><color rgb="FF000000"/></right>' +
    '<top style="thin"><color rgb="FF000000"/></top>' +
    '<bottom style="thin"><color rgb="FF000000"/></bottom><diagonal/>'
  const newXfs =
    `<xf numFmtId="0" fontId="${fTitle}" fillId="0" borderId="${bThin}" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>` +
    `<xf numFmtId="0" fontId="${fHeader}" fillId="0" borderId="${bThin}" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>` +
    `<xf numFmtId="0" fontId="0" fillId="0" borderId="${bThin}" xfId="0" applyBorder="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>`
  styles = styles
    .replace(/(<fonts\b[^>]*\bcount=")(\d+)(")/, (a, p, c, q) => `${p}${Number(c) + 2}${q}`)
    .replace('</fonts>', () => `<font><b/><sz val="14"/><color rgb="FF000000"/><name val="宋体"/><family val="2"/></font><font><b/><sz val="11"/><color rgb="FF000000"/><name val="宋体"/><family val="2"/></font></fonts>`)
    .replace(/(<borders\b[^>]*\bcount=")(\d+)(")/, (a, p, c, q) => `${p}${Number(c) + 1}${q}`)
    .replace('</borders>', () => `<border>${edge}</border></borders>`)
    .replace(/(<cellXfs\b[^>]*\bcount=")(\d+)(")/, (a, p, c, q) => `${p}${Number(c) + 3}${q}`)
    .replace('</cellXfs>', () => `${newXfs}</cellXfs>`)

  // ── sheetN.xml：重建 cols / sheetData / mergeCells / dimension ───────
  let sx = zip.readAsText(sheetEntry)
  const colsXml = `<cols>${colWidths
    .map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>`
  let body = ''
  outAoa.forEach((row, i) => {
    const rNo = i + 1
    const s = i < headerNo - 1 ? sTitle : (i === headerNo - 1 ? sHeader : sBody)
    let cells = ''
    for (let c = 0; c < n; c++) {
      const ref = `${colLetter(c)}${rNo}`
      const v = row[c] || ''
      cells += v === ''
        ? `<c r="${ref}" s="${s}"/>`
        : `<c r="${ref}" s="${s}" t="inlineStr"><is><t xml:space="preserve">${escXml(v)}</t></is></c>`
    }
    body += `<row r="${rNo}" ht="${rowHeights[i]}" customHeight="1" spans="1:${n}">${cells}</row>`
  })
  const mergeXml = merges.length
    ? `<mergeCells count="${merges.length}">${merges
      .map((m) => `<mergeCell ref="${colLetter(m.s.c)}${m.s.r + 1}:${colLetter(m.e.c)}${m.e.r + 1}"/>`).join('')}</mergeCells>`
    : ''
  sx = sx
    .replace(/<dimension\b[^>]*\/>/, () => `<dimension ref="A1:${colLetter(n - 1)}${outAoa.length}"/>`)
    .replace(/<cols\b[^>]*\/>|<cols\b[^>]*>[\s\S]*?<\/cols>/, () => colsXml)
    .replace(/<sheetData\b[^>]*\/>|<sheetData\b[^>]*>[\s\S]*?<\/sheetData>/, () => `<sheetData>${body}</sheetData>`)
    .replace(/<mergeCells\b[^>]*\/>|<mergeCells\b[^>]*>[\s\S]*?<\/mergeCells>/, () => mergeXml)
    // 旧 sqref 指向被替换掉的数据区，且 numberStoredAsText 对新内容无意义
    .replace(/<ignoredErrors\b[^>]*\/>|<ignoredErrors\b[^>]*>[\s\S]*?<\/ignoredErrors>/, '')

  const parts = []
  for (const e of zip.getEntries()) {
    if (e.isDirectory) continue
    let data = e.getData()
    if (e.entryName === 'xl/styles.xml') data = Buffer.from(styles, 'utf8')
    else if (e.entryName === sheetEntry) data = Buffer.from(sx, 'utf8')
    parts.push({ name: e.entryName, data })
  }
  parts.sort((a, b) => (a.name === '[Content_Types].xml' ? -1 : b.name === '[Content_Types].xml' ? 1 : 0))
  return buildZip(parts)
}

/**
 * 老 .xls（OLE2 / BIFF8）原版式导出。
 *
 * 背景：期次 34 下发的标准表是真 .xls。社区版 SheetJS 只能读、写不回
 * （xlsx.write(bookType:'biff8') 抛 TypedPropertyValue unrecognized type 19），
 * 且读 .xls 时字体/边框/列宽全部拿不到（cell.s 全空、!cols 为空），
 * 只有「工作表名 / 红头标题文本 / 表头文本 / 合并单元格 / 行高 / 单元格值」可读。
 * 因此不能像 xlsx 那样做字节级 sheet XML 替换，只能：
 *   读结构 → 重建一张等效 xlsx（保留工作表名、红头标题行、表头行、
 *   前置区合并单元格、前置行行高、原列序）→ 注入列宽/边框/自动换行/表头加粗。
 * 输出为 .xlsx；若需 100% 保留原 .xls 的像素级版式，把标准表另存为 .xlsx
 * 重新上传即可自动走 applyBodyRowsToTemplate 的字节级保真路径。
 */
function applyBodyRowsToXls(templateBuffer, def, bodyRows, extraMerges) {
  const wb = xlsx.read(templateBuffer, { type: 'buffer', cellDates: true })
  const sheetName = wb.SheetNames[0]
  const ws = wb.Sheets[sheetName]
  if (!ws) throw new Error('标准表缺少工作表')
  const aoa = xlsx.utils.sheet_to_json(ws, { header: 1, defval: '', raw: false })
  const columns = def.columns || []
  const n = columns.length
  if (!n) throw new Error('标准表未解析出列定义')
  const headerNo = Number(def.headerRowIndex || 0) + 1

  // 前置行（含表头）原样保留，宽度规整到 n（老表右侧常有空白占位列）
  const headAoa = []
  for (let r = 0; r < headerNo; r++) {
    const src = aoa[r] || []
    const arr = []
    for (let c = 0; c < n; c++) arr.push(cleanCell(src[c]))
    headAoa.push(arr)
  }
  const bodies = bodyRows.map((r) => {
    const arr = []
    for (let c = 0; c < n; c++) arr.push(String(r[c] == null ? '' : r[c]))
    return arr
  })
  const outAoa = headAoa.concat(bodies)

  // 合并：只保留完全落在前置区的（数据行数已变，数据区竖合并会错位）
  const merges = (ws['!merges'] || [])
    .filter((m) => m && m.s && m.e && m.s.r < headerNo && m.e.r < headerNo)
    .map((m) => ({
      s: { r: m.s.r, c: Math.min(m.s.c, n - 1) },
      e: { r: m.e.r, c: Math.min(m.e.c, n - 1) },
    }))
    .filter((m) => m.s.c <= m.e.c && m.s.r <= m.e.r)
  // 追加本次汇总的垂直合并块（extraMerges 的 r 相对数据区首行 → 转成绝对 0-based 行号）
  ;(extraMerges || []).forEach((mg) => {
    const s = headerNo + (mg.s.r || 0)
    const e = headerNo + (mg.e.r || 0)
    merges.push({ s: { r: s, c: mg.s.c }, e: { r: e, c: mg.e.c } })
  })

  // 列宽：按列名 + 各列内容估算（中文按 2 个宽度单位），汇总列自然撑宽。
  // 只按数据行估算 —— 红头标题合并整行、文字很长，若参与会把「序号」列也撑宽。
  const colWidths = columns.map((c, i) => {
    let max = displayWidth(c) + 4
    bodies.forEach((row) => {
      String(row[i] || '').split('\n').forEach((line) => {
        max = Math.max(max, Math.min(88, displayWidth(line) + 2))
      })
    })
    return Math.min(88, Math.max(9, max))
  })

  // 行高：前置区沿用原行高；数据区按「显式换行 + 按列宽估算折行」取大者
  const origRows = ws['!rows'] || []
  const rowHeights = outAoa.map((row, i) => {
    if (i < headerNo) {
      const o = origRows[i]
      return o && (o.hpt || o.hpx) ? Number(o.hpt || o.hpx) : 26
    }
    let lines = 1
    row.forEach((v, c) => {
      const s = String(v || '')
      const width = Math.max(8, colWidths[c] || 20)
      lines = Math.max(lines, s.split('\n').length, Math.ceil(displayWidth(s) / width))
    })
    return Math.min(400, 20 + lines * 15)
  })

  // 用 SheetJS 生成基础 xlsx 骨架（workbook.xml / [Content_Types].xml / 关系等）
  const nws = xlsx.utils.aoa_to_sheet(outAoa)
  nws['!cols'] = colWidths.map((w) => ({ wch: w }))
  nws['!rows'] = rowHeights.map((h) => ({ hpt: h }))
  if (merges.length) nws['!merges'] = merges
  const nwb = xlsx.utils.book_new()
  xlsx.utils.book_append_sheet(nwb, nws, sheetName)
  const base = xlsx.write(nwb, { type: 'buffer', bookType: 'xlsx' })

  return injectXlsxStyles(base, { outAoa, n, headerNo, colWidths, rowHeights, merges })
}

function applyBodyRowsToTemplate(templateBuffer, def, bodyRows, extraMerges) {
  // 老 .xls（OLE2）无法字节级改写，走「读结构重建等效 xlsx」分支
  if (isOle2Xls(templateBuffer)) return applyBodyRowsToXls(templateBuffer, def, bodyRows, extraMerges)
  const AdmZip = require('adm-zip')
  const zip = new AdmZip(templateBuffer)
  const entry = zip.getEntries()
    .filter((e) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(e.entryName))
    .sort((a, b) => a.entryName.localeCompare(b.entryName, undefined, { numeric: true }))[0]
  if (!entry) throw new Error('标准表缺少工作表')
  let xml = zip.readAsText(entry)

  const columns = def.columns || []
  const n = columns.length
  if (!n) throw new Error('标准表未解析出列定义')
  const headerNo = Number(def.headerRowIndex || 0) + 1   // 1-based Excel 行号

  // 拆出所有 <row> 块
  const rowRe = /<row\b[^>]*?(?:\/>|>[\s\S]*?<\/row>)/g
  const blocks = []
  let m
  while ((m = rowRe.exec(xml))) {
    const rNo = Number((/\br="(\d+)"/.exec(m[0]) || [])[1])
    if (rNo) blocks.push({ r: rNo, xml: m[0] })
  }
  const headRows = blocks.filter((b) => b.r <= headerNo)
  if (!headRows.length) throw new Error('标准表结构异常：未找到表头行')

  // 样式样板：表头下面那一行（标准表里通常是带边框的空白行）
  const protoRow = blocks.find((b) => b.r === headerNo + 1) || blocks.find((b) => b.r > headerNo)
  const headerRow = blocks.find((b) => b.r === headerNo)
  const protoStyles = rowCellStyles(protoRow && protoRow.xml)
  const headStyles = rowCellStyles(headerRow && headerRow.xml)
  const protoOpen = protoRow ? (protoRow.xml.match(/<row\b([^>]*)>/) || [])[1] || '' : ''
  const rowHt = (/\bht="([^"]+)"/.exec(protoOpen) || [])[1]
  const rowCustomH = /\bcustomHeight="1"/.test(protoOpen)

  let body = ''
  let lastRowNo = headerNo
  bodyRows.forEach((arr, i) => {
    const rNo = headerNo + 1 + i
    lastRowNo = rNo
    let cells = ''
    for (let c = 0; c < n; c++) {
      const letter = colLetter(c)
      const st = protoStyles[letter] || headStyles[letter]
      const ref = `${letter}${rNo}`
      const v = arr[c] || ''
      cells += v === ''
        ? `<c r="${ref}"${st ? ` s="${st}"` : ''}/>`
        : `<c r="${ref}"${st ? ` s="${st}"` : ''} t="inlineStr"><is><t xml:space="preserve">${escXml(v)}</t></is></c>`
    }
    const attrs = [`r="${rNo}"`, `spans="1:${n}"`]
    if (rowHt) attrs.push(`ht="${rowHt}"`)
    if (rowCustomH) attrs.push('customHeight="1"')
    body += `<row ${attrs.join(' ')}>${cells}</row>`
  })

  const sheetData = `<sheetData>${headRows.map((b) => b.xml).join('')}${body}</sheetData>`
  xml = xml.replace(/<sheetData\b[^>]*\/>|<sheetData\b[^>]*>[\s\S]*?<\/sheetData>/, () => sheetData)
  // dimension 同步，避免 Excel 打开时选区异常
  xml = xml.replace(/<dimension\b[^>]*\/>/, () => `<dimension ref="A1:${colLetter(n - 1)}${lastRowNo}"/>`)
  // 合并单元格：保留表头及以上的前置区合并，丢弃旧数据区合并，写入本次汇总的垂直合并块
  xml = replaceMergeCells(xml, headerNo, extraMerges)

  // 用自建 zip 写出（adm-zip 对本类源包写回会破坏中央目录，见 buildZip 注释）
  const parts = []
  for (const e of zip.getEntries()) {
    if (e.isDirectory) continue
    const name = e.entryName
    parts.push({ name, data: name === entry.entryName ? Buffer.from(xml, 'utf8') : e.getData() })
  }
  // [Content_Types].xml 放最前面，兼容性最好
  parts.sort((a, b) => (a.name === '[Content_Types].xml' ? -1 : b.name === '[Content_Types].xml' ? 1 : 0))
  return buildZip(parts)
}

/** 明细平铺导出（原行为不变）：所有单位明细按原列序写回上传表版式 */
function buildSummaryFromTemplate(templateBuffer, def, rows) {
  const columns = def.columns || []
  const seqIdx = columns.findIndex((c) => /^序号/.test(c))
  const bodyRows = rows.map((r) => {
    let obj = {}
    try { obj = typeof r.row_json === 'string' ? JSON.parse(r.row_json || '{}') : (r.row_json || {}) } catch (e) { obj = {} }
    return columns.map((c) => cleanCell(obj[c]))
  })
    // 只有序号、其余全空的行是各队上传时留下的空行，不进汇总表
    .filter((arr) => arr.some((v, i) => i !== seqIdx && v))
  if (seqIdx >= 0 && bodyRows.length && bodyRows.every((arr) => /^\d*$/.test(arr[seqIdx] || ''))) {
    bodyRows.forEach((arr, i) => { arr[seqIdx] = String(i + 1) })
  }
  return applyBodyRowsToTemplate(templateBuffer, def, bodyRows)
}
/**
 * 兜底：拿不到原表文件时，按「原列序 + 原表头」拼一张无样式的表（不再插系统列）
 */
function buildPlainSummaryWorkbook(def, rows, periodTitle) {
  const columns = def.columns || []
  const aoa = []
  if (periodTitle) aoa.push([periodTitle])
  aoa.push(columns)
  const seqIdx = columns.findIndex((c) => /^序号/.test(c))
  let seq = 0
  rows.forEach((r) => {
    let obj = {}
    try { obj = typeof r.row_json === 'string' ? JSON.parse(r.row_json || '{}') : (r.row_json || {}) } catch (e) { obj = {} }
    const arr = columns.map((c) => cleanCell(obj[c]))
    if (!arr.some((v, ci) => ci !== seqIdx && v)) return   // 只有序号的空行跳过
    seq += 1
    if (seqIdx >= 0) arr[seqIdx] = String(seq)
    aoa.push(arr)
  })
  const ws = xlsx.utils.aoa_to_sheet(aoa)
  ws['!cols'] = columns.map((c) => ({ wch: Math.min(46, Math.max(10, String(c).length * 2 + 6)) }))
  const wb = xlsx.utils.book_new()
  const sheetName = '隐患排查'
  xlsx.utils.book_append_sheet(wb, ws, sheetName)
  return xlsx.write(wb, { type: 'buffer', bookType: 'xlsx' })
}

// ─── 汇总：有上级检查问题列按问题聚合，无则按排查单位聚合 ─────────────────
/**
 * 口径（2026-12-08 用户定稿）：
 *  A. 排查表前面有「上级检查问题」列（标准表下发了问题清单）：
 *     一行 = 一个上级检查问题；该问题下所有单位的自查问题合并进一个单元格；
 *     若该问题没有任何自查问题，写「该问题无自查问题」。
 *  B. 排查表前面没有上级检查问题列（各单位自查自报）：
 *     按排查单位排序汇总，一个单位一行，该单位全部自查问题合并进一个单元格。
 *  两种模式的导出都沿用「上传的标准表」原版式（标题/边框/列宽/合并单元格不动），
 *  只替换表头以下的数据行。
 *
 * 全自适应，不写死列名（每期标准表格式都不同）：
 *  - 问题锚点列：优先 问题归纳/对照排查/上级检查/检查问题/问题清单，退化到 隐患描述/问题描述；
 *    且该列在下发问题库 templateRows 中至少有 2 个不同非空值，才认定「有上级检查问题列」。
 *  - 问题信息列：序号 + 列名含 问题归纳/对照排查/上级检查/检查问题/问题清单/验证责任/
 *    问题分类/违反条款/隐患类别/案例/通报 的列（按原样展示）。
 *  - 自查问题列：优先 问题描述/隐患描述/自查问题/排查情况/检查情况，汇总文本写在这一列。
 *  - 单位标识列：列名含 单位/基层/井号/队别 的列；B 模式用它当分组键，且合并文本里
 *    不再重复这些列（单位名已在段首）。
 *  - 未对应到下发问题的行（示例行/单位自定义问题）归入「其他」组，不丢数据。
 */
const ISSUE_ANCHOR_RES = [
  /问题归纳/, /对照排查/, /上级检查/, /检查问题/, /问题清单/,
  /隐患.*描述/, /问题描述/, /检查内容/, /不符合项/,
]
const ISSUE_INFO_RES = [
  /^序号/, /问题归纳/, /对照排查/, /上级检查/, /检查问题/, /问题清单/,
  /验证责任/, /问题分类/, /违反条款/, /隐患类别/, /案例/, /通报/,
]
const SUMMARY_COL_RES = [
  /问题描述/, /隐患.*描述/, /自查问题/, /排查情况/, /检查情况/, /问题/,
]
const UNIT_MARK_RE = /单位|基层|井号|队别|队$/
const NO_SELF_CHECK_TEXT = '该问题无自查问题'

/**
 * 2026-12-08 用户口径：某队对某上级检查问题没有排查出问题时，
 * 「直接不添加排查记录，不再增加『无』」。
 *
 * 判定：自查问题列（问题描述 / 隐患描述 / 排查情况…）写了「无 / 无此类问题 /
 * 无问题 / 无隐患 / / …」这类占位值 → 视为未排查出问题，不入库、不进汇总。
 * 保守起见：问题描述为空、但其它自查列有实质内容的，仍保留（避免误伤填报不规范的行）。
 */
const NO_PROBLEM_RE = /^(?:无|无问题|无此类问题|无隐患|无异常(?:情况)?|没有|无相关|不涉及|\/|-|—|N\/A|暂无)[。．.;；]?$/i
function isNoProblemRow(obj, def) {
  const columns = (def && def.columns) || []
  const idx = pickIndex(columns, SUMMARY_COL_RES)
  if (idx < 0) return false
  const v = cleanCell(obj[columns[idx]])
  if (!v) return false
  return NO_PROBLEM_RE.test(v)
}

/** 读取层过滤：历史已入库的「无」记录也不进汇总/导出（不物理删库，保留原始留痕） */
function filterNoProblemRows(rows, def) {
  return (rows || []).filter((r) => !isNoProblemRow(parseRowJson(r), def))
}

function normIssueKey(v) {
  return cleanCell(v).replace(/\s/g, '').toLowerCase()
}
function parseRowJson(r) {
  try {
    return typeof r.row_json === 'string' ? JSON.parse(r.row_json || '{}') : (r.row_json || {})
  } catch (e) { return {} }
}
function pickIndex(columns, res, pool) {
  for (const re of res) {
    const i = columns.findIndex((c, idx) => re.test(c) && (!pool || pool.includes(idx)))
    if (i >= 0) return i
  }
  return -1
}

/**
 * 识别列布局。返回基础索引，具体「信息列」由 buildIssueGrouped 按 A/B 模式决定。
 */
function resolveIssueLayout(def) {
  const columns = def.columns || []
  const tpl = def.templateRows || []
  const anchor = pickIndex(columns, ISSUE_ANCHOR_RES)
  const tplKeys = []
  if (anchor >= 0) {
    for (const row of tpl) {
      const k = normIssueKey((row || [])[anchor])
      if (k) tplKeys.push(k)
    }
  }
  // 至少 2 行、2 个不同问题，才算下发了上级检查问题清单（只有「例」行时属自查自报）
  const hasIssueLib = anchor >= 0 && tpl.length >= 2 && new Set(tplKeys).size >= 2
  const seqIdx = columns.findIndex((c) => /^序号/.test(c))
  const unitMarkIdx = columns.findIndex((c, i) => i !== seqIdx && UNIT_MARK_RE.test(c))
  let summaryColIdx = pickIndex(columns, SUMMARY_COL_RES)
  if (summaryColIdx < 0 || summaryColIdx === seqIdx) {
    summaryColIdx = columns.findIndex((c, i) => i !== seqIdx && i !== unitMarkIdx)
  }
  const infoIdx = []
  columns.forEach((c, i) => { if (ISSUE_INFO_RES.some((re) => re.test(c))) infoIdx.push(i) })
  if (anchor >= 0 && !infoIdx.includes(anchor)) infoIdx.push(anchor)
  infoIdx.sort((a, b) => a - b)
  const infoColumns = infoIdx.map((i) => columns[i])
  const detailIdx = columns.map((_, i) => i).filter((i) => !infoIdx.includes(i))
  return {
    columns, tpl, anchor, hasIssueLib, seqIdx, unitMarkIdx, summaryColIdx,
    infoIdx, infoColumns, detailIdx,
  }
}

/** 把某组下各单位的所有自查字段拼成一个单元格文本 */
function mergedUnitText(unitsMap, columns, textIdx, emptyText) {
  const names = [...unitsMap.keys()].sort((a, b) => a.localeCompare(b, 'zh-CN'))
  const parts = []
  names.forEach((unit) => {
    const blocks = unitsMap.get(unit).map((o) => {
      const kv = textIdx
        .map((i) => [columns[i], cleanCell(o[columns[i]])])
        .filter(([, v]) => v)
        .map(([c, v]) => `${c}：${v}`)
      return kv.length ? kv.join('；') : '（未填写自查情况）'
    })
    parts.push(`【${unit}】${blocks.join('  ｜  ')}`)
  })
  return parts.length ? parts.join('\n') : emptyText
}

/**
 * 组装汇总数据（页面预览与导出共用）。
 * 返回 groups[].cells 与 def.columns 等长，可直接写回上传表模板的数据区。
 */
function buildIssueGrouped(def, rows, reportedUnits) {
  const L = resolveIssueLayout(def)
  const { columns, tpl, anchor, hasIssueLib, seqIdx, unitMarkIdx, summaryColIdx } = L
  const mode = hasIssueLib ? 'issue' : 'unit'

  // A 模式：上级检查问题信息列；B 模式：单位标识列
  const infoIdx = hasIssueLib
    ? L.infoIdx.slice()
    : (unitMarkIdx >= 0 ? [unitMarkIdx] : [])
  const infoColumns = infoIdx.map((i) => columns[i])
  // 合并文本里排除：序号 / 信息列 / 单位标识列（单位名已在段首，不重复）
  const skip = new Set([...infoIdx, seqIdx, unitMarkIdx].filter((i) => i >= 0))
  const textIdx = columns.map((_, i) => i).filter((i) => !skip.has(i))

  const makeCells = (info, merged, seq) => {
    const arr = new Array(columns.length).fill('')
    infoIdx.forEach((colIdx, k) => { arr[colIdx] = info[k] || '' })
    if (summaryColIdx >= 0) arr[summaryColIdx] = merged
    if (seqIdx >= 0) arr[seqIdx] = String(seq)
    return arr
  }

  const groups = []
  const unmatched = []

  if (hasIssueLib) {
    // ── A：按上级检查问题聚合 ────────────────────────────────────
    const issueMap = new Map()
    tpl.forEach((row, ri) => {
      const key = normIssueKey((row || [])[anchor])
      if (!key || issueMap.has(key)) return
      const g = {
        key,
        info: infoIdx.map((i) => cleanCell((row || [])[i])),
        units: new Map(),
        isOther: false,
        tplNo: ri + 1,
      }
      issueMap.set(key, g)
      groups.push(g)
    })
    const anchorInInfo = infoIdx.indexOf(anchor)
    const other = {
      key: '__other__',
      info: infoColumns.map((_, i) => (i === anchorInInfo ? '其他（未对应下发问题）' : (i === 0 ? '—' : ''))),
      units: new Map(),
      isOther: true,
      tplNo: 0,
    }
    rows.forEach((r) => {
      const obj = parseRowJson(r)
      const unit = String(r.unit_name || '').trim() || '未标注单位'
      const key = normIssueKey(obj[columns[anchor]])
      let g = (key && issueMap.get(key)) || null
      if (!g) { g = other; unmatched.push({ r, obj, unit }) }
      if (!g.units.has(unit)) g.units.set(unit, [])
      g.units.get(unit).push(obj)
    })
    if (other.units.size) groups.push(other)
    groups.forEach((g, i) => {
      const merged = mergedUnitText(g.units, columns, textIdx, NO_SELF_CHECK_TEXT)
      g.merged = merged
      g.count = g.units.size
      g.cells = makeCells(g.info, merged, i + 1)
    })
  } else {
    // ── B：按排查单位排序汇总 ────────────────────────────────────
    const byUnit = new Map()
    rows.forEach((r) => {
      const obj = parseRowJson(r)
      const unit = String(r.unit_name || '').trim() || '未标注单位'
      if (!byUnit.has(unit)) byUnit.set(unit, [])
      byUnit.get(unit).push(obj)
    })
    ;[...byUnit.keys()].sort((a, b) => a.localeCompare(b, 'zh-CN')).forEach((unit, i) => {
      const m = new Map([[unit, byUnit.get(unit)]])
      const merged = mergedUnitText(m, columns, textIdx, '（无自查问题）')
      const info = infoColumns.map(() => unit)
      groups.push({
        key: unit,
        info,
        merged,
        count: byUnit.get(unit).length,
        cells: makeCells(info, merged, i + 1),
        isOther: false,
      })
    })
  }

  const countLabel = hasIssueLib ? '反馈单位数' : '自查问题条数'
  return {
    mode,
    hasIssueLib,
    anchorColumn: anchor >= 0 ? columns[anchor] : '',
    infoColumns,
    summaryColumn: summaryColIdx >= 0 ? columns[summaryColIdx] : '',
    countLabel,
    header: [...infoColumns, '自查问题汇总', countLabel],
    groups,
    unmatchedCount: unmatched.length,
    unmatched,
  }
}

// ─── 汇总导出版式 B：明细行 + 前几列垂直合并（用户手工表口径）──────────────
/**
 * 2026-12-08 用户澄清后的定稿版式：
 * 「前面上级检查的几列是合并好几行，后面自查的各自几行；其他格式按照原表格。」
 * 即：不做「一行一问题 + 自查合并进一个单元格」，而是**保留每一条自查明细行**，
 * 按上级检查问题分组排序，让同问题的明细行连续，然后只对「上级检查问题信息列」
 * 做真正的 Excel 垂直合并（mergeCells），其余列逐行独立。
 *
 * 合并列判定（不写死列名）：命中 ISSUE_MERGE_RES 的列 —— 问题归纳 / 对照排查 /
 * 上级检查 / 检查问题 / 问题清单 / 验证责任 / 责任部门…。
 * 明确排除：序号、问题分类/隐患类别、以及全部自查列（问题描述/排查人/整改…）。
 *
 * @returns {{ mode, hasIssueLib, bodyRows: string[][], merges: Array<{s:{r,c},e:{r,c}}>,
 *             groupCount, detailRows, anchorColumn, mergeColumns }}
 *          merges 的 r/c 为 0-based，r 相对「数据区首行」（不含表头）。
 */
const ISSUE_MERGE_RES = [
  /问题归纳/, /对照排查/, /上级检查/, /检查问题/, /问题清单/,
  /验证责任/, /责任部门/, /检查依据/, /下发问题/,
]

function buildMergedRows(def, rows, reportedUnits) {
  const L = resolveIssueLayout(def)
  const { columns, tpl, anchor, hasIssueLib, seqIdx } = L
  const n = columns.length

  // 上级检查问题信息列：才参与垂直合并；序号/问题分类/自查列一律不合并
  const mergeIdx = hasIssueLib
    ? columns.map((c, i) => i).filter((i) => ISSUE_MERGE_RES.some((re) => re.test(columns[i])))
    : []

  // 分组顺序：命中下发问题库的按库顺序；未命中（示例行/单位自定义问题）按锚点文本，排最后
  const order = []
  const idx = new Map()
  const put = (key, label) => {
    if (!key || idx.has(key)) return
    idx.set(key, order.length)
    order.push({ key, label })
  }
  if (hasIssueLib) {
    tpl.forEach((r) => put(normIssueKey((r || [])[anchor]), cleanCell((r || [])[anchor])))
  }
  const buckets = new Map()
  rows.forEach((r) => {
    const obj = parseRowJson(r)
    const label = cleanCell(obj[columns[anchor]])
    const key = hasIssueLib
      ? (normIssueKey(label) || `__self_${normIssueKey(label)}__`)
      : (String(r.unit_name || '').trim() || '未标注单位')
    if (!buckets.has(key)) buckets.set(key, [])
    buckets.get(key).push(obj)
    put(key, hasIssueLib ? (label || '其他（未对应下发问题）') : key)
  })
  // 无下发问题库时按排查单位中文排序（与 P7 的 B 模式口径一致）
  if (!hasIssueLib) order.sort((a, b) => a.label.localeCompare(b.label, 'zh-CN'))

  const bodyRows = []
  const merges = []
  let groupCount = 0
  order.forEach((g) => {
    const list = buckets.get(g.key) || []
    if (!list.length) return
    groupCount += 1
    const start = bodyRows.length
    list.forEach((obj, j) => {
      const arr = columns.map((c) => cleanCell(obj[c]))
      // 组内非首行：合并列清空，Excel 合并区只保留左上角格的值
      if (j > 0) mergeIdx.forEach((i) => { arr[i] = '' })
      bodyRows.push(arr)
    })
    if (list.length > 1) {
      mergeIdx.forEach((c) => merges.push({
        s: { r: start, c }, e: { r: start + list.length - 1, c },
      }))
    }
  })

  // 序号逐行连续编号（与用户手工表 A3/A4/A5 = 1/2/3 一致）
  if (seqIdx >= 0) bodyRows.forEach((arr, i) => { arr[seqIdx] = String(i + 1) })

  return {
    mode: hasIssueLib ? 'issue' : 'unit',
    hasIssueLib,
    bodyRows,
    merges,
    groupCount,
    detailRows: bodyRows.length,
    anchorColumn: anchor >= 0 ? columns[anchor] : '',
    mergeColumns: mergeIdx.map((i) => columns[i]),
  }
}

/** 按上传标准表原版式导出汇总表（标题/边框/列宽/合并单元格全部保留） */
function buildGroupedSummaryFromTemplate(templateBuffer, def, rows, reportedUnits) {
  const m = buildMergedRows(def, rows, reportedUnits)
  return applyBodyRowsToTemplate(templateBuffer, def, m.bodyRows, m.merges)
}

/**
 * 兜底：拿不到上传表原文件时，按「原表列头 + 原列序」生成无样式工作簿。
 * 列结构与上传表一致，只是没有红头/边框；汇总列自动换行并估算行高。
 */
function buildGroupedWorkbook(def, rows, periodTitle, reportedUnits) {
  const m = buildMergedRows(def, rows, reportedUnits)
  const columns = def.columns || []
  const headerNo = Number(def.headerRowIndex || 0) + 1
  const aoa = []
  if (periodTitle) aoa.push([`${periodTitle} · ${m.mode === 'issue' ? '按上级检查问题汇总' : '按排查单位汇总'}`])
  aoa.push(columns)
  m.bodyRows.forEach((arr) => aoa.push(arr))
  const ws = xlsx.utils.aoa_to_sheet(aoa)
  ws['!cols'] = columns.map((c) => ({ wch: Math.min(46, Math.max(12, String(c).length * 2 + 8)) }))
  // 写真正的 Excel 垂直合并（与上传表原版式导出同一口径）
  if (m.merges.length) {
    ws['!merges'] = m.merges.map((mg) => ({
      s: { r: headerNo + mg.s.r, c: mg.s.c },
      e: { r: headerNo + mg.e.r, c: mg.e.c },
    }))
  }
  ws['!rows'] = aoa.map((row, i) => ({ hpt: i < 2 ? 26 : 24 }))
  const wb = xlsx.utils.book_new()
  xlsx.utils.book_append_sheet(wb, ws, m.mode === 'issue' ? '按问题汇总' : '按单位汇总')
  return xlsx.write(wb, { type: 'buffer', bookType: 'xlsx' })
}
function L_summaryColIndex(def, g) {
  const i = (def.columns || []).indexOf(g.summaryColumn)
  return i >= 0 ? i : Math.max(0, (def.columns || []).length - 1)
}

/** 兼容旧调用名 */
function buildIssueGroupedWorkbook(def, rows, periodTitle, reportedUnits) {
  return buildGroupedWorkbook(def, rows, periodTitle, reportedUnits)
}

// ─── 最小 ZIP 写入器 ───────────────────────────────────────────────────────
// 为什么不直接用 adm-zip 写回：实测对「带 data descriptor 的源包」（WPS/Excel
// 导出的表常见 flag 0x808）adm-zip 写出的中央目录偏移是错的，unzip 报
// "invalid zip file with overlapped components"，SheetJS 报 Bad compressed size。
// 所以只用 adm-zip 读取解压，写出由下面这套最小实现负责（deflate + 正确偏移）。
const zlib = require('zlib')
let _crcTable = null
function crc32(buf) {
  if (!_crcTable) {
    _crcTable = new Int32Array(256)
    for (let i = 0; i < 256; i++) {
      let c = i
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
      _crcTable[i] = c
    }
  }
  let crc = -1
  for (let i = 0; i < buf.length; i++) crc = (crc >>> 8) ^ _crcTable[(crc ^ buf[i]) & 0xff]
  return (crc ^ -1) >>> 0
}
/** @param {{name:string,data:Buffer}[]} entries */
function buildZip(entries) {
  const localParts = []
  const central = []
  let offset = 0
  for (const e of entries) {
    const nameBuf = Buffer.from(e.name, 'utf8')
    const raw = e.data
    const comp = zlib.deflateRawSync(raw)
    const crc = crc32(raw)
    const lh = Buffer.alloc(30)
    lh.writeUInt32LE(0x04034b50, 0)
    lh.writeUInt16LE(20, 4)
    lh.writeUInt16LE(0x800, 6)          // UTF-8 文件名
    lh.writeUInt16LE(8, 8)              // deflate
    lh.writeUInt16LE(0, 10)
    lh.writeUInt16LE(0x21, 12)          // 1980-01-01
    lh.writeUInt32LE(crc, 14)
    lh.writeUInt32LE(comp.length, 18)
    lh.writeUInt32LE(raw.length, 22)
    lh.writeUInt16LE(nameBuf.length, 26)
    lh.writeUInt16LE(0, 28)
    localParts.push(lh, nameBuf, comp)
    central.push({ nameBuf, crc, csize: comp.length, usize: raw.length, offset })
    offset += 30 + nameBuf.length + comp.length
  }
  const cdStart = offset
  for (const c of central) {
    const ch = Buffer.alloc(46)
    ch.writeUInt32LE(0x02014b50, 0)
    ch.writeUInt16LE(20, 4)
    ch.writeUInt16LE(20, 6)
    ch.writeUInt16LE(0x800, 8)
    ch.writeUInt16LE(8, 10)
    ch.writeUInt16LE(0, 12)
    ch.writeUInt16LE(0x21, 14)
    ch.writeUInt32LE(c.crc, 16)
    ch.writeUInt32LE(c.csize, 20)
    ch.writeUInt32LE(c.usize, 24)
    ch.writeUInt16LE(c.nameBuf.length, 28)
    ch.writeUInt32LE(0, 30)
    ch.writeUInt16LE(0, 34)
    ch.writeUInt16LE(0, 36)
    ch.writeUInt32LE(0, 38)
    ch.writeUInt32LE(c.offset, 42)
    localParts.push(ch, c.nameBuf)
    offset += 46 + c.nameBuf.length
  }
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(0, 4)
  eocd.writeUInt16LE(0, 6)
  eocd.writeUInt16LE(central.length, 8)
  eocd.writeUInt16LE(central.length, 10)
  eocd.writeUInt32LE(offset - cdStart, 12)
  eocd.writeUInt32LE(cdStart, 16)
  eocd.writeUInt16LE(0, 20)
  localParts.push(eocd)
  return Buffer.concat(localParts)
}

/** 导出周一/周三结构化表单汇总（把 form_json 拉平为列） */
function buildFormSummaryWorkbook(records, periodType, periodTitle) {
  const fields = periodType === 'monday'
    ? [
      ['activity_time', '活动时间'], ['location', '活动地点'], ['activity_name', '活动名称'],
      ['host', '主持人'], ['main_content', '会议主要内容'], ['attendees', '参加人员'],
      ['hse_meeting', '周一HSE例会'], ['training', '培训学习情况'], ['hazard_check', '隐患排查情况'],
      ['drill', '应急演练情况'], ['next_plan', '下步重点工作安排'], ['remark', '备注'],
    ]
    : [
      ['host', '主持人'], ['study_time', '学习时间'], ['location', '学习地点'],
      ['study_content', '学习内容'], ['study_detail', '学习具体内容'], ['attendees', '参加人员'], ['remark', '备注'],
    ]
  const header = ['填报单位', '二级板块', '网格层级', '上报人', '联系电话', '上报时间', '附件数', ...fields.map((f) => f[1])]
  const aoa = []
  if (periodTitle) aoa.push([`${periodTitle} · 活动记录汇总`])
  aoa.push(header)
  records.forEach((r) => {
    let f = {}
    try { f = typeof r.form_json === 'string' ? JSON.parse(r.form_json || '{}') : (r.form_json || {}) } catch (e) { f = {} }
    aoa.push([
      r.unit_name || '', r.grid_l2 || '', r.grid_level || '', r.uploader_name || '',
      r.uploader_phone || '', fmtDT(r.submitted_at),
      r.file_count || 0,
      ...fields.map(([k]) => cleanCell(f[k])),
    ])
  })
  const ws = xlsx.utils.aoa_to_sheet(aoa)
  ws['!cols'] = header.map((c) => ({ wch: c.length > 8 ? 40 : 16 }))
  const wb = xlsx.utils.book_new()
  xlsx.utils.book_append_sheet(wb, ws, '活动记录')
  return xlsx.write(wb, { type: 'buffer', bookType: 'xlsx' })
}

/** 按模板生成「月度安全活动完成情况统计」工作簿（两个 sheet：周一安全活动 / 周三培训）
 *  block = { periods: [{ id, date }], rows: [{ seq_no, unit_name, team_name, well_no, cells:[bool], reported, missing }] }
 */
function buildMonthlyStatWorkbook(month, monday, wednesday) {
  const wb = xlsx.utils.book_new()
  const buildSheet = (sheetName, block) => {
    const dates = (block.periods || []).map((p) => {
      const d = String(p.date || '').slice(0, 10)
      const [, mm, dd] = d.split('-')
      return `${Number(mm)}/${Number(dd)}`
    })
    const header = ['序号', '单位名称', '队别', '井号', ...dates, '已报', '缺少']
    const aoa = [[`${month} 月度安全活动完成情况统计 · ${sheetName}`], header]
    ;(block.rows || []).forEach((r) => {
      aoa.push([
        r.seq_no || '', r.unit_name || '', r.team_name || '', r.well_no || '',
        ...(r.cells || []).map((ok) => (ok ? '√' : '')),
        r.reported || 0, r.missing || 0,
      ])
    })
    const ws = xlsx.utils.aoa_to_sheet(aoa)
    ws['!cols'] = header.map((c, i) => ({ wch: i === 1 ? 34 : (i === 2 || i === 3 ? 16 : 8) }))
    xlsx.utils.book_append_sheet(wb, ws, sheetName)
  }
  buildSheet('周一安全活动', monday || {})
  buildSheet('周三培训', wednesday || {})
  return xlsx.write(wb, { type: 'buffer', bookType: 'xlsx' })
}

module.exports = {
  fmtDT, cleanCell, normDateText, detectHeaderRow, normalizeColumns,
  parseStandardWorkbook, parseFilledWorkbook,
  buildTemplateWorkbook, buildBlankWorkbook,
  buildSummaryWorkbook, buildSummaryFromTemplate, applyBodyRowsToTemplate, buildPlainSummaryWorkbook,
  buildIssueGrouped, buildIssueGroupedWorkbook,
  buildMergedRows, buildGroupedSummaryFromTemplate, buildGroupedWorkbook, resolveIssueLayout,
  isNoProblemRow, filterNoProblemRows,
  buildFormSummaryWorkbook, buildMonthlyStatWorkbook,
}

/**
 * 导出 IMA 知识库可直接导入的数据分析包
 *
 * 用法（容器内）：
 *   node src/scripts/exportImaSnapshot.js [输出目录] [年度] [明细行数上限]
 * 默认：
 *   /tmp/ima-snapshot  当前年  100
 *
 * 产物：
 *   ima-snapshot-YYYYMMDD-HHmm.json   结构化数据（完整字段）
 *   ima-snapshot-YYYYMMDD-HHmm.md     人类/LLM 可读分析包（推荐导入 IMA）
 *
 * 说明：IMA 写入接口凭据此前已失效，本脚本只生成文件，
 *       由用户手动导入 IMA 知识库；不依赖 IMA 侧主动调用。
 */
require('dotenv').config({ path: require('path').join(__dirname, '../../.env'), quiet: true })
const fs = require('fs')
const path = require('path')
const snap = require('../services/imaSnapshot')

const outDir = process.argv[2] || '/tmp/ima-snapshot'
const year = Number.parseInt(process.argv[3], 10) || new Date().getFullYear()
const limit = Number.parseInt(process.argv[4], 10) || 100

function stamp() {
  const d = new Date()
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`
}

;(async () => {
  fs.mkdirSync(outDir, { recursive: true })
  const data = await snap.buildSnapshot({ year, limit })
  const name = `ima-snapshot-${stamp()}`
  const jsonPath = path.join(outDir, `${name}.json`)
  const mdPath = path.join(outDir, `${name}.md`)
  fs.writeFileSync(jsonPath, JSON.stringify(data, null, 2), 'utf8')
  fs.writeFileSync(mdPath, snap.toMarkdown(data), 'utf8')
  console.log(JSON.stringify({
    ok: true, year, limit,
    json: jsonPath, md: mdPath,
    mdBytes: fs.statSync(mdPath).size,
    jsonBytes: fs.statSync(jsonPath).size,
    hazardTotal: data.hazard.total,
    personnelTotal: data.personnel.tnbTotal,
    permitTotal: data.permits.total,
  }, null, 2))
  process.exit(0)
})().catch((e) => {
  console.error(e.stack || e.message)
  process.exit(1)
})

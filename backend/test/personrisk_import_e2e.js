const xlsx = require('xlsx')
const importService = require('../src/services/importService')

function makeBook(withGuardian) {
  const dd = ddCache
  const headers = ['隐患排查项目', '责任单位', '场所站点', '问题描述', '整改责任人', '违章人姓名', '监护人姓名', '带班人姓名']
  const row = [
    dd.item.find((x) => x.includes('视频督查')) || dd.item[0],
    dd.unit[0], dd.location[0], '测试视频督查人员硬必填', '整改人',
    '违章甲', withGuardian ? '监护乙' : '', '带班丙',
  ]
  const ws = xlsx.utils.aoa_to_sheet([headers, row])
  const wb = xlsx.utils.book_new()
  xlsx.utils.book_append_sheet(wb, ws, '视频督查')
  return xlsx.write(wb, { type: 'buffer', bookType: 'xlsx' })
}

let ddCache = null

async function main() {
  ddCache = await importService.loadDropdownOptions()
  const missing = await importService.previewImport(makeBook(false), 'personrisk-missing.xlsx', { importType: 'video_supervision' })
  const missingRow = missing.rows[0]
  console.log('MISSING_STATUS=' + missingRow.status)
  console.log('MISSING_ERRORS=' + (missingRow.errors || []).join('|'))
  if (!missingRow.errors.some((e) => e.includes('监护人'))) throw new Error('缺少监护人未被硬拦截')

  const ok = await importService.previewImport(makeBook(true), 'personrisk-ok.xlsx', { importType: 'video_supervision' })
  const okRow = ok.rows[0]
  console.log('OK_STATUS=' + okRow.status)
  console.log('PERSON_ROLES=' + JSON.stringify((okRow.data?.persons || []).map((p) => `${p.role_type}:${p.person_name}:${p.confirm_status}`)))
  if (okRow.status !== 'valid') throw new Error('完整视频督查行未通过预览')
  if ((okRow.data?.persons || []).length !== 3) throw new Error('人员角色明细数量不为 3')
  process.exit(0)
}

main().catch((e) => {
  console.error('E2E_FAIL=' + e.message)
  process.exit(1)
})

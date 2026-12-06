const test = require('node:test')
const assert = require('node:assert/strict')
const { normalizePersonCell, buildPersonRows, ROLE_TYPES } = require('../src/services/hazardPersonService')

test('人员单元格按中文顿号拆分并保留姓名', () => {
  const r = normalizePersonCell('张三、李四')
  assert.deepEqual(r.names, ['张三', '李四'])
  assert.equal(r.unrecognized, false)
})

test('无法识别不进入个人统计名单', () => {
  const r = normalizePersonCell('无法识别')
  assert.deepEqual(r.names, [])
  assert.equal(r.unrecognized, true)

  const rows = buildPersonRows({
    violator_name: '无法识别',
    guardian_name: '李四',
    leader_name: '王五',
  }, 'video')
  const violator = rows.find((x) => x.role_type === 'violator')
  assert.equal(violator.confirm_status, 'unrecognized')
  assert.equal(violator.person_name, '无法识别')
})

test('视频督查三类人员均生成 pending 明细，确认前不统计', () => {
  const rows = buildPersonRows({
    violator_name: '张三',
    guardian_name: '李四',
    leader_name: '王五',
  }, 'video')
  assert.deepEqual([...new Set(rows.map((r) => r.role_type))], ROLE_TYPES)
  assert.ok(rows.every((r) => r.confirm_status === 'pending'))
  assert.ok(rows.every((r) => r.source_type === 'video'))
})

test('现场检查录入人员同样落明细但不改视频来源', () => {
  const rows = buildPersonRows({
    violator_name: '张三',
    guardian_name: '',
    leader_name: '',
  }, 'site')
  assert.equal(rows.length, 1)
  assert.equal(rows[0].source_type, 'site')
  assert.equal(rows[0].confirm_status, 'pending')
})

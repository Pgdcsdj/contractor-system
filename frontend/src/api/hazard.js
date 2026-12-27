/**
 * 隐患相关接口封装（Sprint 2）
 *
 * 全部走 /api/hazard*，request.js 已自动注入管理员 token。
 */
import { request } from '@/utils/request'

/** 获取隐患字典（level） */
export function getHazardDict(type) {
  return request.get('/api/hazard-dict', { params: { type } })
}

/** 获取承包商单位列表（上报表单下拉用） */
export function getContractorUnits(params = {}) {
  return request.get('/api/contractor-units', { params: { pageSize: 200, ...params } })
}

/** 网格化管理单位下拉选项（隐患设置页「责任单位·业务口」关联用，含停用项与层级） */
export function getContractorUnitOptions() {
  return request.get('/api/contractor-units/options')
}

/** 获取责任单位（unit_name）去重列表，用于闭环页「全部单位」下拉筛选 */
export function getHazardsUnitNames(params = {}) {
  return request.get('/api/hazards/unit-names', { params })
}

/** 上传单张隐患照片，返回 { url, key, photoId }；传 hazardId 时即时写入 t_hazard_photo */
export function uploadHazardPhoto(file, photoType = 'report', hazardId = null) {
  const form = new FormData()
  form.append('file', file)
  form.append('photo_type', photoType)
  if (hazardId) form.append('hazard_id', hazardId)
  return request.post('/api/hazard/photo/upload', form, {
    headers: { 'Content-Type': 'multipart/form-data' },
  })
}

/** 隐患上报 */
export function reportHazard(payload) {
  return request.post('/api/hazards', payload)
}

/** 隐患看板列表（筛选 + 分页） */
export function getHazards(params = {}) {
  return request.get('/api/hazards', { params })
}

/** 隐患看板列表：按当前筛选条件导出 Excel（xlsx） */
export function exportHazards(params = {}) {
  return request
    .get('/api/hazards/export', { params, responseType: 'blob', timeout: 300000 })
    .then(async (res) => {
      const data = res.data
      // responseType=blob 时后端错误 JSON 也会变成 Blob，先拦截避免下出坏文件
      if (data && data.type && String(data.type).includes('json')) {
        const text = await data.text()
        let msg = '导出失败'
        try { msg = JSON.parse(text).error || msg } catch (_) { /* 保持默认提示 */ }
        throw new Error(msg)
      }
      const blob = new Blob([data], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      })
      const url = window.URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      const cd = res.headers && res.headers['content-disposition']
      let name = ''
      if (cd) {
        const m = /(?:filename\*=UTF-8''|filename=)"?([^";]+)"?/i.exec(cd)
        if (m) { try { name = decodeURIComponent(m[1]) } catch (_) { name = m[1] } }
      }
      a.download = name || `隐患闭环清单_${new Date().toISOString().slice(0, 10)}.xlsx`
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
      window.URL.revokeObjectURL(url)
      return res
    })
}

/** 隐患详情（含照片） */
export function getHazardDetail(id) {
  return request.get(`/api/hazards/${id}`)
}

/** 获取某隐患的全部照片（调用方按 photo_type 拆分为上报/整改两组） */
export function getHazardPhotos(hazardId) {
  return request.get(`/api/hazard/photo/${hazardId}`)
}

/** 删除单张隐患照片（纠正误传；安全员仅可删本人录入隐患的照片） */
export function deleteHazardPhoto(photoId) {
  return request.delete(`/api/hazard/photo/${photoId}`)
}

/** 更新隐患基础信息（仅基础字段，状态流转由 assign/rectify/verify 接口负责） */
export function updateHazard(id, payload) {
  return request.patch(`/api/hazards/${id}`, payload)
}

/** 删除单条隐患（软删除；安全员仅能删自己录入的） */
export function deleteHazard(id) {
  return request.delete(`/api/hazards/${id}`)
}

/** 分派 */
export function assignHazard(id, payload = {}) {
  return request.patch(`/api/hazards/${id}/assign`, payload)
}

/** 整改代录 */
export function rectifyHazard(id, payload = {}) {
  return request.patch(`/api/hazards/${id}/rectify`, payload)
}

/** 验收 */
export function verifyHazard(id, payload = {}) {
  return request.patch(`/api/hazards/${id}/verify`, payload)
}

/** 超期手动通知 */
export function triggerOverdueNotify(ids) {
  return request.post('/api/hazards/overdue/notify', { ids })
}

/** 隐患批量删除，ids 为编号数组 */
export function deleteHazards(ids) {
  return request.delete('/api/hazards/batch', { data: { ids } })
}

/** 新增隐患字典项（level） */
export function createHazardDict(payload) {
  return request.post('/api/hazard-dict', payload)
}

/** 更新隐患字典项（动态更新传入字段，body 需带 type 校验） */
export function updateHazardDict(id, payload) {
  return request.patch(`/api/hazard-dict/${id}`, payload)
}

/** 删除隐患字典项（type 作为 query 参数） */
export function deleteHazardDict(id, type) {
  return request.delete(`/api/hazard-dict/${id}`, { params: { type } })
}

/** 隐患批量导入（xlsx/csv），file 为 File 对象。
 *  走管理员 / 安全员 token：安全员登录后 token 同样存于 tnb_admin_token，
 *  此处显式注入，确保工作台调用 /api/hazards/import 携带正确身份（录入人归属生效）。
 *  返回预览结果（不落库），结构见设计 §D.1。 */
export function importHazards(file, importType = '') {
  const fd = new FormData()
  fd.append('file', file)
  // 导入类型：'' = 普通台账导入；'video_supervision' = 视频督查导入
  if (importType) fd.append('import_type', importType)
  const token =
    localStorage.getItem('tnb_admin_token') || localStorage.getItem('tnb_token') || ''
  return request.post('/api/hazards/import', fd, {
    headers: {
      'Content-Type': 'multipart/form-data',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
  })
}

/** 确认导入（事务批量落库），重新上传同一文件，后端重新解析保证一致。
 *  成功返回 §D.2 结构；事务失败返回 { success:false, error, data:{ rollback:true, failAtRow } }。 */
export function confirmImportHazards(file, importType = '') {
  const fd = new FormData()
  fd.append('file', file)
  // 与预览保持一致的导入类型，保证两次解析结果相同
  if (importType) fd.append('import_type', importType)
  const token =
    localStorage.getItem('tnb_admin_token') || localStorage.getItem('tnb_token') || ''
  return request.post('/api/hazards/import/confirm', fd, {
    headers: {
      'Content-Type': 'multipart/form-data',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
  })
}

/** 下载标准导入模板（返回 Blob）。 */
export function getImportTemplate() {
  return request.get('/api/hazards/import/template', { responseType: 'blob' })
}

/** 查询历史导入记录（t_import_log），数据管理页「导入记录」区块使用。 */
export function getImportLogs() {
  return request.get('/api/hazards/import/logs')
}

/** 导入位置字典（生产场站 / 施工点），file 为 .xlsx File。
 *  后端读取「生产场站」「施工点」两个 sheet，各取第 2 列作为字典项（INSERT IGNORE 幂等）。
 *  复用管理员 token（与 importHazards 一致），确保鉴权通过。 */
export function importLocationDict(file) {
  const fd = new FormData()
  fd.append('file', file)
  const token =
    localStorage.getItem('tnb_admin_token') || localStorage.getItem('tnb_token') || ''
  return request.post('/api/hazard-dict/import-locations', fd, {
    headers: {
      'Content-Type': 'multipart/form-data',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
  })
}

// 按「各中心站运维区域明细表」回填生产场站的「中心站 / 集气站」两列
export function importStationMap(file) {
  const fd = new FormData()
  fd.append('file', file)
  const token =
    localStorage.getItem('tnb_admin_token') || localStorage.getItem('tnb_token') || ''
  return request.post('/api/hazard-dict/import-station-map', fd, {
    headers: {
      'Content-Type': 'multipart/form-data',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
  })
}

// ─────────── 四中心站归属与排名考核 ───────────

/** 四中心站隐患排名（按 report_time 检查时间口径） */
export function getCenterStationRanking(params = {}) {
  return request.get('/api/hazards/center-station-ranking', { params })
}

/**
 * 排名数字下钻：按与统计表完全相同的口径返回隐患明细（分页）
 * params: { start_date, end_date, unit_name, center_station_name, metric, page, pageSize }
 * center_station_name 可传 '__all_assigned__'（四个中心站）/ '__unassigned__'（未归属）
 * metric: total | closed | open | overdue
 */
export function getStationRankingDetails(params = {}) {
  return request.get('/api/hazards/center-station-ranking/details', { params })
}

/** 导出排名涉及的具体问题清单（xlsx，含「隐患明细」「统计口径」双 sheet） */
export function exportStationRankingDetails(params = {}) {
  return request
    .get('/api/hazards/center-station-ranking/export', {
      params,
      responseType: 'blob',
      timeout: 300000,
    })
    .then(async (res) => {
      const data = res.data
      // responseType=blob 时后端返回的错误 JSON 也会变成 Blob，先拦截避免下出坏文件
      if (data && data.type && String(data.type).includes('json')) {
        const text = await data.text()
        let msg = '导出失败'
        try { msg = JSON.parse(text).error || msg } catch (_) { /* 保持默认提示 */ }
        throw new Error(msg)
      }
      const blob = new Blob([data], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      })
      const url = window.URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `四中心站隐患明细_${new Date().toISOString().slice(0, 10)}.xlsx`
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
      window.URL.revokeObjectURL(url)
      return res
    })
}

/** 按现有归属规则批量回填隐患的中心站/场站；force=true 时全表重算 */
export function backfillHazardStation(force = false) {
  return request.post('/api/hazard-dict/backfill-hazard-station', { force })
}

/** 场所归属规则列表 */
export function getStationRules(params = {}) {
  return request.get('/api/hazard-dict/station-rules', { params })
}

/** 新增/更新人工归属规则 */
export function createStationRule(payload) {
  return request.post('/api/hazard-dict/station-rules', payload)
}

/** 删除人工归属规则 */
export function deleteStationRule(id) {
  return request.delete(`/api/hazard-dict/station-rules/${id}`)
}


/** 获取整改单位 → 业务口 关联列表 */
export function getRectifyUnitBiz() {
  return request.get('/api/rectify-unit-biz')
}

/** 新增 / 更新整改单位 → 业务口 关联（按整改单位 upsert） */
export function saveRectifyUnitBiz(payload) {
  return request.post('/api/rectify-unit-biz', payload)
}

/** 删除单条关联（仅删关联行，不删字典项） */
export function deleteRectifyUnitBiz(id) {
  return request.delete('/api/rectify-unit-biz/' + id)
}

// ─── 问题依据库（标准依据）───────────────────────────────────────────────────
/** 列表（?page&pageSize&keyword&place&category&deductLevel） */
export function getStandardBasisList(params = {}) {
  return request.get('/api/hazards/standard-basis', { params })
}

/** 筛选项（适用场所/问题分类/扣分风险等级 去重列表） */
export function getStandardBasisOptions() {
  return request.get('/api/hazards/standard-basis/options')
}

/** 单条匹配（录入页自动匹配用） */
export function matchStandardBasis(category, description = '', ai = false) {
  // ai=true：字串召回 + 大模型语义精排（服务端失败自动回退，不会报错）
  return request.post('/api/hazards/standard-basis/match', { category, description, ai })
}

/** 新增 */
export function createStandardBasis(payload) {
  return request.post('/api/hazards/standard-basis', payload)
}

/** 修改 */
export function updateStandardBasis(id, payload) {
  return request.put(`/api/hazards/standard-basis/${id}`, payload)
}

/** 删除 */
export function deleteStandardBasis(id) {
  return request.delete(`/api/hazards/standard-basis/${id}`)
}

/** 导入（xlsx），file 为 File 对象 */
export function importStandardBasis(file) {
  const fd = new FormData()
  fd.append('file', file)
  return request.post('/api/hazards/standard-basis/import', fd, {
    headers: { 'Content-Type': 'multipart/form-data' },
  })
}

/** 下载模板（Blob） */
export function getStandardBasisTemplate() {
  return request.get('/api/hazards/standard-basis/template', { responseType: 'blob' })
}

/** 导出（Blob） */
export function exportStandardBasis() {
  return request.get('/api/hazards/standard-basis/export', { responseType: 'blob' })
}

// ─── 隐患排查标准（hazard-standard，底层 = t_hazard_check_standard）──────────────
/** 列表（?page&pageSize&keyword&area&category） */
export function getHazardStandardList(params = {}) {
  return request.get('/api/hazards/hazard-standard', { params })
}

/** 单条匹配（录入页自动匹配用，预留） */
export function matchHazardStandard(category) {
  return request.post('/api/hazards/hazard-standard/match', { category })
}

/** 筛选项（适用区域/排查项目/管理类别 去重列表） */
export function getHazardStandardOptions() {
  return request.get('/api/hazards/hazard-standard/options')
}

/** 新增 */
export function createHazardStandard(payload) {
  return request.post('/api/hazards/hazard-standard', payload)
}

/** 修改 */
export function updateHazardStandard(id, payload) {
  return request.put(`/api/hazards/hazard-standard/${id}`, payload)
}

/** 删除 */
export function deleteHazardStandard(id) {
  return request.delete(`/api/hazards/hazard-standard/${id}`)
}

/** 导入（xlsx），file 为 File 对象 */
export function importHazardStandard(file) {
  const fd = new FormData()
  fd.append('file', file)
  return request.post('/api/hazards/hazard-standard/import', fd, {
    headers: { 'Content-Type': 'multipart/form-data' },
  })
}

/** 下载模板（Blob） */
export function getHazardStandardTemplate() {
  return request.get('/api/hazards/hazard-standard/template', { responseType: 'blob' })
}

/** 导出（Blob） */
export function exportHazardStandard() {
  return request.get('/api/hazards/hazard-standard/export', { responseType: 'blob' })
}

/** 问题人员角色明细 */
export function getHazardPersons(id) {
  return request.get(`/api/hazards/${id}/persons`)
}

/** 手工补录问题人员角色明细 */
export function addHazardPersons(id, persons) {
  return request.post(`/api/hazards/${id}/persons`, { persons })
}

/** 人员库候选人（安全员确认绑定用） */
export function getPersonCandidates(params = {}) {
  return request.get('/api/hazards/person-candidates', { params })
}

/** 确认绑定人员；确认后才纳入重点关注人员统计 */
export function confirmPersonBinding(rowId, personId) {
  return request.patch(`/api/hazards/person-binding/${rowId}/confirm`, { person_id: personId })
}

/** 待绑定人员列表 */
export function getPendingPersons(params = {}) {
  return request.get('/api/hazards/person-pending', { params })
}

/** 重点关注人员统计（只含视频督查 + 已人工确认绑定人员） */
export function getFocusPersons(params = {}) {
  return request.get('/api/hazards/person-risk', { params })
}

/** 重点关注人员问题明细 */
export function getFocusPersonDetail(params = {}) {
  return request.get('/api/hazards/person-risk/detail', { params })
}

/** 导出重点关注人员清单 */
// ── 合规管理（国务院令第853号，Sprint A）────────────────────────────────────
export function getComplianceSummary() {
  return request.get('/api/compliance/summary')
}
export function getChecklist(params = {}) {
  return request.get('/api/compliance/checklist', { params })
}
export function createChecklist(data) {
  return request.post('/api/compliance/checklist', data)
}
export function updateChecklist(id, data) {
  return request.put(`/api/compliance/checklist/${id}`, data)
}
export function getSelfcheckList() {
  return request.get('/api/compliance/selfcheck')
}
export function createSelfcheck(data) {
  return request.post('/api/compliance/selfcheck', data)
}
export function exportSelfcheck() {
  return request.get('/api/compliance/selfcheck/export', { responseType: 'blob' }).then((res) => {
    const blob = new Blob([res.data], { type: 'text/csv;charset=utf-8' })
    const url = window.URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = '月度重大隐患自查报告.csv'
    a.click()
    window.URL.revokeObjectURL(url)
  })
}
export function getMajorHazards() {
  return request.get('/api/compliance/major-hazards')
}
export function saveGovernPlan(id, data) {
  return request.put(`/api/hazards/${id}/govern-plan`, data)
}
export function registerMajorReport(id, data) {
  return request.post(`/api/compliance/major-hazards/${id}/report`, data)
}
export function getRewards() {
  return request.get('/api/compliance/rewards')
}
export function createReward(data) {
  return request.post('/api/compliance/rewards', data)
}
export function getAlerts(params = {}) {
  return request.get('/api/compliance/alerts', { params })
}
export function createAlert(data) {
  return request.post('/api/compliance/alerts', data)
}
export function handleAlert(id, status) {
  return request.patch(`/api/compliance/alerts/${id}`, { status })
}
export function runComplianceScan() {
  return request.post('/api/compliance/scan')
}

// ── Sprint B2：依据库500条试点预标注与人工审核队列 ─────────────────────────
export function getLabelingStats() {
  return request.get('/api/labeling/stats')
}
export function getLabelingQueue(params = {}) {
  return request.get('/api/labeling/queue', { params })
}
export function getLabelingOptions() {
  return request.get('/api/labeling/options')
}
export function startPilotLabeling() {
  return request.post('/api/labeling/run-pilot')
}
export function reviewLabel(id, data) {
  return request.post(`/api/labeling/review/${id}`, data)
}
export function reviewLabelBatch(ids) {
  return request.post('/api/labeling/review-batch', { ids })
}
export function exportLabelingReview() {
  return request.get('/api/labeling/export', { responseType: 'blob', timeout: 60000 }).then((res) => {
    const url = window.URL.createObjectURL(new Blob([res.data], { type: 'text/csv;charset=utf-8' }))
    const a = document.createElement('a')
    a.href = url
    a.download = '依据库预标注审核记录.csv'
    a.click()
    window.URL.revokeObjectURL(url)
  })
}

export function exportFocusPersons(params = {}) {
  return request
    .get('/api/hazards/person-risk/export', { params, responseType: 'blob', timeout: 300000 })
    .then((res) => {
      const blob = new Blob([res.data], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      })
      const url = window.URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = '重点关注人员清单.xlsx'
      a.click()
      window.URL.revokeObjectURL(url)
    })
}

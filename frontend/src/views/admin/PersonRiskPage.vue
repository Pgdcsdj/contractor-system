<template>
  <div class="page">
    <div class="page-head">
      <div>
        <h1>重点关注人员</h1>
        <p class="subtitle">仅统计视频督查问题；人员须安全员人工确认绑定，确认前不纳入统计。当前阶段不打分，仅按角色和问题次数研判。</p>
      </div>
      <button class="btn btn-primary" :disabled="exporting" @click="doExport">{{ exporting ? '导出中…' : '导出清单' }}</button>
    </div>

    <section class="card filter-card">
      <div class="filters">
        <select v-model="filters.role_type" class="form-input">
          <option value="">全部角色</option>
          <option value="violator">违章人</option>
          <option value="guardian">监护人</option>
          <option value="leader">带班人</option>
          <option value="grid_member">网格员</option>
          <option value="grid_leader">网格长</option>
        </select>
        <input v-model="filters.unit_keyword" class="form-input" placeholder="单位/班组" />
        <input v-model="filters.keyword" class="form-input" placeholder="姓名" />
        <input v-model="filters.from" class="form-input" type="date" />
        <input v-model="filters.to" class="form-input" type="date" />
        <button class="btn btn-primary" @click="loadFocus">查询</button>
        <button class="btn btn-outline" @click="resetFilters">重置</button>
      </div>
    </section>

    <section class="card">
      <div class="section-title">
        <h2>统计清单</h2>
        <span class="muted">共 {{ rows.length }} 条（按角色分别统计）</span>
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>姓名</th><th>三级单位</th><th>四级单位</th><th>岗位</th><th>角色</th>
              <th>问题数</th><th>隐患数</th><th>类型数</th><th>最近一次</th><th>操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="r in rows" :key="`${r.person_id}-${r.role_type}`">
              <td><strong>{{ r.person_name }}</strong></td>
              <td>{{ r.unit_name || '-' }}</td>
              <td>{{ r.unit_sub || '-' }}</td>
              <td>{{ r.position || '-' }}</td>
              <td><span class="role-tag">{{ roleLabel(r.role_type) }}</span></td>
              <td>{{ r.issue_count }}</td>
              <td>{{ r.hazard_count }}</td>
              <td>{{ r.category_count }}</td>
              <td>{{ fmt(r.last_issue_at) }}</td>
              <td><button class="btn btn-outline btn-mini" @click="openDetail(r)">明细</button></td>
            </tr>
            <tr v-if="!rows.length"><td colspan="10" class="empty">暂无已确认绑定并纳入统计的人员</td></tr>
          </tbody>
        </table>
      </div>
    </section>

    <section class="card">
      <div class="section-title">
        <h2>待绑定人员</h2>
        <span class="muted">这些人员尚未确认绑定，确认前不进入上方清单</span>
      </div>
      <div class="filters">
        <select v-model="pendingFilters.role_type" class="form-input" @change="loadPending">
          <option value="">全部角色</option>
          <option value="violator">违章人</option>
          <option value="guardian">监护人</option>
          <option value="leader">带班人</option>
          <option value="grid_member">网格员</option>
          <option value="grid_leader">网格长</option>
        </select>
        <input v-model="pendingFilters.keyword" class="form-input" placeholder="姓名/隐患编号/单位" @keyup.enter="loadPending" />
        <button class="btn btn-primary" @click="loadPending">查询</button>
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr><th>角色</th><th>录入姓名</th><th>隐患编号</th><th>单位</th><th>场所</th><th>操作</th></tr></thead>
          <tbody>
            <tr v-for="p in pending" :key="p.id">
              <td><span class="role-tag">{{ roleLabel(p.role_type) }}</span></td>
              <td>{{ p.person_name }}</td>
              <td>{{ p.hazard_code }}</td>
              <td>{{ p.unit_name || '-' }}</td>
              <td>{{ p.location || '-' }}</td>
              <td><button class="btn btn-primary btn-mini" @click="openBind(p)">确认绑定</button></td>
            </tr>
            <tr v-if="!pending.length"><td colspan="6" class="empty">暂无待绑定人员</td></tr>
          </tbody>
        </table>
      </div>
    </section>

    <div v-if="detailVisible" class="modal-mask" @click.self="detailVisible = false">
      <div class="modal">
        <div class="modal-head">
          <h3>{{ detailPerson?.person_name }} · {{ roleLabel(detailPerson?.role_type) }} 问题明细</h3>
          <button class="close" @click="detailVisible = false">×</button>
        </div>
        <div class="modal-body">
          <p v-if="!detailRows.length" class="empty">暂无明细</p>
          <div v-for="d in detailRows" :key="d.id" class="detail-item">
            <div class="detail-top">
              <strong>{{ d.hazard_code }}</strong>
              <span>{{ fmt(d.report_time) }}</span>
              <span>{{ d.unit_name }}</span>
              <span>{{ d.location }}</span>
            </div>
            <p>{{ d.description }}</p>
            <a v-if="d.photo_url" :href="d.photo_url" target="_blank">查看证据照片</a>
          </div>
        </div>
      </div>
    </div>

    <div v-if="bindVisible" class="modal-mask" @click.self="bindVisible = false">
      <div class="modal small">
        <div class="modal-head">
          <h3>绑定人员库人员</h3>
          <button class="close" @click="bindVisible = false">×</button>
        </div>
        <div class="modal-body">
          <p class="tip">待绑定：{{ bindingRow?.role_type ? roleLabel(bindingRow.role_type) : '' }} / {{ bindingRow?.person_name }}</p>
          <div class="filters">
            <input v-model="bindKeyword" class="form-input" placeholder="姓名" @keyup.enter="searchCandidates" />
            <button class="btn btn-primary" :disabled="bindLoading" @click="searchCandidates">查询</button>
          </div>
          <div class="candidate-list">
            <label v-for="c in candidates" :key="c.id" class="candidate">
              <input type="radio" name="risk-person" :value="c.id" v-model="selectedPersonId" />
              <strong>{{ c.name }}</strong>
              <span>{{ c.unit }}{{ c.unit_sub ? ' / ' + c.unit_sub : '' }}</span>
            </label>
          </div>
          <p v-if="searched && !candidates.length" class="empty">未找到候选人员</p>
          <div class="modal-actions">
            <button class="btn btn-outline" @click="bindVisible = false">取消</button>
            <button class="btn btn-primary" :disabled="!selectedPersonId || bindLoading" @click="confirmBind">确认绑定</button>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, reactive, onMounted } from 'vue'
import {
  getFocusPersons, getFocusPersonDetail, getPendingPersons,
  getPersonCandidates, confirmPersonBinding, exportFocusPersons,
} from '@/api/hazard'

const roleLabel = (r) => ({ violator: '违章人', guardian: '监护人', leader: '带班人', grid_member: '网格员', grid_leader: '网格长' }[r] || r || '-')
const fmt = (v) => (v ? new Date(v).toLocaleString('zh-CN') : '-')

const filters = reactive({ role_type: '', unit_keyword: '', keyword: '', from: '', to: '' })
const pendingFilters = reactive({ role_type: '', keyword: '' })
const rows = ref([])
const pending = ref([])
const exporting = ref(false)

const detailVisible = ref(false)
const detailPerson = ref(null)
const detailRows = ref([])

const bindVisible = ref(false)
const bindingRow = ref(null)
const bindKeyword = ref('')
const candidates = ref([])
const selectedPersonId = ref(null)
const bindLoading = ref(false)
const searched = ref(false)

async function loadFocus() {
  const res = await getFocusPersons(filters)
  rows.value = res.data?.data || []
}
function resetFilters() {
  Object.assign(filters, { role_type: '', unit_keyword: '', keyword: '', from: '', to: '' })
  loadFocus()
}
async function loadPending() {
  const res = await getPendingPersons(pendingFilters)
  pending.value = res.data?.data || []
}
async function doExport() {
  exporting.value = true
  try { await exportFocusPersons(filters) } finally { exporting.value = false }
}
async function openDetail(r) {
  detailPerson.value = r
  detailVisible.value = true
  const res = await getFocusPersonDetail({ person_id: r.person_id, role_type: r.role_type })
  detailRows.value = res.data?.data || []
}
function openBind(p) {
  bindingRow.value = p
  bindKeyword.value = p.person_name || ''
  candidates.value = []
  selectedPersonId.value = null
  searched.value = false
  bindVisible.value = true
}
async function searchCandidates() {
  if (!bindKeyword.value.trim()) return
  bindLoading.value = true
  try {
    const res = await getPersonCandidates({ keyword: bindKeyword.value.trim() })
    candidates.value = res.data?.data || []
    searched.value = true
  } finally { bindLoading.value = false }
}
async function confirmBind() {
  if (!bindingRow.value || !selectedPersonId.value) return
  bindLoading.value = true
  try {
    await confirmPersonBinding(bindingRow.value.id, selectedPersonId.value)
    bindVisible.value = false
    await Promise.all([loadFocus(), loadPending()])
  } finally { bindLoading.value = false }
}

onMounted(() => { loadFocus(); loadPending() })
</script>

<style scoped>
.page { padding: 20px; }
.page-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; margin-bottom: 16px; }
h1 { font-size: 22px; margin: 0 0 6px; }
.subtitle { color: var(--c-text-2); font-size: 13px; margin: 0; line-height: 1.6; }
.card { background: #fff; border: 1px solid var(--c-border); border-radius: 12px; padding: 16px; margin-bottom: 16px; }
.section-title { display: flex; align-items: baseline; gap: 10px; margin-bottom: 12px; }
.section-title h2 { font-size: 16px; margin: 0; }
.muted { color: var(--c-text-2); font-size: 12px; }
.filters { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 12px; }
.filters .form-input { width: 170px; }
.table-wrap { overflow-x: auto; }
.data-table { width: 100%; border-collapse: collapse; font-size: 13px; }
.data-table th, .data-table td { border-bottom: 1px solid var(--c-border); padding: 9px 8px; text-align: left; white-space: nowrap; }
.data-table th { background: var(--c-bg-soft); color: var(--c-text-2); font-weight: 600; }
.role-tag { display: inline-block; padding: 2px 8px; border-radius: 6px; background: var(--c-bg-soft); color: var(--c-primary); font-size: 12px; }
.btn-mini { width: auto; padding: 5px 10px; font-size: 12px; }
.empty { color: var(--c-text-2); text-align: center; padding: 18px; }
.modal-mask { position: fixed; inset: 0; background: rgba(15, 23, 42, .45); display: flex; align-items: center; justify-content: center; z-index: 2000; }
.modal { width: min(820px, 92vw); max-height: 82vh; overflow: hidden; background: #fff; border-radius: 12px; display: flex; flex-direction: column; }
.modal.small { width: min(560px, 92vw); }
.modal-head { display: flex; justify-content: space-between; align-items: center; padding: 14px 16px; border-bottom: 1px solid var(--c-border); }
.modal-head h3 { font-size: 15px; margin: 0; }
.close { border: 0; background: transparent; font-size: 22px; cursor: pointer; }
.modal-body { padding: 16px; overflow: auto; }
.detail-item { border: 1px solid var(--c-border); border-radius: 8px; padding: 10px; margin-bottom: 10px; }
.detail-top { display: flex; flex-wrap: wrap; gap: 12px; font-size: 12px; color: var(--c-text-2); }
.detail-item p { margin: 8px 0; }
.tip { color: var(--c-text-2); font-size: 13px; }
.candidate-list { max-height: 260px; overflow: auto; border: 1px solid var(--c-border); border-radius: 8px; }
.candidate { display: flex; gap: 10px; align-items: center; padding: 8px 10px; cursor: pointer; border-bottom: 1px solid var(--c-border); font-size: 13px; }
.candidate span { color: var(--c-text-2); }
.modal-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 12px; }
</style>

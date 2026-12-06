<template>
  <section class="sec person-sec">
    <div class="person-head">
      <h4 class="sec-title">问题人员角色</h4>
      <span class="source-tag">{{ sourceLabel }}</span>
    </div>

    <div v-if="!rows.length" class="empty">暂无人员明细</div>

    <div v-for="item in rows" :key="item.id" class="person-row">
      <div class="person-main">
        <span class="role-tag">{{ roleLabel(item.role_type) }}</span>
        <strong>{{ item.person_name }}</strong>
        <span class="status-tag" :class="statusClass(item.confirm_status)">{{ statusLabel(item.confirm_status) }}</span>
        <span v-if="item.confirm_status === 'confirmed'" class="unit-text">
          {{ item.unit_name || '-' }} / {{ item.unit_sub || '-' }} / {{ item.position || '-' }}
        </span>
        <span v-else-if="item.confirm_status === 'unrecognized'" class="unit-text">{{ item.remark || '不纳入统计' }}</span>
        <span v-else class="unit-text">{{ item.phone || '未填电话' }}</span>
      </div>

      <button v-if="item.confirm_status === 'pending'" class="btn btn-outline btn-mini" @click="openBind(item)">绑定人员</button>
    </div>

    <div v-if="bindingId" class="bind-box">
      <div class="bind-title">绑定人员库人员</div>
      <div class="bind-line">
        <input v-model="keyword" class="form-input" placeholder="输入姓名或手机号搜索" @keyup.enter="searchCandidates" />
        <button class="btn btn-primary btn-mini" :disabled="loading" @click="searchCandidates">{{ loading ? '查询中' : '查询' }}</button>
      </div>
      <div v-if="candidates.length" class="candidate-list">
        <label v-for="c in candidates" :key="c.id" class="candidate">
          <input type="radio" name="person" :value="c.id" v-model="selectedId" />
          <span>{{ c.name }}</span>
          <span class="muted">{{ c.unit }}{{ c.unit_sub ? ' / ' + c.unit_sub : '' }}{{ c.phone ? ' / ' + c.phone : '' }}</span>
        </label>
      </div>
      <p v-else-if="searched" class="muted">未找到候选人员，请换关键词重试。</p>
      <div class="bind-actions">
        <button class="btn btn-outline btn-mini" @click="bindingId = null">取消</button>
        <button class="btn btn-primary btn-mini" :disabled="!selectedId || loading" @click="confirmBind">确认绑定</button>
      </div>
    </div>
  </section>
</template>

<script setup>
import { ref, watch } from 'vue'
import { getPersonCandidates, confirmPersonBinding } from '@/api/hazard'

const props = defineProps({
  hazardId: { type: [Number, String], required: true },
  persons: { type: Array, default: () => [] },
  sourceType: { type: String, default: 'site' },
})

const rows = ref([])
watch(() => props.persons, (v) => { rows.value = Array.isArray(v) ? [...v] : [] }, { immediate: true })

const bindingId = ref(null)
const keyword = ref('')
const candidates = ref([])
const selectedId = ref(null)
const loading = ref(false)
const searched = ref(false)

const roleLabel = (r) => ({ violator: '违章人', guardian: '监护人', leader: '带班人' }[r] || r)
const statusLabel = (s) => ({ pending: '待绑定', confirmed: '已确认', unrecognized: '无法识别' }[s] || s)
const statusClass = (s) => `st-${s}`
const sourceLabel = props.sourceType === 'video' ? '视频督查' : '现场检查'

function openBind(item) {
  bindingId.value = item.id
  keyword.value = item.person_name || ''
  candidates.value = []
  selectedId.value = null
  searched.value = false
}

async function searchCandidates() {
  if (!keyword.value.trim()) return
  loading.value = true
  try {
    const res = await getPersonCandidates({ keyword: keyword.value.trim() })
    candidates.value = res.data?.data || []
    searched.value = true
  } finally {
    loading.value = false
  }
}

async function confirmBind() {
  if (!bindingId.value || !selectedId.value) return
  loading.value = true
  try {
    await confirmPersonBinding(bindingId.value, selectedId.value)
    const res = await getPersonCandidates({ keyword: rows.value.find((r) => r.id === bindingId.value)?.person_name || '' })
    candidates.value = res.data?.data || []
    const hit = candidates.value.find((c) => c.id === selectedId.value)
    const row = rows.value.find((r) => r.id === bindingId.value)
    if (row && hit) {
      row.person_id = hit.id
      row.person_name = hit.name
      row.unit_name = hit.unit || ''
      row.unit_sub = hit.unit_sub || ''
      row.position = hit.position || ''
      row.confirm_status = 'confirmed'
    }
    bindingId.value = null
  } finally {
    loading.value = false
  }
}
</script>

<style scoped>
.person-sec { border: 1px solid var(--c-border); border-radius: 10px; padding: 12px; }
.person-head { display: flex; align-items: center; justify-content: space-between; }
.source-tag { font-size: 12px; color: var(--c-text-2); border: 1px solid var(--c-border); border-radius: 999px; padding: 2px 8px; }
.person-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 8px 0; border-bottom: 1px dashed var(--c-border); }
.person-main { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; min-width: 0; }
.role-tag { font-size: 12px; padding: 2px 8px; border-radius: 6px; background: var(--c-bg-soft); color: var(--c-primary); }
.status-tag { font-size: 12px; padding: 2px 8px; border-radius: 6px; background: var(--c-bg-soft); }
.st-pending { color: var(--c-warning); }
.st-confirmed { color: var(--c-success); }
.st-unrecognized { color: var(--c-text-2); }
.unit-text { font-size: 12px; color: var(--c-text-2); }
.muted { font-size: 12px; color: var(--c-text-2); }
.empty { color: var(--c-text-2); font-size: 13px; }
.bind-box { margin-top: 10px; padding: 10px; border-radius: 8px; background: var(--c-bg-soft); }
.bind-title { font-weight: 600; font-size: 13px; margin-bottom: 8px; }
.bind-line, .bind-actions { display: flex; gap: 8px; }
.bind-line .form-input { flex: 1; }
.bind-actions { justify-content: flex-end; margin-top: 8px; }
.candidate-list { margin-top: 8px; max-height: 180px; overflow: auto; border: 1px solid var(--c-border); border-radius: 6px; }
.candidate { display: flex; gap: 8px; align-items: center; padding: 6px 8px; cursor: pointer; }
.btn-mini { padding: 5px 10px; width: auto; font-size: 12px; }
</style>

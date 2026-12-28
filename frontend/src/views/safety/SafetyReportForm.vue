<template>
  <div class="safety-report-page">
    <div class="card report-card">
      <div class="card-head">
        <div class="head-icon">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M12 2L2 7l10 5 10-5-10-5zM2 17l10 5 10-5M2 12l10 5 10-5"/>
          </svg>
        </div>
        <div class="head-text">
          <h2 class="page-section-title">隐患录入</h2>
          <p class="head-sub">填写隐患信息并提交，系统自动生成编号</p>
        </div>
      </div>

      <div class="form-grid">
        <!-- 检查人（现场问题录入必填；与原上报人字段合并，统一称检查人） -->
        <div class="form-group">
          <label>检查人 <span class="req">*</span></label>
          <input v-model="form.reported_by_name" class="form-input" placeholder="请输入检查人姓名" />
        </div>

        <!-- 检查时间（年月日，必填，不默认录入时间） -->
        <div class="form-group">
          <label>检查时间 <span class="req">*</span></label>
          <input v-model="form.report_time" class="form-input" type="date" />
        </div>

        <!-- 隐患排查项目（下拉选已有项目；最底部可新增并返回） -->
        <div class="form-group">
          <label>隐患排查项目</label>
          <select v-model="form.hazard_investigation_item" class="form-input" @change="onInvestigationChange">
            <option value="">请选择隐患排查项目…</option>
            <option v-for="it in investigationItems" :key="'ii' + it" :value="it">{{ it }}</option>
            <option value="__add_new__">＋ 新增排查项目…</option>
          </select>
        </div>

        <!-- 整改单位（责任单位） -->
        <div class="form-group">
          <label>责任单位 <span class="req">*</span></label>
          <select v-model="form.contractor_unit_id" class="form-input" @change="onUnitChange">
            <option value="">请选择责任单位</option>
            <option v-for="u in units" :key="u.id" :value="u.id">{{ u.unit_name }}</option>
          </select>
        </div>

        <!-- 场所站点（与管理端一致：生产场站 → 施工点两级字典下拉，拼成 location） -->
        <div class="form-group">
          <label>场所站点（生产场站 / 施工点） <span class="req">*</span></label>
          <div class="cascade">
            <select v-model="centerStation" class="form-input" @change="onLocationChange('station')">
              <option value="">生产场站</option>
              <option v-for="c in centerStations" :key="c.code" :value="c.name">{{ c.name }}</option>
            </select>
            <select v-model="wellSite" class="form-input" @change="onLocationChange('site')">
              <option value="">施工点</option>
              <option v-for="w in wellSites" :key="w.code" :value="w.name">{{ w.name }}</option>
            </select>
          </div>
          <p class="field-hint">如果是在生产现场施工作业，请在生产场站选择；如果是新建工程，请在施工点选择。两个不能够同时选择。</p>
        </div>

        <!-- 业务部门 -->
        <div class="form-group">
          <label>业务部门</label>
          <select v-model="form.business_dept" class="form-input" @change="onBizChange">
            <option value="">请选择业务部门…</option>
            <option v-for="d in businessDepts" :key="d.code" :value="d.name">{{ d.name }}</option>
          </select>
        </div>

        <!-- 业务部门负责人（自动带出，不可手填） -->
        <div class="form-group">
          <label>业务部门负责人（自动带出）</label>
          <input class="form-input" :value="form.business_dept_head" readonly placeholder="选择责任单位 + 业务部门后自动带出" />
        </div>

        <!-- 隐患等级 -->
        <div class="form-group">
          <label>隐患等级 <span class="req">*</span></label>
          <select v-model="form.hazard_level" class="form-input">
            <option value="">请选择等级</option>
            <option v-for="l in levels" :key="l.code" :value="l.name">{{ l.name }}</option>
          </select>
        </div>

        <!-- 问题描述 -->
        <div class="form-group full">
          <label>问题描述 <span class="req">*</span></label>
          <textarea v-model="form.description" class="form-input" rows="3" placeholder="描述隐患具体情况、风险点" @input="clearBasisCandidates"></textarea>
        </div>

        <!-- 标准依据（本地算法自动匹配，不使用 AI 精排） -->
        <div class="form-group full">
          <div class="basis-head">
            <span class="basis-head-title">标准依据</span>
            <button
              type="button"
              class="btn btn-mini"
              :disabled="matchingBasis || (!form.hazard_investigation_item && !form.description.trim())"
              @click="doMatchBasis"
            >
              {{ matchingBasis ? '匹配中…' : '自动匹配依据' }}
            </button>
          </div>
          <textarea v-model="form.standard_basis" class="form-input" rows="2" placeholder="填写问题描述后点「自动匹配依据」，可从候选条款中切换；也可直接手填"></textarea>
          <p v-if="basisHint" class="basis-hint" :class="basisHintType">{{ basisHint }}</p>
          <div v-if="basisCandidates.length > 1" class="basis-candidates">
            <span class="basis-candidates-label">候选条款（点击采用）：</span>
            <button
              v-for="(c, i) in basisCandidates"
              :key="(c.code || '') + i"
              type="button"
              class="basis-chip"
              :class="{ active: c.code === activeBasisCode }"
              :title="(c.standard_basis || '') + (c.source ? '｜' + c.source : '')"
              @click="chooseBasis(c)"
            >
              {{ i + 1 }}. {{ c.isCase ? '历史案例·' : '' }}{{ chipLabel(c) }}
            </button>
          </div>
        </div>

        <!-- 整改情况（可多次更新） -->
        <div class="form-group full">
          <label>整改情况</label>
          <textarea v-model="form.rectify_measures" class="form-input" rows="3" placeholder="填写整改情况（若持续整改中，可多次更新）"></textarea>
        </div>

        <!-- 备注（选填） -->
        <div class="form-group full">
          <label>备注</label>
          <textarea v-model="form.remark" class="form-input" rows="2" placeholder="补充说明（选填）"></textarea>
        </div>

        <!-- 整改责任人 -->
        <div class="form-group">
          <label>整改责任人 <span class="req">*</span></label>
          <input v-model="form.responsible_person" class="form-input" placeholder="责任人姓名" />
        </div>

        <!-- 计划完成时间 -->
        <div class="form-group">
          <label>计划完成时间 <span class="req">*</span></label>
          <input v-model="form.plan_finish_time" class="form-input" type="datetime-local" />
        </div>

        <!-- 现场照片 -->
        <div class="form-group full">
          <label>现场照片</label>
          <HazardPhotoUpload v-model="photoUrls" photo-type="report" :max="9" />
        </div>
      </div>

      <div class="form-actions">
        <button class="btn btn-outline" type="button" @click="resetForm" :disabled="submitting">重置</button>
        <button class="btn btn-primary" type="button" @click="handleSubmit" :disabled="submitting">
          {{ submitting ? '提交中…' : '提交上报' }}
        </button>
      </div>
    </div>

    <!-- 新增排查项目浮层（覆盖在当前表单之上；返回即回到录入界面，已填内容不丢） -->
    <div v-if="showAddItem" class="modal-overlay inner-overlay" @click.self="showAddItem = false">
      <div class="modal add-item-modal">
        <h3>新增隐患排查项目</h3>
        <p class="modal-hint">保存后自动选入当前隐患表单</p>
        <input v-model="newItemName" class="form-input" placeholder="如：集团公司第4期类比排查" @keyup.enter="submitNewItem" />
        <div class="modal-actions">
          <button class="btn btn-outline" type="button" @click="showAddItem = false">返回</button>
          <button class="btn btn-primary" type="button" @click="submitNewItem" :disabled="savingItem">
            {{ savingItem ? '保存中…' : '保存并选中' }}
          </button>
        </div>
      </div>
    </div>

    <!-- toast -->
    <transition name="toast">
      <div v-if="toast.show" class="toast" :class="toast.type">{{ toast.msg }}</div>
    </transition>
  </div>
</template>

<script setup>
import { ref, reactive, computed, onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { getHazardDict, getContractorUnits, getRectifyUnitBiz, reportHazard, createHazardDict, matchStandardBasis } from '@/api/hazard'
import HazardPhotoUpload from '@/views/admin/components/HazardPhotoUpload.vue'

const router = useRouter()

const units = ref([])
const levels = ref([])
const businessDepts = ref([])
const bizLinks = ref([])
// 场所站点两级字典（与管理端录入页同口径）
const centerStations = ref([])
const wellSites = ref([])
const centerStation = ref('')
const wellSite = ref('')
const photoUrls = ref([])
const submitting = ref(false)
// 隐患排查项目下拉：字典项（"＋新增"走浮层，保存后自动选中）
const investigationItemDict = ref([])
const showAddItem = ref(false)
const newItemName = ref('')
const savingItem = ref(false)
const prevInvestigationItem = ref('')

// 标准依据自动匹配（仅本地算法，安全员录入不接 AI 精排）
const matchingBasis = ref(false)
const basisHint = ref('')
const basisHintType = ref('')
const basisCandidates = ref([])
const activeBasisCode = ref('')

const investigationItems = computed(() => {
  const set = new Set()
  investigationItemDict.value.forEach((d) => d && d.name && set.add(d.name))
  if (form.hazard_investigation_item) set.add(form.hazard_investigation_item)
  return [...set].sort((a, b) => String(a).localeCompare(String(b), 'zh'))
})

const form = reactive({
  reported_by_name: '',
  report_time: '',
  contractor_unit_id: '',
  unit_name: '',
  location: '',
  business_dept: '',
  hazard_investigation_item: '',
  business_dept_head: '',
  hazard_level: '',
  description: '',
  standard_basis: '',
  rectify_measures: '',
  remark: '',
  responsible_person: '',
  plan_finish_time: '',
})

const toast = reactive({ show: false, msg: '', type: 'success' })
let toastTimer = null
function showToast(msg, type = 'success') {
  toast.msg = msg
  toast.type = type
  toast.show = true
  if (toastTimer) clearTimeout(toastTimer)
  toastTimer = setTimeout(() => { toast.show = false }, 3200)
}

function onUnitChange() {
  const u = units.value.find((x) => String(x.id) === String(form.contractor_unit_id))
  form.unit_name = u ? u.unit_name : ''
  // 该责任单位在当前映射表里只对应一个业务口时自动选中，随后自动带出负责人；
  // 多个业务口时清空让用户明确选择，避免带错人。
  const depts = [...new Set(
    bizLinks.value
      .filter((l) => l.rectify_unit === form.unit_name && l.business_dept)
      .map((l) => l.business_dept)
  )]
  if (!depts.includes(form.business_dept)) {
    form.business_dept = depts.length === 1 ? depts[0] : ''
  }
  applyAutoHead()
}

function onBizChange() {
  applyAutoHead()
}

// 生产场站 / 施工点互斥：选任一项即清空另一项，location 始终只保留选中的那一段
function onLocationChange(source) {
  if (source === 'station' && centerStation.value) wellSite.value = ''
  if (source === 'site' && wellSite.value) centerStation.value = ''
  form.location = centerStation.value || wellSite.value || ''
}

// 选齐「责任单位 + 业务部门」后，从关联表自动带出负责人姓名（写入 business_dept_head）
function applyAutoHead() {
  if (form.unit_name && form.business_dept) {
    const link = bizLinks.value.find(
      (l) => l.rectify_unit === form.unit_name && l.business_dept === form.business_dept
    )
    form.business_dept_head = link && link.head_name ? link.head_name : ''
  } else {
    form.business_dept_head = ''
  }
}

function toSqlDateTime(v) {
  if (!v) return ''
  return v.replace('T', ' ') + (v.length === 16 ? ':00' : '')
}

// 标准依据：只用本地字串算法（ai=false），从依据库 + 历史同类隐患案例中召回
async function doMatchBasis() {
  if (!form.hazard_investigation_item && !form.description.trim()) {
    basisHint.value = '请先填写问题描述或选择隐患排查项目'
    basisHintType.value = 'warn'
    return
  }
  matchingBasis.value = true
  basisHint.value = ''
  try {
    // 第三个参数 false = 关闭 AI 精排，纯本地算法
    const res = await matchStandardBasis(form.hazard_investigation_item, form.description, false)
    const m = res.data?.data || {}
    basisCandidates.value = Array.isArray(m.candidates) ? m.candidates : []
    activeBasisCode.value = ''
    if (m.matched && basisCandidates.value.length) {
      if (m.lowConfidence) {
        activeBasisCode.value = ''
        basisHint.value = '未找到高相关条款，下面只是字面最接近的几条：请补充问题描述关键词，或点选候选、直接手填'
        basisHintType.value = 'warn'
      } else {
        chooseBasis(basisCandidates.value[0], m)
      }
    } else {
      basisHint.value = '未找到相关条款，请补充问题描述关键词或直接手填'
      basisHintType.value = 'warn'
    }
  } catch (e) {
    basisCandidates.value = []
    basisHint.value = '匹配失败：' + (e.response?.data?.error || e.message)
    basisHintType.value = 'warn'
  } finally {
    matchingBasis.value = false
  }
}

// 候选卡片展示「标准名 + 标准号」；历史案例标注来源
function chipLabel(c) {
  const src = String(c.source || '').replace(/\n/g, ' ').trim()
  const doc = (src.match(/《[^》]+》/) || [])[0] || ''
  const no = (src.match(/[A-Z]{2,3}(?:\/T)?\s*\d{2,5}[.\-—]\d{2,4}/) || [])[0] || ''
  if (doc || no) return [doc, no].filter(Boolean).join(' ')
  return c.sub_segment || c.inspect_object || c.category || c.code
}

function chooseBasis(c, matched) {
  if (!c) return
  form.standard_basis = c.standard_basis || ''
  activeBasisCode.value = c.code || ''
  const tag = c.isCase ? '（本单位历史同类隐患依据）' : ''
  const more = basisCandidates.value.length > 1 ? ` · 另有 ${basisCandidates.value.length - 1} 条候选可点选` : ''
  basisHint.value = `${tag}已采用 ${c.code || ''}${c.source ? '：' + String(c.source).slice(0, 70) : ''}${more}`
  basisHintType.value = 'ok'
}

function clearBasisCandidates() {
  basisCandidates.value = []
  activeBasisCode.value = ''
  if (basisHintType.value === 'ok') {
    basisHint.value = ''
    basisHintType.value = ''
  }
}

function resetForm() {
  form.reported_by_name = ''
  form.report_time = ''
  form.contractor_unit_id = ''
  form.unit_name = ''
  form.location = ''
  centerStation.value = ''
  wellSite.value = ''
  form.business_dept = ''
  form.hazard_investigation_item = ''
  prevInvestigationItem.value = ''
  form.business_dept_head = ''
  form.hazard_level = ''
  form.description = ''
  form.standard_basis = ''
  clearBasisCandidates()
  form.rectify_measures = ''
  form.responsible_person = ''
  form.plan_finish_time = ''
  photoUrls.value = []
}

async function handleSubmit() {
  if (!String(form.reported_by_name || '').trim()) return showToast('请填写检查人', 'error')
  if (!form.report_time) return showToast('请选择检查时间', 'error')
  if (!form.unit_name) return showToast('请选择责任单位', 'error')
  if (!form.location.trim()) return showToast('请选择场所站点（生产场站 / 施工点）', 'error')
  if (!form.description.trim()) return showToast('请填写隐患描述', 'error')
  if (!form.hazard_level) return showToast('请选择隐患等级', 'error')
  if (!form.responsible_person.trim()) return showToast('请填写整改责任人', 'error')
  if (!form.plan_finish_time) return showToast('请选择计划完成时间', 'error')

  submitting.value = true
  try {
    const payload = {
      reported_by_name: form.reported_by_name.trim(),
      report_time: form.report_time,
      contractor_unit_id: form.contractor_unit_id ? Number(form.contractor_unit_id) : null,
      unit_name: form.unit_name,
      location: form.location,
      business_dept: form.business_dept,
      hazard_investigation_item: form.hazard_investigation_item,
      business_dept_head: form.business_dept_head,
      description: form.description,
      standard_basis: form.standard_basis,
      hazard_level: form.hazard_level,
      rectify_measures: form.rectify_measures,
      remark: form.remark,
      responsible_person: form.responsible_person,
      plan_finish_time: toSqlDateTime(form.plan_finish_time),
      photo_urls: [...photoUrls.value],
    }
    const res = await reportHazard(payload)
    const code = res.data?.data?.hazard_code
    showToast('隐患已上报，编号：' + code, 'success')
    setTimeout(() => router.push('/safety/workbench'), 1500)
  } catch (e) {
    showToast(e.response?.data?.error || '上报失败', 'error')
  } finally {
    submitting.value = false
  }
}

async function loadOptions() {
  try {
    const [uRes, lRes, bdRes, bizRes, iiRes, csRes, wsRes] = await Promise.all([
      getContractorUnits(),
      getHazardDict('level'),
      getHazardDict('business_dept'),
      getRectifyUnitBiz(),
      getHazardDict('hazard_investigation_item'),
      getHazardDict('center_station'),
      getHazardDict('well_site'),
    ])
    units.value = uRes.data?.data?.list || uRes.data?.data || []
    levels.value = lRes.data?.data || []
    businessDepts.value = bdRes.data?.data || []
    bizLinks.value = bizRes.data?.data || []
    investigationItemDict.value = iiRes.data?.data || []
    centerStations.value = csRes.data?.data || []
    wellSites.value = wsRes.data?.data || []
  } catch (e) {
    showToast(e.response?.data?.error || '字典加载失败', 'error')
  }
}

/** 隐患排查项目切换：选中"＋新增"则打开新增浮层并还原原值 */
function onInvestigationChange() {
  if (form.hazard_investigation_item === '__add_new__') {
    form.hazard_investigation_item = prevInvestigationItem.value || ''
    newItemName.value = ''
    showAddItem.value = true
  } else {
    prevInvestigationItem.value = form.hazard_investigation_item
  }
}

/** 保存新增排查项目 → 自动选中；"返回"按钮仅关闭浮层，表单内容保持不变 */
async function submitNewItem() {
  const name = newItemName.value.trim()
  if (!name) return showToast('请输入项目名称', 'error')
  if (investigationItems.value.includes(name)) {
    form.hazard_investigation_item = name
    prevInvestigationItem.value = name
    showAddItem.value = false
    return showToast('该项目已存在，已为你选中', 'success')
  }
  savingItem.value = true
  try {
    await createHazardDict({
      type: 'hazard_investigation_item',
      code: 'HI' + Date.now(),
      name,
      sort_order: 0,
    })
    investigationItemDict.value.push({ name })
    form.hazard_investigation_item = name
    prevInvestigationItem.value = name
    showAddItem.value = false
    showToast('已新增并选中：' + name, 'success')
  } catch (e) {
    showToast(e.response?.data?.error || '新增项目失败', 'error')
  } finally {
    savingItem.value = false
  }
}

onMounted(loadOptions)
</script>

<style scoped>
.safety-report-page { max-width: 920px; }

/* 新增排查项目浮层 */
.inner-overlay { z-index: 1300; }
.add-item-modal { max-width: 420px; }
.add-item-modal .form-input { width: 100%; margin: 10px 0 4px; box-sizing: border-box; }
.report-card { padding: 24px; }
.card-head { display: flex; align-items: center; gap: 12px; margin-bottom: 22px; }
.card-head .head-text { flex: 1; min-width: 180px; padding-right: 12px; }
.head-icon {
  width: 44px; height: 44px; border-radius: 12px; flex-shrink: 0;
  display: flex; align-items: center; justify-content: center; color: #fff;
  background: linear-gradient(135deg, #b71c1c, #d32f2f);
  box-shadow: 0 6px 16px rgba(183, 28, 28, .3);
}
.page-section-title { font-size: 20px; font-weight: 700; color: var(--c-text); }
.head-sub { font-size: 13px; color: var(--c-text-2); margin-top: 2px; }

.form-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 14px 18px;
}
.form-group.full { grid-column: 1 / -1; }
.form-group label { display: block; font-size: 13px; font-weight: 500; color: var(--c-text-2); margin-bottom: 6px; }
.cascade { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
.field-hint { margin: 6px 0 0; font-size: 12px; line-height: 1.5; color: var(--c-text-3); }
.req { color: var(--c-danger); }

/* 标准依据自动匹配 */
.basis-head { display: flex; align-items: center; gap: 8px; margin-bottom: 6px; }
.basis-head-title { font-size: 13px; font-weight: 500; color: var(--c-text-2); }
.btn-mini {
  margin-left: 8px; padding: 2px 10px; font-size: 12px; line-height: 1.6;
  border: 1px solid var(--c-border); border-radius: 8px; cursor: pointer;
  background: var(--c-bg-soft); color: var(--c-primary);
}
.btn-mini:disabled { opacity: .5; cursor: not-allowed; }
.basis-hint { font-size: 12px; margin: 6px 0 0; line-height: 1.5; }
.basis-hint.ok { color: var(--c-success); }
.basis-hint.warn { color: var(--c-warning); }
.basis-candidates { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-top: 8px; }
.basis-candidates-label { font-size: 12px; color: var(--c-text-3); }
.basis-chip {
  padding: 3px 9px; border: 1px solid var(--c-border); border-radius: 999px;
  background: var(--c-surface); color: var(--c-text-2); font-size: 12px; cursor: pointer;
}
.basis-chip:hover { border-color: var(--c-primary); color: var(--c-primary); }
.basis-chip.active { border-color: var(--c-primary); background: var(--c-primary); color: #fff; }

.form-actions {
  display: flex; gap: 12px; justify-content: flex-end; margin-top: 22px;
}
.form-actions .btn { width: auto; min-width: 120px; }

.toast {
  position: fixed; top: 24px; left: 50%; transform: translateX(-50%);
  z-index: 2000; padding: 12px 20px; border-radius: 12px;
  font-size: 14px; font-weight: 600; color: #fff;
  box-shadow: var(--shadow-lg); max-width: 90vw;
}
.toast.success { background: var(--c-success); }
.toast.error { background: var(--c-danger); }
.toast-enter-active, .toast-leave-active { transition: all .25s ease; }
.toast-enter-from, .toast-leave-to { opacity: 0; transform: translate(-50%, -12px); }

@media (max-width: 640px) {
  .form-grid { grid-template-columns: 1fr; }
  .form-actions { flex-direction: column-reverse; }
  .form-actions .btn { width: 100%; }
}
</style>

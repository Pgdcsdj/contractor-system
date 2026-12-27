<template>
  <div class="users-page">
    <!-- 操作栏 -->
    <div class="toolbar card">
      <div class="search-wrap">
        <span class="search-icon"><Icon name="search" :size="17" /></span>
        <input v-model="keyword" class="search-input" placeholder="搜索编号 / 场所 / 分类 / 条款 / 依据 / 扣分等级…" @input="onSearchChange" />
      </div>
      <div class="filter-group">
        <select v-model="filterPlace" class="filter-select" @change="onFilterChange">
          <option value="">全部适用场所</option>
          <option v-for="p in placeOptions" :key="p" :value="p">{{ p }}</option>
        </select>
        <select v-model="filterCategory" class="filter-select" @change="onFilterChange">
          <option value="">全部问题分类</option>
          <option v-for="c in categoryOptions" :key="c" :value="c">{{ c }}</option>
        </select>
        <select v-model="filterDeduct" class="filter-select" @change="onFilterChange">
          <option value="">全部扣分等级</option>
          <option v-for="d in deductOptions" :key="d" :value="d">{{ d }}</option>
        </select>
        <button v-if="hasFilter" class="btn-ghost" @click="resetFilters">重置</button>
      </div>
      <div class="toolbar-right">
        <span class="total-count">共 {{ total }} 条</span>
        <button class="btn btn-outline" @click="openReviewQueue">
          <Icon name="check" :size="17" />预标注审核<span v-if="labelStats.pending > 0" class="badge">{{ labelStats.pending }}</span>
        </button>
        <button class="btn btn-outline" @click="downloadTemplate"><Icon name="download" :size="17" />模板</button>
        <button class="btn btn-outline" @click="exportLib"><Icon name="download" :size="17" />导出</button>
        <button class="btn btn-outline" @click="showImport = true"><Icon name="upload" :size="17" />导入</button>
        <button class="btn btn-primary" @click="openAdd"><Icon name="plus" :size="17" />新增依据</button>
      </div>
    </div>

    <!-- 表格（横向滚动承载 8 列） -->
    <div class="card table-card">
      <div class="table-scroll">
        <table class="data-table">
          <thead>
            <tr>
              <th>问题编号</th>
              <th>适用场所</th>
              <th>问题分类</th>
              <th>细分环节</th>
              <th>检查对象</th>
              <th>问题具体内容</th>
              <th>检查依据</th>
              <th>扣分风险等级</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-if="loading">
              <td colspan="9" class="empty-cell"><div class="spinner" style="margin:0 auto"></div></td>
            </tr>
            <tr v-else-if="list.length === 0">
              <td colspan="9" class="empty-cell">暂无依据数据，点击「新增依据」或「导入」</td>
            </tr>
            <tr v-for="item in list" :key="item.id">
              <td class="mono">{{ item.code }}</td>
              <td>{{ item.place || '-' }}</td>
              <td><strong>{{ item.category }}</strong></td>
              <td>{{ item.sub_segment || '-' }}</td>
              <td>{{ item.inspect_object || '-' }}</td>
              <td class="basis-cell">{{ item.standard_basis }}</td>
              <td class="source-cell">{{ item.source || '-' }}</td>
              <td>{{ item.deduct_level || '-' }}</td>
              <td class="op-cell">
                <button class="action-link" @click="openEdit(item)"><Icon name="pencil" :size="14" /> 编辑</button>
                <button class="action-link danger" @click="removeItem(item)"><Icon name="trash" :size="14" /> 删除</button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <div class="pagination" v-if="totalPages > 1">
        <button class="pg-btn" :disabled="page === 1" @click="goPage(-1)"><Icon name="chevronLeft" :size="18" /></button>
        <span class="pg-info">{{ page }} / {{ totalPages }}</span>
        <button class="pg-btn" :disabled="page === totalPages" @click="goPage(1)"><Icon name="chevronRight" :size="18" /></button>
      </div>
    </div>

    <!-- 导入弹窗 -->
    <div v-if="showImport" class="modal-overlay" @click.self="showImport = false">
      <div class="modal">
        <h3><Icon name="upload" :size="19" /> Excel 导入安全检查依据</h3>
        <p class="modal-hint">
          请上传 .xlsx 文件，表头列名需包含：<strong>问题分类</strong>（必填）、
          <strong>问题具体内容</strong>（必填）、<strong>检查依据</strong>（选填）。<br />
          可选列：问题编号 / 适用场所 / 细分环节 / 检查对象 / 扣分风险等级。同一问题编号重复导入将更新。<br />
          兼容旧模板列名：违章编号、违章分类、违章条款具体内容。
        </p>
        <div class="file-upload" @click="triggerFile">
          <span class="upload-icon"><Icon name="file" :size="40" /></span>
          <p>{{ selectedFile ? selectedFile.name : '点击上传 .xlsx 文件' }}</p>
        </div>
        <input ref="fileInput" type="file" accept=".xlsx" style="display:none" @change="handleFileChange" />

        <div class="modal-actions">
          <button class="btn btn-outline" @click="showImport = false">取消</button>
          <button class="btn btn-primary" @click="handleImport" :disabled="!selectedFile || importing">
            {{ importing ? '导入中…' : '确认导入' }}
          </button>
        </div>

        <div v-if="importResult" class="import-result" :class="importResult.fail > 0 ? 'has-fail' : 'all-ok'">
          <p>成功 {{ importResult.success }} 条 / 失败 {{ importResult.fail }} 条</p>
          <ul v-if="importResult.failRows && importResult.failRows.length" style="font-size:12px;margin-top:6px;color:var(--c-danger)">
            <li v-for="(f, i) in importResult.failRows.slice(0, 20)" :key="i">第 {{ f.row }} 行：{{ f.reason }}</li>
          </ul>
        </div>
      </div>
    </div>

    <!-- 新增 / 编辑弹窗 -->
    <div v-if="showForm" class="modal-overlay" @click.self="showForm = false">
      <div class="modal">
        <h3><Icon :name="editing ? 'pencil' : 'plus'" :size="19" /> {{ editing ? '编辑依据' : '新增依据' }}</h3>
        <div class="edit-form">
          <div class="form-group">
            <label>问题编号</label>
            <input v-model="form.code" class="form-input" placeholder="留空自动生成（M 开头）" />
          </div>
          <div class="form-group">
            <label>问题分类 *</label>
            <input v-model="form.category" class="form-input" placeholder="如：直接作业安全" />
          </div>
          <div class="form-group">
            <label>适用场所</label>
            <input v-model="form.place" class="form-input" placeholder="如：陆上油气场站" />
          </div>
          <div class="form-group">
            <label>细分环节</label>
            <input v-model="form.sub_segment" class="form-input" placeholder="如：动火作业" />
          </div>
          <div class="form-group">
            <label>检查对象</label>
            <input v-model="form.inspect_object" class="form-input" placeholder="如：作业人员" />
          </div>
          <div class="form-group">
            <label>扣分风险等级</label>
            <input v-model="form.deduct_level" class="form-input" placeholder="如：扣2分/高风险" />
          </div>
          <div class="form-group full">
            <label>问题具体内容 *</label>
            <textarea v-model="form.standard_basis" class="form-input" rows="3" placeholder="违反的标准条款正文"></textarea>
          </div>
          <div class="form-group full">
            <label>检查依据</label>
            <input v-model="form.source" class="form-input" placeholder="如 GB 30871-2022" />
          </div>
        </div>
        <div class="modal-actions">
          <button class="btn btn-outline" @click="showForm = false">取消</button>
          <button class="btn btn-primary" @click="handleSave" :disabled="saving || !form.category || !form.standard_basis">
            {{ saving ? '提交中…' : '保存' }}
          </button>
        </div>
      </div>
    </div>

    <!-- Sprint B2：依据库 500 条试点预标注审核队列（AI 建议与人工定级硬隔离） -->
    <div v-if="showReview" class="modal-overlay" @click.self="closeReviewQueue">
      <div class="modal modal-wide">
        <h3><Icon name="check" :size="19" /> 依据库预标注审核队列（试点 500 条）</h3>
        <p class="modal-hint">
          AI 仅生成建议值，<strong>正式标签与定级权归甲方管理员</strong>；抽样准确率 = 逐条原样采纳 / (逐条采纳 + 逐条纠正)，
          已审核 ≥ {{ labelStats.minReviewSample }} 条且准确率 ≥ {{ labelStats.minAccuracy }}% 才允许扩量；<strong>批量采纳不计入准确率</strong>。
        </p>

        <div class="stat-grid">
          <div class="stat-box"><span>试点总数</span><strong>{{ labelStats.total || 0 }}</strong></div>
          <div class="stat-box"><span>待审核</span><strong>{{ labelStats.pending || 0 }}</strong></div>
          <div class="stat-box"><span>已审核</span><strong>{{ labelStats.reviewed || 0 }}</strong></div>
          <div class="stat-box"><span>逐条采纳</span><strong>{{ labelStats.approved || 0 }}</strong></div>
          <div class="stat-box"><span>逐条纠正</span><strong>{{ labelStats.corrected || 0 }}</strong></div>
          <div class="stat-box" :class="{ ok: labelStats.readyToScale }">
            <span>抽样准确率</span><strong>{{ labelStats.accuracy == null ? '-' : labelStats.accuracy + '%' }}</strong>
          </div>
        </div>
        <div class="gate-bar" :class="{ ok: labelStats.readyToScale }">
          {{ labelStats.readyToScale ? '✅ 已达扩量门槛，可按批次铺开剩余依据库' : `⏳ 扩量门槛：已审核 ≥ ${labelStats.minReviewSample} 且准确率 ≥ ${labelStats.minAccuracy}%（当前未达标）` }}
          <span v-if="labelStats.batchApproved > 0" class="running-tip"> · 另批量采纳 {{ labelStats.batchApproved }} 条（不计入准确率）</span>
          <span v-if="labelStats.running?.running" class="running-tip">
            · AI 预标注进行中 {{ labelStats.running.done }}/{{ labelStats.running.total }}
          </span>
        </div>

        <div class="review-toolbar">
          <select v-model="reviewStatus" class="filter-select" @change="loadReviewQueue">
            <option value="pending">待审核</option>
            <option value="approved">已采纳</option>
            <option value="corrected">已纠正</option>
            <option value="rejected">已驳回</option>
            <option value="all">全部</option>
          </select>
          <input v-model="reviewKeyword" class="search-input" placeholder="搜索编号 / 分类 / 条款…" @input="onReviewSearch" />
          <span class="total-count">队列 {{ reviewTotal }} 条</span>
          <button class="btn btn-primary" @click="handleRunPilot" :disabled="labelStats.running?.running || startingPilot">
            {{ startingPilot ? '启动中…' : (labelStats.running?.running ? '预标注运行中…' : '启动 AI 试点预标注') }}
          </button>
          <button class="btn btn-outline" @click="handleBatchApprove" :disabled="!reviewRows.length || reviewStatus !== 'pending'">批量采纳本页（不计入准确率）</button>
          <button class="btn btn-outline" @click="downloadReviewCsv">导出记录</button>
        </div>

        <div class="table-scroll">
          <table class="data-table review-table">
            <thead>
              <tr>
                <th>编号</th>
                <th>分类 / 具体内容</th>
                <th>AI 作业类别</th>
                <th>AI 管理要素</th>
                <th>AI 等级</th>
                <th>状态</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              <tr v-if="reviewLoading"><td colspan="7" class="empty-cell">加载中…</td></tr>
              <tr v-else-if="reviewRows.length === 0">
                <td colspan="7" class="empty-cell">暂无{{ reviewStatusLabel }}数据，可先点击「启动 AI 试点预标注」</td>
              </tr>
              <template v-for="item in reviewRows" :key="item.id">
                <tr>
                  <td class="mono">{{ item.code }}</td>
                  <td class="basis-cell"><strong>{{ item.category }}</strong> · {{ item.sub_segment }}<br />{{ (item.content || '').slice(0, 140) }}</td>
                  <td>{{ item.ai_work_category || '-' }}</td>
                  <td>{{ item.ai_mgmt_element || '-' }}</td>
                  <td>{{ levelText(item.ai_violation_level) }}</td>
                  <td><span class="review-pill" :class="item.label_status">{{ statusText(item.label_status) }}</span></td>
                  <td class="op-cell" v-if="item.label_status === 'pending'">
                    <button class="action-link" @click="doReview(item, 'approved')">采纳</button>
                    <button class="action-link" @click="startCorrect(item)">纠正</button>
                    <button class="action-link danger" @click="doReview(item, 'rejected')">驳回</button>
                  </td>
                  <td class="op-cell" v-else>
                    <span class="muted-dash">{{ item.label_reviewed_by || '-' }}</span>
                  </td>
                </tr>
                <tr v-if="editingLabelId === item.id" class="correct-row">
                  <td colspan="7">
                    <div class="correct-form">
                      <label>作业类别
                        <select v-model="correctForm.work_category" class="form-input">
                          <option v-for="w in labelOptions.work_categories" :key="w" :value="w">{{ w }}</option>
                        </select>
                      </label>
                      <label>管理要素
                        <select v-model="correctForm.mgmt_element" class="form-input">
                          <option v-for="m in labelOptions.mgmt_elements" :key="m" :value="m">{{ m }}</option>
                        </select>
                      </label>
                      <label>问题性质等级
                        <select v-model.number="correctForm.violation_level" class="form-input">
                          <option :value="0">0 不适用</option>
                          <option :value="1">1 一般低老坏</option>
                          <option :value="2">2 典型低老坏</option>
                          <option :value="3">3 (5+9)严重违章</option>
                        </select>
                      </label>
                      <button class="btn btn-primary" @click="submitCorrect(item)">保存纠正</button>
                      <button class="btn btn-outline" @click="editingLabelId = null">取消</button>
                    </div>
                  </td>
                </tr>
              </template>
            </tbody>
          </table>
        </div>

        <div class="modal-actions">
          <button class="btn btn-outline" @click="closeReviewQueue">关闭</button>
        </div>
      </div>
    </div>

    <transition name="toast">
      <div v-if="toast.show" class="toast" :class="toast.type">{{ toast.msg }}</div>
    </transition>
  </div>
</template>

<script setup>
import { ref, reactive, computed, onMounted, onUnmounted } from 'vue'
import Icon from '@/components/Icon.vue'
import {
  getStandardBasisList,
  getStandardBasisOptions,
  createStandardBasis,
  updateStandardBasis,
  deleteStandardBasis,
  importStandardBasis,
  getStandardBasisTemplate,
  exportStandardBasis,
  getLabelingStats,
  getLabelingQueue,
  getLabelingOptions,
  startPilotLabeling,
  reviewLabel,
  reviewLabelBatch,
  exportLabelingReview,
} from '@/api/hazard'

const list = ref([])
const total = ref(0)
const page = ref(1)
const pageSize = ref(20)
const loading = ref(false)
const keyword = ref('')
const totalPages = computed(() => Math.max(1, Math.ceil(total.value / pageSize.value)))

// ─── 筛选（适用场所 / 问题分类 / 扣分风险等级）─────────────────────────────────
const filterPlace = ref('')
const filterCategory = ref('')
const filterDeduct = ref('')
const placeOptions = ref([])
const categoryOptions = ref([])
const deductOptions = ref([])
const hasFilter = computed(() => !!(filterPlace.value || filterCategory.value || filterDeduct.value))

async function loadOptions() {
  try {
    const res = await getStandardBasisOptions()
    placeOptions.value = res.data?.data?.places || []
    categoryOptions.value = res.data?.data?.categories || []
    deductOptions.value = res.data?.data?.deductLevels || []
  } catch (e) { /* 筛选项加载失败不影响主列表 */ }
}

let searchTimer = null
function onSearchChange() {
  if (searchTimer) clearTimeout(searchTimer)
  searchTimer = setTimeout(() => { page.value = 1; loadList() }, 300)
}

function onFilterChange() {
  page.value = 1
  loadList()
}
function resetFilters() {
  filterPlace.value = ''
  filterCategory.value = ''
  filterDeduct.value = ''
  page.value = 1
  loadList()
}

async function loadList() {
  loading.value = true
  try {
    const res = await getStandardBasisList({
      page: page.value,
      pageSize: pageSize.value,
      keyword: keyword.value,
      place: filterPlace.value,
      category: filterCategory.value,
      deductLevel: filterDeduct.value,
    })
    list.value = res.data?.data?.list || []
    total.value = res.data?.data?.total || 0
  } catch (e) {
    showToast(e.response?.data?.error || '加载失败', 'error')
  } finally {
    loading.value = false
  }
}

function goPage(delta) {
  const next = page.value + delta
  if (next < 1 || next > totalPages.value) return
  page.value = next
  loadList()
}

// ─── 新增 / 编辑 ────────────────────────────────────────────────────────────
const showForm = ref(false)
const editing = ref(null)
const saving = ref(false)
const form = reactive({ code: '', category: '', place: '', sub_segment: '', inspect_object: '', standard_basis: '', source: '', deduct_level: '' })

function openAdd() {
  editing.value = null
  Object.assign(form, { code: '', category: '', place: '', sub_segment: '', inspect_object: '', standard_basis: '', source: '', deduct_level: '' })
  showForm.value = true
}
function openEdit(item) {
  editing.value = item.id
  Object.assign(form, {
    code: item.code || '',
    category: item.category || '',
    place: item.place || '',
    sub_segment: item.sub_segment || '',
    inspect_object: item.inspect_object || '',
    standard_basis: item.standard_basis || '',
    source: item.source || '',
    deduct_level: item.deduct_level || '',
  })
  showForm.value = true
}
async function handleSave() {
  saving.value = true
  try {
    const payload = { ...form }
    if (editing.value) {
      await updateStandardBasis(editing.value, payload)
      showToast('已保存', 'success')
    } else {
      await createStandardBasis(payload)
      showToast('已新增', 'success')
    }
    showForm.value = false
    loadList()
  } catch (e) {
    showToast(e.response?.data?.error || '保存失败', 'error')
  } finally {
    saving.value = false
  }
}
async function removeItem(item) {
  if (!confirm(`确认删除「${item.category}（${item.code}）」的依据？`)) return
  try {
    await deleteStandardBasis(item.id)
    showToast('已删除', 'success')
    loadList()
  } catch (e) {
    showToast(e.response?.data?.error || '删除失败', 'error')
  }
}

// ─── 导入 ──────────────────────────────────────────────────────────────────
const showImport = ref(false)
const selectedFile = ref(null)
const importing = ref(false)
const importResult = ref(null)
const fileInput = ref(null)

function triggerFile() { fileInput.value?.click() }
function handleFileChange(e) {
  const f = e.target.files?.[0]
  if (f) { selectedFile.value = f; importResult.value = null }
}
async function handleImport() {
  if (!selectedFile.value) return
  importing.value = true
  importResult.value = null
  try {
    const res = await importStandardBasis(selectedFile.value)
    importResult.value = {
      success: res.data?.data?.imported || 0,
      fail: res.data?.data?.failed || 0,
      failRows: res.data?.data?.failRows || [],
    }
    showToast('导入完成', 'success')
    selectedFile.value = null
    if (fileInput.value) fileInput.value.value = ''
    loadList()
  } catch (e) {
    showToast(e.response?.data?.error || '导入失败', 'error')
  } finally {
    importing.value = false
  }
}

// ─── 模板 / 导出（blob 下载）─────────────────────────────────────────────────
function downloadBlob(res, filename) {
  const blob = new Blob([res.data], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
  const url = window.URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  window.URL.revokeObjectURL(url)
}
async function downloadTemplate() {
  try {
    const res = await getStandardBasisTemplate()
    downloadBlob(res, 'standard_basis_template.xlsx')
  } catch (e) {
    showToast(e.response?.data?.error || '下载模板失败', 'error')
  }
}
async function exportLib() {
  try {
    const res = await exportStandardBasis()
    downloadBlob(res, 'standard_basis_export.xlsx')
  } catch (e) {
    showToast(e.response?.data?.error || '导出失败', 'error')
  }
}

const toast = reactive({ show: false, msg: '', type: 'success' })
let toastTimer = null
function showToast(msg, type = 'success') {
  toast.msg = msg
  toast.type = type
  toast.show = true
  if (toastTimer) clearTimeout(toastTimer)
  toastTimer = setTimeout(() => { toast.show = false }, 3200)
}

// ── Sprint B2：预标注审核队列 ────────────────────────────────────────────────
const showReview = ref(false)
const labelStats = reactive({ pending: 0, total: 0, reviewed: 0, approved: 0, corrected: 0, batchApproved: 0, accuracy: null,
  minReviewSample: 100, minAccuracy: 95, readyToScale: false, running: { running: false, done: 0, total: 0 } })
const labelOptions = reactive({ work_categories: [], mgmt_elements: [] })
const reviewRows = ref([])
const reviewTotal = ref(0)
const reviewStatus = ref('pending')
const reviewKeyword = ref('')
const reviewLoading = ref(false)
const startingPilot = ref(false)
const editingLabelId = ref(null)
const correctForm = reactive({ work_category: '', mgmt_element: '', violation_level: 0 })
let reviewTimer = null
let reviewSearchTimer = null

const reviewStatusLabel = computed(() => ({
  pending: '待审核', approved: '已采纳', corrected: '已纠正', rejected: '已驳回', all: '',
})[reviewStatus.value] || '')
function levelText(v) {
  return ['0 不适用', '1 一般低老坏', '2 典型低老坏', '3 (5+9)严重违章'][Number(v)] || '-'
}
function statusText(s) {
  return { unlabeled: '未标注', pending: '待审核', approved: '已采纳', corrected: '已纠正', rejected: '已驳回' }[s] || s || '-'
}

async function loadLabelStats() {
  try {
    const res = await getLabelingStats()
    Object.assign(labelStats, res.data?.data || {})
  } catch { /* 队列未启用时不打扰主列表 */ }
}
async function loadReviewQueue() {
  reviewLoading.value = true
  try {
    const res = await getLabelingQueue({ status: reviewStatus.value, keyword: reviewKeyword.value, pageSize: 20 })
    const d = res.data?.data || {}
    reviewRows.value = d.rows || []
    reviewTotal.value = d.total || 0
  } catch (e) {
    showToast(e.response?.data?.error || '审核队列加载失败', 'error')
  } finally {
    reviewLoading.value = false
  }
}
async function openReviewQueue() {
  showReview.value = true
  if (!labelOptions.work_categories.length) {
    try {
      const r = await getLabelingOptions()
      Object.assign(labelOptions, r.data?.data || {})
    } catch { /* ignore */ }
  }
  await Promise.all([loadLabelStats(), loadReviewQueue()])
  if (reviewTimer) clearInterval(reviewTimer)
  reviewTimer = setInterval(async () => {
    await loadLabelStats()
    if (labelStats.running?.running || reviewStatus.value === 'pending') await loadReviewQueue()
  }, 3000)
}
function closeReviewQueue() {
  showReview.value = false
  editingLabelId.value = null
  if (reviewTimer) { clearInterval(reviewTimer); reviewTimer = null }
}
function onReviewSearch() {
  if (reviewSearchTimer) clearTimeout(reviewSearchTimer)
  reviewSearchTimer = setTimeout(loadReviewQueue, 300)
}
async function handleRunPilot() {
  startingPilot.value = true
  try {
    const r = await startPilotLabeling()
    showToast('AI 试点预标注已启动，后台分批执行中', 'success')
    await loadLabelStats()
    await loadReviewQueue()
  } catch (e) {
    showToast(e.response?.data?.error || '启动失败', 'error')
  } finally {
    startingPilot.value = false
  }
}
async function doReview(item, decision) {
  try {
    await reviewLabel(item.id, { decision })
    showToast(decision === 'approved' ? '已采纳 AI 建议' : '已驳回', 'success')
    await Promise.all([loadLabelStats(), loadReviewQueue()])
  } catch (e) {
    showToast(e.response?.data?.error || '审核失败', 'error')
  }
}
function startCorrect(item) {
  editingLabelId.value = item.id
  correctForm.work_category = item.ai_work_category || labelOptions.work_categories?.[0] || ''
  correctForm.mgmt_element = item.ai_mgmt_element || labelOptions.mgmt_elements?.[0] || ''
  correctForm.violation_level = Number(item.ai_violation_level ?? 0)
}
async function submitCorrect(item) {
  try {
    await reviewLabel(item.id, {
      decision: 'corrected',
      work_category: correctForm.work_category,
      mgmt_element: correctForm.mgmt_element,
      violation_level: correctForm.violation_level,
    })
    editingLabelId.value = null
    showToast('纠正已保存（计入抽样准确率分母）', 'success')
    await Promise.all([loadLabelStats(), loadReviewQueue()])
  } catch (e) {
    showToast(e.response?.data?.error || '保存失败', 'error')
  }
}
async function handleBatchApprove() {
  try {
    const r = await reviewLabelBatch(reviewRows.value.map((x) => x.id))
    showToast(`已采纳 ${r.data?.data?.affectedRows || 0} 条`, 'success')
    await Promise.all([loadLabelStats(), loadReviewQueue()])
  } catch (e) {
    showToast(e.response?.data?.error || '批量采纳失败', 'error')
  }
}
async function downloadReviewCsv() {
  try { await exportLabelingReview() }
  catch (e) { showToast(e.response?.data?.error || '导出失败', 'error') }
}

onMounted(async () => {
  await loadOptions()
  loadList()
  loadLabelStats()
})
onUnmounted(() => {
  if (reviewTimer) clearInterval(reviewTimer)
  if (reviewSearchTimer) clearTimeout(reviewSearchTimer)
})
</script>

<style scoped>
.users-page { max-width: 1280px; }
.toolbar { display: flex; align-items: center; gap: 12px; padding: 14px 18px; margin-bottom: 16px; flex-wrap: wrap; }
.filter-group { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.filter-select { padding: 9px 10px; border: 1px solid var(--c-border); border-radius: 10px; background: var(--c-bg); color: var(--c-text); font-size: 14px; max-width: 200px; }
.btn-ghost { background: transparent; border: none; color: var(--c-primary); cursor: pointer; font-size: 13px; padding: 6px 8px; white-space: nowrap; }
.search-wrap { position: relative; flex: 1; min-width: 240px; }
.search-icon { position: absolute; left: 12px; top: 50%; transform: translateY(-50%); color: var(--c-text-2); }
.search-input { width: 100%; padding: 9px 12px 9px 38px; border: 1px solid var(--c-border); border-radius: 10px; background: var(--c-bg); color: var(--c-text); }
.toolbar-right { display: flex; align-items: center; gap: 8px; }
.total-count { font-size: 13px; color: var(--c-text-2); white-space: nowrap; }
.table-card { padding: 8px 0 16px; }
.table-scroll { overflow-x: auto; }
.data-table { width: 100%; border-collapse: collapse; min-width: 1100px; }
.data-table th, .data-table td { padding: 12px 14px; text-align: left; border-bottom: 1px solid var(--c-border); font-size: 14px; vertical-align: top; }
.data-table th { font-size: 12px; color: var(--c-text-2); font-weight: 600; background: var(--c-bg-soft); white-space: nowrap; }
.basis-cell { max-width: 640px; min-width: 360px; width: 42%; white-space: pre-wrap; word-break: break-word; line-height: 1.5; }
.source-cell { max-width: 280px; min-width: 160px; word-break: break-all; line-height: 1.5; }
.op-cell { white-space: nowrap; }
.mono { font-family: ui-monospace, monospace; }
.empty-cell { text-align: center; color: var(--c-text-2); padding: 28px; }
.action-link { background: none; border: none; color: var(--c-primary); cursor: pointer; font-size: 13px; margin-right: 10px; }
.action-link.danger { color: var(--c-danger); }
.pagination { display: flex; align-items: center; justify-content: center; gap: 12px; margin-top: 14px; }
.pg-btn { width: 34px; height: 34px; border-radius: 8px; border: 1px solid var(--c-border); background: var(--c-bg); color: var(--c-text); cursor: pointer; }
.pg-btn:disabled { opacity: .4; cursor: not-allowed; }
.pg-info { font-size: 13px; color: var(--c-text-2); }

.modal-overlay { position: fixed; inset: 0; background: rgba(0,0,0,.45); display: flex; align-items: center; justify-content: center; z-index: 1500; padding: 20px; }
.modal { background: var(--c-bg); border-radius: 16px; padding: 22px; width: 100%; max-width: 560px; max-height: 88vh; overflow: auto; box-shadow: var(--shadow-lg); }
.modal h3 { display: flex; align-items: center; gap: 8px; font-size: 17px; margin-bottom: 14px; }
.modal-hint { font-size: 13px; color: var(--c-text-2); line-height: 1.6; margin-bottom: 14px; }
.file-upload { border: 1.5px dashed var(--c-border); border-radius: 12px; padding: 28px; text-align: center; cursor: pointer; color: var(--c-text-2); }
.upload-icon { color: var(--c-text-2); display: block; margin-bottom: 8px; }
.modal-actions { display: flex; justify-content: flex-end; gap: 10px; margin-top: 18px; }
.edit-form { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }
.edit-form .form-group.full { grid-column: 1 / -1; }
.edit-form label { display: block; font-size: 13px; font-weight: 500; color: var(--c-text-2); margin-bottom: 6px; }
.form-input { width: 100%; padding: 9px 12px; border: 1px solid var(--c-border); border-radius: 10px; background: var(--c-bg); color: var(--c-text); }
.import-result { margin-top: 14px; padding: 12px 14px; border-radius: 10px; font-size: 14px; }
.import-result.all-ok { background: rgba(16,185,129,.12); color: var(--c-success); }
.import-result.has-fail { background: rgba(239,68,68,.1); color: var(--c-danger); }
.btn { display: inline-flex; align-items: center; gap: 6px; padding: 8px 14px; border-radius: 10px; font-size: 14px; font-weight: 600; cursor: pointer; border: 1px solid transparent; }
.btn-primary { background: var(--c-primary); color: #fff; }
.btn-outline { background: transparent; border-color: var(--c-border); color: var(--c-text); }
.btn:disabled { opacity: .55; cursor: not-allowed; }
.toast { position: fixed; top: 24px; left: 50%; transform: translateX(-50%); z-index: 2000; padding: 12px 20px; border-radius: 12px; font-size: 14px; font-weight: 600; color: #fff; box-shadow: var(--shadow-lg); max-width: 90vw; }
.toast.success { background: var(--c-success); }
.toast.error { background: var(--c-danger); }
.toast-enter-active, .toast-leave-active { transition: all .25s ease; }
.toast-enter-from, .toast-leave-to { opacity: 0; transform: translate(-50%, -12px); }
/* Sprint B2 审核队列 */
.badge { display: inline-block; margin-left: 6px; padding: 1px 7px; border-radius: 999px; background: var(--c-primary); color: #fff; font-size: 11px; font-weight: 700; }
.modal-wide { max-width: 1180px; }
.stat-grid { display: grid; grid-template-columns: repeat(6, 1fr); gap: 10px; margin-bottom: 10px; }
.stat-box { background: var(--c-bg-soft); border: 1px solid var(--c-border); border-radius: 10px; padding: 10px 12px; display: flex; flex-direction: column; gap: 4px; }
.stat-box span { font-size: 12px; color: var(--c-text-2); }
.stat-box strong { font-size: 19px; }
.stat-box.ok { border-color: var(--c-success); }
.gate-bar { font-size: 13px; padding: 9px 12px; border-radius: 10px; background: var(--c-bg-soft); color: var(--c-text-2); margin-bottom: 12px; }
.gate-bar.ok { color: var(--c-success); }
.running-tip { color: var(--c-primary); font-weight: 600; }
.review-toolbar { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; margin-bottom: 12px; }
.review-toolbar .search-input { flex: 1; min-width: 180px; }
.review-table { min-width: 940px; }
.review-table .basis-cell { max-width: 360px; min-width: 220px; width: 34%; font-size: 13px; }
.review-pill { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 12px; background: var(--c-bg-soft); color: var(--c-text-2); }
.review-pill.approved { color: var(--c-success); }
.review-pill.corrected { color: var(--c-primary); }
.review-pill.rejected { color: var(--c-danger); }
.correct-row td { background: var(--c-bg-soft); }
.correct-form { display: flex; align-items: flex-end; gap: 12px; flex-wrap: wrap; }
.correct-form label { display: flex; flex-direction: column; gap: 4px; font-size: 12px; color: var(--c-text-2); min-width: 170px; }
.muted-dash { color: var(--c-text-2); font-size: 12px; }
@media (max-width: 900px) { .stat-grid { grid-template-columns: repeat(3, 1fr); } }
@media (max-width: 640px) { .edit-form { grid-template-columns: 1fr; } .stat-grid { grid-template-columns: repeat(2, 1fr); } }
</style>

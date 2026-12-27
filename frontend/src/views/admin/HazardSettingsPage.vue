<template>
  <div class="hazard-settings-page">
    <div class="card">
      <div class="header">
        <h2>隐患模块设置</h2>
        <button class="btn btn-primary" @click="openAdd">
          + 新增{{ currentTab.label }}
        </button>
        <button class="btn btn-outline" v-if="isLocationTab" @click="showLocImport = true">导入位置</button>
        <button class="btn btn-outline" v-if="isStationTab" @click="showMapImport = true">按运维明细表回填</button>
        <button class="btn btn-outline" v-if="isStationTab" :disabled="backfilling" @click="doBackfill">
          {{ backfilling ? '归属中…' : '重新归属隐患' }}
        </button>
      </div>

      <div v-if="backfillMsg" class="backfill-bar" :class="{ warn: backfillWarn }">
        {{ backfillMsg }}
      </div>

      <!-- 分段 Tab：数组驱动（隐患分级 / 生产场站 / 施工点 / 隐患排查项目） -->
      <div class="tabs">
        <button
          v-for="t in DICT_TABS"
          :key="t.type"
          class="tab"
          :class="{ active: activeTab === t.type }"
          @click="activeTab = t.type"
        >
          {{ t.label }}
        </button>
      </div>

      <!-- 通用字典表：根据 activeTab 渲染 dictMap[activeTab] -->
      <table class="data-table">
        <thead>
          <tr>
            <th>排序</th>
            <th>编码</th>
            <th>名称</th>
            <th v-if="isStationTab">中心站</th>
            <th v-if="isStationTab">集气站</th>
            <th>操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-if="loadingMap[activeTab]">
            <td :colspan="colspan" class="empty-cell">加载中…</td>
          </tr>
          <tr v-else-if="currentList.length === 0">
            <td :colspan="colspan" class="empty-cell">暂无{{ currentTab.label }}，请新增</td>
          </tr>
          <tr v-for="item in currentList" :key="item.id">
            <td>{{ item.sort_order }}</td>
            <td><code class="code-cell">{{ item.code }}</code></td>
            <td><strong>{{ item.name }}</strong></td>
            <td v-if="isStationTab">
              <span v-if="item.center_station_name" class="tag-center">{{ item.center_station_name }}</span>
              <span v-else class="muted-dash">未归属</span>
            </td>
            <td v-if="isStationTab">{{ item.gas_station_name || '-' }}</td>
            <td>
              <button class="action-link" @click="openEdit(item, activeTab)">编辑</button>
              <button class="action-link danger" @click="removeItem(item, activeTab)">删除</button>
            </td>
          </tr>
        </tbody>
      </table>

    </div>

    <!-- 新增/编辑弹窗（通用：code / name / sort；默认等级仅 category） -->
    <div v-if="showForm" class="modal-overlay" @click.self="showForm = false">
      <div class="modal">
        <h3>{{ title }}</h3>
        <div class="form-group">
          <label>编码 (code)</label>
          <input v-model="formCode" class="form-input" :disabled="!!editingId" placeholder="如：A 或 重大" />
        </div>
        <div class="form-group">
          <label>名称 (name)</label>
          <input v-model="formName" class="form-input" placeholder="如：作业 或 重大" />
        </div>
        <div class="form-group" v-if="formType === 'center_station'">
          <label>所属中心站</label>
          <input
            v-model="formCenterStation"
            class="form-input"
            list="center-station-options"
            placeholder="如：马103中心站（用于中心站排名统计）"
          />
          <datalist id="center-station-options">
            <option v-for="c in centerStationOptions" :key="c" :value="c" />
          </datalist>
        </div>
        <div class="form-group" v-if="formType === 'center_station'">
          <label>所属集气站（场站）</label>
          <input
            v-model="formGasStation"
            class="form-input"
            list="gas-station-options"
            placeholder="如：马101集气站 / 马10脱水井场"
          />
          <datalist id="gas-station-options">
            <option v-for="g in gasStationOptions" :key="g" :value="g" />
          </datalist>
        </div>
        <div class="form-group">
          <label>排序</label>
          <input v-model.number="formSort" type="number" class="form-input" min="0" />
        </div>
        <div class="modal-actions">
          <button class="btn btn-outline" @click="showForm = false">取消</button>
          <button class="btn btn-primary" @click="handleSave" :disabled="!formCode.trim() || !formName.trim() || saving">
            {{ saving ? '保存中…' : '保存' }}
          </button>
        </div>
      </div>
    </div>

    <!-- 导入位置字典弹窗（生产场站 / 施工点，T07） -->
    <div v-if="showLocImport" class="modal-overlay" @click.self="showLocImport = false">
      <div class="modal">
        <h3>导入位置字典（{{ currentTab.label }}）</h3>
        <p class="modal-hint">上传 .xlsx，文件需含「生产场站」「施工点」两个工作表，各取第 2 列作为字典项（INSERT IGNORE 幂等，重复项自动跳过）。</p>
        <div class="form-group">
          <input type="file" accept=".xlsx,.xls" @change="onLocFileChange" />
        </div>
        <p v-if="locImportMsg" class="loc-msg" :class="locImportType">{{ locImportMsg }}</p>
        <div class="modal-actions">
          <button class="btn btn-outline" @click="showLocImport = false" :disabled="locImporting">取消</button>
          <button class="btn btn-primary" @click="submitLocImport" :disabled="!locFile || locImporting">
            {{ locImporting ? '导入中…' : '开始导入' }}
          </button>
        </div>
      </div>
    </div>

    <!-- 按「各中心站运维区域明细表」回填中心站 / 集气站 -->
    <div v-if="showMapImport" class="modal-overlay" @click.self="showMapImport = false">
      <div class="modal">
        <h3>按运维区域明细表回填归属</h3>
        <p class="modal-hint">
          上传《通南巴项目部-各中心站运维区域明细表》。系统读取「中心站名称」「场站（采气井台）」「场内单井」三列，
          自动把每个生产场站归到对应的中心站与集气站（按单井名匹配，匹配不上的保留原值）。
        </p>
        <div class="form-group">
          <input type="file" accept=".xlsx,.xls" @change="onMapFileChange" />
        </div>
        <p v-if="mapMsg" class="loc-msg" :class="mapMsgType">{{ mapMsg }}</p>
        <div v-if="mapResult" class="map-result">
          <div class="map-line">匹配成功：<b>{{ mapResult.matched }}</b> 个场站；未匹配：<b>{{ mapResult.unmatchedCount }}</b> 行</div>
          <div class="map-line" v-if="mapResult.byCenter">
            各中心站已归属：
            <span v-for="(v, k) in mapResult.byCenter" :key="k" class="map-chip">{{ k }} {{ v }}</span>
          </div>
          <div class="map-line warn" v-if="mapResult.unmatchedCount">
            未匹配行（前 50）：{{ (mapResult.unmatched || []).map((x) => x.well || x.station).slice(0, 20).join('、') }}
          </div>
          <div class="map-line warn" v-if="(mapResult.stillUnassigned || []).length">
            仍未归属的场站（{{ mapResult.stillUnassigned.length }}）：{{ mapResult.stillUnassigned.slice(0, 20).join('、') }}
          </div>
        </div>
        <div class="modal-actions">
          <button class="btn btn-outline" @click="showMapImport = false" :disabled="mapImporting">关闭</button>
          <button class="btn btn-primary" @click="submitMapImport" :disabled="!mapFile || mapImporting">
            {{ mapImporting ? '回填中…' : '开始回填' }}
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, reactive, computed, onMounted, watch } from 'vue'
import {
  getHazardDict,
  createHazardDict,
  updateHazardDict,
  deleteHazardDict,
  importLocationDict,
  importStationMap,
  backfillHazardStation,
} from '@/api/hazard'

// 隐患等级枚举（与后端 LEVELS 保持一致：重大隐患 / 一般隐患）
// 「较大隐患」已于 2026-11-09 下线，存量数据并入一般隐患
const LEVELS = ['重大隐患', '一般隐患']

// 字典 Tab 配置（数组驱动；原「整改单位」「业务部门」合并为「整改单位·业务口」关联维护区）
// 字典 Tab 配置（数组驱动）。
// 2026-12-07 主数据治理：原「业务口」「责任单位·业务口」两个独立维护入口已废——
// 责任单位统一以「网格化管理」单位库为准，业务口随单位在网格库维护。
// 数据（business_dept 字典 / t_rectify_unit_biz 关联）保留，录入页仍可读取自动带出负责人。
const DICT_TABS = [
  { type: 'level', label: '隐患分级' },
  { type: 'center_station', label: '生产场站' },
  { type: 'well_site', label: '施工点' },
  { type: 'hazard_investigation_item', label: '隐患排查项目' },
  // 2026-12-08 隐患分类：导入模板 D 列下拉源（字典 type='category'）
  { type: 'category', label: '隐患分类' },
  // ── Sprint B1：合规五维字典（2026-12-27；初期不强制必填，仅作推荐/预标注）──
  { type: 'work_category', label: '作业类别' },
  { type: 'mgmt_element', label: '管理要素' },
  { type: 'problem_type', label: '问题类型' },
  { type: 'violation_level', label: '问题性质等级' },
  { type: 'check_source', label: '检查来源' },
  { type: 'responsible_role', label: '责任角色' },
]

const activeTab = ref('level')
// 生产场站 Tab：额外展示「中心站 / 集气站」两列（用于按中心站统计排名）
const isStationTab = computed(() => activeTab.value === 'center_station')
// 表格列数（基数 4：排序/编码/名称/操作；生产场站 +2）
const colspan = computed(() => 4 + (isStationTab.value ? 2 : 0))

const dictMap = reactive({})
const loadingMap = reactive({})

const showForm = ref(false)
const editingId = ref(null)
const formType = ref('category')
const formCode = ref('')
const formName = ref('')
const formDefaultLevel = ref('一般')
const formSort = ref(99)
const formCenterStation = ref('')
const formGasStation = ref('')
const saving = ref(false)

// 中心站下拉建议值：四个中心站固定前置 + 已有数据去重
const CENTER_STATIONS = ['马103中心站', '马1-11中心站', '马10中心站', '马3中心站']
const centerStationOptions = computed(() => {
  const used = (dictMap['center_station'] || [])
    .map((i) => i.center_station_name)
    .filter(Boolean)
  return Array.from(new Set([...CENTER_STATIONS, ...used]))
})
const gasStationOptions = computed(() => {
  const used = (dictMap['center_station'] || [])
    .map((i) => i.gas_station_name)
    .filter(Boolean)
  return Array.from(new Set(used)).sort()
})

const currentTab = computed(
  () => DICT_TABS.find((t) => t.type === activeTab.value) || DICT_TABS[0]
)
// 当前 activeTab 对应的字典列表
const currentList = computed(() => dictMap[activeTab.value] || [])

const title = computed(() => {
  const prefix = editingId.value ? '编辑' : '新增'
  return `${prefix}${currentTab.value.label}`
})

// 通用加载某个 type 的字典项
async function loadType(type) {
  loadingMap[type] = true
  try {
    const res = await getHazardDict(type)
    dictMap[type] = res.data?.data || []
  } catch {
    dictMap[type] = []
  } finally {
    loadingMap[type] = false
  }
}

function openAdd() {
  formType.value = activeTab.value
  editingId.value = null
  formCode.value = ''
  formName.value = ''
  formDefaultLevel.value = '一般'
  formSort.value = 99
  formCenterStation.value = ''
  formGasStation.value = ''
  showForm.value = true
}

function openEdit(item, type) {
  formType.value = type
  editingId.value = item.id
  formCode.value = item.code
  formName.value = item.name
  formDefaultLevel.value = item.default_level || '一般'
  formSort.value = item.sort_order
  formCenterStation.value = item.center_station_name || ''
  formGasStation.value = item.gas_station_name || ''
  showForm.value = true
}

async function handleSave() {
  if (!formCode.value.trim() || !formName.value.trim()) return
  saving.value = true
  try {
    const payload = {
      type: formType.value,
      code: formCode.value.trim(),
      name: formName.value.trim(),
      sort_order: Number(formSort.value) || 0,
    }
    if (formType.value === 'center_station') {
      payload.center_station_name = formCenterStation.value.trim()
      payload.gas_station_name = formGasStation.value.trim()
    }
    if (editingId.value) {
      await updateHazardDict(editingId.value, payload)
    } else {
      await createHazardDict(payload)
    }
    showForm.value = false
    await loadType(formType.value)
  } catch (e) {
    alert(e.response?.data?.error || '操作失败')
  } finally {
    saving.value = false
  }
}

// 表格内联修改默认等级（仅 category）
async function onDefaultLevelChange(item) {
  try {
    await updateHazardDict(item.id, { type: 'category', default_level: item.default_level })
  } catch (e) {
    alert(e.response?.data?.error || '操作失败')
    loadType('category') // 失败回滚
  }
}

function removeItem(item, type) {
  const label = DICT_TABS.find((t) => t.type === type)?.label || '项'
  if (!confirm(`确定删除${label}"${item.name}"？`)) return
  deleteHazardDict(item.id, type)
    .then(() => loadType(type))
    .catch((e) => alert(e.response?.data?.error || '操作失败'))
}

// ─── 位置字典导入（生产场站 / 施工点，T07） ──────────────────────────────
const showLocImport = ref(false)
const locFile = ref(null)
const locImporting = ref(false)
const locImportMsg = ref('')
const locImportType = ref('success')
const isLocationTab = computed(() => activeTab.value === 'center_station' || activeTab.value === 'well_site')

function onLocFileChange(e) {
  const f = e.target.files && e.target.files[0]
  locFile.value = f ? f : null
}

async function submitLocImport() {
  if (!locFile.value || locImporting.value) return
  locImporting.value = true
  locImportMsg.value = ''
  try {
    const res = await importLocationDict(locFile.value)
    const d = res.data?.data || {}
    locImportType.value = 'success'
    locImportMsg.value = d.message || '导入完成'
    showLocImport.value = false
    locFile.value = null
    await loadType(activeTab.value)
  } catch (e) {
    locImportType.value = 'error'
    locImportMsg.value = e.response?.data?.error || '导入失败'
  } finally {
    locImporting.value = false
  }
}

// ─── 按运维区域明细表回填中心站 / 集气站 ────────────────────────────────
const showMapImport = ref(false)
const mapFile = ref(null)
const mapImporting = ref(false)
const mapMsg = ref('')
const mapMsgType = ref('success')
const mapResult = ref(null)

function onMapFileChange(e) {
  const f = e.target.files && e.target.files[0]
  mapFile.value = f || null
  mapResult.value = null
  mapMsg.value = ''
}

async function submitMapImport() {
  if (!mapFile.value || mapImporting.value) return
  mapImporting.value = true
  mapMsg.value = ''
  try {
    const res = await importStationMap(mapFile.value)
    mapMsgType.value = 'success'
    mapMsg.value = res.data?.message || '回填完成'
    mapResult.value = res.data?.data || null
    await loadType('center_station')
  } catch (e) {
    mapMsgType.value = 'error'
    mapMsg.value = e.response?.data?.error || '回填失败'
    mapResult.value = null
  } finally {
    mapImporting.value = false
  }
}

// ─── 按归属规则批量回填隐患的中心站 / 场站 ──────────────────────────────
const backfilling = ref(false)
const backfillMsg = ref('')
const backfillWarn = ref(false)

async function doBackfill() {
  if (backfilling.value) return
  backfilling.value = true
  backfillWarn.value = false
  backfillMsg.value = ''
  try {
    const res = await backfillHazardStation(false)
    const d = res.data?.data || {}
    const centers = Object.entries(d.byCenter || {})
      .map(([k, v]) => `${k} ${v}`)
      .join(' / ')
    backfillWarn.value = (d.unmatched || 0) > 0
    backfillMsg.value =
      `归属完成：共 ${d.total || 0} 条，新增归属 ${d.matched || 0} 条，仍未归属 ${d.unmatched || 0} 条` +
      (centers ? `；当前分布 ${centers}` : '')
  } catch (e) {
    backfillWarn.value = true
    backfillMsg.value = e.response?.data?.error || '归属失败'
  } finally {
    backfilling.value = false
  }
}

onMounted(() => {
  // 预加载全部字典类型（业务口 / 责任单位·业务口 维护入口已废，见 DICT_TABS 注释）
  const tasks = DICT_TABS.map((t) => loadType(t.type))
  return Promise.all(tasks)
})
</script>

<style scoped>
.tag-center {
  display: inline-block; padding: 1px 8px; border-radius: 999px;
  background: #e8f0fe; color: #1a56db; font-size: 12px; white-space: nowrap;
}
.muted-dash { color: var(--text-secondary, #999); font-size: 12px; }
.map-result {
  margin: 8px 0 12px; padding: 10px 12px; border-radius: 8px;
  background: #f6f8fa; border: 1px solid var(--border, #e5e7eb); font-size: 13px; line-height: 1.8;
}
.map-line.warn { color: #b45309; }
.map-chip {
  display: inline-block; margin: 0 6px 4px 0; padding: 1px 8px; border-radius: 999px;
  background: #eef2ff; color: #3730a3; font-size: 12px;
}
.backfill-bar {
  margin: 0 0 14px; padding: 9px 12px; border-radius: 8px; font-size: 13px; line-height: 1.6;
  background: #ecfdf5; color: #047857; border: 1px solid #a7f3d0;
}
.backfill-bar.warn { background: #fffbeb; color: #b45309; border-color: #fde68a; }
.hazard-settings-page { max-width: 860px; }
.header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 16px; }
.header h2 { font-size: 18px; }

.tabs { display: flex; gap: 8px; margin-bottom: 16px; flex-wrap: wrap; }
.tab {
  padding: 8px 18px; border: 1px solid var(--border); background: #fff;
  border-radius: 8px; font-size: 14px; cursor: pointer; color: var(--text-secondary);
  transition: background .16s ease, color .16s ease, border-color .16s ease;
}
.tab.active { background: var(--primary); color: #fff; border-color: var(--primary); }

.data-table { width: 100%; border-collapse: collapse; font-size: 14px; }
.data-table th {
  text-align: left; padding: 10px 14px; background: #f8f9fa; font-size: 13px;
  color: var(--text-secondary); border-bottom: 1px solid var(--border);
}
.data-table td { padding: 10px 14px; border-bottom: 1px solid var(--border); }
.data-table tr:last-child td { border-bottom: none; }
.empty-cell { text-align: center; padding: 30px; color: var(--text-secondary); }

.hint { font-size: 13px; color: var(--text-secondary); margin: 0 0 12px; line-height: 1.6; }
.hint-warn { display: inline-block; margin-left: 6px; color: #b45309; }

/* 责任单位与网格单位对应状态标记 */
.grid-tag {
  display: inline-block; margin-left: 8px; padding: 1px 8px; border-radius: 999px;
  font-size: 12px; white-space: nowrap;
}
.grid-tag.bad { background: #fde8e8; color: #b91c1c; }
.grid-tag.muted { background: #eef0f3; color: #6b7280; }

/* 责任单位：关键词筛选 + 网格单位列表框 */
.unit-search { margin-bottom: 8px; }
.unit-select { height: auto; padding: 6px; line-height: 1.7; }
.field-hint { margin: 6px 0 0; font-size: 12px; line-height: 1.6; color: var(--text-secondary); }
.req { color: #b91c1c; }

.code-cell {
  font-family: monospace; background: #f2f4f7; padding: 2px 6px;
  border-radius: 4px; font-size: 13px;
}
.level-select {
  padding: 6px 8px; border: 1px solid var(--border); border-radius: 8px;
  font-size: 13px; background: #fff; cursor: pointer;
}
.action-link {
  background: none; border: none; color: var(--primary); cursor: pointer;
  font-size: 13px; padding: 4px 8px; border-radius: 6px;
}
.action-link:hover { background: #e8f0fe; }
.action-link.danger { color: var(--danger); }
.action-link.danger:hover { background: #fce8e6; }

.modal-overlay {
  position: fixed; inset: 0; background: rgba(0, 0, 0, 0.5); z-index: 1000;
  display: flex; align-items: center; justify-content: center; padding: 20px;
}
.modal { background: #fff; border-radius: 16px; padding: 28px; width: 100%; max-width: 420px; }
.modal h3 { font-size: 18px; margin-bottom: 16px; }
.form-group { margin-bottom: 12px; }
.form-group label { display: block; font-size: 13px; color: var(--text-secondary); margin-bottom: 4px; }
.form-input {
  width: 100%; padding: 10px 12px; border: 1px solid var(--border); border-radius: 8px;
  font-size: 14px; box-sizing: border-box; background: #fff;
}
.form-input:focus { outline: none; border-color: var(--primary); }
.form-input:disabled { background: #f2f4f7; color: var(--text-secondary); cursor: not-allowed; }
.modal-actions { display: flex; gap: 10px; justify-content: flex-end; margin-top: 16px; }
.modal-actions .btn { width: auto; }

.loc-msg { font-size: 13px; margin: 0 0 12px; line-height: 1.6; padding: 10px 12px; border-radius: 8px; }
.loc-msg.success { background: #e6f4ea; color: #2e7d32; }
.loc-msg.error { background: #fdecea; color: #c62828; }
</style>

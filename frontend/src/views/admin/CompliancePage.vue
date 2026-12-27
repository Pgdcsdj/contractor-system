<template>
  <div class="compliance-page">
    <div class="card">
      <div class="header">
        <div>
          <h2>合规管理台账</h2>
          <p class="sub">依据《生产安全事故隐患排查治理条例》（国务院令第853号，2027-01-01 施行）</p>
        </div>
        <button class="btn btn-outline" :disabled="scanning" @click="doScan">
          {{ scanning ? '扫描中…' : '立即扫描预警' }}
        </button>
      </div>

      <div v-if="msg" class="notice" :class="{ err: msgErr }">{{ msg }}</div>

      <div class="summary-grid" v-if="summary">
        <div class="stat"><span>排查清单</span><strong>{{ summary.checklist_enabled }}</strong></div>
        <div class="stat"><span>月度自查报告</span><strong>{{ summary.selfcheck_reports }}</strong></div>
        <div class="stat"><span>重大隐患</span><strong>{{ summary.major_hazards }}</strong></div>
        <div class="stat"><span>内部报告奖励</span><strong>{{ summary.internal_rewards }}</strong></div>
        <div class="stat"><span>待处理预警</span><strong>{{ summary.open_alerts }}</strong></div>
        <div class="stat"><span>待登记监管报告</span><strong>{{ summary.pending_major_reports }}</strong></div>
      </div>

      <div class="tabs">
        <button v-for="t in TABS" :key="t.key" class="tab" :class="{ active: activeTab === t.key }" @click="activeTab = t.key">
          {{ t.label }}
        </button>
      </div>

      <!-- 1. 排查清单（第15条） -->
      <section v-if="activeTab === 'checklist'">
        <div class="toolbar">
          <span class="hint">事故隐患排查清单：范围 / 内容 / 方法 / 频次（条例第15条）</span>
          <button class="btn btn-primary" @click="openModal('checklist')">+ 新增清单</button>
        </div>
        <div class="table-wrap">
        <table class="data-table">
          <thead><tr><th>适用单位</th><th>排查范围</th><th>排查内容</th><th>方法</th><th>频次</th><th>生效日期</th><th>状态</th><th>操作</th></tr></thead>
          <tbody>
            <tr v-if="!checklist.length"><td colspan="8" class="empty-cell">暂无排查清单</td></tr>
            <tr v-for="row in checklist" :key="row.id">
              <td>{{ row.unit_name || '全部单位' }}</td>
              <td>{{ row.scope || '-' }}</td>
              <td class="clamp">{{ row.content || '-' }}</td>
              <td>{{ row.method || '-' }}</td>
              <td>{{ row.frequency || '-' }}</td>
              <td>{{ row.effective_from || '-' }}</td>
              <td><span class="pill" :class="row.enabled ? 'ok' : 'off'">{{ row.enabled ? '启用' : '停用' }}</span></td>
              <td><button class="btn btn-link" @click="toggleChecklist(row)">{{ row.enabled ? '停用' : '启用' }}</button></td>
            </tr>
          </tbody>
        </table>
        </div>
      </section>

      <!-- 2. 月度自查报告（第19条） -->
      <section v-if="activeTab === 'selfcheck'">
        <div class="toolbar">
          <span class="hint">每月至少 1 次重大隐患全面自查，主要负责人签字、归档保存 ≥3 年（条例第19条）</span>
          <div class="btn-group">
            <button class="btn btn-outline" @click="doExportSelfcheck">导出归档 CSV</button>
            <button class="btn btn-primary" @click="openModal('selfcheck')">+ 登记自查报告</button>
          </div>
        </div>
        <div class="table-wrap">
        <table class="data-table">
          <thead><tr><th>自查月份</th><th>带队人</th><th>自查日期</th><th>重大隐患数</th><th>签字人</th><th>情况说明</th></tr></thead>
          <tbody>
            <tr v-if="!selfchecks.length"><td colspan="6" class="empty-cell">暂无月度自查报告</td></tr>
            <tr v-for="row in selfchecks" :key="row.id">
              <td><strong>{{ row.period }}</strong></td>
              <td>{{ row.inspector_leader }}</td>
              <td>{{ row.check_date || '-' }}</td>
              <td>{{ row.major_count }}</td>
              <td>{{ row.sign_admin_name || '-' }}</td>
              <td class="clamp">{{ row.report_summary || '-' }}</td>
            </tr>
          </tbody>
        </table>
        </div>
      </section>

      <!-- 3. 重大隐患治理方案与 3 日监管报告（第17/18条） -->
      <section v-if="activeTab === 'major'">
        <div class="toolbar">
          <span class="hint">验收通过前须完成治理方案「五落实」；验收通过起 3 日内登记监管报告（条例第17/18条）。点「详情」可查看隐患完整信息与照片。</span>
        </div>
        <div class="table-wrap">
          <table class="data-table major-table">
            <thead>
              <tr>
                <th>编号</th><th>责任单位</th><th>场所</th><th>隐患描述</th>
                <th>检查时间</th><th>状态</th><th>五落实</th><th>3日报告</th><th>操作</th>
              </tr>
            </thead>
            <tbody>
              <tr v-if="!majors.length"><td colspan="9" class="empty-cell">暂无重大隐患</td></tr>
              <tr v-for="row in majors" :key="row.id">
                <td><code>{{ row.hazard_code }}</code></td>
                <td class="ellipsis" :title="row.unit_name">{{ row.unit_name }}</td>
                <td class="ellipsis" :title="row.location">{{ row.location || '-' }}</td>
                <td class="desc-cell ellipsis" :title="row.description">
                  <a href="javascript:;" class="desc-link" @click="openDetail(row)">{{ row.description }}</a>
                </td>
                <td class="nowrap">{{ fmt(row.report_time) || '-' }}</td>
                <td><span class="pill" :class="row.status === 'closed' ? 'ok' : 'warn'">{{ statusText(row.status) }}</span></td>
                <td><span class="pill" :class="row.govern_plan_json ? 'ok' : 'warn'">{{ row.govern_plan_json ? '已登记' : '待填写' }}</span></td>
                <td>
                  <span v-if="row.report_done_at" class="pill ok">已登记</span>
                  <span v-else-if="row.report_due_at" class="pill warn">待报告 {{ fmt(row.report_due_at) }}</span>
                  <span v-else class="muted">-</span>
                </td>
                <td class="ops">
                  <button class="btn btn-link" @click="openDetail(row)">详情</button>
                  <button class="btn btn-link" @click="openModal('plan', row)">五落实</button>
                  <button class="btn btn-link" @click="openModal('report', row)">报告登记</button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <!-- 4. 内部报告奖励台账（第22条） -->
      <section v-if="activeTab === 'rewards'">
        <div class="toolbar">
          <span class="hint">内部报告奖励登记（重大10 / 一般1，仅线索奖励，不计入考核记分）</span>
          <button class="btn btn-primary" @click="openModal('reward')">+ 登记奖励</button>
        </div>
        <div class="table-wrap">
        <table class="data-table">
          <thead><tr><th>报告人</th><th>单位</th><th>渠道</th><th>关联隐患</th><th>核实</th><th>奖励档位</th><th>金额(元)</th></tr></thead>
          <tbody>
            <tr v-if="!rewards.length"><td colspan="7" class="empty-cell">暂无内部报告奖励记录</td></tr>
            <tr v-for="row in rewards" :key="row.id">
              <td>{{ row.reporter_name }}</td>
              <td>{{ row.reporter_unit || '-' }}</td>
              <td>{{ row.report_channel || '-' }}</td>
              <td>{{ row.hazard_code || (row.hazard_id ? '#' + row.hazard_id : '-') }}</td>
              <td><span class="pill" :class="row.verified ? 'ok' : 'off'">{{ row.verified ? '已核实' : '待核实' }}</span></td>
              <td>{{ row.reward_points }}</td>
              <td>{{ row.reward_amount ?? '-' }}</td>
            </tr>
          </tbody>
        </table>
        </div>
      </section>

      <!-- 5. 责任倒查预警（第38条） -->
      <section v-if="activeTab === 'alerts'">
        <div class="toolbar">
          <span class="hint">第38条重大隐患倒查线与 5+9 严重违章线并行不混算；仅记录预警，不自动推送钉钉、不自动执行清退</span>
          <button class="btn btn-primary" @click="openModal('alert')">+ 人工登记预警</button>
        </div>
        <div class="table-wrap">
        <table class="data-table">
          <thead><tr><th>预警线</th><th>类型</th><th>单位</th><th>次数</th><th>说明</th><th>状态</th><th>操作</th></tr></thead>
          <tbody>
            <tr v-if="!alerts.length"><td colspan="7" class="empty-cell">暂无预警记录</td></tr>
            <tr v-for="row in alerts" :key="row.id">
              <td><span class="pill" :class="row.line_type === 'SEVERE_59' ? 'warn' : 'line'">{{ row.line_type === 'SEVERE_59' ? '5+9独立线' : '第38条倒查' }}</span></td>
              <td><code>{{ row.trigger_type }}</code></td>
              <td>{{ row.unit_name || '-' }}</td>
              <td>{{ row.major_count }}</td>
              <td class="clamp">{{ row.detail }}</td>
              <td><span class="pill" :class="row.status === 'open' ? 'warn' : 'off'">{{ statusText(row.status) }}</span></td>
              <td>
                <button v-if="row.status === 'open'" class="btn btn-link" @click="doHandleAlert(row, 'handled')">标记已处理</button>
                <span v-else class="muted">-</span>
              </td>
            </tr>
          </tbody>
        </table>
        </div>
      </section>
    </div>

    <!-- 弹窗 -->
    <div v-if="modal" class="overlay" @click.self="modal = null">
      <div class="modal" :class="{ wide: modal === 'detail' }">
        <h3>{{ modalTitle }}</h3>
        <div class="form">
          <!-- 重大隐患详情 -->
          <template v-if="modal === 'detail'">
            <div v-if="detailLoading" class="form-hint">加载详情中…</div>
            <template v-else-if="detail">
              <div class="detail-head">
                <code>{{ detail.hazard_code }}</code>
                <span class="pill" :class="detail.hazard_level === '重大隐患' ? 'warn' : 'off'">{{ detail.hazard_level }}</span>
                <span class="pill" :class="detail.status === 'closed' ? 'ok' : 'warn'">{{ statusText(detail.status) }}</span>
              </div>
              <div class="detail-desc">{{ detail.description || '-' }}</div>
              <div class="detail-grid">
                <div><span>责任单位</span><b>{{ detail.unit_name || '-' }}</b></div>
                <div><span>场所站点</span><b>{{ detail.location || '-' }}</b></div>
                <div><span>检查人</span><b>{{ detail.reported_by_name || '-' }}</b></div>
                <div><span>检查时间</span><b>{{ fmt(detail.report_time || detail.created_at) || '-' }}</b></div>
                <div><span>整改责任人</span><b>{{ detail.responsible_person || '-' }}</b></div>
                <div><span>计划完成时间</span><b>{{ fmt(detail.plan_finish_time) || '-' }}</b></div>
                <div><span>闭环时间</span><b>{{ fmt(detail.closed_at) || '-' }}</b></div>
                <div><span>隐患排查项目</span><b>{{ detail.hazard_investigation_item || '-' }}</b></div>
              </div>
              <div class="detail-block"><span>整改情况</span><p>{{ detail.rectify_measures || detail.verify_comment || '-' }}</p></div>
              <div class="detail-block" v-if="detail.standard_basis"><span>标准依据</span><p>{{ detail.standard_basis }}</p></div>

              <div class="detail-photos" v-if="(detail.photos?.report?.length || detail.photos?.rectify?.length)">
                <div v-if="detail.photos?.report?.length">
                  <span>整改前照片</span>
                  <div class="photo-row">
                    <a v-for="p in detail.photos.report" :key="p.id" :href="p.photo_url" target="_blank" rel="noopener">
                      <img :src="p.photo_url" alt="整改前照片" />
                    </a>
                  </div>
                </div>
                <div v-if="detail.photos?.rectify?.length">
                  <span>整改后照片</span>
                  <div class="photo-row">
                    <a v-for="p in detail.photos.rectify" :key="p.id" :href="p.photo_url" target="_blank" rel="noopener">
                      <img :src="p.photo_url" alt="整改后照片" />
                    </a>
                  </div>
                </div>
              </div>

              <template v-if="parsePlan(detail)">
                <div class="section-title">治理方案五落实</div>
                <div class="detail-grid">
                  <div><span>治理措施</span><b>{{ parsePlan(detail).measures }}</b></div>
                  <div><span>责任人员</span><b>{{ parsePlan(detail).responsible_person }}</b></div>
                  <div><span>资金落实</span><b>{{ parsePlan(detail).funds }}</b></div>
                  <div><span>治理时限</span><b>{{ parsePlan(detail).deadline }}</b></div>
                  <div><span>应急预案</span><b>{{ parsePlan(detail).emergency_plan }}</b></div>
                </div>
              </template>
              <div v-else class="form-hint">尚未填写治理方案五落实（验收通过前必须填写）。</div>

              <div class="section-title">3日监管报告</div>
              <div class="detail-grid">
                <div><span>报告截止</span><b>{{ fmt(detail.report_due_at) || '尚未验收通过' }}</b></div>
                <div><span>报告完成</span><b>{{ fmt(detail.report_done_at) || '未登记' }}</b></div>
                <div><span>报告编号/回执</span><b>{{ detail.report_registry_no || '-' }}</b></div>
                <div><span>登记备注</span><b>{{ detail.report_remark || '-' }}</b></div>
              </div>
            </template>
            <div v-else class="form-hint">未获取到详情</div>
          </template>

          <!-- 排查清单 -->
          <template v-if="modal === 'checklist'">
            <label>适用单位（可留空表示全部）</label>
            <input v-model="form.unit_name" class="form-input" placeholder="如：中原油建（普光项目部）" />
            <label>排查范围 <span class="req">*</span></label>
            <input v-model="form.scope" class="form-input" placeholder="如：井场作业区 / 站场工艺区" />
            <label>排查内容 <span class="req">*</span></label>
            <textarea v-model="form.content" class="form-input" rows="3" placeholder="具体排查内容（范围与内容至少填一项）"></textarea>
            <label>排查方法</label>
            <input v-model="form.method" class="form-input" placeholder="现场巡查 / 仪器检测 / 资料核查" />
            <label>排查频次</label>
            <input v-model="form.frequency" class="form-input" placeholder="每日 / 每周 / 每月 / 每季" />
            <label>生效日期</label>
            <input v-model="form.effective_from" type="date" class="form-input" />
          </template>

          <!-- 月度自查报告 -->
          <template v-if="modal === 'selfcheck'">
            <label>自查月份 <span class="req">*</span></label>
            <input v-model="form.period" type="month" class="form-input" />
            <label>主要负责人 / 带队人 <span class="req">*</span></label>
            <input v-model="form.inspector_leader" class="form-input" />
            <label>自查日期</label>
            <input v-model="form.check_date" type="date" class="form-input" />
            <label>查出重大隐患数</label>
            <input v-model.number="form.major_count" type="number" min="0" class="form-input" />
            <label>自查情况与处置说明</label>
            <textarea v-model="form.report_summary" class="form-input" rows="3"></textarea>
            <label>签字扫描件 / 电子签名 URL</label>
            <input v-model="form.sign_file_url" class="form-input" placeholder="可选， COS 链接" />
            <p class="form-hint">提交即以当前登录管理员登记签字人，导出 CSV 后归档保存 ≥3 年。</p>
          </template>

          <!-- 五落实 -->
          <template v-if="modal === 'plan'">
            <p class="form-hint">隐患 {{ target?.hazard_code }}｜治理方案五落实为验收通过前置条件（条例第18条）</p>
            <label>治理措施 <span class="req">*</span></label>
            <textarea v-model="form.measures" class="form-input" rows="2"></textarea>
            <label>责任人员 <span class="req">*</span></label>
            <input v-model="form.responsible_person" class="form-input" />
            <label>资金落实 <span class="req">*</span></label>
            <input v-model="form.funds" class="form-input" />
            <label>治理时限 <span class="req">*</span></label>
            <input v-model="form.deadline" class="form-input" placeholder="如：2027-01-10" />
            <label>应急预案 <span class="req">*</span></label>
            <textarea v-model="form.emergency_plan" class="form-input" rows="2"></textarea>
          </template>

          <!-- 3日监管报告 -->
          <template v-if="modal === 'report'">
            <p class="form-hint">隐患 {{ target?.hazard_code }}｜报告截止：{{ fmt(target?.report_due_at) || '尚未验收通过（验收后起算3日）' }}</p>
            <label>监管报告编号 / 回执</label>
            <input v-model="form.report_no" class="form-input" />
            <label>备注</label>
            <textarea v-model="form.remark" class="form-input" rows="2"></textarea>
          </template>

          <!-- 内部报告奖励 -->
          <template v-if="modal === 'reward'">
            <label>报告人姓名 <span class="req">*</span></label>
            <input v-model="form.reporter_name" class="form-input" />
            <label>报告人单位</label>
            <input v-model="form.reporter_unit" class="form-input" />
            <label>报告渠道</label>
            <select v-model="form.report_channel" class="form-input">
              <option value="随手拍">随手拍</option><option value="电话">电话</option><option value="书面">书面</option><option value="其他">其他</option>
            </select>
            <label>关联隐患 ID（可选，自动带出重大10 / 一般1档位）</label>
            <input v-model="form.hazard_id" class="form-input" placeholder="填写隐患ID" />
            <label>奖励金额（元）</label>
            <input v-model="form.reward_amount" class="form-input" />
            <label><input v-model="form.verified" type="checkbox" /> 已核实并批准</label>
            <label>备注</label>
            <input v-model="form.remark" class="form-input" />
          </template>

          <!-- 人工登记预警 -->
          <template v-if="modal === 'alert'">
            <label>预警线</label>
            <select v-model="form.line_type" class="form-input">
              <option value="MAJOR">第38条重大隐患倒查线</option>
              <option value="SEVERE_59">5+9严重违章独立线</option>
            </select>
            <label>单位名称</label>
            <input v-model="form.unit_name" class="form-input" />
            <label>预警原因 <span class="req">*</span></label>
            <textarea v-model="form.trigger_reason" class="form-input" rows="3" placeholder="用于第38条①②项等无法自动判定的情形登记"></textarea>
          </template>
        </div>
        <div class="modal-actions">
          <button class="btn btn-outline" @click="modal = null">{{ modal === 'detail' ? '关闭' : '取消' }}</button>
          <button v-if="modal !== 'detail'" class="btn btn-primary" :disabled="saving" @click="submitModal">{{ saving ? '提交中…' : '确定提交' }}</button>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, reactive, onMounted } from 'vue'
import {
  getComplianceSummary, getChecklist, createChecklist, updateChecklist,
  getSelfcheckList, createSelfcheck, exportSelfcheck,
  getMajorHazards, saveGovernPlan, registerMajorReport, getHazardDetail,
  getRewards, createReward, getAlerts, createAlert, handleAlert, runComplianceScan,
} from '@/api/hazard'

const TABS = [
  { key: 'checklist', label: '排查清单' },
  { key: 'selfcheck', label: '月度自查报告' },
  { key: 'major', label: '重大隐患与3日报告' },
  { key: 'rewards', label: '内部报告奖励' },
  { key: 'alerts', label: '责任倒查预警' },
]
const STATUS_TEXT = { open: '待处理', handled: '已处理', ignored: '已忽略', assigned: '已分派', rectifying: '整改中', verifying: '待验收', closed: '已闭环' }
const statusText = (s) => STATUS_TEXT[s] || s || '-'
const fmt = (v) => v ? String(v).slice(0, 16).replace('T', ' ') : ''

const activeTab = ref('checklist')
const summary = ref(null)
const checklist = ref([])
const selfchecks = ref([])
const majors = ref([])
const rewards = ref([])
const alerts = ref([])
const msg = ref('')
const msgErr = ref(false)
const saving = ref(false)
const scanning = ref(false)
const modal = ref(null)
const target = ref(null)
const form = reactive({})
const detail = ref(null)
const detailLoading = ref(false)

function parsePlan(row) {
  if (!row || !row.govern_plan_json) return null
  try {
    return typeof row.govern_plan_json === 'string' ? JSON.parse(row.govern_plan_json) : row.govern_plan_json
  } catch (e) { return null }
}
async function openDetail(row) {
  target.value = row
  detail.value = { ...row }
  modal.value = 'detail'
  detailLoading.value = true
  try {
    const res = await getHazardDetail(row.id)
    const d = res.data?.data
    if (d) detail.value = { ...row, ...d }
  } catch (e) {
    notify('加载隐患详情失败：' + (e.response?.data?.error || e.message || e), true)
  } finally {
    detailLoading.value = false
  }
}

function notify(text, err = false) {
  msg.value = text
  msgErr.value = err
  setTimeout(() => { if (msg.value === text) msg.value = '' }, 5000)
}
function unwrap(res) {
  const d = res?.data
  if (d && d.success === false) throw new Error(d.error || '请求失败')
  return d?.data
}
async function loadAll() {
  try {
    const [s, c, sc, m, r, a] = await Promise.all([
      getComplianceSummary(), getChecklist(), getSelfcheckList(),
      getMajorHazards(), getRewards(), getAlerts(),
    ])
    summary.value = unwrap(s)
    checklist.value = unwrap(c) || []
    selfchecks.value = unwrap(sc) || []
    majors.value = unwrap(m) || []
    rewards.value = unwrap(r) || []
    alerts.value = unwrap(a) || []
  } catch (e) {
    notify('加载合规台账失败：' + (e.message || e), true)
  }
}
onMounted(loadAll)

function resetForm() {
  Object.keys(form).forEach((k) => delete form[k])
  Object.assign(form, {
    unit_name: '', scope: '', content: '', method: '', frequency: '', effective_from: '',
    period: '', inspector_leader: '', check_date: '', major_count: 0, report_summary: '', sign_file_url: '',
    measures: '', responsible_person: '', funds: '', deadline: '', emergency_plan: '',
    report_no: '', remark: '', reporter_name: '', reporter_unit: '', report_channel: '随手拍',
    hazard_id: '', reward_amount: '', verified: false, line_type: 'MAJOR', trigger_reason: '',
  })
}
function openModal(type, row = null) {
  resetForm()
  target.value = row
  if (type === 'selfcheck') form.period = new Date().toISOString().slice(0, 7)
  if (type === 'plan' && row?.govern_plan_json) {
    try {
      const p = typeof row.govern_plan_json === 'string' ? JSON.parse(row.govern_plan_json) : row.govern_plan_json
      Object.assign(form, {
        measures: p.measures || '', responsible_person: p.responsible_person || '',
        funds: p.funds || '', deadline: p.deadline || '', emergency_plan: p.emergency_plan || '',
      })
    } catch (e) { /* 忽略历史异常 JSON */ }
  }
  modal.value = type
}
const modalTitle = () => ({
  checklist: '新增排查清单', selfcheck: '登记月度自查报告', plan: '填写治理方案五落实',
  report: '登记重大隐患监管报告', reward: '登记内部报告奖励', alert: '人工登记责任倒查预警',
  detail: '重大隐患详情',
}[modal.value] || '')

async function submitModal() {
  saving.value = true
  try {
    const type = modal.value
    if (type === 'checklist') {
      unwrap(await createChecklist({ ...form }))
    } else if (type === 'selfcheck') {
      unwrap(await createSelfcheck({ ...form }))
    } else if (type === 'plan') {
      unwrap(await saveGovernPlan(target.value.id, { ...form }))
    } else if (type === 'report') {
      unwrap(await registerMajorReport(target.value.id, { ...form }))
    } else if (type === 'reward') {
      unwrap(await createReward({ ...form, hazard_id: form.hazard_id || null }))
    } else if (type === 'alert') {
      unwrap(await createAlert({ ...form }))
    }
    notify('提交成功')
    modal.value = null
    await loadAll()
  } catch (e) {
    notify(e.response?.data?.error || e.message || '提交失败', true)
  } finally {
    saving.value = false
  }
}

async function toggleChecklist(row) {
  try {
    unwrap(await updateChecklist(row.id, { enabled: row.enabled ? 0 : 1 }))
    await loadAll()
  } catch (e) { notify(e.message, true) }
}
async function doHandleAlert(row, status) {
  try {
    unwrap(await handleAlert(row.id, status))
    await loadAll()
  } catch (e) { notify(e.message, true) }
}
async function doScan() {
  scanning.value = true
  try {
    const d = unwrap(await runComplianceScan())
    notify('合规扫描完成：' + JSON.stringify(d || {}))
    await loadAll()
  } catch (e) { notify(e.message || '扫描失败', true) }
  finally { scanning.value = false }
}
async function doExportSelfcheck() {
  try { await exportSelfcheck() }
  catch (e) { notify('导出失败：' + (e.message || e), true) }
}
</script>

<style scoped>
.compliance-page { max-width: 1280px; }
.header { display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 14px; gap: 12px; }
.header h2 { font-size: 18px; margin: 0; }
.sub { margin: 4px 0 0; font-size: 12px; color: var(--text-secondary); }
.notice { margin-bottom: 12px; padding: 9px 12px; border-radius: 8px; background: #ecfdf5; color: #047857; border: 1px solid #a7f3d0; font-size: 13px; }
.notice.err { background: #fef2f2; color: #b91c1c; border-color: #fecaca; }
.summary-grid { display: grid; grid-template-columns: repeat(6, 1fr); gap: 10px; margin-bottom: 16px; }
.stat { padding: 10px 12px; border: 1px solid var(--border); border-radius: 8px; background: #fafbfc; }
.stat span { display: block; font-size: 12px; color: var(--text-secondary); }
.stat strong { display: block; font-size: 20px; margin-top: 2px; }
.tabs { display: flex; gap: 8px; margin-bottom: 14px; flex-wrap: wrap; }
.tab { padding: 8px 16px; border: 1px solid var(--border); background: #fff; border-radius: 8px; font-size: 14px; cursor: pointer; color: var(--text-secondary); }
.tab.active { background: var(--primary); color: #fff; border-color: var(--primary); }
.toolbar { display: flex; justify-content: space-between; align-items: center; gap: 12px; margin-bottom: 12px; flex-wrap: wrap; }
.btn-group { display: flex; gap: 8px; }
.hint, .form-hint { font-size: 13px; color: var(--text-secondary); margin: 0; line-height: 1.6; }
.form-hint { margin: 0 0 10px; }
.table-wrap { width: 100%; overflow-x: auto; }
.data-table { width: 100%; border-collapse: collapse; font-size: 13px; }
.data-table th { text-align: left; padding: 10px 12px; background: #f8f9fa; color: var(--text-secondary); border-bottom: 1px solid var(--border); white-space: nowrap; }
.data-table td { padding: 10px 12px; border-bottom: 1px solid var(--border); vertical-align: top; }
.empty-cell { text-align: center; padding: 28px; color: var(--text-secondary); }
.clamp { max-width: 320px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ellipsis { max-width: 180px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.major-table .desc-cell { min-width: 220px; max-width: 320px; }
.desc-link { color: inherit; text-decoration: none; border-bottom: 1px dashed var(--border); cursor: pointer; }
.desc-link:hover { color: var(--primary); border-color: var(--primary); }
.nowrap { white-space: nowrap; }
.ops { white-space: nowrap; }
.detail-head { display: flex; align-items: center; gap: 8px; margin-bottom: 10px; }
.detail-desc { padding: 10px 12px; border-radius: 8px; background: #f8f9fa; border: 1px solid var(--border); font-size: 14px; line-height: 1.7; margin-bottom: 12px; white-space: pre-wrap; word-break: break-word; }
.detail-grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 8px 16px; margin-bottom: 10px; }
.detail-grid > div { font-size: 13px; line-height: 1.6; word-break: break-word; }
.detail-grid span { display: block; color: var(--text-secondary); font-size: 12px; }
.detail-grid b { font-weight: 500; }
.detail-block { margin-bottom: 10px; font-size: 13px; }
.detail-block span { display: block; color: var(--text-secondary); font-size: 12px; margin-bottom: 2px; }
.detail-block p { margin: 0; line-height: 1.7; white-space: pre-wrap; word-break: break-word; }
.detail-photos { margin: 10px 0; font-size: 13px; }
.detail-photos > div { margin-bottom: 8px; }
.detail-photos span { display: block; color: var(--text-secondary); font-size: 12px; margin-bottom: 4px; }
.photo-row { display: flex; gap: 8px; flex-wrap: wrap; }
.photo-row img { width: 96px; height: 72px; object-fit: cover; border-radius: 6px; border: 1px solid var(--border); }
.section-title { font-size: 14px; font-weight: 600; margin: 14px 0 8px; padding-left: 8px; border-left: 3px solid var(--primary); }
.modal.wide { width: 680px; }
.pill { display: inline-block; padding: 1px 8px; border-radius: 999px; font-size: 12px; white-space: nowrap; }
.pill.ok { background: #ecfdf5; color: #047857; }
.pill.warn { background: #fffbeb; color: #b45309; }
.pill.off { background: #f3f4f6; color: #6b7280; }
.pill.line { background: #e8f0fe; color: #1a56db; }
.muted { color: var(--text-secondary); }
.req { color: #b91c1c; }
code { font-family: monospace; background: #f2f4f7; padding: 2px 6px; border-radius: 4px; font-size: 12px; }
.btn-link { padding: 2px 6px; border: none; background: transparent; color: var(--primary); cursor: pointer; font-size: 13px; }
.overlay { position: fixed; inset: 0; background: rgba(0,0,0,.45); display: flex; align-items: center; justify-content: center; z-index: 1000; }
.modal { width: 520px; max-width: 92vw; max-height: 88vh; overflow-y: auto; background: #fff; border-radius: 12px; padding: 20px 24px; box-shadow: 0 12px 40px rgba(0,0,0,.2); }
.modal h3 { margin: 0 0 16px; font-size: 17px; }
.form label { display: block; font-size: 13px; margin: 10px 0 5px; color: var(--text-secondary); }
.form-input { width: 100%; padding: 8px 10px; border: 1px solid var(--border); border-radius: 6px; font-size: 14px; box-sizing: border-box; }
.modal-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 18px; }
@media (max-width: 900px) { .summary-grid { grid-template-columns: repeat(3, 1fr); } }
</style>

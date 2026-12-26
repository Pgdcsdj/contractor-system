<template>
  <div class="admin-layout">
    <!-- 侧边栏 -->
    <aside class="sidebar" :class="{ collapsed: sidebarCollapsed }">
      <div class="sidebar-header">
        <img :src="logoUrl" class="sidebar-logo" alt="通南巴气田安全管理" />
        <span v-if="!sidebarCollapsed" class="logo-text">通南巴承包商系统</span>
      </div>

      <nav class="sidebar-nav">
        <!-- 分组〇：承包商准入（菜单预留，功能开发中） -->
        <div v-if="!sidebarCollapsed" class="nav-group-title">承包商准入</div>
        <router-link to="/admin/contractor-access" class="nav-item nav-item--reserved">
          <Icon name="building" :size="20" class="nav-icon" />
          <span v-if="!sidebarCollapsed" class="nav-label">承包商准入与资质管理</span>
          <span v-if="!sidebarCollapsed" class="nav-reserved-tag">预留</span>
        </router-link>
        <router-link to="/admin/contractor-docs" class="nav-item">
          <Icon name="building" :size="20" class="nav-icon" />
          <span v-if="!sidebarCollapsed" class="nav-label">承包商开工资料</span>
        </router-link>
        <router-link to="/admin/contractor-units" class="nav-item">
          <Icon name="building" :size="20" class="nav-icon" />
          <span v-if="!sidebarCollapsed" class="nav-label">网格化管理</span>
        </router-link>

        <!-- 分组一：承包商人员培训 -->
        <div v-if="!sidebarCollapsed" class="nav-group-title">承包商人员培训</div>
        <router-link to="/admin/dashboard" class="nav-item">
          <Icon name="dashboard" :size="20" class="nav-icon" />
          <span v-if="!sidebarCollapsed" class="nav-label">培训看板</span>
        </router-link>
        <router-link to="/admin/users" class="nav-item">
          <Icon name="users" :size="20" class="nav-icon" />
          <span v-if="!sidebarCollapsed" class="nav-label">人员管理</span>
        </router-link>
        <router-link to="/admin/trainings" class="nav-item">
          <Icon name="book" :size="20" class="nav-icon" />
          <span v-if="!sidebarCollapsed" class="nav-label">题库管理</span>
        </router-link>
        <router-link to="/admin/records" class="nav-item">
          <Icon name="clipboard" :size="20" class="nav-icon" />
          <span v-if="!sidebarCollapsed" class="nav-label">答题记录</span>
        </router-link>
        <router-link to="/admin/training-archive" class="nav-item">
          <Icon name="inbox" :size="20" class="nav-icon" />
          <span v-if="!sidebarCollapsed" class="nav-label">培训档案</span>
        </router-link>
        <router-link to="/admin/staff-roster-review" class="nav-item">
          <Icon name="users" :size="20" class="nav-icon" />
          <span v-if="!sidebarCollapsed" class="nav-label">人员清单审核</span>
        </router-link>

        <!-- 分组：承包商安全活动 -->
        <div v-if="!sidebarCollapsed" class="nav-group-title">承包商安全活动</div>
        <router-link to="/admin/activity-dashboard" class="nav-item">
          <Icon name="dashboard" :size="20" class="nav-icon" />
          <span v-if="!sidebarCollapsed" class="nav-label">安全活动看板</span>
        </router-link>
        <router-link to="/admin/activity-monday" class="nav-item">
          <Icon name="clipboard" :size="20" class="nav-icon" />
          <span v-if="!sidebarCollapsed" class="nav-label">周一安全活动</span>
        </router-link>
        <router-link to="/admin/activity-wednesday" class="nav-item">
          <Icon name="book" :size="20" class="nav-icon" />
          <span v-if="!sidebarCollapsed" class="nav-label">周三学习活动</span>
        </router-link>
        <router-link to="/admin/activity-inspection" class="nav-item">
          <Icon name="list" :size="20" class="nav-icon" />
          <span v-if="!sidebarCollapsed" class="nav-label">上级检查类比排查</span>
          <span v-if="!sidebarCollapsed && remindUnread > 0" class="nav-remind-dot">{{ remindUnread }}</span>
        </router-link>

        <!-- 分组二：隐患整改 -->
        <div v-if="!sidebarCollapsed" class="nav-group-title">隐患整改</div>
        <router-link to="/admin/hazard-monitor" class="nav-item">
          <Icon name="trending" :size="20" class="nav-icon" />
          <span v-if="!sidebarCollapsed" class="nav-label">监控看板</span>
        </router-link>
        <router-link to="/admin/person-risk" class="nav-item">
          <Icon name="users" :size="20" class="nav-icon" />
          <span v-if="!sidebarCollapsed" class="nav-label">重点关注人员</span>
        </router-link>
        <router-link to="/admin/hazard-report" class="nav-item">
          <Icon name="hazard" :size="20" class="nav-icon" />
          <span v-if="!sidebarCollapsed" class="nav-label">隐患录入</span>
        </router-link>
        <router-link to="/admin/hazard-loop" class="nav-item">
          <Icon name="loop" :size="20" class="nav-icon" />
          <span v-if="!sidebarCollapsed" class="nav-label">隐患闭环</span>
        </router-link>
        <router-link to="/admin/standard-basis" class="nav-item">
          <Icon name="book" :size="20" class="nav-icon" />
          <span v-if="!sidebarCollapsed" class="nav-label">安全检查依据</span>
        </router-link>
        <router-link to="/admin/hazard-standard" class="nav-item">
          <Icon name="list" :size="20" class="nav-icon" />
          <span v-if="!sidebarCollapsed" class="nav-label">隐患排查标准</span>
        </router-link>
        <router-link to="/admin/compliance" class="nav-item">
          <Icon name="check" :size="20" class="nav-icon" />
          <span v-if="!sidebarCollapsed" class="nav-label">合规管理台账</span>
        </router-link>
        <!-- 预留栏目：排查验证 -->
        <router-link to="/admin/hazard-verify" class="nav-item nav-item--reserved">
          <Icon name="check" :size="20" class="nav-icon" />
          <span v-if="!sidebarCollapsed" class="nav-label">排查验证</span>
          <span v-if="!sidebarCollapsed" class="nav-reserved-tag">预留</span>
        </router-link>

        <!-- 分组四：作业与考核 -->
        <div v-if="!sidebarCollapsed" class="nav-group-title">作业与考核</div>
        <router-link to="/admin/work-appointment" class="nav-item">
          <Icon name="file" :size="20" class="nav-icon" />
          <span v-if="!sidebarCollapsed" class="nav-label">直接作业预约报备</span>
        </router-link>
        <router-link to="/admin/work-permit" class="nav-item nav-item--reserved">
          <Icon name="shield" :size="20" class="nav-icon" />
          <span v-if="!sidebarCollapsed" class="nav-label">直接作业许可管理</span>
          <span v-if="!sidebarCollapsed" class="nav-reserved-tag">预留</span>
        </router-link>
        <router-link to="/admin/work-control" class="nav-item nav-item--reserved">
          <Icon name="shield" :size="20" class="nav-icon" />
          <span v-if="!sidebarCollapsed" class="nav-label">作业过程管控</span>
          <span v-if="!sidebarCollapsed" class="nav-reserved-tag">预留</span>
        </router-link>
        <router-link to="/admin/contractor-assess" class="nav-item nav-item--reserved">
          <Icon name="list" :size="20" class="nav-icon" />
          <span v-if="!sidebarCollapsed" class="nav-label">承包商考核</span>
          <span v-if="!sidebarCollapsed" class="nav-reserved-tag">预留</span>
        </router-link>

        <!-- 分组末：设置管理（数据管理改名，并收编培训分类管理、账号管理） -->
        <div v-if="!sidebarCollapsed" class="nav-group-title">设置管理</div>
        <router-link to="/admin/data" class="nav-item">
          <Icon name="inbox" :size="20" class="nav-icon" />
          <span v-if="!sidebarCollapsed" class="nav-label">数据管理</span>
        </router-link>
        <router-link to="/admin/hazard-settings" class="nav-item">
          <Icon name="settings" :size="20" class="nav-icon" />
          <span v-if="!sidebarCollapsed" class="nav-label">隐患模块设置</span>
        </router-link>
        <router-link to="/admin/dingtalk-notify" class="nav-item">
          <Icon name="bell" :size="20" class="nav-icon" />
          <span v-if="!sidebarCollapsed" class="nav-label">钉钉通知设置</span>
        </router-link>
        <router-link to="/admin/categories" class="nav-item">
          <Icon name="tag" :size="20" class="nav-icon" />
          <span v-if="!sidebarCollapsed" class="nav-label">培训分类管理</span>
        </router-link>
        <router-link to="/admin/accounts" class="nav-item">
          <Icon name="users" :size="20" class="nav-icon" />
          <span v-if="!sidebarCollapsed" class="nav-label">账号管理</span>
        </router-link>
        <router-link to="/admin/settings" class="nav-item">
          <Icon name="settings" :size="20" class="nav-icon" />
          <span v-if="!sidebarCollapsed" class="nav-label">修改我的密码</span>
        </router-link>
      </nav>

      <div class="sidebar-footer">
        <button class="nav-item logout-btn" @click="handleLogout">
          <Icon name="logout" :size="20" class="nav-icon" />
          <span v-if="!sidebarCollapsed" class="nav-label">退出登录</span>
        </button>
        <button class="collapse-btn" @click="sidebarCollapsed = !sidebarCollapsed" :title="sidebarCollapsed ? '展开' : '收起'">
          <Icon :name="sidebarCollapsed ? 'chevronRight' : 'chevronLeft'" :size="18" />
        </button>
      </div>
    </aside>

    <!-- 主内容区 -->
    <div class="main-area">
      <!-- 顶部栏 -->
      <header class="topbar">
        <div class="topbar-left">
          <button class="mobile-menu-btn" @click="sidebarCollapsed = !sidebarCollapsed" aria-label="菜单">
            <Icon name="menu" :size="20" />
          </button>
          <span class="page-title">{{ currentTitle }}</span>
        </div>
        <div class="topbar-right">
          <div class="remind-wrap">
            <button class="remind-btn" title="到期提醒" @click="toggleRemind">
              <Icon name="bell" :size="19" />
              <span v-if="remindUnread > 0" class="remind-badge">{{ remindUnread }}</span>
            </button>
            <div v-if="remindOpen" class="remind-panel">
              <div class="remind-head">
                <strong>到期提醒</strong>
                <button class="remind-close" @click="remindOpen = false">×</button>
              </div>
              <div v-if="remindLoading" class="remind-empty">加载中…</div>
              <div v-else-if="!remindList.length" class="remind-empty">暂无到期提醒</div>
              <div v-else class="remind-list">
                <div v-for="r in remindList" :key="r.id" class="remind-item" :class="{ read: r.is_read }">
                  <div class="remind-title">{{ r.title }}</div>
                  <div class="remind-content">{{ r.content }}</div>
                  <div class="remind-foot">
                    <span>{{ r.created_at ? fmtDT(r.created_at) : '' }}</span>
                    <router-link to="/admin/activity-inspection" @click="remindOpen = false">查看</router-link>
                    <button v-if="!r.is_read" @click="markRead(r)">标记已读</button>
                  </div>
                </div>
              </div>
            </div>
          </div>
          <div class="admin-chip">
            <span class="admin-avatar">{{ adminInitial }}</span>
            <div class="admin-meta">
              <span class="admin-name">{{ admin.user?.username || '管理员' }}</span>
              <span class="today">{{ todayStr }}</span>
            </div>
          </div>
        </div>
      </header>

      <!-- 页面内容 -->
      <main class="content">
        <router-view />
      </main>
    </div>

    <!-- 移动端遮罩 -->
    <div v-if="!sidebarCollapsed" class="sidebar-overlay" @click="sidebarCollapsed = true"></div>
  </div>
</template>

<script setup>
import { ref, computed, onMounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useAdminStore } from '@/stores/admin'
import Icon from '@/components/Icon.vue'
import { fmtDT } from '@/utils/datetime'
import logoUrl from '@/assets/logo.jpg'
import { getActivityReminders, readActivityReminder } from '@/api/activity'

const admin = useAdminStore()
const route = useRoute()
const router = useRouter()
const sidebarCollapsed = ref(false)

const routeMap = {
  Dashboard: '培训看板',
  Users: '人员管理',
  StaffRosterReview: '人员清单审核',
  Trainings: '题库管理',
  NewTraining: '新建培训',
  TrainingQuestions: '题目审核',
  Records: '答题记录',
  Settings: '修改我的密码',
  Categories: '培训分类管理',
  ContractorUnits: '网格化管理',
  HazardReport: '隐患录入',
  HazardLoop: '隐患闭环',
  HazardMonitor: '隐患监控看板',
  PersonRisk: '重点关注人员',
  SafetyPersonRisk: '重点关注人员',
  HazardSettings: '隐患模块设置',
  DingtalkNotifyConfig: '钉钉通知设置',
  StandardBasisLibrary: '安全检查依据',
  HazardStandard: '隐患排查标准',
  Compliance: '合规管理台账',
  AccountManage: '账号管理',
  DataManage: '数据管理',
  QuizImport: '题目导入',
  ContractorDocs: '承包商开工资料',
  HazardVerify: '排查验证',
  ContractorAccess: '承包商准入与资质管理',
  WorkAppointment: '直接作业预约报备',
  WorkPermit: '直接作业许可管理',
  WorkControl: '作业过程管控',
  ContractorAssess: '承包商考核',
  ActivityMonday: '周一安全活动',
  ActivityWednesday: '周三学习活动',
  ActivityInspection: '上级检查类比排查',
  ActivityDashboard: '安全活动看板',
  ActivitySubmit: '承包商安全活动填报',
}

// ── 系统内到期提醒 ──────────────────────────────────────────────────────────
const remindOpen = ref(false)
const remindLoading = ref(false)
const remindList = ref([])
const remindUnread = ref(0)
async function loadReminders() {
  try {
    const res = await getActivityReminders()
    const d = res.data?.data || {}
    remindList.value = d.list || []
    remindUnread.value = d.unread || 0
  } catch (e) { /* 静默：不影响主流程 */ }
}
async function toggleRemind() {
  remindOpen.value = !remindOpen.value
  if (remindOpen.value) {
    remindLoading.value = true
    await loadReminders()
    remindLoading.value = false
  }
}
async function markRead(r) {
  try {
    await readActivityReminder(r.id)
    r.is_read = 1
    remindUnread.value = Math.max(0, remindUnread.value - 1)
  } catch (e) { /* 忽略 */ }
}
onMounted(() => { loadReminders() })

const currentTitle = computed(() => routeMap[route.name] || '')
const adminInitial = computed(() => (admin.user?.username || '管').slice(0, 1).toUpperCase())

const todayStr = computed(() => {
  const d = new Date()
  return `${d.getMonth() + 1}月${d.getDate()}日 周${['日', '一', '二', '三', '四', '五', '六'][d.getDay()]}`
})

function handleLogout() {
  admin.logout()
  router.push('/admin/login')
}
</script>

<style scoped>
.admin-layout { display: flex; height: 100vh; overflow: hidden; }

/* ── 侧边栏 ── */
.sidebar {
  width: 232px;
  background: linear-gradient(180deg, var(--c-navy-800) 0%, var(--c-navy-900) 100%);
  display: flex; flex-direction: column;
  transition: width .26s cubic-bezier(.4, 0, .2, 1);
  flex-shrink: 0; z-index: 200;
  box-shadow: 2px 0 16px rgba(10, 19, 34, .25);
}
.sidebar.collapsed { width: 64px; }

.sidebar-header {
  display: flex; align-items: center; gap: 11px;
  padding: 18px; border-bottom: 1px solid rgba(255, 255, 255, .08);
}
.sidebar-logo {
  width: 40px; height: 40px; border-radius: 10px; flex-shrink: 0;
  object-fit: contain;
  background: #fff;
  box-shadow: 0 4px 12px rgba(0, 0, 0, .25);
}
.logo-text { color: #fff; font-weight: 700; font-size: 15.5px; letter-spacing: .5px; white-space: nowrap; }

.sidebar-nav { flex: 1; padding: 14px 12px; display: flex; flex-direction: column; gap: 3px; overflow-y: auto; }
.sidebar-nav::-webkit-scrollbar { width: 0; }

.nav-item {
  position: relative;
  display: flex; align-items: center; gap: 12px;
  padding: 11px 13px; border-radius: 10px;
  color: rgba(255, 255, 255, .62); text-decoration: none;
  font-size: 14px; font-weight: 500; cursor: pointer;
  border: none; background: transparent; width: 100%; text-align: left;
  transition: background .16s ease, color .16s ease;
}
.nav-item:hover { background: rgba(255, 255, 255, .07); color: #fff; }
.nav-item.router-link-active {
  background: rgba(46, 139, 214, .18); color: #fff; font-weight: 600;
}
.nav-item.router-link-active::before {
  content: ''; position: absolute; left: 0; top: 50%; transform: translateY(-50%);
  width: 3px; height: 20px; border-radius: 0 3px 3px 0; background: var(--c-blue-500);
}
.nav-icon { flex-shrink: 0; }
.nav-label { white-space: nowrap; }

/* ── 预留栏目：虚线标签 + 略降透明度，明确"未上线" ── */
.nav-item--reserved { opacity: .72; }
.nav-item--reserved:hover { opacity: 1; }
.nav-reserved-tag {
  margin-left: auto;
  font-size: 10.5px; font-weight: 600; letter-spacing: .5px;
  color: #ffc53d; background: rgba(255, 197, 61, .14);
  border: 1px dashed rgba(255, 197, 61, .5);
  padding: 1px 7px; border-radius: 999px;
  flex: none;
}

.nav-group-title {
  padding: 16px 13px 7px;
  font-size: 14px; font-weight: 700; letter-spacing: 1px;
  color: #ffc53d; text-transform: none;
  display: flex; align-items: center; gap: 7px;
}
/* 标题左侧琥珀色小竖条，增强分组视觉锚点 */
.nav-group-title::before {
  content: '';
  width: 4px; height: 14px; border-radius: 2px;
  background: #ffc53d; flex: none;
}
.nav-group-title:first-child { padding-top: 4px; }

.sidebar-footer {
  padding: 12px; border-top: 1px solid rgba(255, 255, 255, .08);
  display: flex; flex-direction: column; gap: 6px;
}
.logout-btn { color: rgba(255, 255, 255, .5); }
.logout-btn:hover { color: #fff; background: rgba(220, 38, 38, .18) !important; }
.collapse-btn {
  display: flex; align-items: center; justify-content: center;
  padding: 7px; background: rgba(255, 255, 255, .06);
  border: none; border-radius: 8px; color: rgba(255, 255, 255, .5); cursor: pointer;
  transition: background .16s ease, color .16s ease;
}
.collapse-btn:hover { background: rgba(255, 255, 255, .12); color: #fff; }

/* ── 主区域 ── */
.main-area { flex: 1; display: flex; flex-direction: column; overflow: hidden; }

/* ── 顶部栏 ── */
.topbar {
  height: 60px; background: var(--c-surface);
  border-bottom: 1px solid var(--c-border, #E6EAF0);
  display: flex; align-items: center; justify-content: space-between;
  padding: 0 24px; flex-shrink: 0;
}
.topbar-left { display: flex; align-items: center; gap: 12px; }
.page-title { font-size: 16px; font-weight: 700; color: var(--c-text); letter-spacing: .3px; }
.topbar-right { display: flex; align-items: center; gap: 14px; }
.mobile-menu-btn { display: none; background: none; border: none; color: var(--c-text-2); cursor: pointer; }

.admin-chip { display: flex; align-items: center; gap: 10px; }
.admin-avatar {
  width: 36px; height: 36px; border-radius: 50%; flex-shrink: 0;
  display: flex; align-items: center; justify-content: center;
  background: var(--c-blue-50); color: var(--c-blue-700);
  font-weight: 700; font-size: 15px;
}
.admin-meta { display: flex; flex-direction: column; line-height: 1.25; }
.admin-name { font-size: 13.5px; color: var(--c-text); font-weight: 600; }
.today { font-size: 11.5px; color: var(--c-text-3); }

/* ── 侧栏提醒角标 ── */
.nav-remind-dot {
  margin-left: auto; min-width: 18px; height: 18px; padding: 0 5px; border-radius: 9px;
  background: var(--c-danger, #e24b4a); color: #fff; font-size: 11px; font-weight: 700;
  display: inline-flex; align-items: center; justify-content: center;
}

/* ── 顶栏到期提醒 ── */
.remind-wrap { position: relative; }
.remind-btn {
  position: relative; width: 36px; height: 36px; border-radius: 10px; cursor: pointer;
  border: 1px solid var(--c-border, #E6EAF0); background: var(--c-surface-2, #fff);
  color: var(--c-text-2); display: flex; align-items: center; justify-content: center;
}
.remind-btn:hover { color: var(--c-primary, #1D6FB8); border-color: var(--c-primary, #1D6FB8); }
.remind-badge {
  position: absolute; top: -5px; right: -5px; min-width: 17px; height: 17px; padding: 0 4px;
  border-radius: 9px; background: var(--c-danger, #e24b4a); color: #fff;
  font-size: 10px; font-weight: 700; display: flex; align-items: center; justify-content: center;
}
.remind-panel {
  position: absolute; right: 0; top: 44px; width: 360px; max-height: 420px; overflow-y: auto;
  background: var(--c-surface, #fff); border: 1px solid var(--c-border, #E6EAF0);
  border-radius: 12px; box-shadow: 0 12px 32px rgba(10, 19, 34, .16); z-index: 300;
}
.remind-head {
  display: flex; align-items: center; justify-content: space-between;
  padding: 12px 14px; border-bottom: 1px solid var(--c-border, #E6EAF0); font-size: 14px;
}
.remind-close { border: none; background: none; font-size: 20px; cursor: pointer; color: var(--c-text-3); line-height: 1; }
.remind-empty { padding: 26px 14px; text-align: center; color: var(--c-text-3); font-size: 13px; }
.remind-item { padding: 11px 14px; border-bottom: 1px solid var(--c-border, #E6EAF0); }
.remind-item.read { opacity: .62; }
.remind-title { font-size: 13px; font-weight: 600; color: var(--c-text); }
.remind-content { font-size: 12px; color: var(--c-text-2); margin-top: 4px; line-height: 1.5; }
.remind-foot { display: flex; align-items: center; gap: 12px; margin-top: 7px; font-size: 11.5px; color: var(--c-text-3); }
.remind-foot a, .remind-foot button { color: var(--c-primary, #1D6FB8); border: none; background: none; cursor: pointer; font-size: 11.5px; padding: 0; text-decoration: none; }

/* ── 内容区 ── */
.content { flex: 1; overflow-y: auto; padding: 24px; background: var(--c-bg); }

/* ── 移动端遮罩 ── */
.sidebar-overlay { display: none; }

/* ── 响应式 ── */
@media (max-width: 768px) {
  .sidebar { position: fixed; left: 0; top: 0; bottom: 0; transform: translateX(-100%); }
  .sidebar:not(.collapsed) { transform: translateX(0); }
  .mobile-menu-btn { display: flex; }
  .sidebar-overlay { display: block; position: fixed; inset: 0; background: rgba(10, 19, 34, .5); z-index: 150; }
  .content { padding: 16px; }
  .topbar { padding: 0 16px; }
}
</style>

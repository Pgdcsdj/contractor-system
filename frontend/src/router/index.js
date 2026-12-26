import { createRouter, createWebHistory } from 'vue-router'
import { useAuthStore } from '@/stores/auth'
import { useAdminStore } from '@/stores/admin'

const routes = [
  {
    path: '/',
    redirect: '/login',
  },
  {
    path: '/login',
    name: 'Login',
    component: () => import('@/views/LoginPage.vue'),
    meta: { requiresAuth: false },
  },
  {
    path: '/quiz',
    name: 'QuizList',
    component: () => import('@/views/QuizListPage.vue'),
    meta: { requiresAuth: true },
  },
  {
    path: '/quiz/:id',
    name: 'Quiz',
    component: () => import('@/views/QuizPage.vue'),
    meta: { requiresAuth: true },
  },
  {
    path: '/result/:trainingId',
    name: 'Result',
    component: () => import('@/views/ResultPage.vue'),
    meta: { requiresAuth: true },
  },
  {
    path: '/offline-records',
    name: 'OfflineRecords',
    component: () => import('@/views/OfflineRecordsPage.vue'),
    meta: { requiresAuth: true },
  },
  {
    path: '/wrong-questions',
    name: 'WrongQuestions',
    component: () => import('@/views/WrongQuestionsPage.vue'),
    meta: { requiresAuth: true },
  },
  // ── 安全员工作台路由（模块 A）──────────────────────────────────────────
  {
    path: '/safety/login',
    name: 'SafetyLogin',
    component: () => import('@/views/safety/SafetyLoginPage.vue'),
    meta: { requiresAuth: false, isSafety: true },
  },
  {
    path: '/safety',
    component: () => import('@/views/safety/SafetyLayout.vue'),
    meta: { requiresAuth: true, role: 'safety' },
    children: [
      { path: '', redirect: '/safety/workbench' },
      {
        path: 'workbench',
        name: 'SafetyWorkbench',
        component: () => import('@/views/safety/SafetyWorkbench.vue'),
      },
      {
        path: 'report',
        name: 'SafetyReport',
        component: () => import('@/views/safety/SafetyReportForm.vue'),
      },
      {
        path: 'rectify',
        name: 'SafetyRectify',
        component: () => import('@/views/safety/SafetyRectifyList.vue'),
      },
      {
        path: 'doc-reminders',
        name: 'SafetyDocReminders',
        component: () => import('@/views/safety/SafetyDocReminderPage.vue'),
      },
      {
        path: 'staff-roster',
        name: 'SafetyStaffRoster',
        component: () => import('@/views/safety/StaffRosterPage.vue'),
      },
      {
        path: 'person-risk',
        name: 'SafetyPersonRisk',
        component: () => import('@/views/admin/PersonRiskPage.vue'),
      },
    ],
  },
  // ── 承包商开工资料上报（需求 C，公开免登录）──────────────────────────────
  {
    path: '/contractor-docs',
    name: 'ContractorDocSubmit',
    component: () => import('@/views/contractor/ContractorDocSubmit.vue'),
    meta: { requiresAuth: false },
  },
  // ── 承包商安全活动填报（公开免登录，与准入网格数据打通）─────────────────
  {
    path: '/activity',
    name: 'ActivitySubmit',
    component: () => import('@/views/contractor/ActivitySubmitPage.vue'),
    meta: { requiresAuth: false },
  },
  // ── 管理后台路由 ──
  {
    path: '/admin/login',
    name: 'AdminLogin',
    component: () => import('@/views/admin/LoginPage.vue'),
    meta: { requiresAuth: false, isAdmin: true },
  },
  {
    path: '/admin',
    component: () => import('@/views/admin/LayoutPage.vue'),
    meta: { requiresAuth: false, isAdmin: true }, // 不在全局守卫拦截
    children: [
      {
        path: '',
        redirect: '/admin/dashboard',
      },
      {
        path: 'dashboard',
        name: 'Dashboard',
        component: () => import('@/views/admin/DashboardPage.vue'),
      },
      {
        path: 'users',
        name: 'Users',
        component: () => import('@/views/admin/UsersPage.vue'),
      },
      {
        path: 'trainings',
        name: 'Trainings',
        component: () => import('@/views/admin/TrainingsPage.vue'),
      },
      {
        path: 'trainings/new',
        name: 'NewTraining',
        component: () => import('@/views/admin/TrainingFormPage.vue'),
      },
      {
        path: 'records',
        name: 'Records',
        component: () => import('@/views/admin/RecordsPage.vue'),
      },
      {
        // 培训档案：一期一档 / 一人一档（应对上级检查）
        path: 'training-archive',
        name: 'TrainingArchive',
        component: () => import('@/views/admin/TrainingArchivePage.vue'),
      },
      {
        // 承包商人员清单报送审核（安全员报送 → 管理员审核 → 更新人员库）
        path: 'staff-roster-review',
        name: 'StaffRosterReview',
        component: () => import('@/views/admin/StaffRosterReviewPage.vue'),
      },
      {
        path: 'records/:id',
        name: 'RecordGrade',
        component: () => import('@/views/admin/EssayGradePage.vue'),
      },
      {
        path: 'settings',
        name: 'Settings',
        component: () => import('@/views/admin/SettingsPage.vue'),
      },
      {
        path: 'categories',
        name: 'Categories',
        component: () => import('@/views/admin/CategoriesPage.vue'),
      },
      {
        path: 'contractor-units',
        name: 'ContractorUnits',
        component: () => import('@/views/admin/ContractorUnitsPage.vue'),
      },
      {
        path: 'hazard-report',
        name: 'HazardReport',
        component: () => import('@/views/admin/HazardReportPage.vue'),
      },
      {
        path: 'hazard-loop',
        name: 'HazardLoop',
        component: () => import('@/views/admin/HazardLoopPage.vue'),
      },
      {
        path: 'hazard-monitor',
        name: 'HazardMonitor',
        component: () => import('@/views/admin/HazardMonitorPage.vue'),
      },
      {
        path: 'person-risk',
        name: 'PersonRisk',
        component: () => import('@/views/admin/PersonRiskPage.vue'),
      },
      {
        path: 'hazard-settings',
        name: 'HazardSettings',
        component: () => import('@/views/admin/HazardSettingsPage.vue'),
      },
      {
        path: 'dingtalk-notify',
        name: 'DingtalkNotifyConfig',
        component: () => import('@/views/admin/DingtalkNotifyConfigPage.vue'),
      },
      {
        path: 'accounts',
        name: 'AccountManage',
        component: () => import('@/views/admin/AccountManagePage.vue'),
      },
      {
        path: 'data',
        name: 'DataManage',
        component: () => import('@/views/admin/DataManagePage.vue'),
      },
      {
        path: 'trainings/:id/questions',
        name: 'TrainingQuestions',
        component: () => import('@/views/admin/TrainingQuestionsPage.vue'),
      },
      {
        path: 'trainings/:id/import',
        name: 'QuizImport',
        component: () => import('@/views/admin/QuizImportPage.vue'),
      },
      {
        path: 'contractor-docs',
        name: 'ContractorDocs',
        component: () => import('@/views/admin/ContractorDocManage.vue'),
      },
      // ── 承包商安全活动（三个栏目）─────────────────────────────────────
      {
        path: 'activity-monday',
        name: 'ActivityMonday',
        component: () => import('@/views/admin/ActivityFormPage.vue'),
        meta: { title: '周一安全活动', periodType: 'monday' },
      },
      {
        path: 'activity-wednesday',
        name: 'ActivityWednesday',
        component: () => import('@/views/admin/ActivityFormPage.vue'),
        meta: { title: '周三学习活动', periodType: 'wednesday' },
      },
      {
        path: 'activity-inspection',
        name: 'ActivityInspection',
        component: () => import('@/views/admin/ActivityInspectionPage.vue'),
      },
      {
        path: 'activity-dashboard',
        name: 'ActivityDashboard',
        component: () => import('@/views/admin/ActivityDashboardPage.vue'),
      },
      {
        path: 'quality/:id',
        name: 'QualityCheck',
        component: () => import('@/views/admin/QualityCheckPage.vue'),
      },
      {
        path: 'standard-basis',
        name: 'StandardBasisLibrary',
        component: () => import('@/views/admin/StandardBasisLibraryPage.vue'),
      },
      {
        path: 'hazard-standard',
        name: 'HazardStandard',
        component: () => import('@/views/admin/HazardStandardPage.vue'),
        meta: { title: '隐患排查标准', desc: '日常隐患排查标准库（导入日常隐患排查标准，支撑后期隐患排查验证与考核）。' },
      },
      {
        path: 'compliance',
        name: 'Compliance',
        component: () => import('@/views/admin/CompliancePage.vue'),
        meta: { title: '合规管理台账', desc: '国务院令第853号合规台账：排查清单、月度自查报告、重大隐患治理方案与3日报告、内部报告奖励、责任倒查预警。' },
      },
      // ── 作业与考核 ──────────────────────────────────────────────────
      {
        path: 'work-appointment',
        name: 'WorkAppointment',
        component: () => import('@/views/admin/SitePermitPage.vue'),
        meta: { title: '直接作业预约报备', desc: '钉钉在线表格每晚 22:00 自动同步的直接作业预约清单。' },
      },
      // ── 预留栏目（菜单已挂，功能开发中）──────────────────────────────
      {
        path: 'hazard-verify',
        name: 'HazardVerify',
        component: () => import('@/views/admin/PlaceholderPage.vue'),
        meta: { title: '排查验证', desc: '隐患排查整改闭环中的排查验证栏目，功能开发中，敬请期待。' },
      },
      {
        path: 'work-control',
        name: 'WorkControl',
        component: () => import('@/views/admin/PlaceholderPage.vue'),
        meta: { title: '作业过程管控', desc: '作业过程管控模块（后续对接分公司电子作业票系统），功能开发中，敬请期待。' },
      },
      {
        path: 'work-permit',
        name: 'WorkPermit',
        component: () => import('@/views/admin/PlaceholderPage.vue'),
        meta: { title: '直接作业许可管理', desc: '直接作业许可管理（对接 GB30871 与分公司电子作业票系统），功能开发中，敬请期待。' },
      },
      {
        path: 'contractor-access',
        name: 'ContractorAccess',
        component: () => import('@/views/admin/PlaceholderPage.vue'),
        meta: { title: '承包商准入与资质管理', desc: '承包商准入资质管理模块（资质审查 / 名录 / 合同与 HSE 协议），功能开发中，敬请期待。' },
      },
      {
        path: 'contractor-assess',
        name: 'ContractorAssess',
        component: () => import('@/views/admin/PlaceholderPage.vue'),
        meta: { title: '承包商考核', desc: '承包商履约考核 / 记分 / 黑名单模块，功能开发中，敬请期待。' },
      },
    ],
  },
]

const router = createRouter({
  history: createWebHistory(import.meta.env.BASE_URL),
  routes,
})

// 路由守卫：检查登录状态（区分管理后台 / 安全员 / 移动端）
router.beforeEach((to, from, next) => {
  // 管理后台路由 → 用 admin store 鉴权
  if (to.path.startsWith('/admin')) {
    // 登录页本身不需要鉴权
    if (to.name === 'AdminLogin') {
      next()
      return
    }
    const admin = useAdminStore()
    if (!admin.isLoggedIn) {
      next({ name: 'AdminLogin' })
      return
    }
    // 安全员禁止进入管理后台 → 重定向到工作台（设计 §8.9 双保险）
    if (admin.user && admin.user.role === 'safety') {
      next('/safety/workbench')
      return
    }
    next()
    return
  }

  // 安全员路由 → 用 admin store 鉴权（token 复用 tnb_admin_token，user.role='safety'）
  if (to.path.startsWith('/safety')) {
    // 登录页：已登录的安全员直接进工作台
    if (to.name === 'SafetyLogin') {
      const admin = useAdminStore()
      if (admin.isLoggedIn && admin.user && admin.user.role === 'safety') {
        next('/safety/workbench')
        return
      }
      next()
      return
    }
    const admin = useAdminStore()
    // 必须已登录且角色为 safety
    if (!admin.isLoggedIn || !admin.user || admin.user.role !== 'safety') {
      next('/safety/login')
      return
    }
    next()
    return
  }

  // 移动端路由 → 用 auth store 鉴权
  const auth = useAuthStore()
  if (to.meta.requiresAuth && !auth.isLoggedIn) {
    next({ name: 'Login', query: { redirect: to.fullPath } })
    return
  }
  next()
})

export default router

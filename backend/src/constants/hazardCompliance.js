/**
 * 合规升级常量（Sprint A / 国务院令第853号）
 *
 * 口径裁决（2026-12-26 邓工拍板）：
 *  1. 5+9 严重违章与第38条重大隐患倒查「并列但分两条线不混算」；
 *  2. 内部报告奖励档位：重大10 / 一般1（仅线索奖励登记，不计入安全考核记分）；
 *  3. 「单次检查≥3项重大」仅记录预警台账，不自动推送钉钉；
 *  4. P2 五维标签上线初期不强制必填；
 *  5. 不做考核记分主账与积分兑现。
 *
 * 2026-12-27 邓工补充裁决（Sprint B2 抽审后）：
 *  6. 管理要素字典改用《普光分公司HSE管理体系手册（2024版）》二级要素对齐版；
 *  7. violation_level 统一为严重性分级：0不适用 / 1一般 / 2严重 / 3重大·禁令
 *     （重大事故隐患判定条款、5+9禁令/保命条款均归3；5+9独立预警线仍以 severe_clause 判据隔离，不混算）。
 */

const DICT_VERSION = '2026.12A'

// 内部报告奖励档位（条例22条；单条线索登记，不汇总个人/承包商安全分）
const REWARD_POINTS = {
  '重大隐患': 10,
  '一般隐患': 1,
}

// 重大隐患治理方案「五落实」（条例18条）
const GOVERN_PLAN_FIELDS = [
  ['measures', '治理措施'],
  ['responsible_person', '责任人员'],
  ['funds', '资金落实'],
  ['deadline', '治理时限'],
  ['emergency_plan', '应急预案'],
]

// 预警线：第38条倒查线与 5+9 严重违章线并行不混算
const ALERT_LINES = {
  MAJOR: 'MAJOR',       // 第38条：仅重大隐患
  SEVERE_59: 'SEVERE_59', // 5+9 严重违章独立预警线
}

const ALERT_TYPES = {
  MAJOR_180D_3X: 'MAJOR_180D_3X',
  MAJOR_SINGLE_3: 'MAJOR_SINGLE_3',
  SEVERE_59_180D_3X: 'SEVERE_59_180D_3X',
  REPORT_OVERDUE: 'REPORT_OVERDUE',
  MANUAL: 'MANUAL',
}

// 五维标签字典（Sprint B 预标注用，当前一律 nullable 不强制）
const FIVE_DIMENSIONS = {
  problem_type: { 1: '物的不安全状态', 2: '人的不安全行为', 3: '管理缺陷' },
  violation_level: {
    0: '不适用',
    1: '一般',
    2: '严重',
    3: '重大/禁令',
  },
  root_cause_level: { 1: '制度缺失', 2: '制度未执行', 3: '执行无效' },
}

const MAJOR_LEVEL = '重大隐患'
const REPORT_DUE_DAYS = 3
const REPEAT_WINDOW_DAYS = 180

module.exports = {
  DICT_VERSION,
  REWARD_POINTS,
  GOVERN_PLAN_FIELDS,
  ALERT_LINES,
  ALERT_TYPES,
  FIVE_DIMENSIONS,
  MAJOR_LEVEL,
  REPORT_DUE_DAYS,
  REPEAT_WINDOW_DAYS,
}

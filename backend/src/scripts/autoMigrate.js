/**
 * 启动时自动迁移（P2-1 从 server.js 拆出）：逻辑逐字保留，调用时序不变。
 * 依赖 db/db、services/notifyConfig、services/hazardScheduler 均为原函数体内已有。
 */
const { refreshCache: refreshNotifyCache } = require('../services/notifyConfig')
const { startSchedulers } = require('../services/hazardScheduler')

async function autoMigrate() {
  const { pool } = require('../db/db')

  // 通用：列存在则跳过
  async function ensureColumn(table, column) {
    const [cols] = await pool.execute(`SHOW COLUMNS FROM ${table} LIKE "${column}"`)
    return cols.length > 0
  }

  // 通用：建表（幂等）
  async function ensureTable(sql) {
    await pool.execute(sql)
  }

  try {
    // 1. t_user.supervising_unit（既有）
    if (!(await ensureColumn('t_user', 'supervising_unit'))) {
      console.log('[migrate] 正在添加 supervising_unit 字段...')
      await pool.execute(
        "ALTER TABLE t_user ADD COLUMN supervising_unit VARCHAR(100) NOT NULL DEFAULT '' COMMENT '所属主管单位（甲方）' AFTER unit"
      )
      await pool.execute('ALTER TABLE t_user ADD INDEX idx_supervising_unit (supervising_unit)')
      console.log('[migrate] ✅ supervising_unit 字段添加完成')
    }

    // 1.1 t_user.position（岗位）
    if (!(await ensureColumn('t_user', 'position'))) {
      console.log('[migrate] 正在添加 position 字段...')
      await pool.execute(
        "ALTER TABLE t_user ADD COLUMN position VARCHAR(100) NOT NULL DEFAULT '' COMMENT '岗位' AFTER phone"
      )
      console.log('[migrate] ✅ position 字段添加完成')
    }

    // 1.2 t_user.unit_verify_status（单位规范状态）
    // ok     = 已匹配网格化在册单位，或经确认的别名映射
    // pending= 用户选「其他（不在清单内）」自填，尚未归一化，需管理员审核
    if (!(await ensureColumn('t_user', 'unit_verify_status'))) {
      console.log('[migrate] 正在添加 unit_verify_status 字段...')
      await pool.execute(
        "ALTER TABLE t_user ADD COLUMN unit_verify_status VARCHAR(16) NOT NULL DEFAULT 'ok' COMMENT '单位规范状态：ok/pending' AFTER contractor_unit_id"
      )
      await pool.execute('ALTER TABLE t_user ADD INDEX idx_unit_verify (unit_verify_status)')
      console.log('[migrate] ✅ unit_verify_status 字段添加完成')
    }

    // 2. t_system_config（修复 schema.sql 缺口：settings 接口引用但未建表）
    await ensureTable(`
      CREATE TABLE IF NOT EXISTS t_system_config (
        id           INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        config_key   VARCHAR(50)  NOT NULL,
        config_value VARCHAR(2000) DEFAULT NULL,
        remark       VARCHAR(200) DEFAULT NULL,
        updated_at   TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        UNIQUE KEY   uk_config_key (config_key)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='系统配置表（KV）'
    `)
    // 种子配置（隐患闭环相关默认值）
    await pool.execute(`
      INSERT IGNORE INTO t_system_config (config_key, config_value, remark) VALUES
        ('server_public_url',       '',  '系统对外访问地址（用于生成二维码/分享链接）'),
        ('hazard_overdue_days',     '7', '隐患整改超期阈值（天）'),
        ('hazard_grace_days',       '1', '超期前提醒宽限（天）'),
        ('report_require_training', '0', '上报隐患前是否强制完成上岗培训 0/1'),
        ('dingtalk_notify_enabled', '0', '钉钉群机器人通知开关 0/1；与 .env DINGTALK_ROBOT_ENABLED 并存，DB 优先')
    `)

    // 3. 承包商单位维度表（五定表"直属单位"实体化）
    await ensureTable(`
      CREATE TABLE IF NOT EXISTS t_contractor_unit (
        id                  INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        unit_name           VARCHAR(100) NOT NULL,
        supervising_unit    VARCHAR(100) NOT NULL DEFAULT '',
        contact_name        VARCHAR(50)  DEFAULT '',
        contact_phone       VARCHAR(20)  DEFAULT '',
        safety_officer_name VARCHAR(50)  DEFAULT '',
        safety_officer_phone VARCHAR(20) DEFAULT '',
        is_active           TINYINT      NOT NULL DEFAULT 1,
        created_at          TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at          TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        UNIQUE KEY uk_unit_name (unit_name),
        KEY       idx_supervising (supervising_unit)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='承包商单位表'
    `)

    // 3.5 t_contractor_unit 甲方联系人三列（隐患上报/分派/验收 群@ 路由用）
    //     与 003 / 004 迁移一致：SHOW COLUMNS 守卫 + ALTER，幂等，重启自动生效。
    for (const col of [
      { name: 'party_a_division',      def: "VARCHAR(100) NOT NULL DEFAULT '' COMMENT '甲方主管业务口（群@路由用）'" },
      { name: 'party_a_contact_name',  def: "VARCHAR(200) NOT NULL DEFAULT '' COMMENT '甲方联系人姓名（可多人，/分隔）'" },
      { name: 'party_a_contact_phone', def: "VARCHAR(200) NOT NULL DEFAULT '' COMMENT '甲方联系人手机号（与name同序，/分隔；未解析留空）'" },
    ]) {
      if (!(await ensureColumn('t_contractor_unit', col.name))) {
        console.log(`[migrate] 正在添加 t_contractor_unit.${col.name} 字段...`)
        await pool.execute(`ALTER TABLE t_contractor_unit ADD COLUMN ${col.name} ${col.def}`)
        console.log(`[migrate] ✅ t_contractor_unit.${col.name} 字段添加完成`)
      }
    }

    // 3.6 兼容多反馈人手机号：加宽电话列（原 VARCHAR(20) 装不下 "15181847210 / 15883734601" 等双手机）
    //     仅当当前为 VARCHAR(20) 时才 MODIFY，幂等；改后类型为 VARCHAR(200)，后续启动自动跳过。
    for (const col of ['safety_officer_phone', 'contact_phone']) {
      const [cols] = await pool.execute(
        `SELECT COLUMN_TYPE FROM information_schema.columns
          WHERE table_schema = DATABASE() AND table_name = 't_contractor_unit' AND column_name = ?`,
        [col]
      )
      if (cols.length && /varchar\(20\)/i.test(cols[0].COLUMN_TYPE)) {
        console.log(`[migrate] 正在加宽 t_contractor_unit.${col} 字段...`)
        await pool.execute(
          `ALTER TABLE t_contractor_unit MODIFY COLUMN ${col} VARCHAR(200) DEFAULT '' COMMENT '联系电话/安全员手机号（支持多人，/分隔）'`
        )
        console.log(`[migrate] ✅ t_contractor_unit.${col} 加宽完成`)
      }
    }

    // 3.7 网格化管理字段（四级网格：序号/板块/层级/上级/网格长网格员/备注/系统ID）
    //     对照模板「承包商单位导入模板终」重做，幂等，重启自动生效。
    for (const col of [
      { name: 'grid_l2',          def: "VARCHAR(100) NOT NULL DEFAULT '' COMMENT '二级板块（钻前/钻井/试气/地面/生产运行/工程监督/后勤保障）'" },
      { name: 'seq_no',           def: "VARCHAR(20)  NOT NULL DEFAULT '' COMMENT '序号'" },
      { name: 'grid_level',       def: "VARCHAR(10)  NOT NULL DEFAULT '' COMMENT '网格层级 一级/二级/三级/四级'" },
      { name: 'parent_unit_name', def: "VARCHAR(200) NOT NULL DEFAULT '' COMMENT '上级单位名称（模板列，用于回写 parent_id）'" },
      { name: 'parent_id',        def: "INT UNSIGNED DEFAULT NULL COMMENT '上级单位 id（网格层级自引用）'" },
      { name: 'grid_leader',      def: "VARCHAR(200) NOT NULL DEFAULT '' COMMENT '网格长（多人 / 分隔）'" },
      { name: 'grid_member',      def: "VARCHAR(200) NOT NULL DEFAULT '' COMMENT '网格员（多人 / 分隔）'" },
      { name: 'remark',           def: "VARCHAR(500) NOT NULL DEFAULT '' COMMENT '备注'" },
      { name: 'sys_existing_id',  def: "VARCHAR(20)  NOT NULL DEFAULT '' COMMENT '系统现有ID（模板对照，追溯用）'" },
    ]) {
      if (!(await ensureColumn('t_contractor_unit', col.name))) {
        console.log(`[migrate] 正在添加 t_contractor_unit.${col.name} 字段...`)
        await pool.execute(`ALTER TABLE t_contractor_unit ADD COLUMN ${col.name} ${col.def}`)
        console.log(`[migrate] ✅ t_contractor_unit.${col.name} 字段添加完成`)
      }
    }
    // 上级单位索引（幂等）
    const [parentIdx] = await pool.execute(
      `SELECT INDEX_NAME FROM information_schema.statistics
        WHERE table_schema = DATABASE() AND table_name = 't_contractor_unit' AND index_name = 'idx_parent'`
    )
    if (!parentIdx.length) {
      console.log('[migrate] 正在添加 t_contractor_unit.idx_parent 索引...')
      await pool.execute('ALTER TABLE t_contractor_unit ADD INDEX idx_parent (parent_id)')
      console.log('[migrate] ✅ t_contractor_unit.idx_parent 索引添加完成')
    }

    // 4. 隐患主表（闭环状态机载体）
    await ensureTable(`
      CREATE TABLE IF NOT EXISTS t_hazard (
        id                   INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        hazard_code          VARCHAR(30)  DEFAULT '',
        contractor_unit_id   INT UNSIGNED DEFAULT NULL,
        unit_name            VARCHAR(100) DEFAULT '',
        location             VARCHAR(200) DEFAULT '',
        category             VARCHAR(100) DEFAULT '',
        description          TEXT,
        hazard_level         VARCHAR(20)  DEFAULT '一般',
        issue_type           VARCHAR(20)  DEFAULT '' COMMENT '问题类型：违章问题/隐患问题（视频督查）',
        is_reject_item       TINYINT      DEFAULT 0,
        deduct_score         VARCHAR(20)  DEFAULT '',
        rectify_measures     TEXT,
        responsible_person   VARCHAR(50)  DEFAULT '',
        responsible_phone    VARCHAR(20)  DEFAULT '',
        plan_finish_time     DATETIME     DEFAULT NULL,
        rectify_status       VARCHAR(20)  DEFAULT '未整改',
        status               VARCHAR(20)  DEFAULT 'reported',
        reported_by          INT UNSIGNED DEFAULT NULL,
        reported_by_name     VARCHAR(50)  DEFAULT '',
        report_time          DATETIME     DEFAULT NULL,
        photo_url            VARCHAR(500) DEFAULT '',
        rectify_photo_url    VARCHAR(500) DEFAULT '',
        assigned_to          INT UNSIGNED DEFAULT NULL,
        assigned_at          DATETIME     DEFAULT NULL,
        verified_by          INT UNSIGNED DEFAULT NULL,
        verified_at          DATETIME     DEFAULT NULL,
        verify_result        VARCHAR(20)  DEFAULT '',
        verify_comment       TEXT,
        closed_at            DATETIME     DEFAULT NULL,
        is_overdue           TINYINT      DEFAULT 0,
        overdue_notified     TINYINT      DEFAULT 0,
        created_at           TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at           TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        KEY idx_contractor (contractor_unit_id),
        KEY idx_status      (status),
        KEY idx_level       (hazard_level),
        KEY idx_plan_finish (plan_finish_time),
        KEY idx_overdue     (is_overdue),
        KEY idx_category    (category)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='隐患主表（闭环）'
    `)

    // 4.1 t_hazard.source_type（问题来源：视频督查 / 现场检查）
    if (!(await ensureColumn('t_hazard', 'source_type'))) {
      console.log('[migrate] 正在添加 t_hazard.source_type 字段...')
      await pool.execute(
        "ALTER TABLE t_hazard ADD COLUMN source_type VARCHAR(16) NOT NULL DEFAULT 'site' COMMENT '问题来源：video=视频督查，site=现场检查' AFTER hazard_investigation_item, ADD KEY idx_source_type (source_type)"
      )
      console.log('[migrate] ✅ source_type 字段添加完成')
    }

    // 4.2 问题相关人员角色明细（违章人/监护人/带班人）
    // 口径：导入人员默认 pending，必须由安全员人工确认绑定 person_id 后才纳入重点关注人员统计。
    await ensureTable(`
      CREATE TABLE IF NOT EXISTS t_hazard_person (
        id             INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        hazard_id      INT UNSIGNED NOT NULL COMMENT '关联 t_hazard.id',
        source_type    VARCHAR(16)  NOT NULL DEFAULT 'site' COMMENT 'video/site',
        role_type      VARCHAR(20)  NOT NULL COMMENT 'violator/guardian/leader',
        person_name    VARCHAR(100) NOT NULL DEFAULT '' COMMENT '录入姓名或无法识别',
        phone          VARCHAR(30)  NOT NULL DEFAULT '',
        person_id      INT UNSIGNED DEFAULT NULL COMMENT '绑定 t_user.id，未确认为空',
        unit_name      VARCHAR(150) NOT NULL DEFAULT '' COMMENT '确认后回填三级单位',
        unit_sub       VARCHAR(150) NOT NULL DEFAULT '' COMMENT '确认后回填四级单位',
        position       VARCHAR(100) NOT NULL DEFAULT '' COMMENT '确认后回填岗位',
        confirm_status VARCHAR(20)  NOT NULL DEFAULT 'pending' COMMENT 'pending/confirmed/unrecognized',
        remark         VARCHAR(300) NOT NULL DEFAULT '',
        confirmed_by   VARCHAR(100) NOT NULL DEFAULT '',
        confirmed_at   DATETIME DEFAULT NULL,
        created_at     DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at     DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        deleted_at     DATETIME DEFAULT NULL,
        KEY idx_hazard (hazard_id),
        KEY idx_role (role_type),
        KEY idx_confirm (confirm_status),
        KEY idx_person (person_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='问题相关人员角色明细'
    `)

    // 4.4 t_hazard.issue_type（2026-12-08 视频督查问题类型：违章问题/隐患问题）
    if (!(await ensureColumn('t_hazard', 'issue_type'))) {
      await pool.execute("ALTER TABLE t_hazard ADD COLUMN issue_type VARCHAR(20) NOT NULL DEFAULT '' COMMENT '问题类型：违章问题/隐患问题（视频督查）' AFTER hazard_level")
    }
    // 4.5 t_hazard.last_overdue_notify_at（Sprint 3 / 超期扫描每日幂等护栏）
    if (!(await ensureColumn('t_hazard', 'last_overdue_notify_at'))) {
      console.log('[migrate] 正在添加 last_overdue_notify_at 字段...')
      await pool.execute(
        "ALTER TABLE t_hazard ADD COLUMN last_overdue_notify_at DATETIME DEFAULT NULL COMMENT '最近一次自动超期通知时间（每日幂等：同自然日不重复发）'"
      )
      await pool.execute('ALTER TABLE t_hazard ADD KEY idx_last_overdue (last_overdue_notify_at)')
      console.log('[migrate] ✅ last_overdue_notify_at 字段添加完成')
    }

    // 4.6 t_hazard.business_dept（通南巴业务归口，体系审核专项导入新增字段）
    if (!(await ensureColumn('t_hazard', 'business_dept'))) {
      console.log('[migrate] 正在添加 business_dept 字段...')
      await pool.execute(
        "ALTER TABLE t_hazard ADD COLUMN business_dept VARCHAR(100) NOT NULL DEFAULT '' COMMENT '通南巴业务归口'"
      )
      console.log('[migrate] ✅ business_dept 字段添加完成')
    }

    // 4.7 t_hazard.rectify_unit（整改单位，隐患设置可独立维护）
    if (!(await ensureColumn('t_hazard', 'rectify_unit'))) {
      console.log('[migrate] 正在添加 rectify_unit 字段...')
      await pool.execute(
        "ALTER TABLE t_hazard ADD COLUMN rectify_unit VARCHAR(100) NOT NULL DEFAULT '' COMMENT '整改单位'"
      )
      console.log('[migrate] ✅ rectify_unit 字段添加完成')
    }

    // 4.8 t_hazard.business_dept_head（业务部门负责人）
    if (!(await ensureColumn('t_hazard', 'business_dept_head'))) {
      console.log('[migrate] 正在添加 business_dept_head 字段...')
      await pool.execute(
        "ALTER TABLE t_hazard ADD COLUMN business_dept_head VARCHAR(50) NOT NULL DEFAULT '' COMMENT '业务部门负责人'"
      )
      console.log('[migrate] ✅ business_dept_head 字段添加完成')
    }

    // 4.9 t_hazard.hazard_investigation_item（隐患排查项目，自由文本，可空）
    //     与 003_hazard_schema.sql §8 同源；ensureColumn 仅判存在，ALTER 内联。
    if (!(await ensureColumn('t_hazard', 'hazard_investigation_item'))) {
      console.log('[migrate] 正在添加 hazard_investigation_item 字段...')
      await pool.execute(
        "ALTER TABLE t_hazard ADD COLUMN hazard_investigation_item VARCHAR(200) NULL COMMENT '隐患排查项目'"
      )
    console.log('[migrate] ✅ hazard_investigation_item 字段添加完成')
  }

  // 4.9.1 t_hazard.standard_basis（违反的标准依据/条款正文）
  if (!(await ensureColumn('t_hazard', 'standard_basis'))) {
    console.log('[migrate] 正在添加 standard_basis 字段...')
    await pool.execute(
      "ALTER TABLE t_hazard ADD COLUMN standard_basis VARCHAR(1000) NULL COMMENT '标准依据（违反条款正文）'"
    )
    console.log('[migrate] ✅ standard_basis 字段添加完成')
  }

    // 4.9 t_admin 扩展列（安全员账号：姓名 / 电话 / 归属单位），与 004 迁移同源
    for (const col of [
      { name: 'real_name', def: "VARCHAR(50) DEFAULT '' COMMENT '姓名（安全员姓名；管理员也可填）'" },
      { name: 'phone',     def: "VARCHAR(20) DEFAULT '' COMMENT '电话（安全员登录密码=bcrypt(phone)）'" },
      { name: 'unit_id',   def: "INT UNSIGNED DEFAULT NULL COMMENT '归属承包商单位(→t_contractor_unit.id)'" },
    ]) {
      if (!(await ensureColumn('t_admin', col.name))) {
        console.log(`[migrate] 正在添加 t_admin.${col.name} 字段...`)
        let sql = `ALTER TABLE t_admin ADD COLUMN ${col.name} ${col.def}`
        if (col.name === 'unit_id') sql += ', ADD KEY idx_unit_id (unit_id)'
        else sql += ' AFTER password'
        await pool.execute(sql)
        console.log(`[migrate] ✅ t_admin.${col.name} 字段添加完成`)
      }
    }

    // 4.10 t_hazard 扩展列（录入人隔离 + 软删除），与 004 迁移同源
    for (const col of [
      { name: 'recorder_id',        def: "INT UNSIGNED DEFAULT NULL COMMENT '录入人 admin.id'",                       idx: 'idx_recorder' },
      { name: 'recorder_name',      def: "VARCHAR(50) DEFAULT '' COMMENT '录入人姓名'",                              idx: null },
      { name: 'recorder_unit_id',   def: "INT UNSIGNED DEFAULT NULL COMMENT '录入人归属单位 id'",                    idx: null },
      { name: 'recorder_unit_name', def: "VARCHAR(100) DEFAULT '' COMMENT '录入人归属单位名'",                       idx: null },
      { name: 'deleted_at',         def: "TIMESTAMP NULL DEFAULT NULL COMMENT '软删除时间'",                        idx: 'idx_deleted_at' },
    ]) {
      if (!(await ensureColumn('t_hazard', col.name))) {
        console.log(`[migrate] 正在添加 t_hazard.${col.name} 字段...`)
        let sql = `ALTER TABLE t_hazard ADD COLUMN ${col.name} ${col.def}`
        if (col.idx) sql += `, ADD KEY ${col.idx} (${col.name})`
        await pool.execute(sql)
        console.log(`[migrate] ✅ t_hazard.${col.name} 字段添加完成`)
      }
    }

    // 3.7 承包商单位种子数据（体系审核用：通南巴项目部）
    await pool.execute(
      "INSERT IGNORE INTO t_contractor_unit (unit_name) VALUES ('通南巴项目部')"
    )

    // 5. 隐患照片一对多表
    await ensureTable(`
      CREATE TABLE IF NOT EXISTS t_hazard_photo (
        id         INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        hazard_id  INT UNSIGNED NOT NULL,
        photo_url  VARCHAR(500) NOT NULL,
        photo_type VARCHAR(20)  DEFAULT 'report',
        created_at TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
        KEY idx_hazard_id (hazard_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='隐患照片表'
    `)

    // 5.2 问题依据库（标准依据条款，按排查项目 category 匹配）
    await ensureTable(`
      CREATE TABLE IF NOT EXISTS t_standard_basis (
        id             INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        category       VARCHAR(200)  NOT NULL DEFAULT '' COMMENT '归属排查项目（对齐 t_hazard.hazard_investigation_item，整列相等匹配）',
        standard_basis VARCHAR(1000) NOT NULL DEFAULT '' COMMENT '标准依据条款正文',
        source         VARCHAR(200)  NOT NULL DEFAULT '' COMMENT '来源标准，如 GB 30871-2022',
        sort_order     INT           NOT NULL DEFAULT 0,
        created_at     TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at     TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        UNIQUE KEY uk_category (category),
        KEY idx_sort_order (sort_order)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='问题依据库（标准依据条款，按排查项目匹配）'
    `)

    // 5.3 隐患排查标准库（排查手册导入，按 适用区域/排查项目 结构化存储）
    await ensureTable(`
      CREATE TABLE IF NOT EXISTS t_hazard_check_standard (
        id               INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        code             VARCHAR(60)  NOT NULL                  COMMENT '确定性幂等码（内容生成/手动）',
        area             VARCHAR(100) NOT NULL DEFAULT ''       COMMENT '适用区域/场所（马10脱水井场/通用/放散立管区）',
        category         VARCHAR(200) NOT NULL DEFAULT ''       COMMENT '排查项目/设备',
        manage_category  VARCHAR(200) NOT NULL DEFAULT ''       COMMENT '管理类别（行级：共性问题…）',
        check_item       VARCHAR(500) NOT NULL DEFAULT ''       COMMENT '检查内容',
        check_standard   TEXT                                  COMMENT '检查标准（正文，核心字段）',
        responsible_post VARCHAR(200) NOT NULL DEFAULT ''       COMMENT '责任岗位',
        frequency        VARCHAR(100) NOT NULL DEFAULT ''       COMMENT '排查频次',
        source_file      VARCHAR(200) NOT NULL DEFAULT ''       COMMENT '来源手册文件（可追溯）',
        sort_order       INT          NOT NULL DEFAULT 0,
        created_at       TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at       TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        UNIQUE KEY uk_code (code),
        KEY idx_area (area),
        KEY idx_category (category)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='隐患排查标准库（排查手册导入）'
    `)

    // 5.5 隐患分类/等级字典表（Sprint 2 / P1-1）
    await ensureTable(`
      CREATE TABLE IF NOT EXISTS t_hazard_dict (
        id            INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        type          ENUM('level') NOT NULL COMMENT '字典类型',
        code          VARCHAR(50)  NOT NULL                   COMMENT '编码（如 A / 重大）',
        name          VARCHAR(100) NOT NULL                   COMMENT '名称',
        parent_code   VARCHAR(50)  DEFAULT ''                 COMMENT '上级分类编码',
        default_level VARCHAR(20)  DEFAULT ''                 COMMENT '默认等级（category 用）',
        sort_order    INT          DEFAULT 0                  COMMENT '排序',
        enabled       TINYINT      DEFAULT 1                  COMMENT '是否启用',
        created_at    TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at    TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        UNIQUE KEY uk_type_code (type, code),
        KEY idx_type  (type),
        KEY idx_parent (parent_code)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='隐患分类/等级字典表'
    `)

    // 5.55 整改单位 → 业务口 关联表（栏目合并：整改单位 / 业务部门 并入同一关联维护区）
    await ensureTable(`
      CREATE TABLE IF NOT EXISTS t_rectify_unit_biz (
        id            INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        rectify_unit  VARCHAR(100) NOT NULL                  COMMENT '整改单位',
        business_dept VARCHAR(100) NOT NULL DEFAULT ''       COMMENT '归属业务口/业务部门',
        sort_order    INT          NOT NULL DEFAULT 0,
        created_at    DATETIME     DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY uk_rectify (rectify_unit),
        KEY idx_biz (business_dept)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='整改单位与业务口关联'
    `)

    // 5.56 责任单位·业务口关联表：负责人信息（用于后续发钉钉/短信通知给负责人）
    //     因表已存在，CREATE TABLE IF NOT EXISTS 不会改结构，必须用 ensureColumn 加列。
    if (!(await ensureColumn('t_rectify_unit_biz', 'head_name'))) {
      console.log('[migrate] 正在添加 t_rectify_unit_biz.head_name 字段...')
      await pool.execute(
        "ALTER TABLE t_rectify_unit_biz ADD COLUMN head_name VARCHAR(50) NULL COMMENT '负责人姓名'"
      )
      console.log('[migrate] ✅ t_rectify_unit_biz.head_name 字段添加完成')
    }
    if (!(await ensureColumn('t_rectify_unit_biz', 'head_phone'))) {
      console.log('[migrate] 正在添加 t_rectify_unit_biz.head_phone 字段...')
      await pool.execute(
        "ALTER TABLE t_rectify_unit_biz ADD COLUMN head_phone VARCHAR(20) NULL COMMENT '负责人联系电话'"
      )
      console.log('[migrate] ✅ t_rectify_unit_biz.head_phone 字段添加完成')
    }

    // 种子数据（幂等）：等级(level) 仅保留 2 项（重大隐患 / 一般隐患），code==name，
    // 用 upsert 强制写入，防止这两条标准等级被误删。
    // 注意：这里**只**兜底这两条。「较大隐患」已按用户口径下线（业务上只分重大/一般两级），
    // 不再种子，否则用户删除后每次重启都会回弹（2026-11-09 修复的就是这个问题）。
    // 分类(category)/业务口(business_dept)/中心站(center_station) 不种子（用户全权拥有）。
    await pool.execute(`
      INSERT INTO t_hazard_dict (type, code, name, default_level, sort_order, enabled) VALUES
        ('level','重大隐患','重大隐患','',1,1),
        ('level','一般隐患','一般隐患','',2,1)
      ON DUPLICATE KEY UPDATE name=VALUES(name), default_level=VALUES(default_level), enabled=1
    `)
    // 清理历史残留：早期版本种子过「较大隐患」，用户已明确删除，这里做一次性幂等清理。
    // 仅删字典项；存量隐患的 hazard_level 由数据修正脚本处理（改判为一般隐患）。
    await pool.execute(
      "DELETE FROM t_hazard_dict WHERE type='level' AND (code='较大隐患' OR name='较大隐患')"
    )

    // 5.6 扩展 t_hazard_dict.type 枚举（支持新字典类型：rectify_unit / business_dept / business_dept_head）
    //     字典后端已放开 type 校验（VALID_TYPES），此处同步扩列 ENUM 保证 seed/insert 不报错。
    //     幂等：仅当当前 ENUM 未含 rectify_unit 时才 ALTER。
    {
      const [enumRows] = await pool.execute(
        `SELECT COLUMN_TYPE FROM information_schema.columns
          WHERE table_schema = DATABASE() AND table_name = 't_hazard_dict' AND column_name = 'type'`
      )
      if (enumRows.length && !/rectify_unit/.test(enumRows[0].COLUMN_TYPE)) {
        console.log('[migrate] 正在扩展 t_hazard_dict.type 枚举...')
        await pool.execute(
          "ALTER TABLE t_hazard_dict MODIFY COLUMN type ENUM('level','rectify_unit','business_dept','business_dept_head') NOT NULL COMMENT '字典类型'"
        )
        console.log('[migrate] ✅ t_hazard_dict.type 枚举扩展完成')
      }
    }

    // 5.65 扩展 t_hazard_dict.type 枚举（追加 center_station / well_site / facility / hazard_investigation_item）
    //     与 005_hazard_import_dict.sql 同源；幂等：仅当 ENUM 未含 center_station 时才 ALTER。
    {
      const [enumRows2] = await pool.execute(
        `SELECT COLUMN_TYPE FROM information_schema.columns
          WHERE table_schema = DATABASE() AND table_name = 't_hazard_dict' AND column_name = 'type'`
      )
      if (enumRows2.length && !/center_station/.test(enumRows2[0].COLUMN_TYPE)) {
        console.log('[migrate] 正在扩展 t_hazard_dict.type 枚举（导入专项）...')
        await pool.execute(
          "ALTER TABLE t_hazard_dict MODIFY COLUMN type ENUM('level','rectify_unit','business_dept','business_dept_head','center_station','well_site','facility','hazard_investigation_item') NOT NULL COMMENT '字典类型'"
        )
        console.log('[migrate] ✅ t_hazard_dict.type 枚举扩展完成（导入专项）')
      }
    }

    // 5.68 扩展 t_hazard_dict.type 枚举（追加 category 隐患分类）+ 一次性预置
    //     幂等：仅当 ENUM 未含 category 时才 ALTER；种子与 ALTER 同一次执行，
    //     后续用户在设置页删改不会被重启回弹（与 level 的强制 upsert 相反）。
    {
      const [enumRows3] = await pool.execute(
        `SELECT COLUMN_TYPE FROM information_schema.columns
          WHERE table_schema = DATABASE() AND table_name = 't_hazard_dict' AND column_name = 'type'`
      )
      if (enumRows3.length && !/category/.test(enumRows3[0].COLUMN_TYPE)) {
        console.log('[migrate] 正在扩展 t_hazard_dict.type 枚举（隐患分类）...')
        await pool.execute(
          "ALTER TABLE t_hazard_dict MODIFY COLUMN type ENUM('level','rectify_unit','business_dept','business_dept_head','center_station','well_site','facility','hazard_investigation_item','category') NOT NULL COMMENT '字典类型'"
        )
        const SEED_CATEGORIES = [
          '设备设施', '电气', '仪表自动化', '消防', '特种设备',
          '作业行为', '安全管理', '环境保护', '其他',
        ]
        for (let ci = 0; ci < SEED_CATEGORIES.length; ci++) {
          const name = SEED_CATEGORIES[ci]
          await pool.execute(
            `INSERT INTO t_hazard_dict (type, code, name, sort_order, enabled)
              SELECT 'category', ?, ?, ?, 1 FROM DUAL
              WHERE NOT EXISTS (SELECT 1 FROM t_hazard_dict WHERE type='category' AND code=?)`,
            [name, name, ci + 1, name]
          )
        }
        console.log('[migrate] ✅ t_hazard_dict.type 枚举扩展完成（隐患分类，已预置 ' + SEED_CATEGORIES.length + ' 项）')
      }
    }

    // 5.66 种子：9 个隐患排查项目（与 9 个 sheet 标题逐字一致，保证导出筛选命中）+ 中心站
    const SEED_INVESTIGATION_ITEMS = [
      '主题交流会问题', '钢格栅隐患专项排查', '前期遗留问题', '操作台问题', '井口防护罩安装',
      '分公司上半年安全大检查', '零散井回收安全专项检查', '陆上石油天然气开采安全风险评估自查问题', '马3块安全验收问题',
    ]
    for (let si = 0; si < SEED_INVESTIGATION_ITEMS.length; si++) {
      const name = SEED_INVESTIGATION_ITEMS[si]
      await pool.execute(
        `INSERT INTO t_hazard_dict (type, code, name, sort_order, enabled)
          SELECT 'hazard_investigation_item', ?, ?, ?, 1 FROM DUAL
          WHERE NOT EXISTS (SELECT 1 FROM t_hazard_dict WHERE type='hazard_investigation_item' AND code=?)`,
        [name, name, si + 1, name]
      )
    }
    // 5.66 中心站不再硬编码种子（改由 T3 「字典导入」接口 / 用户维护）

    // 5.67 t_hazard_dict 增加「中心站」「集气站」两列
    //      用途：给「生产场站」字典项标注所属中心站 / 集气站（场站），
    //      后期按四个中心站（马103 / 马1-11 / 马10 / 马3）统计隐患数量做排名考核。
    for (const col of [
      { name: 'center_station_name', def: "VARCHAR(64) NOT NULL DEFAULT '' COMMENT '所属中心站（生产场站归属，用于中心站排名考核）'" },
      { name: 'gas_station_name',    def: "VARCHAR(64) NOT NULL DEFAULT '' COMMENT '所属集气站/场站（生产场站归属）'" },
    ]) {
      if (!(await ensureColumn('t_hazard_dict', col.name))) {
        console.log(`[migrate] 正在添加 t_hazard_dict.${col.name} 字段...`)
        await pool.execute(`ALTER TABLE t_hazard_dict ADD COLUMN ${col.name} ${col.def}`)
        console.log(`[migrate] ✅ t_hazard_dict.${col.name} 字段添加完成`)
      }
    }
    // 索引（幂等：SHOW INDEX 判断后再建）
    {
      const [idxRows] = await pool.execute(
        `SHOW INDEX FROM t_hazard_dict WHERE Key_name = 'idx_center_station'`
      )
      if (!idxRows.length) {
        await pool.execute('ALTER TABLE t_hazard_dict ADD INDEX idx_center_station (type, center_station_name)')
        console.log('[migrate] ✅ t_hazard_dict 中心站索引创建完成')
      }
    }

    // 5.68 t_hazard 增加「中心站」「场站」归属列 + 规则表 t_station_rule
    //      用途：按隐患「场所」自由文本自动归属到四个中心站（马103/马1-11/马10/马3），
    //      供中心站隐患排名考核统计。归属规则来自运维明细表导入 + 人工维护。
    for (const col of [
      { name: 'center_station_name', def: "VARCHAR(64) NOT NULL DEFAULT '' COMMENT '所属中心站（按场所自动归属，排名考核用）'" },
      { name: 'gas_station_name',    def: "VARCHAR(64) NOT NULL DEFAULT '' COMMENT '所属场站/集气站（按场所自动归属）'" },
    ]) {
      if (!(await ensureColumn('t_hazard', col.name))) {
        console.log(`[migrate] 正在添加 t_hazard.${col.name} 字段...`)
        await pool.execute(`ALTER TABLE t_hazard ADD COLUMN ${col.name} ${col.def}`)
        console.log(`[migrate] ✅ t_hazard.${col.name} 字段添加完成`)
      }
    }
    // 索引（幂等：SHOW INDEX 判断后再建）
    for (const idx of [
      { name: 'idx_hazard_center', cols: 'center_station_name, report_time' },
      { name: 'idx_hazard_center_unit', cols: 'unit_name, center_station_name' },
    ]) {
      const [idxRows] = await pool.execute(
        `SHOW INDEX FROM t_hazard WHERE Key_name = '${idx.name}'`
      )
      if (!idxRows.length) {
        await pool.execute(`ALTER TABLE t_hazard ADD INDEX ${idx.name} (${idx.cols})`)
        console.log(`[migrate] ✅ t_hazard 索引 ${idx.name} 创建完成`)
      }
    }
    // 归属规则表
    await pool.execute(`
      CREATE TABLE IF NOT EXISTS t_station_rule (
        id INT AUTO_INCREMENT PRIMARY KEY,
        match_key VARCHAR(64) NOT NULL COMMENT '归一化匹配键',
        raw_name VARCHAR(128) NOT NULL DEFAULT '' COMMENT '原始名称',
        kind VARCHAR(16) NOT NULL DEFAULT 'well' COMMENT 'center|station|well',
        center_station_name VARCHAR(64) NOT NULL DEFAULT '',
        gas_station_name VARCHAR(64) NOT NULL DEFAULT '',
        source VARCHAR(16) NOT NULL DEFAULT 'excel' COMMENT 'excel|manual',
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY uk_match_key (match_key),
        KEY idx_center (center_station_name)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci COMMENT='场所名称到中心站的归属规则'
    `)
    console.log('[migrate] ✅ t_station_rule 表就绪')

    // 5.7 种子：整改单位（NOT EXISTS 防重复；business_dept_head 不种子，用户自行维护）。
    // ⚠ 业务部门(business_dept) 5 个硬编码种子已移除：业务口改由用户全权拥有，不再回弹。
    await pool.execute(`
      INSERT INTO t_hazard_dict (type, code, name, sort_order, enabled)
        SELECT 'rectify_unit','通南巴项目部','通南巴项目部',1,1 FROM DUAL
        WHERE NOT EXISTS (SELECT 1 FROM t_hazard_dict WHERE type='rectify_unit' AND code='通南巴项目部')
    `)

    // 6. t_user 扩展：钉钉 userid + 承包商单位关联
    if (!(await ensureColumn('t_user', 'dingtalk_userid'))) {
      await pool.execute("ALTER TABLE t_user ADD COLUMN dingtalk_userid VARCHAR(64) NOT NULL DEFAULT '' COMMENT '钉钉userid（甲方人员，Tier1待办用）'")
    }
    if (!(await ensureColumn('t_user', 'contractor_unit_id'))) {
      await pool.execute('ALTER TABLE t_user ADD COLUMN contractor_unit_id INT UNSIGNED DEFAULT NULL COMMENT \'关联承包商单位ID（按单位聚合绩效）\'')
    }
    if (!(await ensureColumn('t_user', 'self_registered'))) {
      await pool.execute('ALTER TABLE t_user ADD COLUMN self_registered TINYINT NOT NULL DEFAULT 0 COMMENT \'1=自助注册（补全信息）待核实\'')
    }

    // 6b. 承包商人员清单报送（安全员报送 → 管理员审核 → 才写 t_user）
    // 报送批次：一个月一个单位一批，可重复报送覆盖未审核批次
    await ensureTable(`
      CREATE TABLE IF NOT EXISTS t_staff_roster_batch (
        id              INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        unit_id         INT UNSIGNED NOT NULL COMMENT '报送承包商单位ID（t_contractor_unit.id）',
        unit_name       VARCHAR(150) NOT NULL DEFAULT '' COMMENT '报送单位名称快照',
        report_month    VARCHAR(7) NOT NULL COMMENT '报送月份 YYYY-MM',
        status          TINYINT NOT NULL DEFAULT 0 COMMENT '0=待审核 1=已通过 2=已驳回',
        submitted_by    INT UNSIGNED DEFAULT NULL COMMENT '报送安全员 admin.id',
        submitted_by_name VARCHAR(50) NOT NULL DEFAULT '' COMMENT '报送人姓名快照',
        submitted_at    DATETIME DEFAULT NULL COMMENT '提交时间',
        source_file     VARCHAR(255) NOT NULL DEFAULT '' COMMENT '报送文件名',
        reviewed_by     INT UNSIGNED DEFAULT NULL COMMENT '审核管理员 admin.id',
        reviewed_by_name VARCHAR(50) NOT NULL DEFAULT '' COMMENT '审核人姓名快照',
        reviewed_at     DATETIME DEFAULT NULL COMMENT '审核时间',
        review_note     VARCHAR(500) NOT NULL DEFAULT '' COMMENT '审核意见',
        total_count     INT NOT NULL DEFAULT 0 COMMENT '报送人数',
        add_count       INT NOT NULL DEFAULT 0 COMMENT '新增人数',
        remove_count    INT NOT NULL DEFAULT 0 COMMENT '移除人数',
        apply_count     INT NOT NULL DEFAULT 0 COMMENT '实际应用到人员库的人数',
        created_at      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        INDEX idx_unit_month (unit_id, report_month),
        INDEX idx_status (status)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='承包商人员清单报送批次'
    `)
    if (!(await ensureColumn('t_staff_roster_batch', 'source_file'))) {
      await pool.execute("ALTER TABLE t_staff_roster_batch ADD COLUMN source_file VARCHAR(255) NOT NULL DEFAULT '' COMMENT '报送文件名' AFTER submitted_at")
    }
    // 报送明细：每条记录一个动作（add新增/keep保留/remove移除）
    await ensureTable(`
      CREATE TABLE IF NOT EXISTS t_staff_roster_item (
        id              INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        batch_id        INT UNSIGNED NOT NULL COMMENT '所属批次ID',
        action          VARCHAR(10) NOT NULL COMMENT 'add=新增 keep=保留 remove=移除',
        name            VARCHAR(50) NOT NULL DEFAULT '' COMMENT '姓名',
        id_card         VARCHAR(18) NOT NULL DEFAULT '' COMMENT '身份证号',
        unit_name       VARCHAR(150) NOT NULL DEFAULT '' COMMENT '该人员所属承包商单位（标准名）',
        contractor_unit_id INT UNSIGNED DEFAULT NULL COMMENT '承包商单位ID',
        position        VARCHAR(100) NOT NULL DEFAULT '' COMMENT '岗位',
        phone           VARCHAR(20) DEFAULT NULL COMMENT '手机号',
        current_unit_id INT UNSIGNED DEFAULT NULL COMMENT '报送时库中已有记录的单位ID（供审核对照）',
        current_supervising VARCHAR(100) NOT NULL DEFAULT '' COMMENT '报送时库中已有记录的主管单位（供审核对照）',
        exists_in_db    TINYINT NOT NULL DEFAULT 0 COMMENT '报送时该身份证是否已在人员库',
        apply_status    VARCHAR(16) NOT NULL DEFAULT 'pending' COMMENT 'pending=待审核 applied=已应用 skipped=跳过',
        apply_note      VARCHAR(200) NOT NULL DEFAULT '' COMMENT '应用结果说明',
        created_at      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_batch (batch_id),
        INDEX idx_idcard (id_card)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='承包商人员清单报送明细'
    `)

    // STEP 7：钉钉通知审计日志表（与 migrations/002_dingtalk_notify_log.sql 同源）
    await ensureTable(`
      CREATE TABLE IF NOT EXISTS dingtalk_notify_log (
        id         INT          NOT NULL AUTO_INCREMENT,
        event      VARCHAR(50)  NOT NULL DEFAULT '',
        channel    VARCHAR(20)  NOT NULL DEFAULT 'group_robot',
        receiver   VARCHAR(100) NOT NULL DEFAULT '',
        content    TEXT,
        status     VARCHAR(10)  NOT NULL DEFAULT 'sent',
        errmsg     VARCHAR(500) DEFAULT NULL,
        created_at DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        INDEX idx_event (event),
        INDEX idx_created (created_at)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='钉钉通知审计日志'
    `)
    // 钉钉通知配置缓存预热（热路径同步读缓存，先异步载入 DB 配置）
    refreshNotifyCache().catch((e) => console.error('[migrate] 通知配置预热失败', e.message))
    // 隐患定时任务（超期扫描 + 周报），需在 last_overdue_notify_at 列就绪后启动
    try {
      startSchedulers(pool)
    } catch (e) {
      console.error('[migrate] 定时任务启动失败（不影响迁移）', e.message)
    }

    // STEP 8：承包商开工资料电子化上报（需求 C）
    // 8.1 t_contractor_unit.short_name（文件命名 [承包商简称] 用）
    if (!(await ensureColumn('t_contractor_unit', 'short_name'))) {
      await pool.execute("ALTER TABLE t_contractor_unit ADD COLUMN short_name VARCHAR(60) NOT NULL DEFAULT '' COMMENT '承包商简称（用于资料文件命名）' AFTER unit_name")
    }
    // 8.2 三张表
    await ensureTable(`
      CREATE TABLE IF NOT EXISTS t_doc_catalog (
        id            INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        category      VARCHAR(50)  NOT NULL COMMENT '体系分类',
        item_name     VARCHAR(150) NOT NULL COMMENT '资料名称/目录',
        freq          VARCHAR(50)  DEFAULT '' COMMENT '更新/报送频次',
        required_type ENUM('gate','dynamic') NOT NULL DEFAULT 'dynamic' COMMENT 'gate=开工门槛(否决项) dynamic=动态维护',
        sort_order    TINYINT UNSIGNED NOT NULL DEFAULT 0,
        is_active     TINYINT      NOT NULL DEFAULT 1,
        created_at    TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
        KEY idx_category (category),
        KEY idx_active (is_active)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='承包商开工资料目录项'
    `)
    await ensureTable(`
      CREATE TABLE IF NOT EXISTS t_doc_package (
        id             INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        unit_id        INT UNSIGNED NOT NULL,
        unit_name      VARCHAR(100) NOT NULL,
        unit_short     VARCHAR(60)  NOT NULL DEFAULT '',
        project_name   VARCHAR(150) NOT NULL COMMENT '工程/项目名称',
        reporter_name  VARCHAR(50)  DEFAULT '' COMMENT '上报人留痕',
        reporter_phone VARCHAR(20)  DEFAULT '' COMMENT '上报人电话留痕',
        status         TINYINT      NOT NULL DEFAULT 0 COMMENT '0 进行中 1 已提交',
        created_at     TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at     TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        KEY idx_unit (unit_id),
        KEY idx_status (status)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='承包商开工资料-项目包（每项目一张表）'
    `)
    await ensureTable(`
      CREATE TABLE IF NOT EXISTS t_doc_file (
        id             INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        package_id     INT UNSIGNED NOT NULL,
        catalog_id     INT UNSIGNED NOT NULL,
        catalog_name   VARCHAR(150) NOT NULL DEFAULT '' COMMENT '资料项名称冗余',
        category       VARCHAR(50)  NOT NULL DEFAULT '' COMMENT '体系分类冗余',
        original_name  VARCHAR(255) DEFAULT '' COMMENT '原文件名',
        sys_name       VARCHAR(255) NOT NULL COMMENT '系统命名 [简称]-[分类]-[日期].ext',
        cos_key        VARCHAR(255) NOT NULL,
        cos_url        VARCHAR(512) DEFAULT '',
        file_ext       VARCHAR(10)  DEFAULT '',
        file_size      INT UNSIGNED DEFAULT 0,
        uploader_name  VARCHAR(50)  DEFAULT '' COMMENT '录入人姓名留痕（本人删改校验）',
        uploader_phone VARCHAR(20)  DEFAULT '' COMMENT '录入人电话留痕',
        uploaded_at    TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
        KEY idx_package (package_id),
        KEY idx_catalog (catalog_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='承包商开工资料-附件'
    `)
    // 8.2.1 开工资料补录提醒（管理员在台账"查看资料"里一键提醒 → 安全员工作台待办）
    await ensureTable(`
      CREATE TABLE IF NOT EXISTS t_doc_reminder (
        id              INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        package_id      INT UNSIGNED NOT NULL COMMENT 't_doc_package.id',
        unit_id         INT UNSIGNED DEFAULT NULL,
        unit_name       VARCHAR(100) NOT NULL DEFAULT '',
        project_name    VARCHAR(150) NOT NULL DEFAULT '',
        missing_total   SMALLINT     NOT NULL DEFAULT 0 COMMENT '未录入资料项数',
        missing_gate    SMALLINT     NOT NULL DEFAULT 0 COMMENT '其中开工门槛（否决项）项数',
        missing_detail  TEXT         COMMENT 'JSON：[{category,item_name,freq,required_type}]',
        message         VARCHAR(500) NOT NULL DEFAULT '' COMMENT '提醒附言',
        status          VARCHAR(16)  NOT NULL DEFAULT 'pending' COMMENT 'pending 待处理 / done 已处理',
        created_by      INT UNSIGNED DEFAULT NULL,
        created_by_name VARCHAR(50)  NOT NULL DEFAULT '',
        created_at      DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
        handled_by      INT UNSIGNED DEFAULT NULL,
        handled_by_name VARCHAR(50)  NOT NULL DEFAULT '',
        handled_at      DATETIME     DEFAULT NULL,
        handle_note     VARCHAR(500) NOT NULL DEFAULT '',
        KEY idx_status (status),
        KEY idx_package (package_id),
        KEY idx_created (created_at)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='承包商开工资料补录提醒（管理员→安全员）'
    `)
    // 8.3 种子目录（仅首次空表时写入，幂等）
    const [cc] = await pool.execute('SELECT COUNT(*) AS c FROM t_doc_catalog')
    if (cc[0].c === 0) {
      const seed = [
        ['资质准入', '安全生产许可证', '动态更新', 'dynamic', 1],
        ['资质准入', 'HSE管理体系/安全生产标准化证书', '动态更新', 'dynamic', 2],
        ['资质准入', '近3年HSE业绩证明、失信惩戒名单核查', '投标/准入时', 'gate', 3],
        ['资质准入', '主要负责人、安全管理人员安全资格证', '动态更新', 'dynamic', 4],
        ['资质准入', '特种作业/特种设备作业人员资格证（含井控、H2S等）', '动态更新', 'dynamic', 5],
        ['资质准入', '承包商人员身份信息台账、公安比对证明', '入场前', 'gate', 6],
        ['资质准入', '承包商关键人员培训合格证（中石化认可机构）', '动态更新', 'dynamic', 7],
        ['组织制度', '基层网格化责任清单', '动态更新', 'dynamic', 1],
        ['合同协议', '安全生产管理协议', '签订时', 'gate', 1],
        ['合同协议', '交叉作业安全管理协议（多承包商区域）', '施工前', 'gate', 2],
        ['方案风险', '施工组织设计/施工方案（含HSE技术措施）', '施工前', 'gate', 1],
        ['方案风险', '专项施工方案（高风险作业、检维修等）', '施工前', 'gate', 2],
        ['培训教育', '人员入厂（场）前安全培训和书面告知记录', '入场前', 'gate', 1],
        ['培训教育', '关键管理人员专项安全培训及考核记录', '按需', 'dynamic', 2],
        ['培训教育', '“三级安全教育”及专项培训（井控/H2S等）记录', '动态完善', 'dynamic', 3],
        ['作业许可', '特种设备/压力容器注册登记及检验台账', '注册前后', 'gate', 1],
        ['作业许可', '施工机具、设备入场检查合格证及台账', '入场前', 'gate', 2],
        ['隐患应急', '应急预案/现场处置方案及备案证明', '编制后', 'gate', 1],
        ['检查考核', '项目开工安全许可证（附件6.7）', '开工前', 'gate', 1],
      ]
      for (const [category, item_name, freq, required_type, sort_order] of seed) {
        await pool.execute(
          'INSERT INTO t_doc_catalog (category, item_name, freq, required_type, sort_order) VALUES (?, ?, ?, ?, ?)',
          [category, item_name, freq, required_type, sort_order]
        )
      }
      console.log('[migrate] ✅ 已写入承包商开工资料目录种子（19 项）')
    }
    // 9. t_material.mode（默认答题模式：study/practice/exam）
    //    修复 Bug：创建/导入/发布题库时未持久化 mode，导致前端始终只看到"考试"组。
    //    生产库已有该列，ensureColumn 守卫保证幂等 no-op（绝不报错）。
    if (!(await ensureColumn('t_material', 'mode'))) {
      console.log('[migrate] 正在添加 t_material.mode 字段...')
      await pool.execute(
        "ALTER TABLE t_material ADD COLUMN mode VARCHAR(20) NOT NULL DEFAULT 'exam' COMMENT '默认答题模式: study=学习 practice=练习 exam=考试'"
      )
      console.log('[migrate] ✅ t_material.mode 字段添加完成')
    }

    // 9.5 考试随机抽题配置：各题型抽取数量（0 = 全抽，不限制）
    //     导入题库时在 QuizImportPage 设定；考试模式按此从题库随机抽取，避免大题库全考。
    for (const col of [
      { name: 'exam_single_num',   ddl: "ALTER TABLE t_material ADD COLUMN exam_single_num   INT NOT NULL DEFAULT 0 COMMENT '考试随机抽单选题数，0=全抽'" },
      { name: 'exam_multiple_num', ddl: "ALTER TABLE t_material ADD COLUMN exam_multiple_num INT NOT NULL DEFAULT 0 COMMENT '考试随机抽多选题数，0=全抽'" },
      { name: 'exam_judgment_num', ddl: "ALTER TABLE t_material ADD COLUMN exam_judgment_num INT NOT NULL DEFAULT 0 COMMENT '考试随机抽判断题数，0=全抽'" },
    ]) {
      if (!(await ensureColumn('t_material', col.name))) {
        console.log(`[migrate] 正在添加 t_material.${col.name} 字段...`)
        await pool.execute(col.ddl)
        console.log(`[migrate] ✅ t_material.${col.name} 字段添加完成`)
      }
    }

    // 9.6 考试随机抽题配置：各题型每题分数（0 = 沿用题目自身分值，保持旧行为）
    for (const col of [
      { name: 'exam_single_score',   ddl: "ALTER TABLE t_material ADD COLUMN exam_single_score   DOUBLE NOT NULL DEFAULT 0 COMMENT '考试单选题每题分数，0=用题目自身分值'" },
      { name: 'exam_multiple_score', ddl: "ALTER TABLE t_material ADD COLUMN exam_multiple_score DOUBLE NOT NULL DEFAULT 0 COMMENT '考试多选题每题分数，0=用题目自身分值'" },
      { name: 'exam_judgment_score', ddl: "ALTER TABLE t_material ADD COLUMN exam_judgment_score DOUBLE NOT NULL DEFAULT 0 COMMENT '考试判断题每题分数，0=用题目自身分值'" },
    ]) {
      if (!(await ensureColumn('t_material', col.name))) {
        console.log(`[migrate] 正在添加 t_material.${col.name} 字段...`)
        await pool.execute(col.ddl)
        console.log(`[migrate] ✅ t_material.${col.name} 字段添加完成`)
      }
    }

    // ── 10. 出题质量量化校验与追踪机制 ──────────────────────────────────
    //     10.1 t_question 质量标注列（5 列）
    //     10.2 t_material.source_keypoints（源文档关键点缓存）
    //     10.3 t_quality_config / t_question_revision_log / t_quality_report
    //     全部用 ensureColumn / CREATE TABLE IF NOT EXISTS 守卫，可重复执行。
    const questionQualityCols = [
      {
        name: 'difficulty',
        ddl: "ALTER TABLE t_question ADD COLUMN difficulty TINYINT NOT NULL DEFAULT 3 COMMENT '难度 1-5'",
      },
      {
        name: 'bloom_level',
        ddl: "ALTER TABLE t_question ADD COLUMN bloom_level VARCHAR(10) NOT NULL DEFAULT '理解' COMMENT 'Bloom 认知层级: 识记/理解/应用'",
      },
      {
        name: 'knowledge_points',
        ddl: "ALTER TABLE t_question ADD COLUMN knowledge_points TEXT DEFAULT NULL COMMENT '知识点标签 JSON 数组'",
      },
      {
        name: 'source_keypoints',
        ddl: "ALTER TABLE t_question ADD COLUMN source_keypoints TEXT DEFAULT NULL COMMENT '源文档依据要点 JSON 数组'",
      },
      {
        name: 'quality_round',
        ddl: "ALTER TABLE t_question ADD COLUMN quality_round INT NOT NULL DEFAULT 1 COMMENT '所属出题轮次（每次重新生成 +1）'",
      },
      {
        name: 'image_url',
        ddl: "ALTER TABLE t_question ADD COLUMN image_url VARCHAR(1024) DEFAULT NULL COMMENT '题目配图（现场违章照等）COS 公网 URL'",
      },
    ]
    for (const col of questionQualityCols) {
      if (!(await ensureColumn('t_question', col.name))) {
        console.log(`[migrate] 正在添加 t_question.${col.name} 字段...`)
        await pool.execute(col.ddl)
        console.log(`[migrate] ✅ t_question.${col.name} 字段添加完成`)
      }
    }

    if (!(await ensureColumn('t_material', 'source_keypoints'))) {
      console.log('[migrate] 正在添加 t_material.source_keypoints 字段...')
      await pool.execute(
        "ALTER TABLE t_material ADD COLUMN source_keypoints MEDIUMTEXT DEFAULT NULL COMMENT '源文档关键点缓存 JSON 数组（覆盖率校验用）'"
      )
      console.log('[migrate] ✅ t_material.source_keypoints 字段添加完成')
    }

    // 质量校验配置表：material_id 为 NULL + is_default=1 表示全局默认配置
    //   列定义与 services/qualityService.js 的 getConfig / saveConfig 严格对齐
    await ensureTable(`
      CREATE TABLE IF NOT EXISTS t_quality_config (
        id            INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        material_id   INT UNSIGNED DEFAULT NULL COMMENT '素材ID；NULL 表示全局默认',
        name          VARCHAR(80)  NOT NULL DEFAULT '' COMMENT '配置名称',
        config_json   TEXT         DEFAULT NULL COMMENT '配置内容 JSON',
        is_default    TINYINT      NOT NULL DEFAULT 0 COMMENT '1=全局默认配置',
        created_at    TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at    TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        KEY idx_material (material_id),
        KEY idx_is_default (is_default)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='出题质量校验配置'
    `)

    // 题目修订留痕表
    //   列定义与 qualityService.logRevision / getRevisionHistory 严格对齐
    await ensureTable(`
      CREATE TABLE IF NOT EXISTS t_question_revision_log (
        id            BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        material_id   INT UNSIGNED NOT NULL COMMENT '素材ID',
        round_no      INT          NOT NULL DEFAULT 0 COMMENT '出题轮次',
        operator_id   INT UNSIGNED NOT NULL DEFAULT 0 COMMENT '操作人ID',
        operator_name VARCHAR(40)  NOT NULL DEFAULT '' COMMENT '操作人名称',
        op_type       VARCHAR(20)  NOT NULL DEFAULT 'EDIT' COMMENT 'GENERATE/RETRY/EDIT/DELETE/ADD/ENRICH',
        op_content    VARCHAR(255) NOT NULL DEFAULT '' COMMENT '操作摘要',
        reason        TEXT         DEFAULT NULL COMMENT '修订原因',
        before_json   MEDIUMTEXT   DEFAULT NULL COMMENT '变更前快照 JSON',
        after_json    MEDIUMTEXT   DEFAULT NULL COMMENT '变更后快照 JSON',
        created_at    TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
        KEY idx_material (material_id),
        KEY idx_material_round (material_id, round_no)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='题目修订留痕'
    `)

    // 质量报告表（每次校验落一条，取最新一条展示）
    //   列定义与 qualityService.runQualityCheck / getLatestReport 严格对齐
    await ensureTable(`
      CREATE TABLE IF NOT EXISTS t_quality_report (
        id               BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        material_id      INT UNSIGNED   NOT NULL COMMENT '素材ID',
        round_no         INT            NOT NULL DEFAULT 0 COMMENT '校验时的轮次',
        report_json      MEDIUMTEXT     DEFAULT NULL COMMENT '完整报告 JSON',
        coverage_pct     DECIMAL(5,2)   NOT NULL DEFAULT 0 COMMENT '源文档覆盖率 %',
        consistency_pass TINYINT        NOT NULL DEFAULT 0 COMMENT '整卷一致性是否通过 0/1',
        quality_score    SMALLINT UNSIGNED NOT NULL DEFAULT 0 COMMENT '综合质量分 0-100',
        created_at       TIMESTAMP      NOT NULL DEFAULT CURRENT_TIMESTAMP,
        KEY idx_material (material_id),
        KEY idx_material_created (material_id, created_at)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='出题质量报告'
    `)

    // 10.4 错题表：员工在学习/练习/考试中答错的题，用于错题库重点学习
    //     唯一键 (user_id, question_id) 保证每人每题仅一条；答对后移出。
    await ensureTable(`
      CREATE TABLE IF NOT EXISTS t_wrong_question (
        id            BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        user_id       INT UNSIGNED NOT NULL COMMENT '员工ID',
        material_id   INT UNSIGNED NOT NULL COMMENT '题库ID',
        question_id   INT UNSIGNED NOT NULL COMMENT '题目ID',
        mode          VARCHAR(20)  NOT NULL DEFAULT 'exam' COMMENT '作答模式: study/practice/exam',
        wrong_times   INT UNSIGNED NOT NULL DEFAULT 1 COMMENT '累计答错次数',
        last_wrong_at TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '最近一次答错时间',
        created_at    TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY uniq_user_question (user_id, question_id),
        KEY idx_user (user_id),
        KEY idx_material (material_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='员工错题记录'
    `)

    // 10.5 错题库「重点标记」列（错题练习优先复习）
    if (!(await ensureColumn('t_wrong_question', 'starred'))) {
      await pool.execute(
        "ALTER TABLE t_wrong_question ADD COLUMN starred TINYINT(1) NOT NULL DEFAULT 0 COMMENT '是否重点标记(1=置顶优先复习)'"
      )
    }

    // 10.6 答题断点续做进度表（绑定用户，跨设备/重登可用）
    //     以 (user_id, scope, material_id, mode) 唯一。trainingId='wrong' 的错题练习
    //     视为 scope='wrong'、material_id=0（错题跨题库）；普通题库 scope='material'。
    //     answers 用 JSON 列直接存 { [questionId]: answer }，与前端 quizStore.answers 同构，
    //     恢复时可直接 Object.assign 回 store。
    await ensureTable(`
      CREATE TABLE IF NOT EXISTS t_quiz_progress (
        id            BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        user_id       INT UNSIGNED NOT NULL COMMENT '员工ID',
        scope         VARCHAR(16)  NOT NULL DEFAULT 'material' COMMENT 'material=普通题库 wrong=错题练习',
        material_id   INT UNSIGNED NOT NULL DEFAULT 0 COMMENT '题库ID；wrong 练习固定 0',
        mode          VARCHAR(16)  NOT NULL DEFAULT 'exam' COMMENT 'study/practice/exam',
        answers       JSON         NULL COMMENT '各题作答 { [questionId]: answer }',
        current_index INT          NOT NULL DEFAULT 0 COMMENT '当前题号（0 基）',
        elapsed_sec   INT          NOT NULL DEFAULT 0 COMMENT '已用时（秒）',
        updated_at    TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        UNIQUE KEY uniq_user_scope_material_mode (user_id, scope, material_id, mode),
        KEY idx_user (user_id),
        KEY idx_updated (updated_at)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='答题断点续做进度（绑定用户）'
    `)

    // 种子：全局默认质量配置（仅当不存在时写入）
    const [defaultCfgRows] = await pool.execute(
      'SELECT id FROM t_quality_config WHERE material_id IS NULL AND is_default = 1 LIMIT 1'
    )
    if (!defaultCfgRows.length) {
      const seedCfg = JSON.stringify({
        expectedCount: 10,
        typeDistribution: { single: 0.4, multiple: 0.3, judgment: 0.2, essay: 0.1 },
        difficultyHistogram: { 1: 0.1, 2: 0.2, 3: 0.4, 4: 0.2, 5: 0.1 },
        bloomDistribution: { 识记: 0.3, 理解: 0.5, 应用: 0.2 },
        coverageThreshold: 0.8,
        kpMinCount: 5,
      })
      await pool.execute(
        'INSERT INTO t_quality_config (material_id, name, config_json, is_default) VALUES (NULL, ?, ?, 1)',
        ['全局默认质量配置', seedCfg]
      )
      console.log('[migrate] ✅ 已写入全局默认质量校验配置')
    }
    console.log('[migrate] ✅ 出题质量校验相关表结构已就绪')

    // 11. t_record 人工评分三列（essay 主观题人工打分：评分状态/评分人/评分时间）
    for (const col of [
      { name: 'essay_graded', def: "TINYINT NOT NULL DEFAULT 0 COMMENT 'essay是否已人工评分 0=待评 1=已评'" },
      { name: 'graded_by',    def: "INT UNSIGNED DEFAULT NULL COMMENT '评分管理员ID(t_admin.id)'" },
      { name: 'graded_at',    def: "TIMESTAMP NULL DEFAULT NULL COMMENT '人工评分时间'" },
    ]) {
      if (!(await ensureColumn('t_record', col.name))) {
        console.log(`[migrate] 正在添加 t_record.${col.name} 字段...`)
        await pool.execute(`ALTER TABLE t_record ADD COLUMN ${col.name} ${col.def}`)
        console.log(`[migrate] ✅ t_record.${col.name} 字段添加完成`)
      }
    }

    // 12. 承包商安全活动模块（周一安全活动 / 周三学习活动 / 上级检查问题类比排查）
    //     统一「期次」骨架：一个期次 × 一个单位 = 一条上报记录；排查明细按动态列 row_json 存。
    //     全部幂等（CREATE TABLE IF NOT EXISTS + ensureColumn），容器重启自动生效。
    await ensureTable(`
      CREATE TABLE IF NOT EXISTS t_activity_period (
        id                INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        period_type       VARCHAR(20)  NOT NULL DEFAULT 'monday' COMMENT 'monday/wednesday/inspection',
        title             VARCHAR(200) NOT NULL DEFAULT '' COMMENT '期次/批次名称',
        activity_date     DATE         DEFAULT NULL COMMENT '活动日期（周一/周三）',
        due_at            DATETIME     DEFAULT NULL COMMENT '上报截止时间（排查批次必填）',
        remind_days       INT          NOT NULL DEFAULT 3 COMMENT '到期前 N 天开始系统内提醒',
        description       VARCHAR(1000) NOT NULL DEFAULT '' COMMENT '排查要求/活动说明',
        columns_json      LONGTEXT     COMMENT '标准表列头定义 JSON（管理员上传标准表时解析）',
        template_name     VARCHAR(200) NOT NULL DEFAULT '' COMMENT '标准表原始文件名',
        template_key      VARCHAR(300) NOT NULL DEFAULT '' COMMENT '标准表 COS key',
        template_url      VARCHAR(500) NOT NULL DEFAULT '' COMMENT '标准表 COS 直链',
        expected_unit_ids TEXT         COMMENT '应报单位 id 列表 JSON（空=全部在册单位）',
        status            VARCHAR(16)  NOT NULL DEFAULT 'open' COMMENT 'open/closed',
        created_by        INT UNSIGNED DEFAULT NULL,
        created_at        DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at        DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        KEY idx_type (period_type), KEY idx_due (due_at), KEY idx_status (status)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='承包商安全活动期次（含排查批次）'
    `)
    await ensureTable(`
      CREATE TABLE IF NOT EXISTS t_activity_record (
        id              INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        period_id       INT UNSIGNED NOT NULL,
        unit_id         INT UNSIGNED NOT NULL,
        unit_name       VARCHAR(200) NOT NULL DEFAULT '' COMMENT '冗余快照，关联 t_contractor_unit.id',
        grid_l2         VARCHAR(100) NOT NULL DEFAULT '' COMMENT '二级板块（准入网格快照）',
        grid_level      VARCHAR(10)  NOT NULL DEFAULT '' COMMENT '网格层级（准入网格快照）',
        form_json       LONGTEXT     COMMENT '结构化表单字段 JSON（周一/周三）',
        uploader_name   VARCHAR(50)  NOT NULL DEFAULT '' COMMENT '录入人姓名（公开端留痕）',
        uploader_phone  VARCHAR(30)  NOT NULL DEFAULT '' COMMENT '录入人电话（公开端留痕）',
        source          VARCHAR(16)  NOT NULL DEFAULT 'form' COMMENT 'form/import/online',
        status          VARCHAR(16)  NOT NULL DEFAULT 'submitted',
        is_late         TINYINT      NOT NULL DEFAULT 0 COMMENT '是否补录（提交时点已过本期截止）',
        submitted_at    DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
        late_at         DATETIME     DEFAULT NULL COMMENT '补录提交时间（仅 is_late=1 时有值）',
        updated_at      DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        UNIQUE KEY uk_period_unit (period_id, unit_id),
        KEY idx_period (period_id), KEY idx_unit (unit_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='承包商安全活动上报表单记录'
    `)
    // 补录标记字段（2026-12-08）：已存在的表补列，判定口径=提交时点晚于 due_at
    if (!(await ensureColumn('t_activity_record', 'is_late'))) {
      await pool.execute("ALTER TABLE t_activity_record ADD COLUMN is_late TINYINT NOT NULL DEFAULT 0 COMMENT '是否补录（提交时点已过本期截止）' AFTER status")
    }
    if (!(await ensureColumn('t_activity_record', 'late_at'))) {
      await pool.execute("ALTER TABLE t_activity_record ADD COLUMN late_at DATETIME DEFAULT NULL COMMENT '补录提交时间（仅 is_late=1 时有值）' AFTER submitted_at")
    }
    await ensureTable(`
      CREATE TABLE IF NOT EXISTS t_activity_row (
        id          INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        period_id   INT UNSIGNED NOT NULL,
        unit_id     INT UNSIGNED NOT NULL,
        record_id   INT UNSIGNED NOT NULL,
        row_json    LONGTEXT     COMMENT '按标准表列头的动态列键值对 JSON',
        sort_no     INT          NOT NULL DEFAULT 0,
        created_at  DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
        KEY idx_period (period_id), KEY idx_unit (period_id, unit_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='类比排查填报明细（动态列）'
    `)
    await ensureTable(`
      CREATE TABLE IF NOT EXISTS t_activity_file (
        id             INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        period_id      INT UNSIGNED NOT NULL,
        unit_id        INT UNSIGNED NOT NULL,
        record_id      INT UNSIGNED DEFAULT NULL,
        category       VARCHAR(30)  NOT NULL DEFAULT 'other' COMMENT '附件类别',
        original_name  VARCHAR(200) NOT NULL DEFAULT '',
        cos_key        VARCHAR(300) NOT NULL DEFAULT '',
        cos_url        VARCHAR(500) NOT NULL DEFAULT '',
        file_ext       VARCHAR(10)  NOT NULL DEFAULT '',
        file_size      INT UNSIGNED NOT NULL DEFAULT 0,
        uploader_name  VARCHAR(50)  NOT NULL DEFAULT '',
        uploader_phone VARCHAR(30)  NOT NULL DEFAULT '',
        created_at     DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
        KEY idx_period_unit (period_id, unit_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='安全活动附件（COS）'
    `)
    await ensureTable(`
      CREATE TABLE IF NOT EXISTS t_activity_remind (
        id          INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        period_id   INT UNSIGNED NOT NULL,
        remind_type VARCHAR(20)  NOT NULL DEFAULT 'before_due' COMMENT 'before_due/overdue',
        title       VARCHAR(200) NOT NULL DEFAULT '',
        content     VARCHAR(1000) NOT NULL DEFAULT '',
        is_read     TINYINT      NOT NULL DEFAULT 0,
        created_at  DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY uk_period_type (period_id, remind_type), KEY idx_read (is_read)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='安全活动到期系统内提醒'
    `)
    await ensureTable(`
      CREATE TABLE IF NOT EXISTS t_activity_stat_unit (
        id         INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        unit_id    INT UNSIGNED DEFAULT NULL COMMENT '关联 t_contractor_unit.id（可空=手工行）',
        seq_no     INT          NOT NULL DEFAULT 0 COMMENT '表中序号',
        unit_name  VARCHAR(200) NOT NULL DEFAULT '',
        team_name  VARCHAR(100) NOT NULL DEFAULT '' COMMENT '队别',
        well_no    VARCHAR(120) NOT NULL DEFAULT '' COMMENT '井号',
        is_active  TINYINT      NOT NULL DEFAULT 1,
        sort_no    INT          NOT NULL DEFAULT 0,
        created_at DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        KEY idx_unit (unit_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='安全活动月度统计-受控单位名单'
    `)
    await ensureTable(`
      CREATE TABLE IF NOT EXISTS t_activity_stat_unit_archive (
        id           INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        snapshot_json MEDIUMTEXT     NOT NULL COMMENT '保存前的完整名单快照(JSON)',
        row_count    INT             NOT NULL DEFAULT 0 COMMENT '快照行数',
        operator_id  INT UNSIGNED    DEFAULT NULL COMMENT '操作人ID',
        operator_name VARCHAR(100)  NOT NULL DEFAULT '' COMMENT '操作人',
        reason       VARCHAR(100)   NOT NULL DEFAULT '' COMMENT '操作说明',
        created_at   DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
        KEY idx_created (created_at)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='安全活动受控单位名单-保存前快照'
    `)
    console.log('[migrate] ✅ 承包商安全活动相关表结构已就绪')

    // ─── 直接作业预约报备（数据源：钉钉群在线表格，每天 22:00 同步）───────────
    await ensureTable(`
      CREATE TABLE IF NOT EXISTS t_site_permit (
        id              INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        sheet_name      VARCHAR(100) NOT NULL DEFAULT '' COMMENT '来源工作表（钻井试气/地面等）',
        row_hash        CHAR(32)     NOT NULL COMMENT '业务字段哈希，用于跨行位移去重',
        seq_no          VARCHAR(20)  NOT NULL DEFAULT '',
        apply_unit      VARCHAR(100) NOT NULL DEFAULT '' COMMENT '申请单位',
        work_unit       VARCHAR(150) NOT NULL DEFAULT '' COMMENT '施工单位',
        content         TEXT COMMENT '施工内容',
        place           VARCHAR(200) NOT NULL DEFAULT '' COMMENT '施工地点',
        camera          VARCHAR(200) NOT NULL DEFAULT '' COMMENT '监控设备名称',
        work_type       VARCHAR(50)  NOT NULL DEFAULT '' COMMENT '施工作业类别',
        dual_op         VARCHAR(20)  NOT NULL DEFAULT '' COMMENT '是否双边作业',
        risk_level      VARCHAR(20)  NOT NULL DEFAULT '' COMMENT '风险分级：红/橙/黄/蓝',
        measures        TEXT COMMENT '风险管控措施',
        leader          TEXT COMMENT '带班人姓名职务联系方式',
        supervisor      TEXT COMMENT '监护人姓名及联系方式',
        plan_time_raw   VARCHAR(60)  NOT NULL DEFAULT '' COMMENT '预计施工时间原文',
        plan_date       DATE DEFAULT NULL COMMENT '预计施工日期（解析值，用于筛选）',
        plan_start      DATETIME DEFAULT NULL COMMENT '预计开工时间（解析值）',
        auditor         VARCHAR(100) NOT NULL DEFAULT '' COMMENT '审核人',
        reporter        VARCHAR(100) NOT NULL DEFAULT '' COMMENT '上报人',
        report_date_raw VARCHAR(60)  NOT NULL DEFAULT '' COMMENT '上报日期原文',
        report_date     DATE DEFAULT NULL,
        remark          TEXT,
        is_active       TINYINT      NOT NULL DEFAULT 1 COMMENT '1=当前表格里仍在 0=已从表格消失（留历史）',
        source          VARCHAR(16)  NOT NULL DEFAULT 'dingtalk' COMMENT 'dingtalk/import',
        sync_id         INT UNSIGNED DEFAULT NULL,
        created_at      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        UNIQUE KEY uk_row_hash (row_hash),
        KEY idx_plan_date (plan_date),
        KEY idx_active (is_active),
        KEY idx_work_unit (work_unit),
        KEY idx_risk (risk_level)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='直接作业预约报备（钉钉表格同步）'
    `)
    await ensureTable(`
      CREATE TABLE IF NOT EXISTS t_site_permit_sync (
        id            INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        triggered_by  VARCHAR(16) NOT NULL DEFAULT 'cron' COMMENT 'cron/manual',
        status        VARCHAR(16) NOT NULL DEFAULT 'running' COMMENT 'running/ok/fail',
        message       VARCHAR(1000) NOT NULL DEFAULT '',
        total_rows    INT NOT NULL DEFAULT 0,
        new_rows      INT NOT NULL DEFAULT 0,
        updated_rows  INT NOT NULL DEFAULT 0,
        inactive_rows INT NOT NULL DEFAULT 0,
        started_at    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        finished_at   DATETIME DEFAULT NULL,
        duration_ms   INT DEFAULT NULL,
        KEY idx_started (started_at)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='直接作业预约报备-同步批次日志'
    `)
    console.log('[migrate] ✅ 直接作业预约报备表结构已就绪')

    // ── 培训档案（一期一档）：培训场次 + 场次↔试卷关联 ──────────────────────
    // 制度依据：中原油勘制〔2024〕39号 3.10.1「一期一档」、3.10.2「一人一档」。
    // 考试记录（t_record）只能证明"谁考了多少分"，培训日期/地点/主讲/学时必须由
    // 管理员在「培训场次」里确认录入——不得用答题时间推算，否则构成编造培训记录
    // （《生产经营单位安全培训规定》第31条）。
    await ensureTable(`
      CREATE TABLE IF NOT EXISTS t_training_session (
        id              INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        title           VARCHAR(200)  NOT NULL COMMENT '培训名称',
        category_id     INT UNSIGNED  DEFAULT NULL COMMENT '培训类别，同 t_material_category',
        session_date    DATE          NOT NULL COMMENT '培训实施日期（人工确认，非答题时间）',
        time_range      VARCHAR(50)   NOT NULL DEFAULT '' COMMENT '如 09:00-11:30',
        location        VARCHAR(200)  NOT NULL DEFAULT '' COMMENT '培训地点',
        lecturer        VARCHAR(100)  NOT NULL DEFAULT '' COMMENT '主讲人',
        lecturer_unit   VARCHAR(150)  NOT NULL DEFAULT '' COMMENT '主讲人单位',
        hours           DECIMAL(4,1)  NOT NULL DEFAULT 0.0 COMMENT '本次培训学时（档案核心字段）',
        train_mode      VARCHAR(30)   NOT NULL DEFAULT '' COMMENT '集中授课/现场实操/视频学习/会议宣贯/网络自学',
        organizer       VARCHAR(150)  NOT NULL DEFAULT '' COMMENT '组织单位',
        target_desc     VARCHAR(500)  NOT NULL DEFAULT '' COMMENT '参训范围说明',
        expected_count  INT           DEFAULT NULL COMMENT '应参人数（NULL=按目标人群自动计算）',
        assessment_type VARCHAR(30)   NOT NULL DEFAULT '' COMMENT '闭卷考试/实操考核/问答/无考核',
        doc_checklist   JSON          DEFAULT NULL COMMENT '附件到位情况 {notice,plan,sign,ppt,paper,score}',
        status          VARCHAR(16)   NOT NULL DEFAULT 'planned' COMMENT 'planned/done/archived',
        remark          VARCHAR(500)  NOT NULL DEFAULT '',
        created_by      INT UNSIGNED  DEFAULT NULL,
        created_at      DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at      DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        KEY idx_session_date (session_date),
        KEY idx_category (category_id),
        KEY idx_status (status)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='培训场次（一期一档主实体）'
    `)
    await ensureTable(`
      CREATE TABLE IF NOT EXISTS t_training_session_material (
        id          INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        session_id  INT UNSIGNED NOT NULL,
        material_id INT UNSIGNED NOT NULL,
        created_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY uk_session_material (session_id, material_id),
        KEY idx_material (material_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='培训场次关联的试卷/题库'
    `)
    // 培训档案附件：存 COS，MySQL 只存元数据（容器 /app/src 只读，不能落本地）
    await ensureTable(`
      CREATE TABLE IF NOT EXISTS t_training_session_attachment (
        id               INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        session_id       INT UNSIGNED NOT NULL COMMENT '培训场次ID',
        category         VARCHAR(20)  NOT NULL DEFAULT 'other' COMMENT '对应 doc_checklist 键，other=其他',
        original_name    VARCHAR(255) NOT NULL DEFAULT '' COMMENT '原始文件名',
        cos_key          VARCHAR(500) NOT NULL DEFAULT '' COMMENT 'COS对象键',
        cos_url          VARCHAR(1000) NOT NULL DEFAULT '' COMMENT 'COS公网URL',
        file_ext         VARCHAR(10)  NOT NULL DEFAULT '' COMMENT '扩展名',
        file_size        INT UNSIGNED NOT NULL DEFAULT 0 COMMENT '字节数',
        uploaded_by      INT UNSIGNED DEFAULT NULL COMMENT '上传管理员ID',
        uploaded_by_name VARCHAR(100) NOT NULL DEFAULT '' COMMENT '上传人名',
        uploaded_at      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        KEY idx_session (session_id),
        KEY idx_category (category)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='培训档案上传附件'
    `)
    // IMA 只读接口审计日志（机器对机器调用，独立于管理员 JWT）
    await ensureTable(`
      CREATE TABLE IF NOT EXISTS t_ima_api_log (
        id            INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        api_key_hint  VARCHAR(16) NOT NULL DEFAULT '' COMMENT 'API Key 前后各4位，不存完整Key',
        method        VARCHAR(8)  NOT NULL DEFAULT '',
        path          VARCHAR(200) NOT NULL DEFAULT '',
        query_json    TEXT COMMENT '查询参数（已剔除 key）',
        ip            VARCHAR(64) NOT NULL DEFAULT '',
        rows_count    INT NOT NULL DEFAULT 0 COMMENT '返回行数',
        http_status   INT NOT NULL DEFAULT 200,
        error_msg     VARCHAR(300) NOT NULL DEFAULT '',
        created_at    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        KEY idx_created (created_at),
        KEY idx_path (path)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='IMA 只读接口调用审计'
    `)
    console.log('[migrate] ✅ 培训档案（一期一档）表结构已就绪')

    // ── Sprint A 合规升级（国务院令第853号，2027-01-01 施行）─────────────────────
    // 全部新增列一律 nullable，存量 438 条隐患零阻断；dict_version 为空即历史豁免。
    const COMPLIANCE_COLS = [
      ['dict_version',      "VARCHAR(8) NULL COMMENT '规则生效版本号，存量为空豁免'"],
      ['basis_ref_type',    "TINYINT NULL COMMENT '1=安全检查依据 2=隐患排查标准'"],
      ['basis_ref_id',      'INT UNSIGNED NULL COMMENT \'指向依据/标准主键 id\''],
      ['work_category',     "VARCHAR(40) NULL COMMENT '作业类别（五维②）'"],
      ['mgmt_element',      "VARCHAR(40) NULL COMMENT '管理要素（五维③）'"],
      ['problem_type',      'TINYINT NULL COMMENT \'1物的不安全状态 2人的不安全行为 3管理缺陷\''],
      ['violation_level',   "TINYINT NULL COMMENT '0不适用 1一般 2严重 3重大/禁令'"],
      ['check_source',      "VARCHAR(40) NULL COMMENT '检查来源（五维⑤）'"],
      ['aq_clause',         "VARCHAR(32) NULL COMMENT 'AQ 2085-2025 判定条款 5.1.x/5.2.x'"],
      ['severe_clause',     "VARCHAR(64) NULL COMMENT '5+9 严重违章条款号'"],
      ['root_cause_level',  'TINYINT NULL COMMENT \'闭环三问：1制度缺失 2制度未执行 3执行无效\''],
      ['repeat_key',        "VARCHAR(96) NULL COMMENT '单元+依据+重大 重复指纹'"],
      ['repeat_flag',       "TINYINT NULL COMMENT '1首次 2重复 3三次及以上'"],
      ['is_major',          'TINYINT NULL COMMENT \'是否重大隐患（1是）\''],
      ['govern_plan_json',  "JSON NULL COMMENT '重大隐患治理方案五落实（措施/责任/资金/时限/应急预案）'"],
      ['report_due_at',     "DATETIME NULL COMMENT '验收通过后3日监管报告截止'"],
      ['report_done_at',    "DATETIME NULL COMMENT '监管报告完成时间'"],
      ['natural_disaster',  "TINYINT DEFAULT 0 COMMENT '是否自然灾害引发隐患（条例23条）'"],
      ['inspection_batch_id', "VARCHAR(64) NULL COMMENT '单次监督检查批次（检查人+日期+单元）'"],
      ['report_registry_no',  "VARCHAR(100) NULL COMMENT '监管报告编号/回执'"],
      ['report_remark',       "VARCHAR(500) NULL COMMENT '监管报告登记备注'"],
      ['report_registered_by', "INT UNSIGNED NULL COMMENT '监管报告登记人ID'"],
    ]
    let complianceAdded = 0
    for (const [name, def] of COMPLIANCE_COLS) {
      if (!(await ensureColumn('t_hazard', name))) {
        await pool.execute(`ALTER TABLE t_hazard ADD COLUMN ${name} ${def}`)
        complianceAdded++
      }
    }
    for (const idxSql of [
      'CREATE INDEX idx_repeat_key ON t_hazard (repeat_key)',
      'CREATE INDEX idx_dict_version ON t_hazard (dict_version)',
      'CREATE INDEX idx_inspection_batch ON t_hazard (inspection_batch_id)',
      'CREATE INDEX idx_report_due ON t_hazard (report_due_at)',
    ]) {
      try { await pool.execute(idxSql) } catch (e) { if (e.code !== 'ER_DUP_KEYNAME') throw e }
    }
    if (complianceAdded) console.log(`[migrate] ✅ t_hazard 合规新增列 ${complianceAdded} 个`)

    // 1. 排查清单（条例15条）
    await ensureTable(`
      CREATE TABLE IF NOT EXISTS t_inspection_checklist (
        id             INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        unit_id        INT UNSIGNED DEFAULT NULL COMMENT '承包商单位ID（NULL=全单位适用）',
        unit_name      VARCHAR(150) NOT NULL DEFAULT '' COMMENT '适用单位/范围名称',
        scope          VARCHAR(500) NOT NULL DEFAULT '' COMMENT '排查范围',
        content        TEXT COMMENT '排查内容',
        method         VARCHAR(300) NOT NULL DEFAULT '' COMMENT '排查方法',
        frequency      VARCHAR(60)  NOT NULL DEFAULT '' COMMENT '排查频次（每日/每周/每月/每季）',
        effective_from DATE DEFAULT NULL COMMENT '生效日期',
        enabled        TINYINT NOT NULL DEFAULT 1 COMMENT '1启用 0停用',
        created_by     INT UNSIGNED DEFAULT NULL,
        created_at     DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at     DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        KEY idx_unit (unit_id),
        KEY idx_enabled (enabled)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='事故隐患排查清单（条例15条）'
    `)
    // 2. 月度重大隐患自查报告（条例19条，签字归档保存≥3年）
    await ensureTable(`
      CREATE TABLE IF NOT EXISTS t_monthly_selfcheck (
        id              INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        period          VARCHAR(7)   NOT NULL COMMENT '自查月份 YYYY-MM',
        inspector_leader VARCHAR(100) NOT NULL DEFAULT '' COMMENT '主要负责人/带队人',
        members_json    JSON DEFAULT NULL COMMENT '参与人员清单',
        check_date      DATE DEFAULT NULL COMMENT '自查日期',
        major_count     INT NOT NULL DEFAULT 0 COMMENT '查出重大隐患数',
        report_summary  TEXT COMMENT '自查情况与处置说明',
        sign_admin_id   INT UNSIGNED DEFAULT NULL COMMENT '签字确认管理员ID',
        sign_admin_name VARCHAR(100) NOT NULL DEFAULT '' COMMENT '签字人姓名',
        sign_file_url   VARCHAR(1000) NOT NULL DEFAULT '' COMMENT '签字扫描件/电子签名URL',
        created_at      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY uk_period (period),
        KEY idx_check_date (check_date)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='月度重大隐患自查报告（条例19条，归档≥3年）'
    `)
    // 3. 内部报告奖励台账（条例22条 + 重大10/一般1，不计入考核记分）
    await ensureTable(`
      CREATE TABLE IF NOT EXISTS t_internal_report_reward (
        id             INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        hazard_id      INT UNSIGNED DEFAULT NULL COMMENT '关联隐患ID',
        reporter_name  VARCHAR(100) NOT NULL DEFAULT '' COMMENT '报告人姓名',
        reporter_unit  VARCHAR(150) NOT NULL DEFAULT '' COMMENT '报告人单位',
        report_channel VARCHAR(60)  NOT NULL DEFAULT '' COMMENT '报告渠道（随手拍/电话/书面）',
        verified       TINYINT NOT NULL DEFAULT 0 COMMENT '是否核实 1是',
        reward_type    VARCHAR(40)  NOT NULL DEFAULT '' COMMENT '奖励类型',
        reward_points  INT NOT NULL DEFAULT 0 COMMENT '线索奖励档位：重大10/一般1（仅登记，不汇总安全记分）',
        reward_amount  DECIMAL(10,2) DEFAULT NULL COMMENT '奖励金额（元）',
        approved_by    INT UNSIGNED DEFAULT NULL,
        approved_at    DATETIME DEFAULT NULL,
        remark         VARCHAR(500) NOT NULL DEFAULT '',
        created_at     DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        KEY idx_hazard (hazard_id),
        KEY idx_verified (verified)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='事故隐患内部报告奖励台账（条例22条）'
    `)
    // 4. 责任倒查预警（条例38条，仅记录不自动钉钉告警）
    await ensureTable(`
      CREATE TABLE IF NOT EXISTS t_accountability_alert (
        id            INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        trigger_type  VARCHAR(40) NOT NULL COMMENT 'MAJOR_180D_3X / MAJOR_SINGLE_3 / MANUAL / REPORT_OVERDUE',
        line_type     VARCHAR(20) NOT NULL DEFAULT 'MAJOR' COMMENT 'MAJOR=第38条倒查 / SEVERE_59=5+9严重违章独立线',
        unit_id       INT UNSIGNED DEFAULT NULL,
        unit_name     VARCHAR(150) NOT NULL DEFAULT '',
        window_start  DATETIME DEFAULT NULL,
        major_count   INT NOT NULL DEFAULT 0,
        hazard_ids_json JSON DEFAULT NULL COMMENT '关联隐患ID列表',
        detail        VARCHAR(500) NOT NULL DEFAULT '' COMMENT '预警说明',
        status        VARCHAR(20) NOT NULL DEFAULT 'open' COMMENT 'open/handled/ignored',
        handled_by    INT UNSIGNED DEFAULT NULL,
        handled_at    DATETIME DEFAULT NULL,
        created_at    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        KEY idx_trigger (trigger_type),
        KEY idx_status (status),
        KEY idx_unit (unit_id),
        KEY idx_created (created_at)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='责任倒查预警台账（条例38条，仅记录不告警）'
    `)
    // 5. 黑名单/清退待办建议（仅建议+审批留痕，不自动执行）
    await ensureTable(`
      CREATE TABLE IF NOT EXISTS t_blacklist_proposal (
        id             INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        person_id      INT UNSIGNED DEFAULT NULL,
        id_card_tail   VARCHAR(20) NOT NULL DEFAULT '',
        hazard_id      INT UNSIGNED DEFAULT NULL,
        trigger_rule   VARCHAR(100) NOT NULL DEFAULT '' COMMENT '触发规则（5+9严重违章等）',
        status         VARCHAR(20) NOT NULL DEFAULT 'pending' COMMENT 'pending/approved/rejected',
        approved_by    INT UNSIGNED DEFAULT NULL,
        approved_at    DATETIME DEFAULT NULL,
        created_at     DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        KEY idx_status (status)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='黑名单/清退待办建议（须人工审批）'
    `)
    // 6. AQ 条款映射（修正 IMA aq_clause 缺口）
    await ensureTable(`
      CREATE TABLE IF NOT EXISTS t_aq_clause_map (
        id           INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        basis_ref_id INT UNSIGNED NOT NULL COMMENT '安全检查依据ID',
        aq_clause    VARCHAR(32) NOT NULL COMMENT 'AQ 2085-2025 条款 5.1.x/5.2.x',
        level        VARCHAR(20) NOT NULL DEFAULT '' COMMENT '重大/一般',
        ensured_by   VARCHAR(100) NOT NULL DEFAULT '' COMMENT '核对人',
        created_at   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY uk_basis_clause (basis_ref_id, aq_clause),
        KEY idx_clause (aq_clause)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='AQ 2085-2025 条款映射'
    `)
    console.log('[migrate] ✅ Sprint A 合规表结构已就绪')

    // ── Sprint B1：五维字典 + AQ 2085-2025 条款映射（2026-12-27）──
    // 1) 字典 type 是 ENUM，必须先扩容，否则新增五维字典插入报 Data truncated
    await pool.query(`
      ALTER TABLE t_hazard_dict
        MODIFY type ENUM(
          'level','rectify_unit','business_dept','business_dept_head',
          'center_station','well_site','facility','hazard_investigation_item','category',
          'work_category','mgmt_element','problem_type','violation_level','check_source','responsible_role'
        ) NOT NULL COMMENT '字典类型'
    `)

    // 2) 六个五维字典种子（一律 nullable / 不强制必填；INSERT IGNORE 不覆盖人工维护）
    const B1_DICT_SEEDS = [
      // 作业类别（五维②）
      ['work_category', 'WC01', '临时用电', 10],
      ['work_category', 'WC02', '动火作业', 20],
      ['work_category', 'WC03', '高处作业', 30],
      ['work_category', 'WC04', '吊装作业', 40],
      ['work_category', 'WC05', '受限空间', 50],
      ['work_category', 'WC06', '监护与许可', 60],
      ['work_category', 'WC07', '承包商资质', 70],
      ['work_category', 'WC08', '制度与应急', 80],
      ['work_category', 'WC09', '井控与钻修井', 90],
      ['work_category', 'WC10', '生产运行与设备设施', 100],
      ['work_category', 'WC99', '其他', 990],
      // 管理要素（五维③·溯源主维度）——2026-12-27 邓工裁决：对齐《普光分公司HSE管理体系手册（2024版）》二级要素，code 用体系编号
      ['mgmt_element', '2.2',  '安全风险评估与控制', 22],
      ['mgmt_element', '2.4',  '隐患排查治理', 24],
      ['mgmt_element', '3.2',  '能力、意识和培训', 32],
      ['mgmt_element', '4.2',  '生产运行管理', 42],
      ['mgmt_element', '4.4',  '井控管理', 44],
      ['mgmt_element', '4.5',  '设备设施管理', 45],
      ['mgmt_element', '4.6',  '泄漏管理', 46],
      ['mgmt_element', '4.7',  '危险化学品（重大危险源）管理', 47],
      ['mgmt_element', '4.9',  '承包商管理', 49],
      ['mgmt_element', '4.10', '施工作业管理', 410],
      ['mgmt_element', '4.11', '检维修管理', 411],
      ['mgmt_element', '4.15', '环境保护管理', 415],
      ['mgmt_element', '4.16', '现场标准化管理', 416],
      ['mgmt_element', '4.17', '变更管理', 417],
      ['mgmt_element', '4.18', '应急管理', 418],
      ['mgmt_element', '4.19', '消防管理', 419],
      ['mgmt_element', '4.21', '三基管理', 421],
      ['mgmt_element', '99',   '其他', 990],
      // 问题类型（五维④·机理归因，code 与 t_hazard.problem_type tinyint 对齐）
      ['problem_type', '1', '物的不安全状态', 10],
      ['problem_type', '2', '人的不安全行为', 20],
      ['problem_type', '3', '管理缺陷', 30],
      // 严重性分级（2026-12-27 邓工裁决：统一严重性分级，code 与 t_hazard.violation_level tinyint 对齐）
      ['violation_level', '0', '不适用', 0],
      ['violation_level', '1', '一般', 10],
      ['violation_level', '2', '严重', 20],
      ['violation_level', '3', '重大/禁令', 30],
      // 检查来源（通报层级）
      ['check_source', '1', '项目部日常检查', 10],
      ['check_source', '2', '专项排查', 20],
      ['check_source', '3', '视频督查', 30],
      ['check_source', '4', '分公司通报', 40],
      ['check_source', '5', '油田及以上通报', 50],
      ['check_source', '6', '集团或政府检查', 60],
      ['check_source', '7', '类比排查', 70],
      ['check_source', '8', '随手拍', 80],
      // 责任角色（与 services/hazardPersonService.js ROLE_TYPES 严格对齐）
      ['responsible_role', 'violator', '违章人', 10],
      ['responsible_role', 'guardian', '监护人', 20],
      ['responsible_role', 'leader', '带班人', 30],
      ['responsible_role', 'grid_member', '网格员', 40],
      ['responsible_role', 'grid_leader', '网格长', 50],
    ]
    // 2026-12-27 邓工裁决：管理要素/严重性分级字典一次性切换（配置键防重复，之后仍 INSERT IGNORE 不覆盖人工维护）
    const [migFlag] = await pool.execute(
      "SELECT config_key FROM t_system_config WHERE config_key = 'dict_mgmt_hse_v1' LIMIT 1"
    )
    if (!migFlag.length) {
      await pool.execute("DELETE FROM t_hazard_dict WHERE type IN ('mgmt_element', 'violation_level')")
      await pool.execute("ALTER TABLE t_hazard MODIFY COLUMN violation_level TINYINT NULL COMMENT '0不适用 1一般 2严重 3重大/禁令'")
      await pool.execute(
        "INSERT INTO t_system_config (config_key, config_value, remark) VALUES ('dict_mgmt_hse_v1', '2026-12-27', '管理要素对齐普光HSE体系二级要素;严重性分级统一')"
      )
      console.log('[migrate] ✅ 管理要素与严重性分级字典已切换至普光HSE体系口径')
    }
    for (const [type, code, name, sort] of B1_DICT_SEEDS) {
      await pool.execute(
        `INSERT IGNORE INTO t_hazard_dict (type, code, name, sort_order, enabled)
         VALUES (?, ?, ?, ?, 1)`,
        [type, code, name, sort]
      )
    }

    // 3) AQ 2085-2025 条款映射：仅空表时按依据库 basis 列反推一次，之后交人工核对，不自动覆盖
    const [mapCnt] = await pool.query('SELECT COUNT(*) n FROM t_aq_clause_map')
    if (mapCnt[0].n === 0) {
      const [aqRows] = await pool.query(
        "SELECT id, basis FROM t_violation WHERE basis LIKE '%AQ 2085%' OR basis LIKE '%AQ2085%'"
      )
      const pairs = new Map()
      for (const r of aqRows) {
        const re = /AQ\s*2085(?:-2025)?\s*[）)]?\s*(5\.[12]\.\d+)/g
        let m
        while ((m = re.exec(r.basis || '')) !== null) {
          pairs.set(`${r.id}|${m[1]}`, [r.id, m[1]])
        }
      }
      for (const [basisRefId, aqClause] of pairs.values()) {
        await pool.execute(
          `INSERT IGNORE INTO t_aq_clause_map (basis_ref_id, aq_clause, level, ensured_by)
           VALUES (?, ?, '重大隐患', ?)`,
          [basisRefId, aqClause, '依据库basis反推(2026-12-27，待安全环保室核对)']
        )
      }
      console.log(`[migrate] ✅ AQ 2085-2025 条款映射反推入库 ${pairs.size} 条`)
    }
    console.log('[migrate] ✅ Sprint B1 五维字典与 AQ 条款映射已就绪')

    // ── Sprint B2：依据库 500 条试点预标注（AI 建议与人工定级硬隔离）──
    // AI 只写 ai_* 建议列；正式 work_category/mgmt_element/violation_level 必须由人工审核写入
    const B2_VIOLATION_COLS = [
      ['ai_work_category',   "VARCHAR(40)  NULL COMMENT 'B2 AI建议·作业类别（字典name）'"],
      ['ai_mgmt_element',    "VARCHAR(40)  NULL COMMENT 'B2 AI建议·管理要素（字典name）'"],
      ['ai_violation_level', "TINYINT      NULL COMMENT 'B2 AI建议·问题性质等级 0/1/2/3'"],
      ['work_category',      "VARCHAR(40)  NULL COMMENT 'B2 审核确认·作业类别（字典name）'"],
      ['mgmt_element',       "VARCHAR(40)  NULL COMMENT 'B2 审核确认·管理要素（字典name）'"],
      ['violation_level',    "TINYINT      NULL COMMENT 'B2 审核确认·问题性质等级 0/1/2/3'"],
      ['label_status',       "VARCHAR(20)  NOT NULL DEFAULT 'unlabeled' COMMENT 'B2 审核状态 unlabeled/pending/approved/corrected/rejected'"],
      ['label_source',       "VARCHAR(16)  NOT NULL DEFAULT '' COMMENT 'B2 标注来源 ai/manual'"],
      ['label_batch',        "VARCHAR(32)  NOT NULL DEFAULT '' COMMENT 'B2 试点批次号'"],
      ['label_reviewed_by',  "VARCHAR(100) NOT NULL DEFAULT '' COMMENT 'B2 审核人'"],
      ['label_reviewed_at',  "DATETIME     NULL COMMENT 'B2 审核时间'"],
      ['label_review_mode',  "VARCHAR(16)  NOT NULL DEFAULT 'single' COMMENT 'B2 审核方式 single=逐条(计入抽样准确率)/batch=批量采纳(不计入)'"],
    ]
    let b2Added = 0
    for (const [col, def] of B2_VIOLATION_COLS) {
      if (!(await ensureColumn('t_violation', col))) {
        await pool.execute(`ALTER TABLE t_violation ADD COLUMN ${col} ${def}`)
        b2Added++
      }
    }
    for (const [idxName, idxCol] of [['idx_label_status', 'label_status'], ['idx_label_batch', 'label_batch']]) {
      try {
        await pool.execute(`ALTER TABLE t_violation ADD INDEX ${idxName} (${idxCol})`)
      } catch (e) {
        if (e.errno !== 1061) throw e
      }
    }
    console.log(`[migrate] ✅ Sprint B2 依据库预标注列就绪（本次新增 ${b2Added} 列）`)

    console.log('[migrate] ✅ 隐患闭环相关表结构已就绪')
  } catch (err) {
    console.error('[migrate] 自动迁移失败:', err.message)
  }
}

module.exports = { autoMigrate }

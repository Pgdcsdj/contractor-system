/**
 * 管理员认证服务
 * - 管理员账号密码登录（bcrypt 校验）
 * - JWT 签发
 */

const bcrypt = require('bcrypt')
const jwt    = require('jsonwebtoken')
const { pool } = require('../db/db')

const JWT_SECRET  = process.env.JWT_SECRET  || 'tnb-training-jwt-secret-2026'
const JWT_EXPIRES = process.env.JWT_EXPIRES || '8h'

/**
 * 签发管理员 JWT
 */
function signAdminToken(admin) {
  return jwt.sign(
    { id: admin.id, username: admin.username, role: admin.role },
    JWT_SECRET,
    { expiresIn: JWT_EXPIRES }
  )
}

/**
 * 验证管理员密码
 * @param {string} plainPassword  明文密码
 * @param {string} hashedPassword bcrypt hash
 * @returns {Promise<boolean>}
 */
async function verifyPassword(plainPassword, hashedPassword) {
  return bcrypt.compare(plainPassword, hashedPassword)
}

/**
 * 校验新密码强度（v2026.12.16.2）
 * 规则：长度 ≥ 8，且同时包含字母与数字。
 * @param {string} pwd
 * @returns {{ ok: boolean, error?: string }}
 */
function validatePasswordStrength(pwd) {
  if (typeof pwd !== 'string' || pwd.length < 8) {
    return { ok: false, error: '新密码至少 8 位' }
  }
  if (!/[A-Za-z]/.test(pwd) || !/[0-9]/.test(pwd)) {
    return { ok: false, error: '新密码必须同时包含字母和数字' }
  }
  return { ok: true }
}

/**
 * 管理员修改自己的密码（v2026.12.16.2）
 * 校验原密码（bcrypt）→ 强度校验 → bcrypt 新密码写回 t_admin。
 * 保持会话：改密成功后不吊销 token，当前登录态继续有效。
 * @param {number} adminId  当前登录管理员 id（来自 JWT，前端不可指定）
 * @param {string} oldPassword 原密码明文
 * @param {string} newPassword 新密码明文
 * @returns {Promise<void>} 失败抛 Error
 */
async function changeAdminPassword(adminId, oldPassword, newPassword) {
  if (!adminId) throw new Error('登录已过期，请重新登录')
  if (!oldPassword) throw new Error('请输入原密码')

  const [rows] = await pool.execute(
    'SELECT id, password, status FROM t_admin WHERE id = ?',
    [adminId]
  )
  if (!rows.length) throw new Error('账号不存在')
  if (rows[0].status === 0) throw new Error('账号已被禁用')

  const valid = await verifyPassword(oldPassword, rows[0].password)
  if (!valid) throw new Error('原密码错误')

  const strength = validatePasswordStrength(newPassword)
  if (!strength.ok) throw new Error(strength.error)

  const hashed = await bcrypt.hash(newPassword, 10)
  await pool.execute('UPDATE t_admin SET password = ? WHERE id = ?', [hashed, adminId])
}

/**
 * 管理员登录
 * @param {string} username
 * @param {string} password
 * @returns {Promise<{token, user}>}
 */
async function adminLogin(username, password) {
  if (!username || !password) {
    throw new Error('请输入账号和密码')
  }

  const [rows] = await pool.execute(
    'SELECT id, username, real_name, password, role, status FROM t_admin WHERE username = ? OR real_name = ? LIMIT 1',
    [username.trim(), username.trim()]
  )

  if (!rows.length) {
    throw new Error('账号或密码错误')
  }

  const admin = rows[0]

  if (admin.status === 0) {
    throw new Error('账号已被禁用，请联系超级管理员')
  }

  const valid = await verifyPassword(password, admin.password)
  if (!valid) {
    throw new Error('账号或密码错误')
  }

  // 更新最后登录时间
  pool.execute('UPDATE t_admin SET last_login = NOW() WHERE id = ?', [admin.id])
    .catch(err => console.error('[AdminAuth] 更新登录时间失败:', err.message))

  const token = signAdminToken(admin)

  return {
    token,
    user: {
      id: admin.id,
      username: admin.username,
      role: admin.role,
    },
  }
}

/**
 * 验证管理员 JWT（供中间件使用）
 * @param {string} token
 * @returns {{ id, username, role } | null}
 */
function verifyAdminToken(token) {
  try {
    return jwt.verify(token, JWT_SECRET)
  } catch {
    return null
  }
}

module.exports = { adminLogin, verifyAdminToken, signAdminToken, changeAdminPassword, validatePasswordStrength }

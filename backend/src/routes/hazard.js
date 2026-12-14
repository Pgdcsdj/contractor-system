/**
 * 隐患模块路由（Sprint 1 / S1-4：照片上传；模块三：未整改隐患周报下载）
 *
 * POST /api/hazard/photo/upload               上传隐患照片 → 存 COS → 写 t_hazard_photo
 * GET  /api/hazard/photo/:hazardId            某隐患的全部照片列表
 * GET  /api/hazard/unclosed-weekly-excel      未整改隐患周报 Excel 下载（admin/superadmin）
 *
 * 说明：
 *   - 照片存腾讯云 COS（CVM 只存 URL），与 t_material_image.url 同机制
 *   - 上传需管理员 token（Sprint 1 内部验证用）；Sprint 2 隐患上报表单上线后
 *     改为现场员工 token 鉴权
 *   - hazard_id 可选：提供则写入 t_hazard_photo 并回填主表首图（photo_url / rectify_photo_url）
 */

const express = require('express')
const multer  = require('multer')
const { pool } = require('../db/db')
const { uploadFile } = require('../services/cosUpload')
const { verifyAdminToken } = require('../services/adminAuth')
const { requireRole } = require('../services/permission')
const { buildUnclosedExcel } = require('../services/unclosedHazardReport')

const router = express.Router()

// ─── JWT 鉴权中间件 ───────────────────────────────────────────────────────────
function adminAuth(req, res, next) {
  const authHeader = req.headers['authorization']
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: '未登录，请先登录管理员账号' })
  }
  const payload = verifyAdminToken(authHeader.slice(7))
  if (!payload) {
    return res.status(401).json({ error: '登录已过期，请重新登录' })
  }
  req.admin = payload
  next()
}

// ─── 图片上传（JPG/PNG/WEBP，10MB，存内存）───────────────────────────────────
const upload = multer({
  storage: multer.memoryStorage(),
  limits:  { fileSize: 10 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const ext = file.originalname.split('.').pop().toLowerCase()
    if (['jpg', 'jpeg', 'png', 'webp'].includes(ext)) {
      cb(null, true)
    } else {
      cb(new Error('只支持 JPG / PNG / WEBP 图片格式'))
    }
  },
})

// ─── POST /api/hazard/photo/upload ───────────────────────────────────────────
router.post('/photo/upload', adminAuth, upload.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: '请上传图片文件' })

  const { hazard_id, photo_type = 'report' } = req.body
  const safeType = ['report', 'rectify'].includes(photo_type) ? photo_type : 'report'

  try {
    // 1. 上传 COS
    const { url, key } = await uploadFile(req.file.buffer, req.file.originalname, 'hazards')

    let photoId = null
    // 2. 若关联隐患，写一对多表 + 回填主表首图
    if (hazard_id) {
      const [r] = await pool.execute(
        'INSERT INTO t_hazard_photo (hazard_id, photo_url, photo_type) VALUES (?, ?, ?)',
        [Number(hazard_id), url, safeType]
      )
      photoId = r.insertId

      if (safeType === 'report') {
        await pool.execute(
          'UPDATE t_hazard SET photo_url = ? WHERE id = ? AND (photo_url IS NULL OR photo_url = "")',
          [url, Number(hazard_id)]
        )
      } else {
        await pool.execute(
          'UPDATE t_hazard SET rectify_photo_url = ? WHERE id = ? AND (rectify_photo_url IS NULL OR rectify_photo_url = "")',
          [url, Number(hazard_id)]
        )
      }
    }

    res.json({ success: true, data: { url, key, photoId } })
  } catch (err) {
    console.error('[hazard photo upload]', err.message)
    const isCosError = /credentials|SecretId|SecretKey|bucket|Bucket|403|404|NoSuch/i.test(err.message || '')
    if (isCosError) {
      res.status(500).json({ error: 'COS上传失败：' + err.message })
    } else {
      res.status(500).json({ error: err.message })
    }
  }
})

// ─── GET /api/hazard/photo/:hazardId ─────────────────────────────────────────
router.get('/photo/:hazardId', adminAuth, async (req, res) => {
  const [rows] = await pool.execute(
    'SELECT id, photo_url, photo_type, created_at FROM t_hazard_photo WHERE hazard_id = ? ORDER BY id ASC',
    [req.params.hazardId]
  )
  res.json({ success: true, data: rows })
})

// ─── DELETE /api/hazard/photo/:photoId ───────────────────────────────────────
// 删除单张隐患照片（用于纠正误传：安全员/管理员在编辑时删错图后补传正确照片）。
// 权限：管理员/主管任意删除；安全员仅可删本人录入隐患的照片（与 PATCH /:id 同规则）。
// 仅删 DB 记录，不删 COS 实体（避免误删、COS 清单已在备份中）；同步维护主表首图。
router.delete('/photo/:photoId', adminAuth, async (req, res) => {
  const photoId = Number(req.params.photoId)
  if (!photoId) return res.status(400).json({ error: '无效的照片 ID' })
  try {
    const [prows] = await pool.execute(
      'SELECT id, hazard_id, photo_url, photo_type FROM t_hazard_photo WHERE id = ?', [photoId]
    )
    if (!prows.length) return res.status(404).json({ error: '照片不存在或已被删除' })
    const photo = prows[0]
    const [hrows] = await pool.execute(
      'SELECT id, recorder_id, photo_url, rectify_photo_url FROM t_hazard WHERE id = ? AND deleted_at IS NULL',
      [photo.hazard_id]
    )
    if (!hrows.length) return res.status(404).json({ error: '隐患不存在' })
    // 安全员仅可删本人录入隐患的照片（role 由 verifyAdminToken 解析）
    if (req.admin.role === 'safety' && hrows[0].recorder_id !== req.admin.id) {
      return res.status(403).json({ error: '无权删除该隐患的照片' })
    }
    await pool.execute('DELETE FROM t_hazard_photo WHERE id = ?', [photoId])
    // 若删除的是主表首图，回填为同类型剩余第一张；无剩余则清空，避免首图指向已删照片
    const firstCol = photo.photo_type === 'rectify' ? 'rectify_photo_url' : 'photo_url'
    if (hrows[0][firstCol] === photo.photo_url) {
      const [rest] = await pool.execute(
        'SELECT photo_url FROM t_hazard_photo WHERE hazard_id = ? AND photo_type = ? ORDER BY id ASC LIMIT 1',
        [photo.hazard_id, photo.photo_type]
      )
      await pool.execute(`UPDATE t_hazard SET ${firstCol} = ? WHERE id = ?`,
        [rest.length ? rest[0].photo_url : '', photo.hazard_id])
    }
    res.json({ success: true, data: { id: photoId } })
  } catch (err) {
    console.error('[hazard photo delete]', err.message)
    res.status(500).json({ error: '删除照片失败：' + err.message })
  }
})

// ─── GET /api/hazard/unclosed-weekly-excel —— 未整改隐患周报下载（admin/superadmin）──
// 模块三 / 需求 3：管理后台「数据管理页」导出「未整改隐患清单」xlsx，直接返回附件。
// 与定时周报共用 buildUnclosedExcel（同一生成逻辑），仅在后台按需触发。
router.get('/unclosed-weekly-excel', requireRole('admin', 'superadmin'), async (req, res) => {
  try {
    const { buffer } = await buildUnclosedExcel(pool)
    const now = new Date()
    const p2 = (n) => String(n).padStart(2, '0')
    const fileDate = `${now.getFullYear()}${p2(now.getMonth() + 1)}${p2(now.getDate())}`
    const filename = `未整改隐患周报_${fileDate}.xlsx`
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    // RFC 5987：filename 用 ASCII 兜底，filename* 用 UTF-8 百分号编码携带中文名
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${encodeURIComponent(filename)}"; filename*=UTF-8''${encodeURIComponent(filename)}`
    )
    res.send(buffer)
  } catch (err) {
    console.error('[hazard unclosed weekly excel]', err && err.message ? err.message : err)
    res.status(500).json({ success: false, error: '未整改隐患周报生成失败：' + (err && err.message ? err.message : '未知错误') })
  }
})

module.exports = router

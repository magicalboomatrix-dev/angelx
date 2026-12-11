const AdminAuditLog = require('../models/AdminAuditLog');

function clientIp(req) {
  const forwarded = req?.headers?.['x-forwarded-for'];
  const raw = (Array.isArray(forwarded) ? forwarded[0] : forwarded)
    || req?.headers?.['x-real-ip']
    || req?.ip
    || req?.connection?.remoteAddress
    || null;
  return raw ? String(raw).split(',')[0].trim().replace(/^::ffff:/, '') : null;
}

async function writeAudit(req, { action, entityType = null, entityId = null, targetType = entityType, targetId = entityId != null ? String(entityId) : null, summary = '', details = null, changes }) {
  try {
    await AdminAuditLog.create({
      adminId: req.admin?.id || null,
      adminEmail: req.admin?.email || 'unknown',
      actorRole: req.admin?.role || 'admin',
      action,
      entityType,
      entityId: entityId ? entityId : null,
      targetType,
      targetId,
      summary: summary || details || null,
      changes: changes === undefined ? undefined : changes,
      details: details || summary || null,
      ipAddress: clientIp(req),
    });
  } catch (err) { console.error('Audit log error:', err.message); }
}

async function logAdminAction(req, action, entityType, entityId, details) {
  return writeAudit(req, { action, entityType, entityId, details });
}

module.exports = { logAdminAction, writeAudit, clientIp };
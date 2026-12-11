const mongoose = require('mongoose');

const adminAuditLogSchema = new mongoose.Schema({
  adminId: { type: mongoose.Schema.Types.ObjectId, ref: 'AdminUser', required: true, index: true },
  adminEmail: { type: String, required: true },
  actorRole: { type: String, default: 'admin' },
  action: { type: String, required: true, index: true },
  entityType: { type: String },
  entityId: { type: mongoose.Schema.Types.ObjectId },
  targetType: { type: String },
  targetId: { type: String },
  summary: { type: String },
  details: { type: String },
  changes: { type: mongoose.Schema.Types.Mixed },
  ipAddress: { type: String },
  createdAt: { type: Date, default: Date.now }
});

adminAuditLogSchema.index({ adminId: 1, createdAt: -1 });
adminAuditLogSchema.index({ action: 1, createdAt: -1 });
adminAuditLogSchema.index({ targetType: 1, targetId: 1 });

module.exports = mongoose.model('AdminAuditLog', adminAuditLogSchema);
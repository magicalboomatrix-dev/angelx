const mongoose = require('mongoose');

const adminUserSchema = new mongoose.Schema({
  email: { type: String, required: true, unique: true, lowercase: true, trim: true, index: true },
  password: { type: String, required: true },
  name: { type: String, default: 'Admin' },
  role: { type: String, default: 'admin', enum: ['admin', 'superadmin'] },
  createdAt: { type: Date, default: Date.now },
  disabled: { type: Boolean, default: false },
  tokenVersion: { type: Number, default: 0 },
  totpEnabled: { type: Boolean, default: false },
  totpSecret: { type: String },
  totpPendingSecret: { type: String },
  totpLastStep: { type: Number },
  totpEnabledAt: { type: Date },
  recoveryCodes: { type: [String], default: [] },
  failedLoginAttempts: { type: Number, default: 0 },
  lockedUntil: { type: Date },
  lastLoginAt: { type: Date }
});

module.exports = mongoose.model('AdminUser', adminUserSchema);
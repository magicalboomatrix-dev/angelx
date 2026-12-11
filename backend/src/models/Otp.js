const mongoose = require('mongoose');

const otpSchema = new mongoose.Schema({
  phone: { type: String, required: true, index: true },
  code: { type: String, required: true },
  expiresAt: { type: Date, required: true, index: { expireAfterSeconds: 0 } },
  used: { type: Boolean, default: false },
  createdAt: { type: Date, default: Date.now }
});

otpSchema.index({ phone: 1, code: 1 });

module.exports = mongoose.model('Otp', otpSchema);
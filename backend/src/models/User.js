const mongoose = require('mongoose');

const userSchema = new mongoose.Schema({
  phone: { type: String, required: true, unique: true, index: true },
  password: { type: String },
  referralCode: { type: String, required: true, unique: true, index: true },
  referredBy: { type: String, index: true },
  walletBalance: { type: mongoose.Types.Decimal128, default: '0.000000' },
  fullName: { type: String },
  status: { type: String, default: 'ACTIVE', enum: ['ACTIVE', 'SUSPENDED'] },
  suspensionReason: { type: String },
  suspendedAt: { type: Date },
  suspendedBy: { type: String },
  tokensValidFrom: { type: Date },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now }
});

userSchema.index({ referralCode: 1 });
userSchema.index({ phone: 1 });
userSchema.index({ referredBy: 1 });

userSchema.pre('save', function(next) {
  this.updatedAt = new Date();
  next();
});

module.exports = mongoose.model('User', userSchema);
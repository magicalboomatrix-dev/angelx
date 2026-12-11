const mongoose = require('mongoose');

const referralSchema = new mongoose.Schema({
  referrerId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  referredUserId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  rewardAmount: { type: mongoose.Types.Decimal128, default: '0.000000' },
  createdAt: { type: Date, default: Date.now }
});

referralSchema.index({ referrerId: 1, createdAt: -1 });
referralSchema.index({ referredUserId: 1 });

module.exports = mongoose.model('Referral', referralSchema);
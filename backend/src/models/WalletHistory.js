const mongoose = require('mongoose');

const walletHistorySchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  type: { type: String, required: true },
  source: { type: String, required: true },
  amount: { type: mongoose.Types.Decimal128, required: true },
  balanceBefore: { type: mongoose.Types.Decimal128, required: true },
  balanceAfter: { type: mongoose.Types.Decimal128, required: true },
  remarks: { type: String },
  referenceId: { type: String },
  adminId: { type: mongoose.Schema.Types.ObjectId, ref: 'AdminUser' },
  adminEmail: { type: String },
  createdAt: { type: Date, default: Date.now }
});

walletHistorySchema.index({ userId: 1, createdAt: -1 });

module.exports = mongoose.model('WalletHistory', walletHistorySchema);
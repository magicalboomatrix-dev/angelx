const mongoose = require('mongoose');

const withdrawalSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  amount: { type: mongoose.Types.Decimal128, required: true },
  walletAddress: { type: String },
  walletId: { type: mongoose.Schema.Types.ObjectId, ref: 'CryptoWallet' },
  currency: { type: String, default: 'USDT' },
  network: { type: String, default: 'TRC20' },
  status: { type: String, default: 'PENDING', enum: ['PENDING', 'PROCESSING', 'APPROVED', 'REJECTED', 'REVERSED'] },
  adminRemark: { type: String },
  referenceId: { type: String, required: true, unique: true, index: true },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now },
  reviewedAt: { type: Date },
  rate: { type: mongoose.Types.Decimal128 },
  inrAmount: { type: mongoose.Types.Decimal128 },
  fee: { type: mongoose.Types.Decimal128 },
  payoutRef: { type: String },
  claimedById: { type: mongoose.Schema.Types.ObjectId, ref: 'AdminUser' },
  claimedByEmail: { type: String },
  claimedAt: { type: Date },
  processedById: { type: mongoose.Schema.Types.ObjectId, ref: 'AdminUser' },
  processedByEmail: { type: String },
  processedAt: { type: Date },
  history: { type: mongoose.Schema.Types.Mixed },
  rejectionReason: { type: String }
});

withdrawalSchema.index({ userId: 1, createdAt: -1 });
withdrawalSchema.index({ status: 1, createdAt: -1 });

module.exports = mongoose.model('Withdrawal', withdrawalSchema);
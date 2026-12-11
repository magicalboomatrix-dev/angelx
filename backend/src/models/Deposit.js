const mongoose = require('mongoose');

const depositSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  amount: { type: mongoose.Types.Decimal128, required: true },
  network: { type: String, default: 'TRC20' },
  txHash: { type: String },
  depositId: { type: String },
  status: { type: String, default: 'PENDING', enum: ['PENDING', 'APPROVED', 'REJECTED', 'REVERSED'] },
  adminRemark: { type: String },
  referenceId: { type: String, required: true, unique: true, index: true },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now },
  reviewedAt: { type: Date },
  rate: { type: mongoose.Types.Decimal128 },
  address: { type: String },
  payoutRef: { type: String },
  claimedById: { type: mongoose.Schema.Types.ObjectId, ref: 'AdminUser' },
  claimedByEmail: { type: String },
  claimedAt: { type: Date },
  processedById: { type: mongoose.Schema.Types.ObjectId, ref: 'AdminUser' },
  processedByEmail: { type: String },
  processedAt: { type: Date },
  history: { type: mongoose.Schema.Types.Mixed },
  rejectionReason: { type: String },
  reversalReason: { type: String },
  reversedAt: { type: Date },
  reversedByEmail: { type: String }
});

depositSchema.index({ userId: 1, createdAt: -1 });
depositSchema.index({ status: 1, createdAt: -1 });

module.exports = mongoose.model('Deposit', depositSchema);
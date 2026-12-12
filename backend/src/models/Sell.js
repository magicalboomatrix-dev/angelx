const mongoose = require('mongoose');

const sellSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  amount: { type: mongoose.Types.Decimal128, required: true },
  bankId: { type: mongoose.Schema.Types.ObjectId, ref: 'BankCard' },
  accountNo: { type: String },
  ifsc: { type: String },
  payeeName: { type: String },
  bankName: { type: String },
  status: { type: String, default: 'PENDING', enum: ['PENDING', 'PROCESSING', 'APPROVED', 'REJECTED', 'REVERSED'] },
  adminRemark: { type: String },
  referenceId: { type: String, required: true, unique: true, index: true },
  network: { type: String, default: 'BANK' },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now },
  reviewedAt: { type: Date },
  rate: { type: mongoose.Types.Decimal128 },
  inrAmount: { type: mongoose.Types.Decimal128 },
  payoutRef: { type: String },
  claimedById: { type: mongoose.Schema.Types.ObjectId, ref: 'AdminUser' },
  claimedByEmail: { type: String },
  claimedAt: { type: Date },
  processedById: { type: mongoose.Schema.Types.ObjectId, ref: 'AdminUser' },
  processedByEmail: { type: String },
  processedAt: { type: Date },
  history: { type: mongoose.Schema.Types.Mixed },
  rejectionReason: { type: String },
  paymentMethod: { type: String, default: 'IMPS', enum: ['IMPS', 'CMD'] }
});

sellSchema.index({ userId: 1, createdAt: -1 });
sellSchema.index({ status: 1, createdAt: -1 });

module.exports = mongoose.model('Sell', sellSchema);
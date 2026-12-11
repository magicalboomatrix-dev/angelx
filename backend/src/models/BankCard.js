const mongoose = require('mongoose');

const bankCardSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  accountNo: { type: String, required: true },
  ifsc: { type: String, required: true },
  payeeName: { type: String, required: true },
  bankName: { type: String },
  isSelected: { type: Boolean, default: false },
  createdAt: { type: Date, default: Date.now }
});

bankCardSchema.index({ userId: 1, isSelected: -1 });

module.exports = mongoose.model('BankCard', bankCardSchema);
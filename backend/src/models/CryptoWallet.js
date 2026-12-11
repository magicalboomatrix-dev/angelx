const mongoose = require('mongoose');

const cryptoWalletSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  address: { type: String, required: true },
  network: { type: String, default: 'TRC20' },
  currency: { type: String, default: 'USDT' },
  createdAt: { type: Date, default: Date.now }
});

module.exports = mongoose.model('CryptoWallet', cryptoWalletSchema);
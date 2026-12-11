const User = require('../models/User');
const Sell = require('../models/Sell');
const Withdrawal = require('../models/Withdrawal');
const CryptoWallet = require('../models/CryptoWallet');
const { fromDecimal128, toDecimal128 } = require('../utils/mongoose');

exports.getWallet = async (req, res) => {
  try {
    const user = await User.findById(req.user.id).select('walletBalance').lean();
    if (!user) return res.status(404).json({ error: 'User not found' });

    const [sellsAgg, withdrawalsAgg] = await Promise.all([
      Sell.aggregate([{ $match: { userId: user._id, status: { $in: ['PENDING', 'PROCESSING'] } } }, { $group: { _id: null, total: { $sum: '$amount' } } }]),
      Withdrawal.aggregate([{ $match: { userId: user._id, status: { $in: ['PENDING', 'PROCESSING'] } } }, { $group: { _id: null, total: { $sum: '$amount' } } }])
    ]);
    const progressing = fromDecimal128(sellsAgg[0]?.total) + fromDecimal128(withdrawalsAgg[0]?.total);
    const available = Math.max(0, fromDecimal128(user.walletBalance) - progressing);

    return res.json({
      usdtAvailable: available,
      payzAvailable: 0,
      total: fromDecimal128(user.walletBalance),
      progressing,
    });
  } catch (err) {
    console.error('Get wallet error:', err);
    return res.status(500).json({ error: 'Failed to fetch wallet' });
  }
};

exports.getCryptoWallets = async (req, res) => {
  try {
    const wallets = await CryptoWallet.find({ userId: req.user.id }).sort({ createdAt: -1 }).limit(20).lean();
    return res.json({ wallets });
  } catch (err) { console.error('Get crypto wallets error:', err); return res.status(500).json({ error: 'Failed to fetch wallets' }); }
};

exports.addCryptoWallet = async (req, res) => {
  try {
    const { address, network, currency } = req.body;
    if (!address) return res.status(400).json({ error: 'Wallet address is required' });
    if ((network === 'TRC20' || !network) && !/^T[A-Za-z0-9]{33}$/.test(address)) {
      return res.status(400).json({ error: 'Invalid TRC20 address format' });
    }
    const wallet = await CryptoWallet.create({ userId: req.user.id, address, network: network || 'TRC20', currency: currency || 'USDT' });
    return res.json({ message: 'Wallet added successfully', wallet });
  } catch (err) { console.error('Add crypto wallet error:', err); return res.status(500).json({ error: 'Failed to add wallet' }); }
};

exports.deleteCryptoWallet = async (req, res) => {
  try {
    const id = req.params.id;
    const wallet = await CryptoWallet.findOne({ _id: id, userId: req.user.id });
    if (!wallet) return res.status(404).json({ error: 'Wallet not found' });
    await CryptoWallet.deleteOne({ _id: id });
    return res.json({ message: 'Wallet deleted successfully' });
  } catch (err) { console.error('Delete crypto wallet error:', err); return res.status(500).json({ error: 'Failed to delete wallet' }); }
};
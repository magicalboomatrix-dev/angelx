const Sell = require('../models/Sell');
const Withdrawal = require('../models/Withdrawal');
const User = require('../models/User');
const SystemSetting = require('../models/SystemSetting');
const CryptoWallet = require('../models/CryptoWallet');
const { generateReferenceId } = require('../utils/helpers');
const { toDecimal128, fromDecimal128 } = require('../utils/mongoose');

exports.createSellRequest = async (req, res) => {
  try {
    const { bank, amount, paymentMethod } = req.body;

    if (!amount || isNaN(parseFloat(amount))) {
      return res.status(400).json({ error: 'Valid amount is required' });
    }

    const normalizedPaymentMethod = paymentMethod === 'CMD' ? 'CMD' : 'IMPS';
    const parsedAmount = parseFloat(amount);

    const minSettingKey = normalizedPaymentMethod === 'CMD' ? 'min_cmd' : 'min_imps';
    const minSetting = await SystemSetting.findOne({ key: minSettingKey });
    const minAmount = minSetting ? parseFloat(minSetting.value) : (normalizedPaymentMethod === 'CMD' ? 500 : 100);

    if (parsedAmount < minAmount) {
      return res.status(400).json({ error: `Minimum ${normalizedPaymentMethod} amount is ${minAmount} USDT` });
    }

    const user = await User.findById(req.user.id).lean();
    if (!user) return res.status(404).json({ error: 'User not found' });

    const [pendingSells, pendingWithdrawals] = await Promise.all([
      Sell.aggregate([{ $match: { userId: user._id, status: { $in: ['PENDING', 'PROCESSING'] } } }, { $group: { _id: null, total: { $sum: '$amount' } } }]),
      Withdrawal.aggregate([{ $match: { userId: user._id, status: { $in: ['PENDING', 'PROCESSING'] } } }, { $group: { _id: null, total: { $sum: '$amount' } } }])
    ]);
    const progressing = fromDecimal128(pendingSells[0]?.total) + fromDecimal128(pendingWithdrawals[0]?.total);
    const available = fromDecimal128(user.walletBalance) - progressing;

    if (parsedAmount > available) {
      return res.status(400).json({ error: `Insufficient balance. Available: ${available.toFixed(2)} USDT` });
    }

    const referenceId = generateReferenceId('SELL');

    const sell = await Sell.create({
      userId: req.user.id,
      amount: toDecimal128(parsedAmount),
      bankId: bank?.id ? bank.id : null,
      paymentMethod: normalizedPaymentMethod,
      accountNo: bank?.accountNo || null,
      ifsc: bank?.ifsc || null,
      payeeName: bank?.payeeName || null,
      bankName: bank?.bankName || null,
      referenceId,
      status: 'PENDING',
      network: 'BANK',
    });

    return res.json({ message: 'Selling request submitted successfully', id: sell._id, sell });
  } catch (err) {
    console.error('Create sell request error:', err);
    return res.status(500).json({ error: 'Failed to submit selling request' });
  }
};

exports.sellUsdt = async (req, res) => {
  try {
    const { amount, walletId } = req.body;

    if (!amount || isNaN(parseFloat(amount))) {
      return res.status(400).json({ error: 'Valid amount is required' });
    }

    const parsedAmount = parseFloat(amount);

    const minWithdrawSetting = await SystemSetting.findOne({ key: 'min_withdrawal' });
    const minWithdraw = minWithdrawSetting ? parseFloat(minWithdrawSetting.value) : 50;

    if (parsedAmount < minWithdraw) {
      return res.status(400).json({ error: `Minimum withdrawal is ${minWithdraw} USDT` });
    }

    const user = await User.findById(req.user.id).lean();
    if (!user) return res.status(404).json({ error: 'User not found' });

    const [pendingSells, pendingWithdrawals] = await Promise.all([
      Sell.aggregate([{ $match: { userId: user._id, status: { $in: ['PENDING', 'PROCESSING'] } } }, { $group: { _id: null, total: { $sum: '$amount' } } }]),
      Withdrawal.aggregate([{ $match: { userId: user._id, status: { $in: ['PENDING', 'PROCESSING'] } } }, { $group: { _id: null, total: { $sum: '$amount' } } }])
    ]);
    const progressing = fromDecimal128(pendingSells[0]?.total) + fromDecimal128(pendingWithdrawals[0]?.total);
    const available = fromDecimal128(user.walletBalance) - progressing;

    if (parsedAmount > available) {
      return res.status(400).json({ error: `Insufficient balance. Available: ${available.toFixed(2)} USDT` });
    }

    let walletAddress = null;
    let currency = 'USDT';
    let network = 'TRC20';

    if (walletId) {
      const wallet = await CryptoWallet.findOne({ _id: walletId, userId: req.user.id }).lean();
      if (wallet) { walletAddress = wallet.address; currency = wallet.currency; network = wallet.network; }
    }

    const referenceId = generateReferenceId('WDR');

    const withdrawal = await Withdrawal.create({
      userId: req.user.id,
      amount: toDecimal128(parsedAmount),
      walletAddress,
      walletId: walletId || null,
      currency,
      network,
      referenceId,
      status: 'PENDING',
    });

    return res.json({ message: 'Withdrawal request submitted successfully', withdrawal });
  } catch (err) {
    console.error('Sell USDT error:', err);
    return res.status(500).json({ error: 'Failed to submit withdrawal request' });
  }
};
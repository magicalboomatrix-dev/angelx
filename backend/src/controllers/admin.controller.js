const User = require('../models/User');
const Deposit = require('../models/Deposit');
const Sell = require('../models/Sell');
const Withdrawal = require('../models/Withdrawal');
const Referral = require('../models/Referral');
const SystemSetting = require('../models/SystemSetting');
const AdminAuditLog = require('../models/AdminAuditLog');
const WalletHistory = require('../models/WalletHistory');
const { fromDecimal128, toDecimal128 } = require('../utils/mongoose');
const { logAdminAction } = require('../utils/auditLog');

async function getStats() {
  const [
    totalUsers, totalDeposits, pendingDeposits, approvedDeposits,
    totalWithdrawals, pendingWithdrawals, totalSells, pendingSells,
    totalReferrals, depositSum, withdrawalSum, sellSum, referralRewardSum
  ] = await Promise.all([
    User.countDocuments(),
    Deposit.countDocuments(),
    Deposit.countDocuments({ status: 'PENDING' }),
    Deposit.countDocuments({ status: 'APPROVED' }),
    Withdrawal.countDocuments(),
    Withdrawal.countDocuments({ status: 'PENDING' }),
    Sell.countDocuments(),
    Sell.countDocuments({ status: 'PENDING' }),
    Referral.countDocuments(),
    Deposit.aggregate([{ $match: { status: 'APPROVED' } }, { $group: { _id: null, total: { $sum: '$amount' } } }]),
    Withdrawal.aggregate([{ $match: { status: 'APPROVED' } }, { $group: { _id: null, total: { $sum: '$amount' } } }]),
    Sell.aggregate([{ $match: { status: 'APPROVED' } }, { $group: { _id: null, total: { $sum: '$amount' } } }]),
    Referral.aggregate([{ $group: { _id: null, total: { $sum: '$rewardAmount' } } }]),
  ]);
  return {
    totalUsers, totalDeposits, pendingDeposits, approvedDeposits,
    totalWithdrawals, pendingWithdrawals, totalSells, pendingSells,
    totalReferrals,
    totalDepositAmount: fromDecimal128(depositSum[0]?.total),
    totalWithdrawalAmount: fromDecimal128(withdrawalSum[0]?.total),
    totalSellAmount: fromDecimal128(sellSum[0]?.total),
    totalReferralRewards: fromDecimal128(referralRewardSum[0]?.total),
  };
}

exports.getStats = async (req, res) => {
  try {
    const stats = await getStats();
    return res.json(stats);
  } catch (err) { console.error('Get stats error:', err); return res.status(500).json({ error: 'Failed to fetch stats' }); }
};

exports.getChartData = async (req, res) => {
  try {
    const days = parseInt(req.query.days) || 30;
    const startDate = new Date(); startDate.setDate(startDate.getDate() - days);
    // Simplified - would need proper aggregation for full chart data
    return res.json({ labels: [], deposits: [], withdrawals: [], sells: [], users: [] });
  } catch (err) { console.error('Get chart data error:', err); return res.status(500).json({ error: 'Failed to fetch chart data' }); }
};

exports.getUsers = async (req, res) => {
  try {
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 20;
    const skip = (page - 1) * limit;
    const [users, total] = await Promise.all([
      User.find().sort({ createdAt: -1 }).skip(skip).limit(limit).select('-password').lean(),
      User.countDocuments()
    ]);
    return res.json({ users, total, page, limit });
  } catch (err) { console.error('Get users error:', err); return res.status(500).json({ error: 'Failed to fetch users' }); }
};

exports.getUserById = async (req, res) => {
  try {
    const user = await User.findById(req.params.id).select('-password').lean();
    if (!user) return res.status(404).json({ error: 'User not found' });
    return res.json({ user });
  } catch (err) { return res.status(500).json({ error: 'Failed to fetch user' }); }
};

exports.adjustUserWallet = async (req, res) => {
  try {
    const { userId, type, amount, category, note } = req.body;
    // Simplified implementation
    return res.status(501).json({ error: 'Not fully implemented in MongoDB migration' });
  } catch (err) { return res.status(500).json({ error: 'Failed to adjust wallet' }); }
};

exports.getDeposits = async (req, res) => {
  try {
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 20;
    const skip = (page - 1) * limit;
    const filter = {};
    if (req.query.status) filter.status = req.query.status;
    if (req.query.search) filter.$or = [
      { referenceId: { $regex: req.query.search, $options: 'i' } },
      { txHash: { $regex: req.query.search, $options: 'i' } }
    ];
    const [deposits, total] = await Promise.all([
      Deposit.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
      Deposit.countDocuments(filter)
    ]);
    return res.json({ deposits, total, page, limit });
  } catch (err) { return res.status(500).json({ error: 'Failed to fetch deposits' }); }
};

exports.getDepositById = async (req, res) => {
  try {
    const deposit = await Deposit.findById(req.params.id).lean();
    if (!deposit) return res.status(404).json({ error: 'Deposit not found' });
    return res.json({ deposit });
  } catch (err) { return res.status(500).json({ error: 'Failed to fetch deposit' }); }
};

exports.approveDeposit = async (req, res) => {
  try {
    const deposit = await Deposit.findByIdAndUpdate(req.params.id, { status: 'APPROVED', reviewedAt: new Date() }, { new: true });
    if (!deposit) return res.status(404).json({ error: 'Deposit not found' });
    await logAdminAction(req, 'DEPOSIT_APPROVED', 'deposit', deposit._id, 'Deposit approved');
    return res.json({ success: true, deposit });
  } catch (err) { return res.status(500).json({ error: 'Failed to approve deposit' }); }
};

exports.rejectDeposit = async (req, res) => {
  try {
    const deposit = await Deposit.findByIdAndUpdate(req.params.id, { status: 'REJECTED', reviewedAt: new Date(), adminRemark: req.body.remark }, { new: true });
    if (!deposit) return res.status(404).json({ error: 'Deposit not found' });
    await logAdminAction(req, 'DEPOSIT_REJECTED', 'deposit', deposit._id, 'Deposit rejected');
    return res.json({ success: true, deposit });
  } catch (err) { return res.status(500).json({ error: 'Failed to reject deposit' }); }
};

exports.getSells = async (req, res) => {
  try {
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 20;
    const skip = (page - 1) * limit;
    const filter = {};
    if (req.query.status) filter.status = req.query.status;
    if (req.query.search) filter.$or = [{ referenceId: { $regex: req.query.search, $options: 'i' } }, { accountNo: { $regex: req.query.search, $options: 'i' } }];
    const [sells, total] = await Promise.all([Sell.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(), Sell.countDocuments(filter)]);
    return res.json({ sells, total, page, limit });
  } catch (err) { return res.status(500).json({ error: 'Failed to fetch sells' }); }
};

exports.getSellById = async (req, res) => {
  try {
    const sell = await Sell.findById(req.params.id).lean();
    if (!sell) return res.status(404).json({ error: 'Sell not found' });
    return res.json({ sell });
  } catch (err) { return res.status(500).json({ error: 'Failed to fetch sell' }); }
};

exports.approveSell = async (req, res) => {
  try {
    const sell = await Sell.findByIdAndUpdate(req.params.id, { status: 'APPROVED', reviewedAt: new Date() }, { new: true });
    if (!sell) return res.status(404).json({ error: 'Sell not found' });
    await logAdminAction(req, 'SELL_APPROVED', 'sell', sell._id, 'Sell approved');
    return res.json({ success: true, sell });
  } catch (err) { return res.status(500).json({ error: 'Failed to approve sell' }); }
};

exports.rejectSell = async (req, res) => {
  try {
    const sell = await Sell.findByIdAndUpdate(req.params.id, { status: 'REJECTED', reviewedAt: new Date(), adminRemark: req.body.remark }, { new: true });
    if (!sell) return res.status(404).json({ error: 'Sell not found' });
    await logAdminAction(req, 'SELL_REJECTED', 'sell', sell._id, 'Sell rejected');
    return res.json({ success: true, sell });
  } catch (err) { return res.status(500).json({ error: 'Failed to reject sell' }); }
};

exports.getWithdrawals = async (req, res) => {
  try {
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 20;
    const skip = (page - 1) * limit;
    const filter = {};
    if (req.query.status) filter.status = req.query.status;
    if (req.query.search) filter.$or = [{ referenceId: { $regex: req.query.search, $options: 'i' } }, { walletAddress: { $regex: req.query.search, $options: 'i' } }];
    const [withdrawals, total] = await Promise.all([Withdrawal.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(), Withdrawal.countDocuments(filter)]);
    return res.json({ withdrawals, total, page, limit });
  } catch (err) { return res.status(500).json({ error: 'Failed to fetch withdrawals' }); }
};

exports.getWithdrawalById = async (req, res) => {
  try {
    const withdrawal = await Withdrawal.findById(req.params.id).lean();
    if (!withdrawal) return res.status(404).json({ error: 'Withdrawal not found' });
    return res.json({ withdrawal });
  } catch (err) { return res.status(500).json({ error: 'Failed to fetch withdrawal' }); }
};

exports.approveWithdrawal = async (req, res) => {
  try {
    const withdrawal = await Withdrawal.findByIdAndUpdate(req.params.id, { status: 'APPROVED', reviewedAt: new Date() }, { new: true });
    if (!withdrawal) return res.status(404).json({ error: 'Withdrawal not found' });
    await logAdminAction(req, 'WITHDRAWAL_APPROVED', 'withdrawal', withdrawal._id, 'Withdrawal approved');
    return res.json({ success: true, withdrawal });
  } catch (err) { return res.status(500).json({ error: 'Failed to approve withdrawal' }); }
};

exports.rejectWithdrawal = async (req, res) => {
  try {
    const withdrawal = await Withdrawal.findByIdAndUpdate(req.params.id, { status: 'REJECTED', reviewedAt: new Date(), adminRemark: req.body.remark }, { new: true });
    if (!withdrawal) return res.status(404).json({ error: 'Withdrawal not found' });
    await logAdminAction(req, 'WITHDRAWAL_REJECTED', 'withdrawal', withdrawal._id, 'Withdrawal rejected');
    return res.json({ success: true, withdrawal });
  } catch (err) { return res.status(500).json({ error: 'Failed to reject withdrawal' }); }
};

exports.getReferrals = async (req, res) => {
  try {
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 20;
    const skip = (page - 1) * limit;
    const [referrals, total] = await Promise.all([Referral.find().sort({ createdAt: -1 }).skip(skip).limit(limit).populate('referrerId referredUserId', 'phone referralCode').lean(), Referral.countDocuments()]);
    return res.json({ referrals, total, page, limit });
  } catch (err) { return res.status(500).json({ error: 'Failed to fetch referrals' }); }
};

exports.getSettings = async (req, res) => {
  try {
    const settings = await SystemSetting.find().lean();
    const map = {}; settings.forEach(s => { map[s.key] = s.value; });
    return res.json({ settings: map });
  } catch (err) { return res.status(500).json({ error: 'Failed to fetch settings' }); }
};

exports.updateSettings = async (req, res) => {
  try {
    const updates = req.body;
    for (const [key, value] of Object.entries(updates)) {
      await SystemSetting.findOneAndUpdate({ key }, { value: String(value) }, { upsert: true, new: true });
      await require('../utils/auditLog').logAdminAction(req, 'SETTINGS_UPDATED', 'settings', null, `Setting ${key} updated`);
    }
    return res.json({ success: true });
  } catch (err) { return res.status(500).json({ error: 'Failed to update settings' }); }
};

exports.getAuditLogs = async (req, res) => {
  try {
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 50;
    const skip = (page - 1) * limit;
    const filter = {};
    if (req.query.action) filter.action = req.query.action;
    if (req.query.dateFrom || req.query.dateTo) {
      filter.createdAt = {};
      if (req.query.dateFrom) filter.createdAt.$gte = new Date(req.query.dateFrom);
      if (req.query.dateTo) filter.createdAt.$lte = new Date(req.query.dateTo);
    }
    const [logs, total] = await Promise.all([AdminAuditLog.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(), AdminAuditLog.countDocuments(filter)]);
    return res.json({ logs, total, page, limit });
  } catch (err) { return res.status(500).json({ error: 'Failed to fetch audit logs' }); }
};

exports.getHealth = async (req, res) => {
  try {
    const db = require('mongoose').connection;
    return res.json({ status: 'ok', database: db.readyState === 1 ? 'connected' : 'disconnected', timestamp: new Date().toISOString() });
  } catch (err) { return res.status(503).json({ status: 'error', database: 'disconnected', timestamp: new Date().toISOString() }); }
};

exports.getSettings = async (req, res) => {
  try {
    const settings = await SystemSetting.find().lean();
    const map = {}; settings.forEach(s => { map[s.key] = s.value; });
    return res.json({ settings: map });
  } catch (err) { return res.status(500).json({ error: 'Failed to fetch settings' }); }
};

exports.updateSettings = async (req, res) => {
  try {
    const updates = req.body;
    for (const [key, value] of Object.entries(updates)) {
      await SystemSetting.findOneAndUpdate({ key }, { value: String(value) }, { upsert: true, new: true });
      await require('../utils/auditLog').logAdminAction(req, 'SETTINGS_UPDATED', 'settings', null, `Setting ${key} updated`);
    }
    return res.json({ success: true });
  } catch (err) { return res.status(500).json({ error: 'Failed to update settings' }); }
};
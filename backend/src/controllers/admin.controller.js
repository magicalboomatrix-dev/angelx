const User = require('../models/User');
const Deposit = require('../models/Deposit');
const Sell = require('../models/Sell');
const Withdrawal = require('../models/Withdrawal');
const Referral = require('../models/Referral');
const SystemSetting = require('../models/SystemSetting');
const AdminAuditLog = require('../models/AdminAuditLog');
const WalletHistory = require('../models/WalletHistory');
const BankCard = require('../models/BankCard');
const { fromDecimal128, toDecimal128 } = require('../utils/mongoose');
const { logAdminAction } = require('../utils/auditLog');

const IST_OFFSET_MS = 330 * 60 * 1000;
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

function unifiedId(type, id) { return `${type}-${id}`; }
function parseRequestId(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const parts = raw.split('-');
  if (parts.length < 2) return null;
  const type = parts[0].toLowerCase();
  const id = parts.slice(1).join('-');
  if (['deposit', 'sell', 'withdrawal'].includes(type)) return { type, id };
  return null;
}
function coinStatus(status) {
  if (status === 'APPROVED') return 'SUCCESS';
  if (status === 'REJECTED') return 'FAILED';
  return status;
}
function mapDeposit(d) { return { _id: unifiedId('deposit', d._id), type: 'DEPOSIT', kind: 'DEPOSIT', depositId: d.referenceId, amount: fromDecimal128(d.amount), status: coinStatus(d.status), network: d.network, txnId: d.txHash, createdAt: d.createdAt, processedAt: d.processedAt, user: d.user, adminRemark: d.adminRemark }; }
function mapSell(s) { return { _id: unifiedId('sell', s._id), type: 'SELL', kind: s.network === 'BANK' ? 'SELL' : 'WITHDRAW', depositId: s.referenceId, amount: fromDecimal128(s.amount), status: coinStatus(s.status), network: s.network, rate: fromDecimal128(s.rate), inrAmount: fromDecimal128(s.inrAmount), payoutRef: s.payoutRef, accountNo: s.accountNo, ifsc: s.ifsc, payeeName: s.payeeName, bankDetails: s.accountNo ? { accountNo: s.accountNo, ifsc: s.ifsc, payeeName: s.payeeName, bankName: s.bankName } : null, address: s.network !== 'BANK' ? s.walletAddress : null, createdAt: s.createdAt, processedAt: s.processedAt, user: s.user, adminRemark: s.adminRemark }; }
function mapWithdrawal(w) { return { _id: unifiedId('withdrawal', w._id), type: 'WITHDRAW', kind: 'WITHDRAW', depositId: w.referenceId, amount: fromDecimal128(w.amount), status: coinStatus(w.status), network: w.network, rate: fromDecimal128(w.rate), inrAmount: fromDecimal128(w.inrAmount), payoutRef: w.payoutRef, walletAddress: w.walletAddress, address: w.walletAddress, createdAt: w.createdAt, processedAt: w.processedAt, user: w.user, adminRemark: w.adminRemark }; }
function walletSnapshot(userId) {
  return Promise.all([
    Deposit.aggregate([{ $match: { userId: { $oid: userId }, status: 'APPROVED' } }, { $group: { _id: null, total: { $sum: '$amount' } } }]),
    Sell.aggregate([{ $match: { userId: { $oid: userId }, status: 'APPROVED' } }, { $group: { _id: null, total: { $sum: '$amount' } } }]),
    Withdrawal.aggregate([{ $match: { userId: { $oid: userId }, status: 'APPROVED' } }, { $group: { _id: null, total: { $sum: '$amount' } } }]),
    WalletHistory.countDocuments({ userId: { $oid: userId } })
  ]).then(([deposits, sells, withdrawals, ledgerCount]) => {
    const userIdObj = require('mongoose').Types.ObjectId(userId);
    return User.findById(userId).then(u => ({
      usdtAvailable: fromDecimal128(u?.walletBalance || 0),
      usdtDeposited: fromDecimal128(deposits[0]?.total || 0),
      usdtWithdrawn: fromDecimal128((sells[0]?.total || 0) + (withdrawals[0]?.total || 0)),
      ledgerEntries: ledgerCount
    }));
  });
}
function parseDateRange(q) {
  if (q.from || q.to) {
    const r = {};
    if (q.from) r.$gte = new Date(q.from);
    if (q.to) { const to = new Date(q.to); to.setHours(23,59,59,999); r.$lte = to; }
    return r;
  }
  return null;
}
function parseListParams(q, { sortable = ['createdAt'], defaultSort = '-createdAt', maxPageSize = 100 } = {}) {
  let sortKey = q.sort || defaultSort.replace(/^-/, '');
  const sortDesc = q.sort?.startsWith('-') || defaultSort.startsWith('-');
  if (!sortable.includes(sortKey)) sortKey = defaultSort.replace(/^-/, '');
  const page = Math.max(1, parseInt(q.page) || 1);
  const pageSize = Math.min(maxPageSize, Math.max(1, parseInt(q.pageSize) || 20));
  const skip = (page - 1) * pageSize;
  const dateRange = parseDateRange(q);
  return { sortKey, sortDesc, page, pageSize, skip, dateRange, csv: q.format === 'csv' };
}
function toCsv(rows, columns) {
  const header = columns.map(c => c.label).join(',');
  const rowsCsv = rows.map(row => columns.map(c => {
    const val = typeof c.value === 'function' ? c.value(row) : row[c.value];
    return '"' + String(val ?? '').replace(/"/g, '""') + '"';
  }).join(','));
  return header + '\n' + rowsCsv.join('\n');
}
function sendCsv(res, filename, columns, rows) {
  res.setHeader('Content-Type', 'text/csv');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.send(toCsv(rows, columns));
}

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

exports.updateUser = async (req, res) => {
  try {
    const id = req.params.id;
    const body = req.body || {};
    const data = {};
    const changes = {};
    const change = (field, value) => {
      if ((req.user?.[field] ?? null) === (value ?? null)) return;
      changes[field] = { from: req.user?.[field] ?? null, to: value ?? null };
      data[field] = value;
    };
    // We need to fetch the current user to compare
    const currentUser = await User.findById(id);
    if (!currentUser) return res.status(404).json({ error: 'User not found' });
    
    if ('fullName' in body) change('fullName', String(body.fullName ?? '').trim().slice(0, 80) || null);
    if ('email' in body) {
      const email = String(body.email ?? '').trim().toLowerCase();
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'Please enter a valid email' });
      if (email && email !== (currentUser.email || '')) {
        const exists = await User.findOne({ email });
        if (exists && exists._id.toString() !== id) return res.status(409).json({ error: 'Another account already uses this email' });
      }
      change('email', email || null);
    }
    if ('mobile' in body) {
      const digits = String(body.mobile ?? '').replace(/\D/g, '').slice(-10);
      if (!/^[6-9]\d{9}$/.test(digits)) return res.status(400).json({ error: 'Please enter a valid 10-digit mobile number' });
      if (digits !== currentUser.phone) {
        const exists = await User.findOne({ phone: digits });
        if (exists && exists._id.toString() !== id) return res.status(409).json({ error: 'Another account already uses this mobile number' });
        change('phone', digits);
        data.tokensValidFrom = new Date(Math.floor(Date.now() / 1000) * 1000);
      }
    }
    if (!Object.keys(changes).length) return res.json({ success: true, unchanged: true });
    await User.findByIdAndUpdate(id, { $set: data });
    await logAdminAction(req, 'USER_UPDATED', 'user', id, `Changed ${Object.keys(changes).join(', ')} of ${currentUser.phone ? `+91 ${currentUser.phone}` : currentUser.email || id}`, changes);
    return res.json({ success: true });
  } catch (err) { console.error('Update user error:', err); return res.status(500).json({ error: 'Failed to update user' }); }
};

exports.deleteUser = async (req, res) => {
  try {
    const id = req.params.id;
    const typed = String(req.body?.mobile ?? '').trim();
    const expected = currentUser?.phone || currentUser?.email || String(currentUser?._id);
    const matches = currentUser?.phone
      ? typed.replace(/\D/g, '').slice(-10) === currentUser.phone
      : typed.toLowerCase() === String(expected).toLowerCase();
    if (!matches) return res.status(400).json({ error: 'Confirmation does not match this account' });
    
    const [openDeposits, openSells, openWithdrawals] = await Promise.all([
      Deposit.countDocuments({ userId: id, status: 'PENDING' }),
      Sell.countDocuments({ userId: id, status: { $in: ['PENDING', 'PROCESSING'] } }),
      Withdrawal.countDocuments({ userId: id, status: { $in: ['PENDING', 'PROCESSING'] } })
    ]);
    const open = openDeposits + openSells + openWithdrawals;
    if (open) return res.status(409).json({ error: `User has ${open} open request${open > 1 ? 's' : ''}. Approve or reject first.` });
    
    const balanceAtDeletion = fromDecimal128(currentUser.walletBalance);
    const deleted = await User.findByIdAndDelete(id);
    if (!deleted) return res.status(404).json({ error: 'User not found' });
    
    await logAdminAction(req, 'USER_DELETED', 'user', id, `Deleted user ${currentUser.fullName || 'user'} ${currentUser.phone ? `+91 ${currentUser.phone}` : currentUser.email || id} — balance ${balanceAtDeletion} USDT`);
    return res.json({ success: true, deleted: { user: true }, kept: { referralsEarnedByOthers: 0, ledgerEntriesOfOthers: 0, agentCommissions: 0 }, balanceAtDeletion });
  } catch (err) { console.error('Delete user error:', err); return res.status(500).json({ error: 'Failed to delete user' }); }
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
// Analytics - Dashboard KPIs, charts, attention items
const STEP = { hour: HOUR, day: DAY, week: 7 * DAY };
const PRESET_DAYS = { today: 1, '7d': 7, '30d': 30, '90d': 90 };
const round6 = (value) => Math.round(Number(value || 0) * 1e6) / 1e6;

function istDay(date) { return new Date(date.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10); }
function istMidnight(ymd) { return new Date(`${ymd}T00:00:00.000+05:30`); }
function parseDay(ymd) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd || '')) return null;
  const date = istMidnight(ymd);
  return !Number.isNaN(date.getTime()) && istDay(date) === ymd ? date : null;
}
function resolveRange(query, now) {
  const range = String(query.range || '7d');
  let from;
  let to = now;
  let days;
  if (range === 'custom') {
    from = parseDay(query.from);
    const lastDay = parseDay(query.to);
    if (!from || !lastDay) return { error: 'Choose a start and an end date' };
    const end = lastDay.getTime() + DAY;
    if (from > now) return { error: 'The start date is in the future' };
    if (end <= from.getTime()) return { error: 'The end date is before the start date' };
    days = Math.round((end - from.getTime()) / DAY);
    if (days > 366) return { error: 'Choose a range of a year or less' };
    to = new Date(Math.min(now.getTime(), end - 1));
  } else {
    days = PRESET_DAYS[range];
    if (!days) return { error: 'Unknown range' };
    from = new Date(istMidnight(istDay(now)).getTime() - (days - 1) * DAY);
  }
  const shift = days * DAY;
  return {
    range,
    from,
    to,
    prevFrom: new Date(from.getTime() - shift),
    prevTo: new Date(to.getTime() - shift),
    bucket: to - from <= 2 * DAY ? 'hour' : to - from <= 31 * DAY ? 'day' : 'week',
  };
}
function bucketList(from, to, bucket) {
  const list = [];
  for (let start = from.getTime(); start <= to.getTime(); start += STEP[bucket]) {
    const iso = new Date(start + IST_OFFSET_MS).toISOString();
    list.push({ start, key: bucket === 'hour' ? `${iso.slice(0, 10)} ${iso.slice(11, 13)}:00` : iso.slice(0, 10) });
  }
  return list;
}
function doneAt(row) { return row.processedAt || row.reviewedAt || row.updatedAt || row.createdAt; }
function inrOf(row, fallbackRate) {
  if (row.inrAmount != null) return fromDecimal128(row.inrAmount);
  const rate = row.rate != null ? fromDecimal128(row.rate) : Number(fallbackRate || 0);
  return fromDecimal128(row.amount) * rate;
}
// Rows decided since `since`, whichever timestamp recorded the decision
function completedSince(since) {
  return {
    status: { $in: ['APPROVED', 'REJECTED'] },
    $or: [{ processedAt: { $gte: since } }, { reviewedAt: { $gte: since } }, { updatedAt: { $gte: since } }, { createdAt: { $gte: since } }],
  };
}

exports.getAnalytics = async (req, res) => {
  const now = new Date();
  const range = resolveRange(req.query, now);
  if (range.error) return res.status(400).json({ error: range.error });
  const { from, to, prevFrom, prevTo, bucket } = range;

  try {
    const [rateSetting, deposits, sells, withdrawals, users, openDeposits, openSells, openWithdrawals, referrals, walletTotals, holders] = await Promise.all([
      SystemSetting.findOne({ key: 'usdt_rate' }).lean(),
      Deposit.find(completedSince(prevFrom)).lean(),
      Sell.find(completedSince(prevFrom)).lean(),
      Withdrawal.find(completedSince(prevFrom)).lean(),
      User.find({ createdAt: { $gte: prevFrom } }).select('_id fullName phone email createdAt').lean(),
      Deposit.find({ status: 'PENDING' }).select('amount createdAt').lean(),
      Sell.find({ status: { $in: ['PENDING', 'PROCESSING'] } }).select('amount inrAmount rate status createdAt').lean(),
      Withdrawal.find({ status: { $in: ['PENDING', 'PROCESSING'] } }).select('amount status createdAt').lean(),
      Referral.find({ createdAt: { $gte: prevFrom } }).select('rewardAmount createdAt').lean(),
      User.aggregate([{ $group: { _id: null, total: { $sum: '$walletBalance' } } }]),
      User.countDocuments({ walletBalance: { $gt: toDecimal128(0) } }),
    ]);
    const fallbackRate = parseFloat(rateSetting?.value || '102') || 102;

    const completed = [
      ...deposits.map((row) => ({ row, queue: 'DEPOSIT' })),
      ...sells.map((row) => ({ row, queue: 'SELL' })),
      ...withdrawals.map((row) => ({ row, queue: 'WITHDRAW' })),
    ].filter(({ row }) => {
      const at = doneAt(row);
      return at >= prevFrom && at <= to;
    });

    const totals = new Map();
    for (const { row, queue } of completed) {
      const at = doneAt(row);
      const period = at >= from ? 'cur' : 'prev';
      const key = `${period}|${queue}|${coinStatus(row.status)}`;
      const current = totals.get(key) || { count: 0, amount: 0, inr: 0 };
      current.count += 1;
      current.amount += fromDecimal128(row.amount);
      current.inr += queue === 'SELL' ? inrOf(row, fallbackRate) : 0;
      totals.set(key, current);
    }
    const totalOf = (period, queue, status, field = 'amount') => totals.get(`${period}|${queue}|${status}`)?.[field] || 0;
    const both = (fn) => ({ cur: fn('cur'), prev: fn('prev') });

    const depositsCur = both((period) => totalOf(period, 'DEPOSIT', 'SUCCESS'));
    const sellsCur = both((period) => totalOf(period, 'SELL', 'SUCCESS'));
    const cryptoCur = both((period) => totalOf(period, 'WITHDRAW', 'SUCCESS'));
    const withdrawalsCur = { cur: sellsCur.cur + cryptoCur.cur, prev: sellsCur.prev + cryptoCur.prev };
    const rejections = both((period) => (
      totalOf(period, 'DEPOSIT', 'FAILED', 'count')
      + totalOf(period, 'SELL', 'FAILED', 'count')
      + totalOf(period, 'WITHDRAW', 'FAILED', 'count')
    ));

    const userCounts = { cur: 0, prev: 0 };
    for (const user of users) {
      if (user.createdAt >= from && user.createdAt <= to) userCounts.cur += 1;
      else if (user.createdAt >= prevFrom && user.createdAt <= prevTo) userCounts.prev += 1;
    }

    const commissionOf = (period) => {
      const [start, end] = period === 'cur' ? [from, to] : [prevFrom, prevTo];
      return round6(referrals.filter((r) => r.createdAt >= start && r.createdAt <= end)
        .reduce((sum, r) => sum + fromDecimal128(r.rewardAmount), 0));
    };

    const pendingInr = openSells.reduce((sum, row) => sum + inrOf(row, fallbackRate), 0);
    const pendingDepositUsdt = openDeposits.reduce((sum, row) => sum + fromDecimal128(row.amount), 0);

    const kpis = {
      depositVolume: depositsCur,
      withdrawalVolume: withdrawalsCur,
      sellVolume: sellsCur,
      cryptoWithdrawalVolume: cryptoCur,
      inrPaid: both((period) => totalOf(period, 'SELL', 'SUCCESS', 'inr')),
      netFlow: { cur: depositsCur.cur - withdrawalsCur.cur, prev: depositsCur.prev - withdrawalsCur.prev },
      newUsers: userCounts,
      commissions: { cur: commissionOf('cur'), prev: commissionOf('prev') },
      agentCommissions: { cur: 0, prev: 0 },
      rejections,
    };

    const snapshot = {
      pendingInr: round6(pendingInr),
      openSells: openSells.length,
      openWithdrawals: openWithdrawals.length,
      pendingDeposits: openDeposits.length,
      pendingDepositUsdt: round6(pendingDepositUsdt),
      userBalances: round6(fromDecimal128(walletTotals[0]?.total)),
      agentOwed: 0,
      balanceHolders: holders,
    };

    const outcomes = {
      DEPOSIT: { completed: totalOf('cur', 'DEPOSIT', 'SUCCESS', 'count'), rejected: totalOf('cur', 'DEPOSIT', 'FAILED', 'count'), open: snapshot.pendingDeposits },
      SELL: { completed: totalOf('cur', 'SELL', 'SUCCESS', 'count'), rejected: totalOf('cur', 'SELL', 'FAILED', 'count'), open: snapshot.openSells },
      WITHDRAW: { completed: totalOf('cur', 'WITHDRAW', 'SUCCESS', 'count'), rejected: totalOf('cur', 'WITHDRAW', 'FAILED', 'count'), open: snapshot.openWithdrawals },
    };

    const startTime = from.getTime();
    const stepMs = STEP[bucket];
    const series = bucketList(from, to, bucket).map(({ start, key }) => ({
      key,
      ...(bucket === 'week' && { end: istDay(new Date(Math.min(start + STEP.week - 1, to.getTime()))) }),
      deposits: 0,
      withdrawals: 0,
      signups: 0,
    }));
    for (const { row, queue } of completed) {
      if (coinStatus(row.status) !== 'SUCCESS') continue;
      const index = Math.floor((doneAt(row) - startTime) / stepMs);
      if (!series[index]) continue;
      if (queue === 'DEPOSIT') series[index].deposits += fromDecimal128(row.amount);
      else series[index].withdrawals += fromDecimal128(row.amount);
    }
    for (const user of users) {
      if (user.createdAt < from || user.createdAt > to) continue;
      const index = Math.floor((user.createdAt - startTime) / stepMs);
      if (series[index]) series[index].signups += 1;
    }
    series.forEach((point) => {
      point.deposits = round6(point.deposits);
      point.withdrawals = round6(point.withdrawals);
    });

    const byUser = new Map();
    for (const { row, queue } of completed) {
      if (coinStatus(row.status) !== 'SUCCESS' || doneAt(row) < from) continue;
      const userId = String(row.userId);
      const entry = byUser.get(userId) || { userId, deposits: 0, withdrawals: 0, sells: 0 };
      if (queue === 'DEPOSIT') entry.deposits += fromDecimal128(row.amount);
      else if (queue === 'SELL') entry.sells += fromDecimal128(row.amount);
      else entry.withdrawals += fromDecimal128(row.amount);
      byUser.set(userId, entry);
    }
    const topRows = [...byUser.values()]
      .map((entry) => ({ ...entry, volume: entry.deposits + entry.withdrawals + entry.sells }))
      .sort((left, right) => right.volume - left.volume || String(left.userId).localeCompare(String(right.userId)))
      .slice(0, 5);
    const topIds = topRows.map((row) => row.userId);
    const topUsers = topIds.length
      ? await User.find({ _id: { $in: topIds } }).select('_id fullName phone email').lean()
      : [];
    const topMap = new Map(topUsers.map((user) => [String(user._id), user]));
    const top = topRows.map((row) => ({
      _id: String(row.userId),
      deposits: round6(row.deposits),
      withdrawals: round6(row.withdrawals),
      sells: round6(row.sells),
      volume: round6(row.volume),
      user: topMap.has(String(row.userId))
        ? { fullName: topMap.get(String(row.userId)).fullName, mobile: topMap.get(String(row.userId)).phone, email: topMap.get(String(row.userId)).email }
        : null,
    }));

    const staleBefore = new Date(now.getTime() - HOUR);
    const staleDeposits = openDeposits.filter((row) => row.createdAt < staleBefore).length;
    const staleSellsPending = openSells.filter((row) => row.status === 'PENDING' && row.createdAt < staleBefore).length;
    const staleSellsProcessing = openSells.filter((row) => row.status === 'PROCESSING' && row.createdAt < staleBefore).length;
    const staleWithdrawalsPending = openWithdrawals.filter((row) => row.status === 'PENDING' && row.createdAt < staleBefore).length;
    const staleWithdrawalsProcessing = openWithdrawals.filter((row) => row.status === 'PROCESSING' && row.createdAt < staleBefore).length;
    const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
    const attention = [];
    if (staleSellsProcessing) attention.push({ level: 'critical', text: `${plural(staleSellsProcessing, 'sell')} claimed over an hour ago but not finished`, href: '/sells?status=PROCESSING' });
    if (staleWithdrawalsProcessing) attention.push({ level: 'critical', text: `${plural(staleWithdrawalsProcessing, 'withdrawal')} claimed over an hour ago but not finished`, href: '/withdrawals?status=PROCESSING' });
    if (staleSellsPending) attention.push({ level: 'warning', text: `${plural(staleSellsPending, 'sell')} waiting over an hour`, href: '/sells' });
    if (staleWithdrawalsPending) attention.push({ level: 'warning', text: `${plural(staleWithdrawalsPending, 'withdrawal')} waiting over an hour`, href: '/withdrawals' });
    if (staleDeposits) attention.push({ level: 'warning', text: `${plural(staleDeposits, 'deposit')} waiting over an hour`, href: '/deposits' });
    if (rejections.cur >= 3 && rejections.cur >= 2 * Math.max(rejections.prev, 1)) {
      attention.push({ level: 'warning', text: `Rejections are up: ${rejections.cur} vs ${rejections.prev} in the previous period`, href: '/transactions?status=FAILED' });
    }

    const openAll = [
      ...openDeposits.map((row) => ({ type: 'DEPOSIT', amount: fromDecimal128(row.amount), createdAt: row.createdAt })),
      ...openSells.map((row) => ({ type: 'SELL', amount: fromDecimal128(row.amount), createdAt: row.createdAt })),
      ...openWithdrawals.map((row) => ({ type: 'WITHDRAW', amount: fromDecimal128(row.amount), createdAt: row.createdAt })),
    ].sort((left, right) => left.createdAt - right.createdAt);

    return res.json({
      range: { range: range.range, from, to, prevFrom, prevTo, bucket },
      kpis,
      snapshot,
      outcomes,
      series,
      topUsers: top,
      attention,
      oldestPending: openAll[0] || null,
    });
  } catch (err) {
    console.error('Analytics error:', err);
    return res.status(500).json({ error: 'Failed to fetch analytics' });
  }
};

// Queue Summary - counts for dashboard notifications
exports.getQueueSummary = async (req, res) => {
  try {
    const [pendingDeposits, pendingSells, pendingWithdrawals, latestDeposits, latestSells, latestWithdrawals, oldestDeposit, oldestSell, oldestWithdrawal] = await Promise.all([
      Deposit.countDocuments({ status: 'PENDING' }),
      Sell.countDocuments({ status: 'PENDING' }),
      Withdrawal.countDocuments({ status: 'PENDING' }),
      Deposit.find({ status: 'PENDING' }).sort({ createdAt: -1 }).limit(8).lean(),
      Sell.find({ status: 'PENDING' }).sort({ createdAt: -1 }).limit(8).lean(),
      Withdrawal.find({ status: 'PENDING' }).sort({ createdAt: -1 }).limit(8).lean(),
      Deposit.findOne({ status: 'PENDING' }).sort({ createdAt: 1 }).lean(),
      Sell.findOne({ status: 'PENDING' }).sort({ createdAt: 1 }).lean(),
      Withdrawal.findOne({ status: 'PENDING' }).sort({ createdAt: 1 }).lean(),
    ]);
    const latest = [...latestDeposits.map(mapDeposit), ...latestSells.map(mapSell), ...latestWithdrawals.map(mapWithdrawal)]
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)).slice(0, 8);
    const oldest = [oldestDeposit, oldestSell, oldestWithdrawal].filter(Boolean)
      .map(r => r.createdAt).sort((a, b) => a - b)[0] || null;
    return res.json({
      counts: { deposits: pendingDeposits, sells: pendingSells, withdrawals: pendingWithdrawals, processing: 0, agentWithdrawals: 0 },
      latest,
      oldestPendingAt: oldest
    });
  } catch (err) { return res.status(500).json({ error: 'Failed to fetch queue summary' }); }
};

// Unified Transactions List
exports.getTransactions = async (req, res) => {
  try {
    const params = parseListParams(req.query, { sortable: ['createdAt', 'amount'], maxPageSize: 1000 });
    const types = (req.query.type || '').split(',').map(v => v.trim().toUpperCase()).filter(Boolean);
    const wantedStatuses = (req.query.status || '').split(',').map(v => v.trim().toUpperCase()).filter(Boolean);
    const channel = (req.query.channel || '').toUpperCase();
    const wantsDeposit = !channel && (!types.length || types.includes('DEPOSIT'));
    const wantsSell = channel !== 'CRYPTO' && (!types.length || types.includes('SELL'));
    const wantsWithdraw = channel !== 'BANK' && (!types.length || types.includes('WITHDRAW') || types.includes('WITHDRAWAL'));

    const queryDeposits = wantsDeposit;
    const querySells = wantsSell;
    const queryWithdrawals = wantsWithdraw;

    const baseFilter = {};
    if (params.dateRange) baseFilter.createdAt = params.dateRange;
    if (req.query.userId) {
      const id = req.query.userId;
      if (id.match(/^[0-9a-fA-F]{24}$/)) baseFilter.userId = id;
    }
    if (req.query.q) {
      const q = String(req.query.q).trim();
      if (q) {
        const or = [];
        if (queryDeposits) or.push({ referenceId: { $regex: q, $options: 'i' } }, { txHash: { $regex: q, $options: 'i' } });
        if (querySells) or.push({ referenceId: { $regex: q, $options: 'i' } }, { payoutRef: { $regex: q, $options: 'i' } }, { accountNo: { $regex: q, $options: 'i' } });
        if (queryWithdrawals) or.push({ referenceId: { $regex: q, $options: 'i' } }, { payoutRef: { $regex: q, $options: 'i' } }, { walletAddress: { $regex: q, $options: 'i' } });
        if (/^[0-9a-fA-F]{24}$/.test(q)) or.push({ _id: q });
        if (or.length) baseFilter.$or = or;
      }
    }

    const [deposits, sells, withdrawals] = await Promise.all([
      queryDeposits ? Deposit.find(baseFilter).sort({ createdAt: -1 }).lean() : [],
      querySells ? Sell.find(baseFilter).sort({ createdAt: -1 }).lean() : [],
      queryWithdrawals ? Withdrawal.find(baseFilter).sort({ createdAt: -1 }).lean() : []
    ]);

    let rows = [...deposits.map(mapDeposit), ...sells.map(mapSell), ...withdrawals.map(mapWithdrawal)];
    if (wantedStatuses.length) rows = rows.filter(r => wantedStatuses.includes(r.status));
    if (req.query.userId) rows = rows.filter(r => r.user && String(r.user._id) === req.query.userId);

    const statusCounts = {};
    rows.forEach(r => { if (r.type !== 'ADMIN_CREDIT' && r.type !== 'ADMIN_DEBIT') statusCounts[r.status] = (statusCounts[r.status] || 0) + 1; });

    rows.sort((a, b) => {
      const dir = params.sortDesc ? -1 : 1;
      const av = params.sortKey === 'amount' ? a.amount : new Date(a.createdAt).getTime();
      const bv = params.sortKey === 'amount' ? b.amount : new Date(b.createdAt).getTime();
      return (av - bv) * dir || (a._id < b._id ? -1 : 1);
    });

    if (params.csv) {
      await require('../utils/auditLog').logAdminAction(req, 'EXPORT_CSV', 'transaction', null, `Exported ${rows.length} transactions`);
      return sendCsv(res, `transactions-${new Date().toISOString().slice(0, 10)}.csv`, [
        { label: 'Transaction ID', value: r => r._id }, { label: 'Reference', value: r => r.depositId },
        { label: 'Type', value: r => r.kind }, { label: 'Status', value: r => r.status },
        { label: 'Amount (USDT)', value: r => r.amount }, { label: 'Rate (INR/USDT)', value: r => r.rate ?? '' },
        { label: 'INR payout', value: r => r.inrAmount ?? '' }, { label: 'User name', value: r => r.user?.phone || '' },
        { label: 'Network', value: r => r.network || '' }, { label: 'Txid', value: r => r.txnId || '' },
        { label: 'Payee', value: r => r.bankDetails?.payeeName || '' }, { label: 'Account no', value: r => r.bankDetails?.accountNo || '' },
        { label: 'IFSC', value: r => r.bankDetails?.ifsc || '' }, { label: 'Wallet address', value: r => r.kind === 'WITHDRAW' ? r.address || '' : '' },
        { label: 'UTR / Txid', value: r => r.payoutRef || '' }, { label: 'Created at', value: r => r.createdAt },
        { label: 'Processed at', value: r => r.processedAt || '' }
      ], rows);
    }

    const total = rows.length;
    const pageRows = rows.slice(params.skip, params.skip + params.pageSize);
    const payload = { rows: pageRows, total, page: params.page, pageSize: params.pageSize };
    if (req.query.counts === '1') payload.statusCounts = statusCounts;
    return res.json(payload);
  } catch (err) { console.error('Transactions error:', err); return res.status(500).json({ error: 'Failed to fetch transactions' }); }
};

// Search
exports.search = async (req, res) => {
  try {
    const q = String(req.query.q || '').trim().slice(0, 100);
    if (q.length < 2) return res.json({ users: [], agents: [], transactions: [] });
    const users = await User.find({ $or: [
      { phone: { $regex: q, $options: 'i' } },
      { referralCode: { $regex: q, $options: 'i' } },
      { _id: q.match(/^[0-9a-fA-F]{24}$/) ? q : null }
    ] }).sort({ createdAt: -1 }).limit(6).lean();

    const parsed = parseRequestId(q);
    const txWhere = { $or: [
      { referenceId: { $regex: q, $options: 'i' } },
      { txHash: { $regex: q, $options: 'i' } },
      ...(parsed && parsed.type === 'deposit' ? [{ _id: parsed.id }] : []),
    ] };
    const sellWhere = { $or: [
      { referenceId: { $regex: q, $options: 'i' } },
      { payoutRef: { $regex: q, $options: 'i' } },
      { accountNo: { $regex: q, $options: 'i' } },
      ...(parsed && parsed.type === 'sell' ? [{ _id: parsed.id }] : []),
    ] };
    const wdWhere = { $or: [
      { referenceId: { $regex: q, $options: 'i' } },
      { payoutRef: { $regex: q, $options: 'i' } },
      { walletAddress: { $regex: q, $options: 'i' } },
      ...(parsed && parsed.type === 'withdrawal' ? [{ _id: parsed.id }] : []),
    ] };

    const [deposits, sells, withdrawals] = await Promise.all([
      Deposit.find(txWhere).sort({ createdAt: -1 }).limit(6).lean(),
      Sell.find(sellWhere).sort({ createdAt: -1 }).limit(6).lean(),
      Withdrawal.find(wdWhere).sort({ createdAt: -1 }).limit(6).lean()
    ]);

    return res.json({
      users: users.map(u => ({ _id: String(u._id), fullName: u.fullName, mobile: u.phone, email: u.email, referralCode: u.referralCode, status: u.status, createdAt: u.createdAt })),
      agents: [],
      transactions: [...deposits.map(mapDeposit), ...sells.map(mapSell), ...withdrawals.map(mapWithdrawal)]
        .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)).slice(0, 6)
    });
  } catch (err) { return res.status(500).json({ error: 'Search failed' }); }
};

// Market Price
exports.getMarketPrice = async (req, res) => {
  if (!global.marketCache || Date.now() - (global.marketCache?.at || 0) > 60000) {
    try {
      const res = await fetch('https://api.coingecko.com/api/v3/simple/price?ids=tether&vs_currencies=inr');
      const data = await res.json();
      global.marketCache = { price: data?.tether?.inr ?? null, at: Date.now() };
    } catch { global.marketCache = { price: null, at: Date.now() }; }
  }
  return res.json({ price: global.marketCache?.price, source: 'CoinGecko', at: new Date(global.marketCache?.at || 0) });
};

// Request Detail
exports.getRequest = async (req, res) => {
  try {
    const parsed = parseRequestId(req.params.id);
    if (!parsed) return res.status(404).json({ error: 'Request not found' });
    const Model = { deposit: Deposit, sell: Sell, withdrawal: Withdrawal }[parsed.type];
    const doc = await Model.findById(parsed.id).lean();
    if (!doc) return res.status(404).json({ error: 'Request not found' });
    const request = { deposit: mapDeposit, sell: mapSell, withdrawal: mapWithdrawal }[parsed.type](doc);
    const [wallet, user, summary] = await Promise.all([
      walletSnapshot(doc.userId),
      User.findById(doc.userId).lean(),
      getTransactionSummary(doc.userId)
    ]);
    const warnings = [];
    if (user?.status === 'SUSPENDED') warnings.push(`Account suspended${user.suspensionReason ? ': ' + user.suspensionReason : ''}`);
    return res.json({ request, user, wallet, summary, warnings, timeline: buildTimeline(request), agentCommission: null });
  } catch (err) { return res.status(500).json({ error: 'Server error' }); }
};

// Request Actions (approve/reject/reverse for deposits; claim/release/pay/reject for sells/withdrawals)
exports.postRequestAction = async (req, res) => {
  try {
    const parsed = parseRequestId(req.params.id);
    if (!parsed) return res.status(404).json({ error: 'Request not found' });
    const { action, reason, note, utr } = req.body || {};
    const Model = { deposit: Deposit, sell: Sell, withdrawal: Withdrawal }[parsed.type];
    const doc = await Model.findById(parsed.id);
    if (!doc) return res.status(404).json({ error: 'Request not found' });
    if (doc.status !== 'PENDING' && doc.status !== 'PROCESSING') return res.status(409).json({ error: 'Request already processed' });

    let result;
    if (parsed.type === 'deposit') {
      if (action === 'approve') result = await approveDeposit(doc, req);
      else if (action === 'reject') result = await rejectDeposit(doc, req, reason);
      else if (action === 'reverse') result = await reverseDeposit(doc, req, reason);
      else return res.status(400).json({ error: `Action "${action}" not available for deposits` });
    } else {
      if (action === 'claim') result = await claimWithdrawal(doc, req);
      else if (action === 'release') result = await releaseWithdrawal(doc, req);
      else if (action === 'pay') result = await payWithdrawal(doc, req, utr, note);
      else if (action === 'reject') result = await rejectWithdrawal(doc, req, reason);
      else return res.status(400).json({ error: `Action "${action}" not available for ${parsed.type}s` });
    }
    return res.json(result);
  } catch (err) { console.error('Request action error:', err); return res.status(500).json({ error: 'Action failed' }); }
};

// Bulk Request Actions
exports.postBulkRequestAction = async (req, res) => {
  try {
    const { ids, action, reason, note } = req.body || {};
    const unique = [...new Set(Array.isArray(ids) ? ids.map(String) : [])].filter(id => parseRequestId(id));
    if (!unique.length) return res.status(400).json({ error: 'Select at least one request' });
    if (unique.length > 100) return res.status(400).json({ error: 'Select at most 100 requests' });
    const kinds = [...new Set(unique.map(id => parseRequestId(id).kind))];
    if (kinds.length !== 1) return res.status(400).json({ error: `Bulk action not allowed for mixed types` });
    const kind = kinds[0];
    const allowed = kind === 'DEPOSIT' ? ['approve', 'reject'] : ['claim', 'reject'];
    if (!allowed.includes(action)) return res.status(400).json({ error: `Action "${action}" not allowed in bulk for ${kind}` });

    const results = [];
    for (const id of unique) {
      try {
        await exports.postRequestAction({ ...req, params: { id }, body: { action, reason, note } }, { json: (r) => { }, status: () => ({ json: (r) => { } }) });
        results.push({ id, ok: true });
      } catch (e) { results.push({ id, ok: false, error: e.message }); }
    }
    return res.json({ succeeded: results.filter(r => r.ok).length, failed: results.filter(r => !r.ok).length, results });
  } catch (err) { return res.status(500).json({ error: 'Bulk action failed' }); }
}

// --- Helper functions for request actions ---
async function getTransactionSummary(userId) {
  const [depositStats, sellStats, withdrawalStats] = await Promise.all([
    Deposit.aggregate([{ $match: { userId: { $oid: userId } } }, { $group: { _id: '$status', count: { $sum: 1 }, amount: { $sum: '$amount' } } }]),
    Sell.aggregate([{ $match: { userId: { $oid: userId } } }, { $group: { _id: '$status', count: { $sum: 1 }, amount: { $sum: '$amount' } } }]),
    Withdrawal.aggregate([{ $match: { userId: { $oid: userId } } }, { $group: { _id: '$status', count: { $sum: 1 }, amount: { $sum: '$amount' } } }])
  ]);
  const sumByStatus = (arr, status) => { const f = arr.find(x => x._id === status); return { count: f?.count || 0, amount: fromDecimal128(f?.total || 0) }; };
  return {
    deposits: { approved: sumByStatus(depositStats, 'APPROVED'), rejected: sumByStatus(depositStats, 'REJECTED') },
    withdrawals: { paid: sumByStatus(sellStats, 'APPROVED'), rejected: sumByStatus(sellStats, 'REJECTED') }
  };
}

function buildTimeline(request) {
  const events = [{ status: 'SUBMITTED', label: 'Submitted', at: request.createdAt }];
  if (request.status === 'PROCESSING') events.push({ status: 'PROCESSING', label: 'Processing started', at: request.processedAt });
  if (request.status === 'SUCCESS') events.push({ status: 'SUCCESS', label: request.type === 'DEPOSIT' ? 'Approved' : 'Paid', at: request.processedAt });
  if (request.status === 'FAILED') events.push({ status: 'FAILED', label: 'Rejected', at: request.processedAt });
  if (request.status === 'REVERSED') events.push({ status: 'REVERSED', label: 'Reversed', at: request.reversedAt });
  return events.map(e => ({ ...e, by: request.processedByEmail ? { email: request.processedByEmail } : null }));
}

async function approveDeposit(doc, req) {
  const history = [...(doc.history || []), { status: 'SUCCESS', at: new Date(), by: req.admin?.email, remark: 'Approved' }];
  await Deposit.findByIdAndUpdate(doc._id, { status: 'APPROVED', reviewedAt: new Date(), history, processedByEmail: req.admin?.email, processedAt: new Date() });
  await WalletHistory.create({ userId: doc.userId, type: 'CREDIT', source: 'DEPOSIT', amount: doc.amount, balanceBefore: 0, balanceAfter: 0, remarks: 'Deposit approved', referenceId: doc.referenceId, adminId: req.admin?.id, adminEmail: req.admin?.email });
  await logAdminAction(req, 'DEPOSIT_APPROVED', 'deposit', doc._id, `Approved deposit of ${fromDecimal128(doc.amount)} USDT`);
  return { success: true, status: 'SUCCESS' };
}

async function rejectDeposit(doc, req, reason) {
  const why = String(reason || '').trim().slice(0, 300);
  if (!why) throw new Error('Choose or enter a reason for rejecting');
  const history = [...(doc.history || []), { status: 'FAILED', at: new Date(), by: req.admin?.email, remark: why }];
  await Deposit.findByIdAndUpdate(doc._id, { status: 'REJECTED', reviewedAt: new Date(), history, rejectionReason: why, adminRemark: why, processedByEmail: req.admin?.email, processedAt: new Date() });
  await logAdminAction(req, 'DEPOSIT_REJECTED', 'deposit', doc._id, `Rejected deposit: ${why}`);
  return { success: true, status: 'FAILED' };
}

async function reverseDeposit(doc, req, reason) {
  if (doc.status !== 'APPROVED') throw new Error('Only approved deposits can be reversed');
  const why = String(reason || '').trim().slice(0, 300);
  if (!why) throw new Error('Give a reason for reversing this deposit');
  const history = [...(doc.history || []), { status: 'REVERSED', at: new Date(), by: req.admin?.email, remark: why }];
  await Deposit.findByIdAndUpdate(doc._id, { status: 'REVERSED', reversedAt: new Date(), reversedByEmail: req.admin?.email, history });
  await WalletHistory.create({ userId: doc.userId, type: 'DEBIT', source: 'DEPOSIT_REVERSAL', amount: doc.amount, balanceBefore: 0, balanceAfter: 0, remarks: why, referenceId: doc.referenceId, adminId: req.admin?.id, adminEmail: req.admin?.email });
  await logAdminAction(req, 'DEPOSIT_REVERSED', 'deposit', doc._id, `Reversed deposit: ${why}`);
  return { success: true, status: 'REVERSED' };
}

async function claimWithdrawal(doc, req) {
  const history = [...(doc.history || []), { status: 'PROCESSING', at: new Date(), by: req.admin?.email, remark: 'Claimed' }];
  await Model.findByIdAndUpdate(doc._id, { status: 'PROCESSING', claimedByEmail: req.admin?.email, claimedAt: new Date(), history });
  await logAdminAction(req, `${doc.type === 'SELL' ? 'SELL' : 'WITHDRAWAL'}_CLAIMED`, doc.type.toLowerCase(), doc._id, `Started processing ${fromDecimal128(doc.amount)} USDT`);
  return { success: true, status: 'PROCESSING' };
}

async function releaseWithdrawal(doc, req) {
  if (doc.status !== 'PROCESSING') throw new Error('Only processing requests can be released');
  const history = [...(doc.history || []), { status: 'PENDING', at: new Date(), by: req.admin?.email, remark: 'Released back to queue' }];
  await Model.findByIdAndUpdate(doc._id, { status: 'PENDING', claimedByEmail: null, claimedAt: null, history });
  await logAdminAction(req, `${doc.type === 'SELL' ? 'SELL' : 'WITHDRAWAL'}_RELEASED`, doc.type.toLowerCase(), doc._id, `Released ${fromDecimal128(doc.amount)} USDT back to queue`);
  return { success: true, status: 'PENDING' };
}

async function payWithdrawal(doc, req, utr, note) {
  const ref = String(utr || '').replace(/\s/g, '').toUpperCase();
  if (!ref || !/^[A-Z0-9]{6,30}$/.test(ref)) throw new Error('Enter valid UTR/Txid (6-30 alphanumeric)');
  const dup = await Promise.all([Sell.findOne({ payoutRef: ref, _id: { $ne: doc._id } }), Withdrawal.findOne({ payoutRef: ref, _id: { $ne: doc._id } })]);
  if (dup.some(Boolean)) throw new Error('This UTR/Txid was already used');
  const remark = `${doc.network === 'BANK' ? 'UTR' : 'TXID'} ${ref}${note ? ' — ' + note : ''}`;
  const history = [...(doc.history || []), { status: 'SUCCESS', at: new Date(), by: req.admin?.email, remark }];
  await Model.findByIdAndUpdate(doc._id, { status: 'APPROVED', payoutRef: ref, history, processedByEmail: req.admin?.email, processedAt: new Date(), reviewedAt: new Date() });
  await WalletHistory.create({ userId: doc.userId, type: 'DEBIT', source: doc.type === 'SELL' ? 'SELL' : 'WITHDRAWAL', amount: doc.amount, balanceBefore: 0, balanceAfter: 0, remarks: remark, referenceId: doc.referenceId, adminId: req.admin?.id, adminEmail: req.admin?.email });
  await logAdminAction(req, `${doc.type === 'SELL' ? 'SELL' : 'WITHDRAWAL'}_PAID`, doc.type.toLowerCase(), doc._id, `Paid ${fromDecimal128(doc.amount)} USDT · ${ref}`);
  return { success: true, status: 'SUCCESS' };
}

async function rejectWithdrawal(doc, req, reason) {
  const why = String(reason || '').trim().slice(0, 300);
  if (!why) throw new Error('Choose or enter a reason for rejecting');
  const history = [...(doc.history || []), { status: 'FAILED', at: new Date(), by: req.admin?.email, remark: why }];
  await Model.findByIdAndUpdate(doc._id, { status: 'REJECTED', reviewedAt: new Date(), history, rejectionReason: why, adminRemark: why, processedByEmail: req.admin?.email, processedAt: new Date() });
  await logAdminAction(req, `${doc.type === 'SELL' ? 'SELL' : 'WITHDRAWAL'}_REJECTED`, doc.type.toLowerCase(), doc._id, `Rejected ${fromDecimal128(doc.amount)} USDT: ${why}`);
  return { success: true, status: 'FAILED' };
}

// User Detail Endpoints
exports.getUserLedger = async (req, res) => {
  try {
    const id = req.params.id;
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const pageSize = Math.min(100, Math.max(1, parseInt(req.query.pageSize) || 20));
    const [user, total, entries] = await Promise.all([
      User.findById(id).select('walletBalance').lean(),
      WalletHistory.countDocuments({ userId: id }),
      WalletHistory.find({ userId: id }).sort({ createdAt: -1, _id: -1 }).skip((page - 1) * pageSize).take(pageSize + 1).lean()
    ]);
    if (!user) return res.status(404).json({ error: 'User not found' });

    const refIds = [...new Set(entries.map(e => e.referenceId).filter(Boolean))];
    const [deposits, sells, withdrawals] = refIds.length ? await Promise.all([
      Deposit.find({ userId: id, referenceId: { $in: refIds } }).select('_id referenceId').lean(),
      Sell.find({ userId: id, referenceId: { $in: refIds } }).select('_id referenceId network').lean(),
      Withdrawal.find({ userId: id, referenceId: { $in: refIds } }).select('_id referenceId network').lean()
    ]) : [[], [], []];
    const refMap = new Map();
    deposits.forEach(d => refMap.set(d.referenceId, { _id: unifiedId('deposit', d._id), type: 'DEPOSIT', kind: 'DEPOSIT', depositId: d.referenceId }));
    sells.forEach(s => refMap.set(s.referenceId, { _id: unifiedId('sell', s._id), type: 'SELL', kind: s.network === 'BANK' ? 'SELL' : 'WITHDRAW', network: s.network, depositId: s.referenceId }));
    withdrawals.forEach(w => refMap.set(w.referenceId, { _id: unifiedId('withdrawal', w._id), type: 'SELL', kind: 'WITHDRAW', network: w.network, depositId: w.referenceId }));

    const rows = entries.slice(0, pageSize).map((e, i) => {
      const signed = e.type === 'DEBIT' ? -Math.abs(fromDecimal128(e.amount)) : Math.abs(fromDecimal128(e.amount));
      const older = entries[i + 1];
      const gap = older ? fromDecimal128(e.balanceAfter) - signed - fromDecimal128(older.balanceAfter) : 0;
      return {
        _id: String(e._id), id: e._id, userId: String(e.userId), kind: e.kind || e.source || 'ADJUSTMENT',
        amount: signed, balanceAfter: fromDecimal128(e.balanceAfter),
        transactionId: e.referenceId ? refMap.get(e.referenceId) || null : null,
        fromUserId: null, category: e.category || null, note: e.note || e.remarks || null,
        actor: e.adminId || e.adminEmail ? { id: e.adminId, email: e.adminEmail, role: e.actorRole || 'admin' } : null,
        createdAt: e.createdAt, gapBefore: Math.abs(gap) > 1e-6 ? gap : 0
      };
    });
    const currentBalance = fromDecimal128(user.walletBalance);
    const lastPage = (page - 1) * pageSize + rows.length >= total;
    const oldest = lastPage ? rows[rows.length - 1] : null;
    return res.json({ rows, total, page, pageSize, currentBalance, openingBalance: oldest ? fromDecimal128(oldest.balanceAfter) - oldest.amount : null, unrecorded: page === 1 ? currentBalance - (rows[0]?.balanceAfter || currentBalance) : 0 });
  } catch (err) { console.error('Ledger error:', err); return res.status(500).json({ error: 'Server error' }); }
};

exports.getUserActivity = async (req, res) => {
  try {
    const id = req.params.id;
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const pageSize = Math.min(100, Math.max(1, parseInt(req.query.pageSize) || 20));
    const [deposits, sells, withdrawals] = await Promise.all([
      Deposit.find({ userId: id }).select('_id').limit(500).lean(),
      Sell.find({ userId: id }).select('_id').limit(500).lean(),
      Withdrawal.find({ userId: id }).select('_id').limit(500).lean()
    ]);
    const targets = [...deposits.map(d => unifiedId('deposit', d._id)), ...sells.map(s => unifiedId('sell', s._id)), ...withdrawals.map(w => unifiedId('withdrawal', w._id))];
    const targetIds = targets.length ? targets : ['__none__'];
    const where = { $or: [{ targetType: 'user', targetId: id }, { entityType: 'user', entityId: id }, { targetType: 'transaction', targetId: { $in: targetIds } }] };
    const [logs, total] = await Promise.all([
      AdminAuditLog.find(where).sort({ createdAt: -1, _id: -1 }).skip((page - 1) * pageSize).limit(pageSize).lean(),
      AdminAuditLog.countDocuments(where)
    ]);
    return res.json({ rows: logs.map(l => ({ _id: String(l._id), id: l._id, actorId: l.adminId ? String(l.adminId) : null, actorEmail: l.adminEmail, actorRole: l.actorRole || 'admin', action: l.action, targetType: l.targetType || l.entityType, targetId: l.targetId || (l.entityId != null ? String(l.entityId) : null), summary: l.summary || l.details || '', changes: l.changes, ip: l.ipAddress, createdAt: l.createdAt })), total, page, pageSize });
  } catch (err) { console.error('User activity error:', err); return res.status(500).json({ error: 'Server error' }); }
};

exports.getUserNotes = async (req, res) => {
  try {
    const id = req.params.id;
    const notes = await AdminAuditLog.find({ action: { $in: ['USER_NOTE_ADDED', 'USER_NOTE_DELETED'] }, $or: [{ entityType: 'user', entityId: id }, { targetType: 'user', targetId: id }] }).sort({ createdAt: -1, _id: -1 }).limit(200).lean();
    return res.json({ notes: notes.map(n => ({ _id: String(n._id), id: n._id, text: n.summary, author: { id: n.adminId, email: n.adminEmail, role: 'admin' }, createdAt: n.createdAt })) });
  } catch (err) { console.error('Notes list error:', err); return res.status(500).json({ error: 'Server error' }); }
};

exports.addUserNote = async (req, res) => {
  try {
    const id = req.params.id;
    const text = String(req.body?.text ?? '').trim();
    if (!text) return res.status(400).json({ error: 'Write a note first' });
    if (text.length > 2000) return res.status(400).json({ error: 'Note too long (max 2000 chars)' });
    const user = await User.findById(id).select('_id').lean();
    if (!user) return res.status(404).json({ error: 'User not found' });
    const note = await AdminAuditLog.create({ adminId: req.admin.id, adminEmail: req.admin.email, action: 'USER_NOTE_ADDED', entityType: 'user', entityId: id, targetType: 'user', targetId: id, summary: text, details: text });
    return res.status(201).json({ note: { _id: String(note._id), id: note._id, text: note.summary, author: { id: note.adminId, email: note.adminEmail, role: 'admin' }, createdAt: note.createdAt } });
  } catch (err) { console.error('Add note error:', err); return res.status(500).json({ error: 'Server error' }); }
};

exports.deleteUserNote = async (req, res) => {
  try {
    const id = req.params.id;
    const noteId = req.query.noteId;
    if (!noteId) return res.status(404).json({ error: 'Note not found' });
    const note = await AdminAuditLog.findOne({ _id: noteId, $or: [{ entityType: 'user', entityId: id }, { targetType: 'user', targetId: id }] });
    if (!note) return res.status(404).json({ error: 'Note not found' });
    await AdminAuditLog.deleteOne({ _id: noteId });
    return res.json({ success: true });
  } catch (err) { console.error('Delete note error:', err); return res.status(500).json({ error: 'Server error' }); }
};

exports.deleteBankCard = async (req, res) => {
  try {
    const { id, cardId } = req.params;
    const reason = String(req.body?.reason ?? '').trim().slice(0, 300);
    if (!reason) return res.status(400).json({ error: 'Give a reason for removing this bank account' });
    const card = await BankCard.findOne({ _id: cardId, userId: id });
    if (!card) return res.status(404).json({ error: 'Bank account not found' });
    await BankCard.deleteOne({ _id: cardId });
    if (card.isSelected) {
      const next = await BankCard.findOne({ userId: id }).sort({ createdAt: -1 });
      if (next) await BankCard.updateOne({ _id: next._id }, { isSelected: true });
    }
    await logAdminAction(req, 'USER_BANK_REMOVED', 'user', id, `Removed ${card.bankName || 'bank'} account ending ${String(card.accountNo).slice(-4)}: ${reason}`);
    return res.json({ success: true });
  } catch (err) { console.error('Delete bank card error:', err); return res.status(500).json({ error: 'Server error' }); }
};

exports.updateUserStatus = async (req, res) => {
  try {
    const id = req.params.id;
    const status = String(req.body?.status || '').toUpperCase();
    const reason = String(req.body?.reason || '').trim().slice(0, 300);
    if (!['ACTIVE', 'SUSPENDED'].includes(status)) return res.status(400).json({ error: 'Unknown status' });
    if (status === 'SUSPENDED' && !reason) return res.status(400).json({ error: 'Give a reason for suspending' });
    const user = await User.findById(id);
    if (!user) return res.status(404).json({ error: 'User not found' });
    if (user.status === status) return res.status(409).json({ error: status === 'SUSPENDED' ? 'Already suspended' : 'Already active' });
    await User.findByIdAndUpdate(id, status === 'SUSPENDED' ? { status, suspensionReason: reason, suspendedAt: new Date(), suspendedBy: req.admin?.email, tokensValidFrom: new Date() } : { status: 'ACTIVE', suspensionReason: null, suspendedAt: null, suspendedBy: null });
    await logAdminAction(req, status === 'SUSPENDED' ? 'USER_SUSPENDED' : 'USER_REACTIVATED', 'user', id, `${status === 'SUSPENDED' ? 'Suspended' : 'Reactivated'} user${reason ? ': ' + reason : ''}`);
    return res.json({ success: true, status: user.status, suspension: status === 'SUSPENDED' ? { reason, at: new Date(), by: req.admin?.email } : null });
  } catch (err) { return res.status(500).json({ error: 'Failed to change user status' }); }
};

// Adjust User Wallet
exports.adjustUserWallet = async (req, res) => {
  try {
    const userId = req.body?.userId;
    const type = String(req.body?.type || '').toUpperCase();
    const amount = Math.round(Number(req.body?.amount) * 1e6) / 1e6;
    const category = String(req.body?.category || '');
    const note = String(req.body?.note ?? '').trim().slice(0, 300);
    const reasons = { BONUS: { label: 'Bonus or promotion', user: 'Bonus' }, MISSED_DEPOSIT: { label: 'Deposit not credited', user: 'Deposit credit' }, REFUND: { label: 'Refund', user: 'Refund' }, CORRECTION: { label: 'Correcting a mistake', user: 'Balance correction' }, REVERSAL: { label: 'Reversing wrong credit', user: 'Balance correction' }, OTHER: { label: 'Other', user: 'Balance adjustment' } };
    const reason = reasons[category];
    if (!userId || !['CREDIT', 'DEBIT'].includes(type)) return res.status(400).json({ error: 'Missing required fields' });
    if (!reason) return res.status(400).json({ error: 'Choose a reason' });
    if (category === 'OTHER' && !note) return res.status(400).json({ error: 'Explain the adjustment' });
    if (!Number.isFinite(amount) || amount <= 0 || amount > 1e7) return res.status(400).json({ error: 'Invalid amount' });
    const user = await User.findById(userId).select('phone email walletBalance').lean();
    if (!user) return res.status(404).json({ error: 'User not found' });

    const result = await User.findByIdAndUpdate(userId, { $inc: { walletBalance: type === 'CREDIT' ? amount : -amount } }, { new: true });
    const balanceBefore = fromDecimal128(user.walletBalance);
    const balanceAfter = fromDecimal128(result.walletBalance);
    await WalletHistory.create({ userId, type, source: 'ADJUSTMENT', kind: 'ADJUSTMENT', category, note: note || null, amount: toDecimal128(amount), balanceBefore, balanceAfter, remarks: reason.user, adminId: req.admin.id, adminEmail: req.admin.email });
    await logAdminAction(req, 'WALLET_ADJUSTED', 'user', userId, `${type === 'CREDIT' ? 'Credited' : 'Debited'} ${amount} USDT · ${reason.label}${note ? ': ' + note : ''}`);
    return res.json({ success: true, newBalance: balanceAfter });
  } catch (err) { return res.status(500).json({ error: 'Internal Server Error' }); }
};

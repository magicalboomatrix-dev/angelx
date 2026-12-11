const Deposit = require('../models/Deposit');
const Sell = require('../models/Sell');
const Withdrawal = require('../models/Withdrawal');
const SystemSetting = require('../models/SystemSetting');
const { fromDecimal128 } = require('../utils/mongoose');

async function getRate() {
  const s = await SystemSetting.findOne({ key: 'usdt_rate' }).lean();
  return s ? parseFloat(s.value) : 102;
}

exports.getAllHistory = async (req, res) => {
  try {
    const userId = req.user.id;
    const limit = parseInt(req.query.limit) || 50;
    const rate = await getRate();

    const [deposits, sells, withdrawals] = await Promise.all([
      Deposit.find({ userId }).sort({ createdAt: -1 }).limit(limit).lean(),
      Sell.find({ userId }).sort({ createdAt: -1 }).limit(limit).lean(),
      Withdrawal.find({ userId }).sort({ createdAt: -1 }).limit(limit).lean(),
    ]);

    const history = [
      ...deposits.map(d => ({
        id: String(d._id), type: 'DEPOSIT', amount: fromDecimal128(d.amount), rate,
        status: d.status === 'APPROVED' ? 'SUCCESS' : d.status === 'REJECTED' ? 'FAILED' : d.status,
        currency: 'USDT', network: d.network, referenceId: d.referenceId, createdAt: d.createdAt, reviewedAt: d.reviewedAt,
        address: '', adminRemark: d.adminRemark,
      })),
      ...sells.map(s => ({
        id: String(s._id), type: 'SELL', amount: fromDecimal128(s.amount), rate,
        status: s.status === 'APPROVED' ? 'SUCCESS' : s.status === 'REJECTED' ? 'FAILED' : s.status,
        paymentMethod: s.paymentMethod, network: s.network || 'BANK', referenceId: s.referenceId, createdAt: s.createdAt, reviewedAt: s.reviewedAt,
        address: s.accountNo || '', accountNo: s.accountNo || '', ifsc: s.ifsc || '', payeeName: s.payeeName || '', bankName: s.bankName || '', adminRemark: s.adminRemark,
      })),
      ...withdrawals.map(w => ({
        id: String(w._id), type: 'WITHDRAW', amount: fromDecimal128(w.amount), rate,
        status: w.status === 'APPROVED' ? 'SUCCESS' : w.status === 'REJECTED' ? 'FAILED' : w.status,
        currency: w.currency, network: w.network, referenceId: w.referenceId, createdAt: w.createdAt, reviewedAt: w.reviewedAt,
        address: w.walletAddress || '', adminRemark: w.adminRemark,
      })),
    ];

    history.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    return res.json({ history });
  } catch (err) { console.error('Get history error:', err); return res.status(500).json({ error: 'Failed to fetch history' }); }
};

exports.getStatements = async (req, res) => {
  try {
    const userId = req.user.id;
    const limit = parseInt(req.query.limit) || 100;
    const [deposits, sells, withdrawals] = await Promise.all([
      Deposit.find({ userId }).sort({ createdAt: -1 }).limit(limit).lean(),
      Sell.find({ userId }).sort({ createdAt: -1 }).limit(limit).lean(),
      Withdrawal.find({ userId }).sort({ createdAt: -1 }).limit(limit).lean(),
    ]);

    const statements = [
      ...deposits.map(d => ({ id: String(d._id), type: 'DEPOSIT', amount: fromDecimal128(d.amount), currency: 'USDT', status: d.status === 'APPROVED' ? 'SUCCESS' : d.status === 'REJECTED' ? 'FAILED' : d.status, createdAt: d.createdAt, referenceId: d.referenceId })),
      ...sells.map(s => ({ id: String(s._id), type: 'SELL', amount: fromDecimal128(s.amount), paymentMethod: s.paymentMethod, status: s.status === 'APPROVED' ? 'SUCCESS' : s.status === 'REJECTED' ? 'FAILED' : s.status, createdAt: s.createdAt, referenceId: s.referenceId })),
      ...withdrawals.map(w => ({ id: String(w._id), type: 'WITHDRAW', amount: fromDecimal128(w.amount), currency: w.currency, status: w.status === 'APPROVED' ? 'SUCCESS' : w.status === 'REJECTED' ? 'FAILED' : w.status, createdAt: w.createdAt, referenceId: w.referenceId })),
    ];

    statements.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    return res.json({ statements });
  } catch (err) { console.error('Get statements error:', err); return res.status(500).json({ error: 'Failed to fetch statements' }); }
};
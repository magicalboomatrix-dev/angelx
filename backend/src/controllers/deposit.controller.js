const Deposit = require('../models/Deposit');
const SystemSetting = require('../models/SystemSetting');
const { generateReferenceId } = require('../utils/helpers');
const { toDecimal128, fromDecimal128 } = require('../utils/mongoose');
const { verifyWalletIntegrity } = require('../utils/walletSecurity');

async function loadWalletSettings() {
  const settings = await SystemSetting.find({
    key: { $in: ['trc20_wallet_address', 'trc20_qr_url', 'bep20_wallet_address', 'bep20_qr_url', 'wallet_seal'] }
  }).lean();
  const map = {};
  settings.forEach(s => { map[s.key] = s.value; });
  let walletSeal = null;
  if (map.wallet_seal) {
    try { walletSeal = JSON.parse(map.wallet_seal); } catch { walletSeal = null; }
  }
  return {
    trc20Address: map.trc20_wallet_address || '',
    erc20Address: map.bep20_wallet_address || '',
    trc20QrUrl: map.trc20_qr_url || '',
    erc20QrUrl: map.bep20_qr_url || '',
    walletSeal,
    map,
  };
}

// Deposits pause when wallet addresses exist but don't carry a valid
// authenticator seal (missing seal after a DB migration, or tampered values).
// Unset wallets (nothing configured) are not paused, they just serve empty addresses.
function depositsPaused(walletSettings) {
  return !verifyWalletIntegrity(walletSettings).valid;
}
const PAUSED_MESSAGE = 'Deposits are temporarily paused. Please contact support.';

exports.createDeposit = async (req, res) => {
  try {
    const walletSettings = await loadWalletSettings();
    if (depositsPaused(walletSettings)) {
      return res.status(503).json({ error: PAUSED_MESSAGE, depositsPaused: true });
    }

    const { amount, network, txHash, txid, depositId } = req.body;
    const finalTxHash = txHash || txid;

    if (!amount || isNaN(parseFloat(amount))) {
      return res.status(400).json({ error: 'Valid amount is required' });
    }

    const parsedAmount = parseFloat(amount);

    const minDepositSetting = await SystemSetting.findOne({ key: 'min_deposit' });
    const minDeposit = minDepositSetting ? parseFloat(minDepositSetting.value) : 100;

    if (parsedAmount < minDeposit) {
      return res.status(400).json({ error: `Minimum deposit is ${minDeposit} USDT` });
    }

    const referenceId = generateReferenceId('DEP');

    const deposit = await Deposit.create({
      userId: req.user.id,
      amount: toDecimal128(parsedAmount),
      network: network || 'TRC20',
      txHash: finalTxHash || null,
      depositId: depositId || null,
      referenceId,
      status: 'PENDING',
    });

    return res.json({ message: 'Deposit submitted successfully', deposit });
  } catch (err) {
    console.error('Create deposit error:', err);
    return res.status(500).json({ error: 'Failed to submit deposit' });
  }
};

exports.getDepositHistory = async (req, res) => {
  try {
    const limit = parseInt(req.query.limit) || 50;
    const deposits = await Deposit.find({ userId: req.user.id })
      .sort({ createdAt: -1 })
      .limit(limit)
      .select('amount network status txHash referenceId adminRemark createdAt reviewedAt')
      .lean();

    return res.json({
      history: deposits.map(d => ({ ...d, amount: fromDecimal128(d.amount), currency: 'USDT' })),
    });
  } catch (err) {
    console.error('Get deposit history error:', err);
    return res.status(500).json({ error: 'Failed to fetch deposit history' });
  }
};

exports.getDepositInfo = async (req, res) => {
  try {
    const walletSettings = await loadWalletSettings();
    if (depositsPaused(walletSettings)) {
      return res.status(503).json({ error: PAUSED_MESSAGE, depositsPaused: true });
    }

    const settingsMap = walletSettings.map;
    return res.json({
      TRC20: { address: settingsMap.trc20_wallet_address || '', qrUrl: settingsMap.trc20_qr_url || '/images/trc20.png' },
      BEP20: { address: settingsMap.bep20_wallet_address || '', qrUrl: settingsMap.bep20_qr_url || '/images/bep20.jpg' },
    });
  } catch (err) {
    console.error('Get deposit info error:', err);
    return res.status(500).json({ error: 'Failed to fetch deposit info' });
  }
};
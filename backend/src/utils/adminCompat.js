const prisma = require('../config/database');

const IST_OFFSET = '+05:30';
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

const round6 = (value) => Math.round(Number(value || 0) * 1e6) / 1e6;

// ── Money / status mapping ────────────────────────────────────────────────
// AngelX stores APPROVED/REJECTED; the coin admin UI speaks SUCCESS/FAILED.
function coinStatus(status) {
  if (status === 'APPROVED') return 'SUCCESS';
  if (status === 'REJECTED') return 'FAILED';
  return status || 'PENDING';
}

function internalStatuses(value) {
  return String(value || '')
    .split(',')
    .map((status) => status.trim().toUpperCase())
    .filter(Boolean)
    .map((status) => {
      if (status === 'SUCCESS') return 'APPROVED';
      if (status === 'FAILED') return 'REJECTED';
      return status;
    });
}

function unifiedId(kind, id) {
  return `${kind}-${id}`;
}

function parseRequestId(raw) {
  const match = /^(deposit|sell|withdrawal)-(\d+)$/.exec(String(raw || ''));
  if (!match) return null;
  return { kind: match[1], id: Number.parseInt(match[2], 10) };
}

function actorRef(admin) {
  if (!admin) return null;
  return { id: admin.id, email: admin.email, role: admin.role || 'admin' };
}

function actorFromFields(id, email) {
  if (!id && !email) return null;
  return { id: id || null, email: email || '', role: 'admin' };
}

function historyEntry(status, admin, note) {
  return {
    status,
    at: new Date().toISOString(),
    ...(admin ? { by: actorRef(admin) } : {}),
    ...(note ? { note } : {}),
  };
}

function asHistory(value) {
  return Array.isArray(value) ? value : [];
}

// ── User mapping ──────────────────────────────────────────────────────────
function suspensionOf(user) {
  if (!user?.suspensionReason && !user?.suspendedAt) return null;
  return {
    reason: user.suspensionReason || '',
    at: user.suspendedAt || null,
    by: user.suspendedBy ? { email: user.suspendedBy } : null,
  };
}

function coinUser(user) {
  if (!user) return null;
  return {
    _id: String(user.id),
    id: String(user.id),
    fullName: user.fullName || null,
    mobile: user.phone || null,
    email: user.email || null,
    status: user.status || 'ACTIVE',
    suspension: suspensionOf(user),
    referralCode: user.referralCode || null,
    walletBalance: round6(user.walletBalance),
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
  };
}

// ── Transaction mapping ───────────────────────────────────────────────────
function bankDetailsOf(row) {
  if (!row?.accountNo && !row?.ifsc && !row?.payeeName) return null;
  return {
    accountNo: row.accountNo || '',
    ifsc: row.ifsc || '',
    payeeName: row.payeeName || '',
    bankName: row.bankName || '',
    paymentMethod: row.paymentMethod || '',
  };
}

function mapDeposit(row) {
  const status = coinStatus(row.status);
  return {
    _id: unifiedId('deposit', row.id),
    userId: String(row.userId),
    type: 'DEPOSIT',
    kind: 'DEPOSIT',
    amount: round6(row.amount),
    fee: round6(row.fee),
    netAmount: row.netAmount == null ? null : round6(row.netAmount),
    currency: 'USDT',
    network: row.network || null,
    address: row.address || null,
    txnId: row.txHash || null,
    depositId: row.referenceId,
    payoutRef: null,
    status,
    description: row.description || row.adminRemark || null,
    rejectionReason: row.rejectionReason || (status === 'FAILED' ? row.adminRemark : null) || null,
    bankDetails: null,
    claimedBy: actorFromFields(row.claimedById, row.claimedByEmail),
    claimedAt: row.claimedAt,
    processedBy: actorFromFields(row.processedById, row.processedByEmail),
    processedAt: row.processedAt || row.reviewedAt || null,
    reversedAt: row.reversedAt || null,
    reversedBy: row.reversedByEmail || null,
    reversal: row.reversalReason ? { reason: row.reversalReason, at: row.reversedAt || null } : null,
    history: asHistory(row.history),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    user: row.user ? coinUser(row.user) : null,
  };
}

function mapSell(row) {
  const status = coinStatus(row.status);
  return {
    _id: unifiedId('sell', row.id),
    userId: String(row.userId),
    type: 'SELL',
    kind: 'SELL',
    amount: round6(row.amount),
    fee: round6(row.fee),
    netAmount: row.netAmount == null ? null : round6(row.netAmount),
    rate: row.rate == null ? null : Number(row.rate),
    inrAmount: row.inrAmount == null ? null : round6(row.inrAmount),
    currency: 'USDT',
    network: row.network || 'BANK',
    address: null,
    txnId: null,
    depositId: row.referenceId,
    payoutRef: row.payoutRef || null,
    status,
    description: row.adminRemark || null,
    rejectionReason: row.rejectionReason || (status === 'FAILED' ? row.adminRemark : null) || null,
    bankDetails: bankDetailsOf(row),
    claimedBy: actorFromFields(row.claimedById, row.claimedByEmail),
    claimedAt: row.claimedAt,
    processedBy: actorFromFields(row.processedById, row.processedByEmail),
    processedAt: row.processedAt || row.reviewedAt || null,
    history: asHistory(row.history),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    user: row.user ? coinUser(row.user) : null,
  };
}

function mapWithdrawal(row) {
  const status = coinStatus(row.status);
  return {
    _id: unifiedId('withdrawal', row.id),
    userId: String(row.userId),
    type: 'SELL',
    kind: 'WITHDRAW',
    amount: round6(row.amount),
    fee: round6(row.fee),
    netAmount: row.netAmount == null ? null : round6(row.netAmount),
    rate: null,
    inrAmount: null,
    currency: row.currency || 'USDT',
    network: row.network || 'TRC20',
    address: row.walletAddress || null,
    txnId: null,
    depositId: row.referenceId,
    payoutRef: row.payoutRef || null,
    status,
    description: row.adminRemark || null,
    rejectionReason: row.rejectionReason || (status === 'FAILED' ? row.adminRemark : null) || null,
    bankDetails: null,
    claimedBy: actorFromFields(row.claimedById, row.claimedByEmail),
    claimedAt: row.claimedAt,
    processedBy: actorFromFields(row.processedById, row.processedByEmail),
    processedAt: row.processedAt || row.reviewedAt || null,
    history: asHistory(row.history),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    user: row.user ? coinUser(row.user) : null,
  };
}

function mapWalletAdjustment(row) {
  const credit = row.type === 'CREDIT';
  return {
    _id: unifiedId('adjustment', row.id),
    userId: String(row.userId),
    type: credit ? 'ADMIN_CREDIT' : 'ADMIN_DEBIT',
    kind: credit ? 'ADMIN_CREDIT' : 'ADMIN_DEBIT',
    amount: round6(row.amount),
    fee: 0,
    netAmount: null,
    currency: 'USDT',
    network: null,
    address: null,
    txnId: null,
    depositId: row.referenceId || `ADJ-${row.id}`,
    payoutRef: null,
    status: 'COMPLETED',
    description: row.remarks || row.note || null,
    rejectionReason: null,
    bankDetails: null,
    claimedBy: null,
    claimedAt: null,
    processedBy: actorFromFields(row.adminId, row.adminEmail),
    processedAt: row.createdAt,
    history: [],
    createdAt: row.createdAt,
    updatedAt: row.createdAt,
    user: row.user ? coinUser(row.user) : null,
  };
}

function buildTimeline(request) {
  const submitted = { status: 'SUBMITTED', at: request.createdAt };
  const history = asHistory(request.history);
  if (history.length) return [submitted, ...history];
  if (request.status === 'PENDING') return [submitted];
  return [submitted, {
    status: request.status,
    at: request.processedAt || request.updatedAt,
    by: request.processedBy || undefined,
    note: request.description || request.rejectionReason || undefined,
  }];
}

// ── Lists / dates / CSV ───────────────────────────────────────────────────
function parseDateRange(query) {
  const range = {};
  const from = String(query.from || '');
  const to = String(query.to || '');
  if (/^\d{4}-\d{2}-\d{2}$/.test(from)) range.gte = new Date(`${from}T00:00:00.000${IST_OFFSET}`);
  if (/^\d{4}-\d{2}-\d{2}$/.test(to)) range.lte = new Date(`${to}T23:59:59.999${IST_OFFSET}`);
  return Object.keys(range).length ? range : null;
}

function parseListParams(query, { sortable = ['createdAt'], defaultSort = '-createdAt', maxPageSize = 100 } = {}) {
  const page = Math.max(1, Number.parseInt(query.page, 10) || 1);
  const pageSize = Math.min(maxPageSize, Math.max(1, Number.parseInt(query.pageSize, 10) || 20));
  const requested = String(query.sort || defaultSort);
  const desc = requested.startsWith('-');
  const key = requested.replace(/^-/, '');
  const sortKey = sortable.includes(key) ? key : defaultSort.replace(/^-/, '');
  const sortDesc = sortable.includes(key) ? desc : defaultSort.startsWith('-');
  return {
    page,
    pageSize,
    skip: (page - 1) * pageSize,
    sortKey,
    sortDesc,
    q: String(query.q || '').trim().slice(0, 100),
    dateRange: parseDateRange(query),
    csv: String(query.format || '') === 'csv',
  };
}

function csvCell(value) {
  if (value == null) return '';
  let text = value instanceof Date ? value.toISOString() : String(value);
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function toCsv(columns, rows) {
  const header = columns.map((column) => csvCell(column.label)).join(',');
  const lines = rows.map((row) => columns.map((column) => csvCell(column.value(row))).join(','));
  return [header, ...lines].join('\r\n');
}

function sendCsv(res, filename, columns, rows) {
  const csv = toCsv(columns, rows);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.setHeader('Cache-Control', 'no-store');
  return res.send(`\ufeff${csv}`);
}

// ── Wallet snapshot ───────────────────────────────────────────────────────
async function walletSnapshot(userId) {
  const [user, deposited, sold, withdrawn, openSells, openWithdrawals] = await Promise.all([
    prisma.user.findUnique({ where: { id: userId }, select: { walletBalance: true } }),
    prisma.deposit.aggregate({ where: { userId, status: 'APPROVED' }, _sum: { amount: true } }),
    prisma.sell.aggregate({ where: { userId, status: 'APPROVED' }, _sum: { amount: true } }),
    prisma.withdrawal.aggregate({ where: { userId, status: 'APPROVED' }, _sum: { amount: true } }),
    prisma.sell.aggregate({ where: { userId, status: { in: ['PENDING', 'PROCESSING'] } }, _sum: { amount: true } }),
    prisma.withdrawal.aggregate({ where: { userId, status: { in: ['PENDING', 'PROCESSING'] } }, _sum: { amount: true } }),
  ]);
  const balance = Number(user?.walletBalance || 0);
  const locked = Number(openSells._sum.amount || 0) + Number(openWithdrawals._sum.amount || 0);
  return {
    usdtAvailable: Math.max(0, round6(balance - locked)),
    usdtDeposited: round6(deposited._sum.amount || 0),
    usdtWithdrawn: round6(Number(sold._sum.amount || 0) + Number(withdrawn._sum.amount || 0)),
  };
}

// ── Settings ──────────────────────────────────────────────────────────────
const SETTINGS_DEFAULTS = {
  rate: 102,
  rateTiers: [
    { minAmount: 980.4, bonus: 0.25 },
    { minAmount: 1960.79, bonus: 0.5 },
    { minAmount: 2941.18, bonus: 1 },
    { minAmount: 4901.97, bonus: 1.5 },
  ],
  withdrawMin: 50,
  withdrawMax: 0,
  withdrawFee: 0,
  withdrawFeePercent: 0,
  depositMin: 100,
  trc20Address: '',
  erc20Address: '',
  trc20QrUrl: '',
  erc20QrUrl: '',
  referralLevel1: 0.1,
  referralLevel2: 0.03,
  referralLevel3: 0.02,
  referralLevel4: 0.01,
  referralLevel5: 0.01,
  moderatorAmountLimit: 500,
  agentMaxCommission: 10,
  agentHoldDays: 7,
  agentWithdrawMin: 10,
  agentWithdrawMax: 0,
  wazirxAvg: 90.69,
  wazirxMin: 90.69,
  wazirxMax: 90.76,
  binanceAvg: 94.34,
  binanceMin: 94.99,
  binanceMax: 96.2,
  supportUrl: '',
  apkUrl: '',
  businessUrl: '',
  appVersion: 'v1.0.0',
  tickers: [],
  walletSeal: null,
};

// Rich admin setting name -> AngelX SystemSetting key.
const SETTING_KEYS = {
  rate: 'usdt_rate',
  depositMin: 'min_deposit',
  withdrawMin: 'min_withdrawal',
  withdrawMax: 'max_withdrawal',
  withdrawFee: 'withdrawal_fee',
  withdrawFeePercent: 'withdrawal_fee_percent',
  trc20Address: 'trc20_wallet_address',
  trc20QrUrl: 'trc20_qr_url',
  // The user app calls the EVM network BEP20; the admin panel's coin-shaped field is ERC20.
  erc20Address: 'bep20_wallet_address',
  erc20QrUrl: 'bep20_qr_url',
  supportUrl: 'support_link',
  apkUrl: 'apk_url',
  businessUrl: 'business_link',
  appVersion: 'app_version',
  tickers: 'tickers',
  rateTiers: 'rate_tiers',
  referralLevel1: 'referral_level_1',
  referralLevel2: 'referral_level_2',
  referralLevel3: 'referral_level_3',
  referralLevel4: 'referral_level_4',
  referralLevel5: 'referral_level_5',
  moderatorAmountLimit: 'moderator_amount_limit',
  agentMaxCommission: 'agent_max_commission',
  agentHoldDays: 'agent_hold_days',
  agentWithdrawMin: 'agent_withdraw_min',
  agentWithdrawMax: 'agent_withdraw_max',
  wazirxAvg: 'wazirx_avg',
  wazirxMin: 'wazirx_min',
  wazirxMax: 'wazirx_max',
  binanceAvg: 'binance_avg',
  binanceMin: 'binance_min',
  binanceMax: 'binance_max',
  walletSeal: 'wallet_seal',
};

const JSON_SETTINGS = new Set(['rateTiers', 'tickers', 'walletSeal']);
const NUMBER_SETTINGS = new Set([
  'rate', 'depositMin', 'withdrawMin', 'withdrawMax', 'withdrawFee', 'withdrawFeePercent',
  'referralLevel1', 'referralLevel2', 'referralLevel3', 'referralLevel4', 'referralLevel5',
  'moderatorAmountLimit', 'agentMaxCommission', 'agentHoldDays', 'agentWithdrawMin', 'agentWithdrawMax',
  'wazirxAvg', 'wazirxMin', 'wazirxMax', 'binanceAvg', 'binanceMin', 'binanceMax',
]);

function parseJsonSetting(value, fallback) {
  if (value == null || value === '') return fallback;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

async function loadSettings() {
  const rows = await prisma.systemSetting.findMany();
  const stored = Object.fromEntries(rows.map((row) => [row.key, row.value]));
  const settings = { ...SETTINGS_DEFAULTS };
  for (const [field, key] of Object.entries(SETTING_KEYS)) {
    if (!(key in stored)) continue;
    if (JSON_SETTINGS.has(field)) settings[field] = parseJsonSetting(stored[key], SETTINGS_DEFAULTS[field]);
    else if (NUMBER_SETTINGS.has(field)) {
      const value = Number(stored[key]);
      if (Number.isFinite(value)) settings[field] = value;
    } else {
      settings[field] = stored[key];
    }
  }
  return settings;
}

function serializeSetting(field, value) {
  if (JSON_SETTINGS.has(field)) return JSON.stringify(value ?? null);
  return String(value ?? '');
}

async function persistSettings(patch) {
  const writes = Object.entries(patch).map(([field, value]) => {
    const key = SETTING_KEYS[field];
    if (!key) return null;
    return prisma.systemSetting.upsert({
      where: { key },
      update: { value: serializeSetting(field, value) },
      create: { key, value: serializeSetting(field, value) },
    });
  }).filter(Boolean);
  if (writes.length) await prisma.$transaction(writes);
}

class InvalidSetting extends Error {}

const settingNumber = (min, message, max = Infinity) => (value) => {
  const number = value == null || (typeof value === 'string' && !value.trim()) ? NaN : Number(value);
  if (!Number.isFinite(number) || number < min || number > max) throw new InvalidSetting(message);
  return number;
};
const settingPercent = (level) => settingNumber(0, `Referral level ${level} must be between 0 and 100`, 100);
const settingPrice = (label) => settingNumber(0, `${label} must be 0 or more`);
const safeUrl = (value) => {
  const url = String(value || '').trim();
  return url && (/^https?:\/\//i.test(url) || url.startsWith('/')) ? url : null;
};
const optionalUrl = (label) => (value) => {
  if (!String(value ?? '').trim()) return '';
  const url = safeUrl(value);
  if (!url) throw new InvalidSetting(`${label} must be a valid http(s) URL`);
  return url;
};
const walletAddress = (label, pattern) => (value) => {
  const address = String(value ?? '').trim();
  if (!address) return '';
  if (!pattern.test(address)) throw new InvalidSetting(`That doesn't look like a valid ${label} address`);
  return address;
};
const qrImage = (value) => {
  const qr = String(value ?? '').trim();
  if (qr.length > 1024 * 1024) throw new InvalidSetting('QR code images must be under 1 MB');
  if (qr && !/^data:image\//.test(qr) && !safeUrl(qr)) throw new InvalidSetting('QR code must be an image');
  return qr;
};

const SETTING_CLEANERS = {
  rate: settingNumber(Number.MIN_VALUE, 'Exchange rate must be above 0'),
  depositMin: settingNumber(0, 'Minimum deposit cannot be negative'),
  withdrawMin: settingNumber(0, 'Minimum withdrawal cannot be negative'),
  withdrawMax: settingNumber(0, 'Maximum withdrawal cannot be negative'),
  withdrawFee: settingNumber(0, 'Withdrawal fee cannot be negative'),
  withdrawFeePercent: settingNumber(0, 'Withdrawal fee percentage must be between 0 and 100', 100),
  moderatorAmountLimit: settingNumber(0, 'Moderator amount limit must be 0 or more'),
  agentMaxCommission: settingNumber(0, 'Highest agent commission must be between 0 and 100', 100),
  agentHoldDays: settingNumber(0, 'Hold days must be between 0 and 365', 365),
  agentWithdrawMin: settingNumber(0, 'Minimum agent withdrawal cannot be negative'),
  agentWithdrawMax: settingNumber(0, 'Maximum agent withdrawal cannot be negative'),
  referralLevel1: settingPercent(1),
  referralLevel2: settingPercent(2),
  referralLevel3: settingPercent(3),
  referralLevel4: settingPercent(4),
  referralLevel5: settingPercent(5),
  wazirxAvg: settingPrice('WazirX average'),
  wazirxMin: settingPrice('WazirX minimum'),
  wazirxMax: settingPrice('WazirX maximum'),
  binanceAvg: settingPrice('Binance average'),
  binanceMin: settingPrice('Binance minimum'),
  binanceMax: settingPrice('Binance maximum'),
  trc20Address: walletAddress('TRC20', /^T[1-9A-HJ-NP-Za-km-z]{33}$/),
  erc20Address: walletAddress('ERC20', /^0x[0-9a-fA-F]{40}$/),
  trc20QrUrl: qrImage,
  erc20QrUrl: qrImage,
  supportUrl: optionalUrl('Customer support link'),
  apkUrl: optionalUrl('APK link'),
  businessUrl: optionalUrl('Business cooperation link'),
  appVersion: (value) => String(value ?? '').trim(),
  tickers: (value) => {
    if (!Array.isArray(value)) throw new InvalidSetting('Invalid tickers');
    return value
      .map((ticker) => ({
        pair: String(ticker?.pair || '').trim(),
        price: String(ticker?.price || '').trim(),
        change: String(ticker?.change || '').trim(),
      }))
      .filter((ticker) => ticker.pair);
  },
  rateTiers: (value) => {
    if (!Array.isArray(value)) throw new InvalidSetting('Invalid rate tiers');
    const tiers = value.map((tier) => ({
      minAmount: Number.parseFloat(tier?.minAmount),
      bonus: Number.parseFloat(tier?.bonus),
    }));
    if (tiers.some((tier) => !(tier.minAmount > 0) || Number.isNaN(tier.bonus) || tier.bonus < 0)) {
      throw new InvalidSetting('Each rate tier needs a minimum amount above 0 and a bonus of 0 or more');
    }
    return tiers.sort((left, right) => left.minAmount - right.minAmount);
  },
};

function cleanSettingsPatch(body) {
  const patch = {};
  try {
    for (const [field, clean] of Object.entries(SETTING_CLEANERS)) {
      if (Object.prototype.hasOwnProperty.call(body, field)) patch[field] = clean(body[field]);
    }
  } catch (err) {
    if (err instanceof InvalidSetting) {
      const error = new Error(err.message);
      error.statusCode = 400;
      throw error;
    }
    throw err;
  }
  return patch;
}

const WALLET_FORMATS = {
  trc20Address: { pattern: /^T[1-9A-HJ-NP-Za-km-z]{33}$/, label: 'TRC20', qr: 'trc20QrUrl' },
  erc20Address: { pattern: /^0x[0-9a-fA-F]{40}$/, label: 'ERC20', qr: 'erc20QrUrl' },
};

function checkWallets(update, current) {
  for (const [field, { pattern, label, qr }] of Object.entries(WALLET_FORMATS)) {
    if (!(field in update) || String(update[field]) === String(current[field] ?? '')) continue;
    if (!String(update[field] ?? '').trim()) continue;
    if (!pattern.test(update[field])) {
      const error = new Error(`That doesn't look like a valid ${label} address`);
      error.statusCode = 400;
      throw error;
    }
    const nextQr = qr in update ? update[qr] : current[qr];
    if (current[field] && nextQr && String(nextQr) === String(current[qr] ?? '')) {
      const error = new Error(`Upload a new ${label} QR code or remove the old one: it still shows the previous address`);
      error.statusCode = 400;
      throw error;
    }
  }
}

function diffSettings(before, after, fields) {
  const show = (value) => {
    if (typeof value === 'string' && value.startsWith('data:')) return '[uploaded image]';
    if (typeof value === 'string' && value.length > 200) return `${value.slice(0, 200)}…`;
    return value ?? null;
  };
  const changes = {};
  for (const field of fields) {
    if (JSON.stringify(before?.[field] ?? null) !== JSON.stringify(after?.[field] ?? null)) {
      changes[field] = { from: show(before?.[field]), to: show(after?.[field]) };
    }
  }
  return changes;
}

const RISKY_SETTINGS = [
  'rate', 'rateTiers',
  'withdrawMin', 'withdrawMax', 'withdrawFee', 'withdrawFeePercent',
  'trc20Address', 'erc20Address', 'trc20QrUrl', 'erc20QrUrl',
  'referralLevel1', 'referralLevel2', 'referralLevel3', 'referralLevel4', 'referralLevel5',
  'agentMaxCommission', 'agentHoldDays', 'agentWithdrawMin', 'agentWithdrawMax',
];

module.exports = {
  IST_OFFSET,
  HOUR,
  DAY,
  round6,
  coinStatus,
  internalStatuses,
  unifiedId,
  parseRequestId,
  actorRef,
  actorFromFields,
  historyEntry,
  asHistory,
  coinUser,
  mapDeposit,
  mapSell,
  mapWithdrawal,
  mapWalletAdjustment,
  buildTimeline,
  parseDateRange,
  parseListParams,
  toCsv,
  sendCsv,
  walletSnapshot,
  SETTINGS_DEFAULTS,
  SETTING_KEYS,
  RISKY_SETTINGS,
  loadSettings,
  persistSettings,
  cleanSettingsPatch,
  checkWallets,
  diffSettings,
  InvalidSetting,
};

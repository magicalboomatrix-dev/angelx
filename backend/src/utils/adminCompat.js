// Pure settings helpers for the admin panel (validation, defaults, key mapping).
// Data access lives in admin.controller.js (loadSettingsRich/persistSettingsRich).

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
  SETTINGS_DEFAULTS,
  SETTING_KEYS,
  RISKY_SETTINGS,
  cleanSettingsPatch,
  checkWallets,
  diffSettings,
};

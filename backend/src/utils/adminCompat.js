// Pure settings helpers for the admin panel (validation, defaults, key mapping).
// Data access lives in admin.controller.js (loadSettingsRich/persistSettingsRich).
// Only fields actually read by backend logic or the user app are kept here:
// rate, deposit/minimums, wallet addresses+QRs, support link, and the wallet seal.

const SETTINGS_DEFAULTS = {
  rate: 102,
  withdrawMin: 50,
  depositMin: 100,
  trc20Address: '',
  erc20Address: '',
  trc20QrUrl: '',
  erc20QrUrl: '',
  supportUrl: '',
  walletSeal: null,
};

// Rich admin setting name -> AngelX SystemSetting key.
const SETTING_KEYS = {
  rate: 'usdt_rate',
  depositMin: 'min_deposit',
  withdrawMin: 'min_withdrawal',
  trc20Address: 'trc20_wallet_address',
  trc20QrUrl: 'trc20_qr_url',
  // The user app calls the EVM network BEP20; the admin panel's coin-shaped field is ERC20.
  erc20Address: 'bep20_wallet_address',
  erc20QrUrl: 'bep20_qr_url',
  supportUrl: 'support_link',
  walletSeal: 'wallet_seal',
};

class InvalidSetting extends Error {}

const settingNumber = (min, message, max = Infinity) => (value) => {
  const number = value == null || (typeof value === 'string' && !value.trim()) ? NaN : Number(value);
  if (!Number.isFinite(number) || number < min || number > max) throw new InvalidSetting(message);
  return number;
};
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
  trc20Address: walletAddress('TRC20', /^T[1-9A-HJ-NP-Za-km-z]{33}$/),
  erc20Address: walletAddress('ERC20', /^0x[0-9a-fA-F]{40}$/),
  trc20QrUrl: qrImage,
  erc20QrUrl: qrImage,
  supportUrl: optionalUrl('Customer support link'),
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
  'rate', 'withdrawMin',
  'trc20Address', 'erc20Address', 'trc20QrUrl', 'erc20QrUrl',
];

module.exports = {
  SETTINGS_DEFAULTS,
  SETTING_KEYS,
  RISKY_SETTINGS,
  cleanSettingsPatch,
  checkWallets,
  diffSettings,
};

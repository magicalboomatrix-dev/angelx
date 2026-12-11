const crypto = require('crypto');

// Deposit wallet addresses are signed with a server-side key. A direct database edit cannot
// produce a valid signature, so the admin panel and user-facing deposit endpoint can refuse
// to hand out addresses that were changed outside the panel.
const WALLET_FIELDS = ['trc20Address', 'erc20Address', 'trc20QrUrl', 'erc20QrUrl'];

function integrityKey() {
  const secret = process.env.WALLET_INTEGRITY_SECRET
    || process.env.ADMIN_JWT_SECRET
    || process.env.JWT_SECRET
    || 'angelx-wallet-anti-tamper';
  return crypto.createHash('sha256').update(`wallet-anti-tamper-seal:${secret}`).digest();
}

function qrHash(qrUrl) {
  const text = String(qrUrl || '').trim();
  if (!text) return 'empty';
  return crypto.createHash('sha256').update(text).digest('hex');
}

function canonicalPayload({ trc20Address, erc20Address, trc20QrUrl, erc20QrUrl }) {
  return [
    `TRC20=${String(trc20Address || '').trim()}`,
    `TRC20_QR=${qrHash(trc20QrUrl)}`,
    `ERC20=${String(erc20Address || '').trim()}`,
    `ERC20_QR=${qrHash(erc20QrUrl)}`,
  ].join('|');
}

function generateWalletSeal({ trc20Address, erc20Address, trc20QrUrl, erc20QrUrl, adminId, adminEmail, totpStep, signedAt }) {
  const at = signedAt instanceof Date ? signedAt : new Date(signedAt || Date.now());
  const message = [
    canonicalPayload({ trc20Address, erc20Address, trc20QrUrl, erc20QrUrl }),
    `adminId=${String(adminId || '')}`,
    `totpStep=${Number(totpStep || 0)}`,
    `signedAt=${at.toISOString()}`,
  ].join('|');
  return {
    signature: crypto.createHmac('sha256', integrityKey()).update(message).digest('hex'),
    signedAt: at.toISOString(),
    signedByAdminId: adminId || null,
    signedByEmail: adminEmail || '',
    totpStep: Number(totpStep || 0),
  };
}

function verifyWalletIntegrity(settings) {
  if (!settings) return { valid: false, reason: 'NO_SETTINGS', message: 'Settings not found' };
  const hasWallets = WALLET_FIELDS.some((field) => String(settings[field] || '').trim());
  if (!hasWallets) return { valid: true, isUnset: true, message: 'No wallet addresses configured.' };

  const seal = settings.walletSeal;
  if (!seal || !seal.signature || !seal.signedAt) {
    return {
      valid: false,
      reason: 'MISSING_SEAL',
      message: 'Wallets exist in the database without an Authenticator App seal (direct database insertion detected).',
    };
  }

  try {
    const message = [
      canonicalPayload(settings),
      `adminId=${String(seal.signedByAdminId || '')}`,
      `totpStep=${Number(seal.totpStep || 0)}`,
      `signedAt=${new Date(seal.signedAt).toISOString()}`,
    ].join('|');
    const expected = crypto.createHmac('sha256', integrityKey()).update(message).digest('hex');
    const givenBuffer = Buffer.from(String(seal.signature || ''), 'hex');
    const expectedBuffer = Buffer.from(expected, 'hex');
    if (givenBuffer.length === expectedBuffer.length && crypto.timingSafeEqual(givenBuffer, expectedBuffer)) {
      return {
        valid: true,
        seal: {
          signedAt: seal.signedAt,
          signedByEmail: seal.signedByEmail || 'Admin',
          signedByAdminId: seal.signedByAdminId || null,
          totpStep: Number(seal.totpStep || 0),
        },
      };
    }
    return {
      valid: false,
      reason: 'TAMPERED',
      message: 'Database wallet records do not match the cryptographic Authenticator App seal!',
    };
  } catch (err) {
    return { valid: false, reason: 'VERIFICATION_ERROR', message: `Error verifying wallet seal: ${err.message}` };
  }
}

function isWalletModified(before, update) {
  return WALLET_FIELDS.some((field) => (
    Object.prototype.hasOwnProperty.call(update, field)
    && String(update[field] ?? '').trim() !== String(before[field] ?? '').trim()
  ));
}

module.exports = {
  WALLET_FIELDS,
  generateWalletSeal,
  verifyWalletIntegrity,
  isWalletModified,
};

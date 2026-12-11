const bcrypt = require('bcryptjs');
const AdminUser = require('../models/AdminUser');
const AdminAuditLog = require('../models/AdminAuditLog');
const { decryptSecret, matchTotpStep, hashRecoveryCode } = require('./totp');

const MAX_ATTEMPTS = 5;
const LOCK_MINUTES = 15;

function isLocked(admin) {
  return Boolean(admin.lockedUntil && new Date(admin.lockedUntil).getTime() > Date.now());
}

async function registerFailure(admin, req, reason) {
  const attempts = (admin.failedLoginAttempts || 0) + 1;
  const locked = attempts >= MAX_ATTEMPTS;
  await AdminUser.findByIdAndUpdate(admin._id, {
    $set: { failedLoginAttempts: locked ? 0 : attempts, lockedUntil: locked ? new Date(Date.now() + LOCK_MINUTES * 60 * 1000) : admin.lockedUntil }
  });
  try {
    await AdminAuditLog.create({
      adminId: admin._id, adminEmail: admin.email, action: locked ? 'ADMIN_LOCKED' : 'ADMIN_LOGIN_FAILED',
      entityType: 'admin', entityId: admin._id, details: reason || null,
      ipAddress: req?.ip || req?.connection?.remoteAddress || null,
    });
  } catch {}
}

async function clearFailures(adminId) {
  await AdminUser.findByIdAndUpdate(adminId, { $set: { failedLoginAttempts: 0, lockedUntil: null } });
}

async function useRecoveryCode(admin, value) {
  const code = String(value || '').trim();
  if (!code || !Array.isArray(admin.recoveryCodes)) return false;
  const hash = hashRecoveryCode(code);
  if (!admin.recoveryCodes.includes(hash)) return false;
  admin.recoveryCodes = admin.recoveryCodes.filter(h => h !== hash);
  await admin.save();
  return true;
}

async function verifyStepUp(adminId, { password, code } = {}, req) {
  const admin = await AdminUser.findById(adminId);
  if (!admin || admin.disabled) return { ok: false, status: 401, error: 'Admin account is not available' };
  if (isLocked(admin)) return { ok: false, status: 429, error: 'Too many failed attempts. Try again in a few minutes.' };

  const validPassword = password && await bcrypt.compare(String(password), admin.password);
  if (!validPassword) {
    await registerFailure(admin, req, 'Wrong password when confirming a change');
    return { ok: false, status: 401, error: 'Invalid current password', twoFactorRequired: Boolean(admin.totpEnabled) };
  }

  let totpStep = null;
  let recoveryCodeUsed = false;
  if (admin.totpEnabled) {
    const value = String(code || '').trim();
    if (!value) return { ok: false, status: 400, error: 'Enter your authenticator code', twoFactorRequired: true };
    let accepted = false;
    if (/^\d{6}$/.test(value)) {
      const secret = decryptSecret(admin.totpSecret);
      const step = matchTotpStep(secret, value);
      if (step !== null && (admin.totpLastStep === null || step > admin.totpLastStep)) {
        admin.totpLastStep = step; await admin.save(); totpStep = step; accepted = true;
      }
    }
    if (!accepted) { recoveryCodeUsed = await useRecoveryCode(admin, value); accepted = recoveryCodeUsed; }
    if (!accepted) {
      await registerFailure(admin, req, 'Wrong two-factor code when confirming a change');
      return { ok: false, status: 401, error: 'That authentication code is not valid', twoFactorRequired: true };
    }
  }

  await clearFailures(admin._id);
  return { ok: true, admin, totpStep, recoveryCodeUsed };
}

module.exports = { verifyStepUp, useRecoveryCode, registerFailure, clearFailures, isLocked };
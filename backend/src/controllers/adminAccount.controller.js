const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const QRCode = require('qrcode');
const AdminUser = require('../models/AdminUser');
const AdminAuditLog = require('../models/AdminAuditLog');
const { logAdminAction } = require('../utils/auditLog');
const { generateSecret, matchTotpStep, otpauthUri, encryptSecret, decryptSecret, generateRecoveryCodes } = require('../utils/totp');
const { verifyStepUp, clearFailures } = require('../utils/adminSecurity');

const JWT_SECRET = process.env.JWT_SECRET;

function issueAdminToken(admin) {
  return jwt.sign({ id: admin._id, email: admin.email, role: 'admin', tv: admin.tokenVersion }, JWT_SECRET, { expiresIn: '7d' });
}

function publicAdmin(admin) {
  return { id: String(admin._id), email: admin.email, name: admin.name, role: admin.role };
}

exports.getProfile = async (req, res) => {
  const admin = await AdminUser.findById(req.admin.id).lean();
  if (!admin) return res.status(404).json({ error: 'Admin not found' });
  return res.json({ success: true, admin: publicAdmin(admin) });
};

exports.updateProfile = async (req, res) => {
  try {
    const { currentPassword, newPassword, newEmail, code } = req.body || {};
    if (!currentPassword) return res.status(400).json({ error: 'Your current password is required' });

    const check = await verifyStepUp(req.admin.id, { password: currentPassword, code }, req);
    if (!check.ok) return res.status(check.status).json({ error: check.error, twoFactorRequired: check.twoFactorRequired });

    const data = {};
    if (newPassword !== undefined && newPassword !== '') {
      if (String(newPassword).length < 8) return res.status(400).json({ error: 'The new password must be at least 8 characters' });
      data.password = await bcrypt.hash(String(newPassword), 10);
      data.tokenVersion = (check.admin.tokenVersion || 0) + 1;
    }

    let emailChanged = false;
    if (newEmail !== undefined && newEmail !== '') {
      const email = String(newEmail).toLowerCase().trim();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'Enter a valid email address' });
      if (email !== check.admin.email) {
        const exists = await AdminUser.findOne({ email });
        if (exists && String(exists._id) !== String(check.admin._id)) return res.status(400).json({ error: 'That email is already in use' });
        data.email = email; emailChanged = true;
      }
    }

    if (!Object.keys(data).length) return res.status(400).json({ error: 'There is nothing to change' });

    const updated = await AdminUser.findByIdAndUpdate(req.admin.id, { $set: data }, { new: true }).lean();
    if (data.password) await logAdminAction(req, 'PASSWORD_CHANGED', 'admin', req.admin.id, 'Password changed');
    if (emailChanged) await logAdminAction(req, 'EMAIL_CHANGED', 'admin', req.admin.id, `Email changed to ${data.email}`);

    const response = { success: true, admin: { id: String(updated._id), email: updated.email, role: updated.role }, emailChanged };
    if (data.password) response.token = issueAdminToken(updated);
    return res.json(response);
  } catch (err) { console.error('Update admin profile error:', err); return res.status(500).json({ error: 'Failed to update account details' }); }
};

exports.getSecurity = async (req, res) => {
  try {
    const admin = await AdminUser.findById(req.admin.id).lean();
    if (!admin) return res.status(404).json({ error: 'Admin not found' });
    return res.json({ twoFactor: { enabled: admin.totpEnabled, enabledAt: admin.totpEnabledAt, recoveryLeft: Array.isArray(admin.recoveryCodes) ? admin.recoveryCodes.length : 0 } });
  } catch (err) { return res.status(500).json({ error: 'Failed to load security settings' }); }
};

exports.updateSecurity = async (req, res) => {
  try {
    const { action, password, code } = req.body || {};
    const admin = await AdminUser.findById(req.admin.id);
    if (!admin) return res.status(404).json({ error: 'Admin not found' });

    if (action === 'signout-others') {
      admin.tokenVersion = (admin.tokenVersion || 0) + 1;
      await admin.save();
      await logAdminAction(req, 'SESSIONS_REVOKED', 'admin', admin._id, 'Signed out other sessions');
      return res.json({ success: true, token: issueAdminToken(admin) });
    }

    if (action === '2fa-start') {
      const check = await verifyStepUp(admin._id, { password, code }, req);
      if (!check.ok) return res.status(check.status).json({ error: check.error });
      const secret = generateSecret();
      admin.totpPendingSecret = encryptSecret(secret);
      await admin.save();
      const uri = otpauthUri(admin.email, secret);
      const qr = await QRCode.toDataURL(uri, { margin: 1, width: 220 });
      return res.json({ secret, uri, qr });
    }

    if (action === '2fa-confirm') {
      const pending = decryptSecret(admin.totpPendingSecret);
      const step = matchTotpStep(pending, code);
      if (step === null) return res.status(400).json({ error: 'That code is not valid yet. Try the next one.' });
      const { codes, hashes } = generateRecoveryCodes();
      admin.totpEnabled = true; admin.totpSecret = admin.totpPendingSecret; admin.totpPendingSecret = null; admin.totpEnabledAt = new Date(); admin.totpLastStep = step; admin.recoveryCodes = hashes;
      await admin.save();
      await logAdminAction(req, 'TWO_FACTOR_ENABLED', 'admin', admin._id, 'Two-factor login turned on');
      return res.json({ success: true, recoveryCodes: codes });
    }

    if (action === '2fa-disable') {
      const check = await verifyStepUp(admin._id, { password, code }, req);
      if (!check.ok) return res.status(check.status).json({ error: check.error });
      admin.totpEnabled = false; admin.totpSecret = null; admin.totpPendingSecret = null; admin.totpLastStep = null; admin.totpEnabledAt = null; admin.recoveryCodes = [];
      await admin.save();
      await logAdminAction(req, 'TWO_FACTOR_DISABLED', 'admin', admin._id, 'Two-factor login turned off');
      return res.json({ success: true });
    }

    if (action === 'recovery-renew') {
      const check = await verifyStepUp(admin._id, { password, code }, req);
      if (!check.ok) return res.status(check.status).json({ error: check.error });
      const { codes, hashes } = generateRecoveryCodes();
      admin.recoveryCodes = hashes; await admin.save();
      await logAdminAction(req, 'RECOVERY_CODES_RENEWED', 'admin', admin._id, 'Recovery codes renewed');
      return res.json({ success: true, recoveryCodes: codes });
    }

    return res.status(400).json({ error: 'Unknown security action' });
  } catch (err) { console.error('Update admin security error:', err); return res.status(500).json({ error: 'Failed to update security settings' }); }
};

exports.stepUp = async (req, res) => {
  try {
    const result = await verifyStepUp(req.admin.id, req.body || {}, req);
    if (!result.ok) return res.status(result.status).json({ error: result.error });
    await clearFailures(req.admin.id);
    return res.json({ success: true });
  } catch (err) { console.error('Step-up check error:', err); return res.status(500).json({ error: 'Verification failed' }); }
};
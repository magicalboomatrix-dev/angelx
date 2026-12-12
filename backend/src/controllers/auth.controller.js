const jwt = require('jsonwebtoken');
const { issueRefreshToken } = require('../utils/refreshToken');
const bcrypt = require('bcryptjs');
const User = require('../models/User');
const AdminUser = require('../models/AdminUser');
const Otp = require('../models/Otp');
const AdminAuditLog = require('../models/AdminAuditLog');
const WalletHistory = require('../models/WalletHistory');
const { generateReferralCode } = require('../utils/helpers');
const { decryptSecret, matchTotpStep } = require('../utils/totp');

const JWT_SECRET = process.env.JWT_SECRET;
const REFRESH_SECRET = process.env.REFRESH_SECRET || JWT_SECRET;
const TWILIO_SID = process.env.TWILIO_ACCOUNT_SID;
const TWILIO_AUTH = process.env.TWILIO_AUTH_TOKEN;
const TWILIO_PHONE = process.env.TWILIO_PHONE_NUMBER;
const DEV_BYPASS = process.env.ALLOW_DEV_OTP_BYPASS === '"true"' || process.env.ALLOW_DEV_OTP_BYPASS === 'true';

let twilioClient = null;
if (TWILIO_SID && TWILIO_AUTH) {
  try {
    const twilio = require('twilio');
    twilioClient = twilio(TWILIO_SID, TWILIO_AUTH);
  } catch {
    console.warn('Twilio not available');
  }
}

function generateOtp() {
  return Math.floor(1000 + Math.random() * 9000).toString();
}

function readCookieValue(req, name) {
  const cookieHeader = req.headers.cookie;
  if (!cookieHeader) return null;
  const cookies = cookieHeader.split(';').map((entry) => entry.trim());
  const matchingCookie = cookies.find((entry) => entry.startsWith(`${name}=`));
  if (!matchingCookie) return null;
  return decodeURIComponent(matchingCookie.slice(name.length + 1));
}

function toDecimal128(value) {
  return value instanceof mongoose.Types.Decimal128 ? value : mongoose.Types.Decimal128.fromString(String(value || '0'));
}

function fromDecimal128(value) {
  return value ? parseFloat(value.toString()) : 0;
}

async function findValidReferrer(referralCode, currentUserId) {
  if (!referralCode) return null;
  const normalizedReferralCode = String(referralCode).trim();
  if (!normalizedReferralCode) return null;
  const referrer = await User.findOne({ referralCode: normalizedReferralCode }).select('_id referralCode').lean();
  if (!referrer || String(referrer._id) === String(currentUserId)) return null;
  return referrer;
}

async function attachReferralIfEligible(user, referralCode) {
  if (!user || user.referredBy) return user;
  const referrer = await findValidReferrer(referralCode, user._id);
  if (!referrer) return user;
  const [depositCount, withdrawalCount, sellCount] = await Promise.all([
    require('../models/Deposit').countDocuments({ userId: user._id }),
    require('../models/Withdrawal').countDocuments({ userId: user._id }),
    require('../models/Sell').countDocuments({ userId: user._id })
  ]);
  if (depositCount || withdrawalCount || sellCount || fromDecimal128(user.walletBalance) > 0) return user;
  user.referredBy = referrer.referralCode;
  await user.save();
  return user;
}

exports.sendOtp = async (req, res) => {
  try {
    const { phone, referralCode } = req.body;
    if (!phone || !/^[6-9]\d{9}$/.test(phone)) {
      return res.status(400).json({ error: 'Please enter a valid 10-digit mobile number' });
    }
    const latestOtp = await Otp.findOne({ phone }).sort({ createdAt: -1 }).lean();
    if (latestOtp && Date.now() - new Date(latestOtp.createdAt).getTime() < 30 * 1000) {
      return res.status(429).json({ error: 'Please wait 30 seconds before requesting a new code' });
    }
    const recentOtpCount = await Otp.countDocuments({ phone, createdAt: { $gt: new Date(Date.now() - 10 * 60 * 1000) } });
    if (recentOtpCount >= 5) {
      return res.status(429).json({ error: 'Too many OTP requests for this number. Please try again in a few minutes.' });
    }
    const otpCode = generateOtp();
    const expiresAt = new Date(Date.now() + 5 * 60 * 1000);
    let user = await User.findOne({ phone });
    if (!user) {
      let referralCode = generateReferralCode();
      while (await User.findOne({ referralCode })) {
        referralCode = generateReferralCode();
      }
      const referrer = await findValidReferrer(req.body.referralCode);
      user = await User.create({ phone, referralCode, ...(referrer ? { referredBy: referrer.referralCode } : {}) });
    } else if (referralCode) {
      user = await attachReferralIfEligible(user, referralCode);
    }
    await Otp.updateMany({ phone, used: false }, { used: true });
    await Otp.create({ phone, code: otpCode, expiresAt });
    if (DEV_BYPASS) console.log(`[DEV] OTP for ${phone}: ${otpCode}`);
    else if (twilioClient) {
      await twilioClient.messages.create({ body: `Your AngelX verification code is: ${otpCode}`, from: TWILIO_PHONE, to: `+91${phone}` });
    }
    return res.json({ message: 'OTP sent successfully' });
  } catch (err) {
    console.error('Send OTP error:', err);
    return res.status(500).json({ error: 'Failed to send OTP' });
  }
};

exports.verifyOtp = async (req, res) => {
  try {
    const { phone, otp, referralCode } = req.body;
    if (!phone || !otp) return res.status(400).json({ error: 'Phone and OTP required' });
    if (DEV_BYPASS && otp === '1234') {
      let user = await User.findOne({ phone });
      if (!user) return res.status(400).json({ error: 'User not found' });
      if (user.status === 'SUSPENDED') return res.status(403).json({ error: 'Account suspended' });
      await attachReferralIfEligible(user, referralCode);
      const token = jwt.sign({ id: user._id, phone: user.phone, role: 'user' }, JWT_SECRET, { expiresIn: '7d' });
      issueRefreshToken(res, { id: user._id, phone: user.phone, role: 'user' });
      return res.json({ token, redirectTo: '/home' });
    }
    const otpRecord = await Otp.findOne({ phone, code: otp, used: false, expiresAt: { $gt: new Date() } }).sort({ createdAt: -1 });
    if (!otpRecord) return res.status(400).json({ error: 'Invalid or expired OTP' });
    otpRecord.used = true; await otpRecord.save();
    let user = await User.findOne({ phone });
    if (!user) return res.status(400).json({ error: 'User not found' });
    if (user.status === 'SUSPENDED') return res.status(403).json({ error: 'Account suspended' });
    await attachReferralIfEligible(user, referralCode);
    const token = jwt.sign({ id: user._id, phone: user.phone, role: 'user' }, JWT_SECRET, { expiresIn: '7d' });
    issueRefreshToken(res, { id: user._id, phone: user.phone, role: 'user' });
    return res.json({ token, redirectTo: '/home' });
  } catch (err) {
    console.error('Verify OTP error:', err);
    return res.status(500).json({ error: 'Failed to verify OTP' });
  }
};

exports.getMe = async (req, res) => {
  try {
    const user = await User.findById(req.user.id).select('_id phone walletBalance referralCode createdAt').lean();
    if (!user) return res.status(404).json({ error: 'User not found' });
    const Deposit = require('../models/Deposit');
    const Withdrawal = require('../models/Withdrawal');
    const Sell = require('../models/Sell');
    const [pendingSells, pendingWithdrawals] = await Promise.all([
      Sell.aggregate([{ $match: { userId: user._id, status: { $in: ['PENDING', 'PROCESSING'] } } }, { $group: { _id: null, total: { $sum: '$amount' } } }]),
      Withdrawal.aggregate([{ $match: { userId: user._id, status: { $in: ['PENDING', 'PROCESSING'] } } }, { $group: { _id: null, total: { $sum: '$amount' } } }])
    ]);
    const progressing = fromDecimal128(pendingSells[0]?.total) + fromDecimal128(pendingWithdrawals[0]?.total);
    return res.json({
      user: {
        id: String(user._id),
        phone: user.phone,
        mobile: user.phone,
        referralCode: user.referralCode,
        wallet: {
          total: fromDecimal128(user.walletBalance),
          available: Math.max(0, fromDecimal128(user.walletBalance) - progressing),
          progressing
        }
      }
    });
  } catch (err) {
    console.error('Get me error:', err);
    return res.status(500).json({ error: 'Failed to fetch user' });
  }
};

exports.getReferralRewards = async (req, res) => {
  try {
    const userId = req.user.id;
    const formatDateKey = (date) => {
      const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Calcutta', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(date);
      return `${parts.find(p => p.type === 'year').value}-${parts.find(p => p.type === 'month').value}-${parts.find(p => p.type === 'day').value}`;
    };
    const today = new Date();
    const startDate = new Date(today.getTime() - 29 * 24 * 60 * 60 * 1000);
    const credits = await WalletHistory.find({ userId, type: 'CREDIT', source: { $in: ['REFERRAL', 'REFERRAL_BONUS', 'ADJUSTMENT'] }, createdAt: { $gte: startDate } }).sort({ createdAt: -1 }).lean();
    const dailyTotals = new Map();
    credits.forEach(e => { const k = formatDateKey(e.createdAt); dailyTotals.set(k, (dailyTotals.get(k) || 0) + fromDecimal128(e.amount)); });
    const rewards = [];
    for (let i = 0; i < 30; i++) {
      const d = new Date(today.getTime() - i * 24 * 60 * 60 * 1000);
      rewards.push({ date: formatDateKey(d), amount: Number((dailyTotals.get(formatDateKey(d)) || 0).toFixed(2)) });
    }
    res.set('Cache-Control', 'no-store');
    return res.json({ rewards });
  } catch (err) {
    console.error('Get referral rewards error:', err);
    return res.status(500).json({ error: 'Failed to fetch referral rewards' });
  }
};

exports.refreshAccessToken = async (req, res) => {
  try {
    const refreshToken = readCookieValue(req, 'refreshToken');
    if (!refreshToken) return res.status(401).json({ error: 'No refresh token' });
    const payload = jwt.verify(refreshToken, REFRESH_SECRET);
    if (!payload || !payload.id) return res.status(401).json({ error: 'Invalid or expired refresh token' });
    const token = jwt.sign({ id: payload.id, phone: payload.phone, email: payload.email, role: payload.role }, JWT_SECRET, { expiresIn: '7d' });
    return res.json({ token });
  } catch (err) { return res.status(401).json({ error: 'Invalid or expired refresh token' }); }
};

exports.logout = async (req, res) => {
  try {
    res.clearCookie('refreshToken', { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax' });
    return res.json({ success: true });
  } catch (err) { return res.status(500).json({ error: 'Logout failed' }); }
};

async function recordAdminLogin(action, admin, req, details) {
  try {
    await AdminAuditLog.create({ adminId: admin._id, adminEmail: admin.email, action, entityType: 'admin', entityId: admin._id, details: details || null, ipAddress: req.ip || req.connection?.remoteAddress || null });
  } catch (err) { console.error('Admin login audit error:', err.message); }
}

async function registerFailedLogin(admin, req, reason) {
  const attempts = (admin.failedLoginAttempts || 0) + 1;
  const locked = attempts >= 5;
  await AdminUser.updateOne({ _id: admin._id }, { $set: { failedLoginAttempts: locked ? 0 : attempts, lockedUntil: locked ? new Date(Date.now() + 15 * 60 * 1000) : null } });
  await recordAdminLogin(locked ? 'ADMIN_LOCKED' : 'ADMIN_LOGIN_FAILED', admin, req, reason);
}

exports.adminLogin = async (req, res) => {
  try {
    const { email, password, code } = req.body;
    if (!email || !password) return res.status(400).json({ error: 'Email and password are required' });
    const admin = await AdminUser.findOne({ email: String(email).toLowerCase().trim() });
    if (!admin) return res.status(401).json({ error: 'Invalid email or password' });
    if (admin.lockedUntil && new Date(admin.lockedUntil).getTime() > Date.now()) return res.status(429).json({ error: 'Too many failed attempts. Try again in a few minutes.' });
    const isValid = await bcrypt.compare(String(password), admin.password);
    if (!isValid) { await registerFailedLogin(admin, req, 'Wrong password'); return res.status(401).json({ error: 'Invalid email or password' }); }
    if (admin.disabled) return res.status(403).json({ error: 'This admin account is disabled' });
    if (admin.totpEnabled) {
      if (!code) return res.json({ twoFactorRequired: true });
      const secret = decryptSecret(admin.totpSecret);
      const step = matchTotpStep(secret, code);
      if (step === null || (admin.totpLastStep !== null && step <= admin.totpLastStep)) { await registerFailedLogin(admin, req, 'Wrong two-factor code'); return res.status(400).json({ error: 'That authentication code is not valid', twoFactorRequired: true }); }
      await AdminUser.updateOne({ _id: admin._id }, { $set: { totpLastStep: step } });
    }
    await AdminUser.updateOne({ _id: admin._id }, { $set: { failedLoginAttempts: 0, lockedUntil: null, lastLoginAt: new Date() } });
    await recordAdminLogin('ADMIN_LOGIN', admin, req, 'Signed in');
    const token = jwt.sign({ id: admin._id, email: admin.email, role: 'admin', tv: admin.tokenVersion }, JWT_SECRET, { expiresIn: '7d' });
    issueRefreshToken(res, { id: admin._id, email: admin.email, role: 'admin' });
    return res.json({ token, admin: { id: String(admin._id), email: admin.email, name: admin.name, role: admin.role } });
  } catch (err) { console.error('Admin login error:', err); return res.status(500).json({ error: 'Login failed' }); }
};

exports.getAdminMe = async (req, res) => {
  return res.json({ admin: { id: req.admin.id, email: req.admin.email, name: req.admin.name, role: req.admin.role } });
};
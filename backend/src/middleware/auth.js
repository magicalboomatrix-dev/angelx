const jwt = require('jsonwebtoken');
const prisma = require('../config/database');

const JWT_SECRET = process.env.JWT_SECRET;

function bearerToken(req) {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return null;
  return header.slice(7);
}

// Authenticate regular users. The database is consulted so a suspended account or a
// token issued before an admin reset stops working immediately.
async function authMiddleware(req, res, next) {
  const token = bearerToken(req);
  if (!token) {
    return res.status(401).json({ error: 'Authentication required' });
  }

  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    if (decoded.role !== 'user') {
      return res.status(403).json({ error: 'User access required' });
    }
    const user = await prisma.user.findUnique({
      where: { id: decoded.id },
      select: { id: true, phone: true, status: true, tokensValidFrom: true },
    });
    if (!user) return res.status(401).json({ error: 'Account not found' });
    if (user.status === 'SUSPENDED') return res.status(403).json({ error: 'Account suspended' });
    if (user.tokensValidFrom && decoded.iat && decoded.iat * 1000 < new Date(user.tokensValidFrom).getTime()) {
      return res.status(401).json({ error: 'Session expired. Please sign in again.' });
    }
    req.user = { ...decoded, id: user.id, phone: user.phone };
    return next();
  } catch {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
}

// Authenticate admin users. Checking the row on every request makes disable, role changes
// and "sign out other sessions" take effect without waiting for the JWT to expire.
async function adminMiddleware(req, res, next) {
  const token = bearerToken(req);
  if (!token) {
    return res.status(401).json({ error: 'Admin authentication required' });
  }

  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    if (decoded.role !== 'admin') {
      return res.status(403).json({ error: 'Admin access required' });
    }
    const admin = await prisma.adminUser.findUnique({
      where: { id: decoded.id },
      select: { id: true, email: true, name: true, role: true, disabled: true, tokenVersion: true },
    });
    if (!admin || admin.disabled) {
      return res.status(401).json({ error: 'Admin account is not available' });
    }
    if ((decoded.tv || 0) !== admin.tokenVersion) {
      return res.status(401).json({ error: 'Session has been signed out' });
    }
    req.admin = {
      id: admin.id,
      email: admin.email,
      name: admin.name,
      role: admin.role,
      tokenVersion: admin.tokenVersion,
    };
    return next();
  } catch {
    return res.status(401).json({ error: 'Invalid or expired admin token' });
  }
}

module.exports = { authMiddleware, adminMiddleware };

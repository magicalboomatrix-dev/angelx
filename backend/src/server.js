require('dotenv').config();
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const path = require('path');
const { connectDB } = require('./config/database');

const authRoutes = require('./routes/auth.routes');
const adminAuthRoutes = require('./routes/adminAuth.routes');
const { authMiddleware } = require('./middleware/auth');
const depositController = require('./controllers/deposit.controller');
const sellController = require('./controllers/sell.controller');
const { walletRouter, cryptoWalletsRouter } = require('./routes/wallet.routes');
const bankRoutes = require('./routes/bank.routes');
const depositRoutes = require('./routes/deposit.routes');
const sellRoutes = require('./routes/sell.routes');
const withdrawRoutes = require('./routes/withdraw.routes');
const historyRoutes = require('./routes/history.routes');
const settingsRoutes = require('./routes/settings.routes');
const adminRoutes = require('./routes/admin.routes');

const app = express();
const PORT = process.env.PORT || 4000;

// Trust proxy - required for express-rate-limit to work correctly behind reverse proxy
app.set('trust proxy', 1);

// Security middleware
app.use(helmet({ contentSecurityPolicy: false }));
app.use(cors({
  origin: process.env.CORS_ORIGIN || '*',
  credentials: true,
}));

// Rate limiting
const limiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 200,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests, please try again later.' },
  validate: { xForwardedForHeader: false },
});
app.use(limiter);

// Stricter rate limit for auth endpoints
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 100,
  message: { error: 'Too many authentication attempts, please try again later.' },
  validate: { xForwardedForHeader: false },
});

// Body parsing
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));

// Static files for uploads
app.use('/uploads', express.static(path.join(__dirname, '../uploads')));

// Routes
// User-facing routes: canonical prefix /api/user/*. The legacy /api/* mounts
// are kept as aliases so already-installed user PWAs/cached JS keep working.
app.use('/api/user/auth', authLimiter, authRoutes);
app.use('/api/auth', authLimiter, authRoutes); // legacy alias
app.use('/api/user/wallet', walletRouter);
app.use('/api/wallet', walletRouter); // legacy alias
app.use('/api/user/crypto-wallets', cryptoWalletsRouter);
app.use('/api/crypto-wallets', cryptoWalletsRouter); // legacy alias
app.use('/api/user/bank-card', bankRoutes);
app.use('/api/bank-card', bankRoutes); // legacy alias
app.use('/api/user/select-bank', require('./routes/selectbank.routes'));
app.use('/api/select-bank', require('./routes/selectbank.routes')); // legacy alias
app.use('/api/user', depositRoutes);
app.use('/api', depositRoutes); // legacy alias
app.use('/api/user', sellRoutes);
app.use('/api', sellRoutes); // legacy alias
app.use('/api/user', withdrawRoutes);
app.use('/api', withdrawRoutes); // legacy alias
app.use('/api/user', historyRoutes);
app.use('/api', historyRoutes); // legacy alias
app.use('/api/user', settingsRoutes);
app.use('/api', settingsRoutes); // legacy alias
// Legacy aliases for user endpoints that used to live under /api/admin/*
app.post('/api/admin/deposit', authMiddleware, depositController.createDeposit);
app.post('/api/admin/selling-request', authMiddleware, sellController.createSellRequest);
// Admin routes: canonical prefix /api/admin/*
app.use('/api/admin/auth', authLimiter, adminAuthRoutes);
app.use('/api/auth/admin', adminAuthRoutes); // legacy alias
app.use('/api/admin', adminRoutes);

// Health check
app.get('/api/health', async (req, res) => {
  try {
    const db = require('mongoose').connection;
    if (db.readyState === 1) {
      res.json({ status: 'ok', database: 'connected', timestamp: new Date().toISOString() });
    } else {
      res.status(503).json({ status: 'error', database: 'disconnected', timestamp: new Date().toISOString() });
    }
  } catch (error) {
    res.status(503).json({ status: 'error', database: 'disconnected', timestamp: new Date().toISOString() });
  }
});

// Global error handler
app.use((err, req, res, next) => {
  console.error('Unhandled error:', err);
  res.status(500).json({ error: 'Internal server error' });
});

// 404 handler
app.use((req, res) => {
  res.status(404).json({ error: 'Endpoint not found' });
});

// Connect to MongoDB and start server
const startServer = async () => {
  try {
    await connectDB();
    app.listen(PORT, () => {
      console.log(`AngelX Backend running on port ${PORT}`);
    });
  } catch (error) {
    console.error('Failed to start server:', error);
    process.exit(1);
  }
};

startServer();

module.exports = app;
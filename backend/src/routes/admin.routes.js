const express = require('express');
const router = express.Router();
const { adminMiddleware } = require('../middleware/auth');
const adminController = require('../controllers/admin.controller');
const account = require('../controllers/adminAccount.controller');

// Everything below requires a valid admin session.
router.use(adminMiddleware);

// Dashboard
router.get('/stats', adminController.getStats);
router.get('/chart-data', adminController.getChartData);
router.get('/health', adminController.getHealth);

// Users
router.get('/users', adminController.getUsers);
router.get('/users/:id', adminController.getUserById);
router.post('/users/adjust-wallet', adminController.adjustUserWallet);

// Deposits
router.get('/deposits', adminController.getDeposits);
router.get('/deposits/:id', adminController.getDepositById);
router.put('/deposits/:id/approve', adminController.approveDeposit);
router.put('/deposits/:id/reject', adminController.rejectDeposit);

// Sells
router.get('/sells', adminController.getSells);
router.get('/sells/:id', adminController.getSellById);
router.put('/sells/:id/approve', adminController.approveSell);
router.put('/sells/:id/reject', adminController.rejectSell);

// Withdrawals
router.get('/withdrawals', adminController.getWithdrawals);
router.get('/withdrawals/:id', adminController.getWithdrawalById);
router.put('/withdrawals/:id/approve', adminController.approveWithdrawal);
router.put('/withdrawals/:id/reject', adminController.rejectWithdrawal);

// Referrals
router.get('/referrals', adminController.getReferrals);

// Settings, audit log
router.get('/settings', adminController.getSettings);
router.put('/settings', adminController.updateSettings);
router.get('/audit-logs', adminController.getAuditLogs);

// Signed-in admin account
router.get('/security', require('../controllers/adminAccount.controller').getSecurity);
router.post('/security', require('../controllers/adminAccount.controller').updateSecurity);
router.get('/profile', require('../controllers/adminAccount.controller').getProfile);
router.post('/profile', require('../controllers/adminAccount.controller').updateProfile);
router.post('/step-up', require('../controllers/adminAccount.controller').stepUp);

module.exports = router;
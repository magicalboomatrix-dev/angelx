const express = require('express');
const router = express.Router();
const { adminMiddleware } = require('../middleware/auth');
const adminController = require('../controllers/admin.controller');
const compat = require('../controllers/adminCompat.controller');
const account = require('../controllers/adminAccount.controller');

// Everything below requires a valid admin session.
router.use(adminMiddleware);

// Dashboard
router.get('/analytics', compat.getAnalytics);
router.get('/stats', compat.getStats);
router.get('/queue-summary', compat.getQueueSummary);
router.get('/health', compat.getHealth);

// Atomic request detail and actions (deposit-1, sell-2, withdrawal-3)
router.get('/transactions', compat.getTransactions);
router.post('/requests/bulk', compat.postBulkRequestAction);
router.get('/requests/:id', compat.getRequest);
router.post('/requests/:id', compat.postRequestAction);

// Users. Static paths must be declared before /users/:id.
router.get('/users', compat.getUsers);
router.post('/users/adjust-wallet', compat.adjustUserWallet);
router.get('/users/:id', compat.getUser);
router.patch('/users/:id', compat.updateUser);
router.delete('/users/:id', compat.deleteUser);
router.post('/users/:id/status', compat.updateUserStatus);
router.get('/users/:id/notes', compat.getUserNotes);
router.post('/users/:id/notes', compat.addUserNote);
router.delete('/users/:id/notes', compat.deleteUserNote);
router.get('/users/:id/ledger', compat.getUserLedger);
router.get('/users/:id/activity', compat.getUserActivity);
router.delete('/users/:id/bank-cards/:cardId', compat.deleteBankCard);

// Settings, audit log, global search and the market price
router.get('/settings', compat.getSettings);
router.put('/settings', compat.updateSettings);
router.get('/audit-logs', compat.getAuditLogs);
router.get('/search', compat.search);
router.get('/market-price', compat.getMarketPrice);

// Signed-in admin account
router.get('/security', account.getSecurity);
router.post('/security', account.updateSecurity);
router.get('/profile', account.getProfile);
router.post('/profile', account.updateProfile);
router.post('/step-up', account.stepUp);

// Legacy AngelX admin endpoints kept for the older queue screens.
router.get('/chart-data', adminController.getChartData);
router.get('/deposits', adminController.getDeposits);
router.get('/deposits/:id', adminController.getDepositById);
router.put('/deposits/:id/approve', adminController.approveDeposit);
router.put('/deposits/:id/reject', adminController.rejectDeposit);
router.get('/sells', adminController.getSells);
router.get('/sells/:id', adminController.getSellById);
router.put('/sells/:id/approve', adminController.approveSell);
router.put('/sells/:id/reject', adminController.rejectSell);
router.get('/withdrawals', adminController.getWithdrawals);
router.get('/withdrawals/:id', adminController.getWithdrawalById);
router.put('/withdrawals/:id/approve', adminController.approveWithdrawal);
router.put('/withdrawals/:id/reject', adminController.rejectWithdrawal);
router.get('/referrals', adminController.getReferrals);

module.exports = router;

const express = require('express');
const router = express.Router();
const { adminMiddleware } = require('../middleware/auth');
const adminController = require('../controllers/admin.controller');
const account = require('../controllers/adminAccount.controller');

// Everything below requires a valid admin session.
router.use(adminMiddleware);

// Dashboard
router.get('/stats', adminController.getStats);
router.get('/health', adminController.getHealth);
router.get('/analytics', adminController.getAnalytics);
router.get('/queue-summary', adminController.getQueueSummary);

// Unified transactions list (CoinSwitch API contract)
router.get('/transactions', adminController.getTransactions);
router.post('/requests/bulk', adminController.postBulkRequestAction);
router.get('/requests/:id', adminController.getRequest);
router.post('/requests/:id', adminController.postRequestAction);

// Search
router.get('/search', adminController.search);

// Market price
router.get('/market-price', adminController.getMarketPrice);

// Users. Static paths must be declared before /users/:id.
router.get('/users', adminController.getUsers);
router.post('/users/adjust-wallet', adminController.adjustUserWallet);
router.get('/users/:id', adminController.getUserById);
router.patch('/users/:id', adminController.updateUser);
router.delete('/users/:id', adminController.deleteUser);
router.post('/users/:id/status', adminController.updateUserStatus);
router.get('/users/:id/notes', adminController.getUserNotes);
router.post('/users/:id/notes', adminController.addUserNote);
router.delete('/users/:id/notes', adminController.deleteUserNote);
router.get('/users/:id/ledger', adminController.getUserLedger);
router.get('/users/:id/activity', adminController.getUserActivity);
router.delete('/users/:id/bank-cards/:cardId', adminController.deleteBankCard);

// Settings and audit log
router.get('/settings', adminController.getSettings);
router.put('/settings', adminController.updateSettings);
// Alias for older admin-panel builds that POSTed here (and got a 404 "Endpoint not found").
router.post('/settings', adminController.updateSettings);
router.get('/audit-logs', adminController.getAuditLogs);

// Signed-in admin account
router.get('/security', account.getSecurity);
router.post('/security', account.updateSecurity);
router.get('/profile', account.getProfile);
router.post('/profile', account.updateProfile);
router.post('/step-up', account.stepUp);

module.exports = router;
const express = require('express');
const router = express.Router();
const { authMiddleware } = require('../middleware/auth');
const depositController = require('../controllers/deposit.controller');

// Mounted at /api/user (canonical) and /api (legacy alias).
// POST /api/user/deposit — user submits deposit
router.post('/deposit', authMiddleware, depositController.createDeposit);

// GET /api/user/deposit-history
router.get('/deposit-history', authMiddleware, depositController.getDepositHistory);

// GET /api/user/deposit-info — public
router.get('/deposit-info', depositController.getDepositInfo);

module.exports = router;

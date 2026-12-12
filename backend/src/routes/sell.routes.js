const express = require('express');
const router = express.Router();
const { authMiddleware } = require('../middleware/auth');
const sellController = require('../controllers/sell.controller');

// Mounted at /api/user (canonical) and /api (legacy alias).
// POST /api/user/selling-request
router.post('/selling-request', authMiddleware, sellController.createSellRequest);

// POST /api/user/sell-usdt — withdraw to crypto wallet
router.post('/sell-usdt', authMiddleware, sellController.sellUsdt);

module.exports = router;

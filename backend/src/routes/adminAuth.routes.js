const express = require('express');
const router = express.Router();
const authController = require('../controllers/auth.controller');
const { adminMiddleware } = require('../middleware/auth');

// POST /api/admin/auth/login
router.post('/login', authController.adminLogin);
// GET /api/admin/auth/me
router.get('/me', adminMiddleware, authController.getAdminMe);
// POST /api/admin/auth/logout — clears the refresh-token cookie
router.post('/logout', authController.logout);

module.exports = router;

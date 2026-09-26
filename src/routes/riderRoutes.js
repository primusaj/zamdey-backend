const express = require('express');
const router = express.Router();
const riderController = require('../controllers/riderController');
const { verifyToken, restrictTo } = require('../middleware/authMiddleware');

console.log("✅ Rider Routes Loading...");

// 🛡️ SECURITY: Lock all routes in this file to authorized Riders (and Admins)
router.use(verifyToken);
router.use(restrictTo('RIDER', 'ADMIN'));

// ==========================================
// 🏍️ RIDER MISSION CONTROL ROUTES
// ==========================================

// 1. GET PROFILE (Fixes the 404 Error - fetches wallet and name)
router.get('/profile', riderController.getProfile);

// 2. GET DASHBOARD ORDERS (Fetches the "Blind Folded" list of active orders)
router.get('/orders', riderController.getRiderOrders);

// 3. TOGGLE ONLINE/OFFLINE STATUS (Required for the Power Button)
router.patch('/status', riderController.toggleStatus);

// 4. REJECT MISSION (Sends order back to the pool)
router.post('/orders/reject', riderController.rejectOrder);

// Note: Accept, Update, and Verify Delivery routes are now safely handled 
// inside orderRoutes.js to enforce Escrow locks and batch processing.

module.exports = router;
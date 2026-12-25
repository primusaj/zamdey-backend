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

// 1. PROFILE & MOMO SETTINGS
router.get('/profile', riderController.getProfile);
router.put('/profile', riderController.updateMomoDetails);
router.patch('/profile', riderController.updateMomoDetails);
router.put('/momo', riderController.updateMomoDetails);
router.patch('/momo', riderController.updateMomoDetails);

// 2. GET DASHBOARD ORDERS (Fetches the "Blind Folded" list of active orders)
router.get('/orders', riderController.getRiderOrders);

// 3. TOGGLE ONLINE/OFFLINE STATUS (Required for the Power Button)
router.patch('/status', riderController.toggleStatus);

// 4. REJECT MISSION (Sends order back to the pool)
router.post('/orders/reject', riderController.rejectOrder);

// 5. RIDER PAYOUTS
router.get('/payout-requests', riderController.getPayoutRequests);
router.post('/payout-request', riderController.requestPayout);

// Note: Accept, Update, and Verify Delivery routes are now safely handled 
// inside orderRoutes.js to enforce Escrow locks and batch processing.

module.exports = router;
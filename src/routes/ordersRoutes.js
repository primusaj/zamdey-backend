const express = require('express');
const router = express.Router();
const orderController = require('../controllers/orderController');
const { verifyToken: strictAuth, optionalAuth, restrictTo } = require('../middleware/authMiddleware');

// ==========================================
// 🛠️ 3. THE TITANIUM CRASH PREVENTER
// ==========================================
const safe = (fnName) => {
    if (orderController && typeof orderController[fnName] === 'function') {
        return orderController[fnName];
    }
    console.log(`🚨 CRASH PREVENTED: '${fnName}' is missing from your orderController.js file.`);
    return (req, res) => res.status(500).json({ error: `Route unavailable: ${fnName} is missing.` });
};

// ==========================================
// 🚀 4. PUBLIC / OPTIONAL ROUTES
// ==========================================
router.post('/', optionalAuth, safe('createOrder'));
router.post('/preview', safe('getOrderPreview'));
router.get('/lookup/:ref', safe('lookupOrder'));

// ==========================================
// 🔒 5. STRICTLY PROTECTED ROUTES
// ==========================================
router.get('/history', strictAuth, safe('getMyOrderHistory'));
router.get('/', strictAuth, safe('getOrders'));

// ==========================================
// 🪪 6. DYNAMIC ID ROUTES (MUST BE AT BOTTOM)
// ==========================================
router.get('/:id/track', safe('trackOrder'));
router.patch('/:id/status', strictAuth, safe('updateStatus')); 
router.put('/:id/assign-user', strictAuth, safe('assignUserToOrder'));

// 🚀 OPERATION FLEETPULSE ROUTES 🚀
// 1. Rider clicks "Accept Mission"
router.post('/:id/accept', strictAuth, safe('acceptOrderBroadcast'));

// 2. The Two-Button Handshake (Used by both Rider and Restaurant)
router.post('/:id/handshake', strictAuth, safe('processPickupHandshake'));

// 3. Admin Fail-safe: Unassign ghosting riders
router.post('/:id/override', strictAuth, restrictTo('ADMIN'), safe('adminForceUnassignRider'));

// 4. Final Customer Delivery
router.post('/:id/verify-delivery', strictAuth, safe('verifyDelivery'));

module.exports = router;
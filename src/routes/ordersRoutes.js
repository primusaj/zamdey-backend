const express = require('express');
const router = express.Router();
const jwt = require('jsonwebtoken');
const orderController = require('../controllers/orderController');

const JWT_SECRET = process.env.JWT_SECRET || 'super_secret_key_123';

// ==========================================
// 🛡️ 1. INLINED STRICT AUTH
// ==========================================
const strictAuth = (req, res, next) => {
    const authHeader = req.headers['authorization'];
    if (!authHeader) return res.status(403).json({ success: false, message: 'No token provided' });

    const token = authHeader.startsWith('Bearer ') ? authHeader.split(' ')[1] : authHeader;

    jwt.verify(token, JWT_SECRET, (err, decoded) => {
        if (err) return res.status(401).json({ success: false, message: 'Unauthorized or expired token' });
        req.user = decoded;
        next();
    });
};

// ==========================================
// 🔓 2. INLINED OPTIONAL AUTH
// ==========================================
const optionalAuth = (req, res, next) => {
    const authHeader = req.headers['authorization'];
    if (!authHeader) return next();

    const token = authHeader.startsWith('Bearer ') ? authHeader.split(' ')[1] : authHeader;

    jwt.verify(token, JWT_SECRET, (err, decoded) => {
        if (!err) req.user = decoded;
        next();
    });
};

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
router.post('/:id/override', strictAuth, safe('adminForceUnassignRider'));

// 4. Final Customer Delivery
router.post('/:id/verify-delivery', strictAuth, safe('verifyDelivery'));

module.exports = router;
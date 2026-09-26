const express = require('express');
const router = express.Router();
const adminController = require('../controllers/adminController');
const authMiddleware = require('../middleware/authMiddleware');

const verifyToken = authMiddleware.verifyToken || authMiddleware;

// ==========================
// 1. DASHBOARDS
// ==========================
// Ops Dashboard (Analytics.jsx)
router.get('/analytics', verifyToken, adminController.getAnalytics);
// Ledger & Vendor Queue (Finances.jsx)
router.get('/finances', verifyToken, adminController.getFinancesOverview);

// ==========================
// 2. ORDER MANAGEMENT
// ==========================
router.get('/orders', verifyToken, adminController.getAllOrders);
router.post('/orders/assign', verifyToken, adminController.assignOrder);
router.post('/orders/assign-batch', verifyToken, adminController.assignBatchOrders);

// ==========================
// 3. USER MANAGEMENT & APPROVALS
// ==========================
router.get('/approvals/pending', verifyToken, adminController.getPendingApprovals);
router.get('/riders', verifyToken, adminController.getAllRiders);
router.get('/restaurants', verifyToken, adminController.getAllRestaurants);
router.get('/customers', verifyToken, adminController.getAllCustomers);

// Status Toggles
router.post('/approvals/approve', verifyToken, adminController.approveUser);
router.post('/approvals/suspend', verifyToken, adminController.suspendUser);

// Commission Updates
router.patch('/restaurants/:id/commission', verifyToken, adminController.updateRestaurantCommission);
router.patch('/riders/:id/commission', verifyToken, adminController.updateRiderCommission);

// Deletions
router.delete('/riders/:id', verifyToken, adminController.deleteRider);
router.delete('/restaurants/:id', verifyToken, adminController.deleteRestaurant);

// ==========================
// 4. FINANCIAL PAYOUTS
// ==========================
// Rider Payroll (Batch) - 🚨 Matched to React UI
router.post('/payouts/riders/process', verifyToken, adminController.processRiderPayouts);

// Vendor Payout (Individual Approval)
router.post('/payouts/:id/approve', verifyToken, adminController.approveVendorPayout);

// Vendor Payout (Reject & Refund Safety Valve) - 🛑 Added Safety Route
router.post('/payouts/:id/reject', verifyToken, adminController.rejectVendorPayout);

// Platform Extraction
router.post('/payout/withdraw', verifyToken, adminController.withdrawPlatformFunds);

// ==========================
// 5. EMERGENCY CONTROLS
// ==========================
router.post('/riders/:id/reset-lock', verifyToken, adminController.resetRiderLock);

// ==========================
// 6. PLATFORM SETTINGS
// ==========================
router.get('/settings', verifyToken, adminController.getPlatformSettings);
router.put('/settings', verifyToken, adminController.updatePlatformSettings);

module.exports = router;
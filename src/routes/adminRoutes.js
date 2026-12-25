const express = require('express');
const router = express.Router();
const adminController = require('../controllers/adminController');
const { verifyToken, restrictTo } = require('../middleware/authMiddleware');

// 🛡️ STRICT ADMIN ROLE GUARD FOR ALL /api/admin/* ROUTES
router.use(verifyToken, restrictTo('ADMIN'));

// ==========================
// 1. DASHBOARDS
// ==========================
router.get('/analytics', adminController.getAnalytics);
router.get('/finances', adminController.getFinancesOverview);

// ==========================
// 2. ORDER MANAGEMENT
// ==========================
router.get('/orders', adminController.getAllOrders);
router.post('/orders/assign', adminController.assignOrder);
router.post('/orders/assign-batch', adminController.assignBatchOrders);

// ==========================
// 3. USER MANAGEMENT & APPROVALS
// ==========================
router.get('/approvals/pending', adminController.getPendingApprovals);
router.get('/riders', adminController.getAllRiders);
router.post('/riders', adminController.createRider);
router.get('/restaurants', adminController.getAllRestaurants);
router.post('/restaurants', adminController.createRestaurant);
router.get('/customers', adminController.getAllCustomers);

// Status Toggles
router.post('/approvals/approve', adminController.approveUser);
router.post('/approvals/suspend', adminController.suspendUser);

// Commission & Zone Updates
router.patch('/restaurants/:id/commission', adminController.updateRestaurantCommission);
router.patch('/restaurants/:id/zone', adminController.updateRestaurantZone);
router.put('/restaurants/:id/zone', adminController.updateRestaurantZone);
router.patch('/riders/:id/commission', adminController.updateRiderCommission);
router.patch('/riders/:id/zone', adminController.updateRiderZone);

// Deletions
router.delete('/riders/:id', adminController.deleteRider);
router.delete('/restaurants/:id', adminController.deleteRestaurant);

// ==========================
// 4. FINANCIAL PAYOUTS
// ==========================
// Rider Payroll (Batch)
router.post('/payouts/riders/process', adminController.processRiderPayouts);

// Single Rider Settle
router.post('/payout/:id', adminController.processSingleRiderPayout);

// Vendor & Rider Payout Request (Individual Approval / Rejection)
router.post('/payouts/:id/approve', adminController.approveVendorPayout);
router.post('/payouts/:id/reject', adminController.rejectVendorPayout);

// Platform Extraction
router.post('/payout/withdraw', adminController.withdrawPlatformFunds);

// ==========================
// 5. EMERGENCY CONTROLS
// ==========================
router.post('/riders/:id/reset-lock', adminController.resetRiderLock);

// ==========================
// 6. PLATFORM SETTINGS
// ==========================
router.get('/settings', adminController.getPlatformSettings);
router.put('/settings', adminController.updatePlatformSettings);

// ==========================
// 7. SUPPORT TICKETS & COMPLAINTS
// ==========================
router.get('/support/tickets', adminController.getSupportTickets);
router.get('/support/tickets/:id', adminController.getSupportTicketById);
router.patch('/support/tickets/:id', adminController.updateSupportTicketStatus);
router.put('/support/tickets/:id', adminController.updateSupportTicketStatus);
router.patch('/support/tickets/:id/status', adminController.updateSupportTicketStatus);

router.get('/tickets', adminController.getSupportTickets);
router.get('/tickets/:id', adminController.getSupportTicketById);
router.patch('/tickets/:id', adminController.updateSupportTicketStatus);
router.put('/tickets/:id', adminController.updateSupportTicketStatus);
router.patch('/tickets/:id/status', adminController.updateSupportTicketStatus);

router.get('/complaints', adminController.getSupportTickets);
router.get('/complaints/:id', adminController.getSupportTicketById);
router.patch('/complaints/:id', adminController.updateSupportTicketStatus);
router.put('/complaints/:id', adminController.updateSupportTicketStatus);
router.patch('/complaints/:id/status', adminController.updateSupportTicketStatus);

module.exports = router;
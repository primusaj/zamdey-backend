const express = require('express');
const router = express.Router();
const multer = require('multer');

// --- MULTER CONFIGURATION ---
// This tells Multer to temporarily save uploaded files in an "uploads" folder
const upload = multer({ dest: 'uploads/' });

// --- IMPORTS ---
const restaurantController = require('../controllers/restaurantController');
const authMiddleware = require('../middleware/authMiddleware');

// Robust check: handles if verifyToken is named export or default property
const verifyToken = authMiddleware.verifyToken || authMiddleware;

// --- DEBUGGING LOGS ---
console.log("🛠️ ROUTE DEBUG [Restaurant]:");
console.log("   - getDashboard Fn:", typeof restaurantController.getDashboard);
console.log("   - getDashboardStats Fn:", typeof restaurantController.getDashboardStats);
console.log("   - getAllRestaurants Fn:", typeof restaurantController.getAllRestaurants);
console.log("   - getMenu Fn:", typeof restaurantController.getMenu);
console.log("   - verifyToken Fn:", typeof verifyToken);

// ==========================
// 1. PUBLIC ROUTES (Customer Access)
// ==========================
// A. Get List of all Restaurants (Home Screen)
router.get('/', restaurantController.getAllRestaurants);

// B. Get Specific Restaurant Menu (When customer clicks a restaurant)
router.get('/:id/menu', restaurantController.getMenu); 

// ==========================
// 2. DASHBOARD & ORDERS (Vendor Only)
// ==========================

// 📊 SALES ANALYTICS 
router.get('/stats', verifyToken, restaurantController.getDashboardStats);

// Operations Dashboard (Active Orders)
router.get('/dashboard', verifyToken, restaurantController.getDashboard);

// Update Order Status (Pending -> Cooking -> Ready)
router.patch('/orders/:id/status', verifyToken, restaurantController.updateOrderStatus);

// ==========================
// 3. SETTINGS & PROFILE (Vendor Only)
// ==========================
router.get('/profile', verifyToken, restaurantController.getProfile);

// Multer middleware intercepts 'logo' and 'cover' files before hitting the controller
router.put(
    '/profile', 
    verifyToken, 
    upload.fields([{ name: 'logo', maxCount: 1 }, { name: 'cover', maxCount: 1 }]), 
    restaurantController.updateProfile
);

router.patch('/status', verifyToken, restaurantController.toggleStatus); // Open/Close Shop

// ==========================
// 4. INVENTORY MANAGEMENT (Vendor Only)
// ==========================
router.get('/menu', verifyToken, restaurantController.getMyMenu); 

// 🚨 UPGRADED: Added Multer upload.single('image') to catch the meal photo!
router.post('/menu', verifyToken, upload.single('image'), restaurantController.addMenuItem);

// 🚀 THE FIX: This explicit route catches the 404 PUT request from your screenshot
router.put('/menu/:id', verifyToken, upload.single('image'), restaurantController.updateMenuItem);

router.delete('/menu/:id', verifyToken, restaurantController.deleteMenuItem);
router.patch('/menu/:id/status', verifyToken, restaurantController.toggleItemStatus);

// ==========================
// 5. PAYOUTS & WALLET (Vendor Only)
// ==========================
router.get('/payout-requests', verifyToken, restaurantController.getPayoutRequests);
router.post('/payout-request', verifyToken, restaurantController.requestPayout);

module.exports = router;
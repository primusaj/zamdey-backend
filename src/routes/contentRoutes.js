const express = require('express');
const router = express.Router();
const contentController = require('../controllers/contentController');
const authMiddleware = require('../middleware/authMiddleware');
const upload = require('../middleware/uploadMiddleware'); // Assuming you have multer setup here

const verifyToken = authMiddleware.verifyToken || authMiddleware;
const restrictTo = authMiddleware.restrictTo;

// ==========================================
// 📱 1. PUBLIC APP ROUTE
// ==========================================
// The mobile app calls this to load the Home Screen
router.get('/home', contentController.getHomeContent);

// ==========================================
// 🛠️ 2. ADMIN CATEGORY ROUTES
// ==========================================
// Get all categories for the admin table
router.get('/categories', verifyToken, restrictTo('ADMIN'), contentController.getAllCategories);

// Create a new category
router.post('/categories', verifyToken, restrictTo('ADMIN'), contentController.createCategory);

// Update an existing category
router.put('/categories/:id', verifyToken, restrictTo('ADMIN'), contentController.updateCategory);
router.patch('/categories/:id', verifyToken, restrictTo('ADMIN'), contentController.updateCategory);

// Delete a category
router.delete('/categories/:id', verifyToken, restrictTo('ADMIN'), contentController.deleteCategory);

// ==========================================
// 🖼️ 3. ADMIN PROMOTION ROUTES
// ==========================================
// Get all promotions for the admin table
router.get('/promotions', verifyToken, restrictTo('ADMIN'), contentController.getAllPromotions);

// Create a new promotion (with image upload)
router.post('/promotions', verifyToken, restrictTo('ADMIN'), upload.single('image'), contentController.createPromotion);

// Update an existing promotion (with optional image upload)
router.put('/promotions/:id', verifyToken, restrictTo('ADMIN'), upload.single('image'), contentController.updatePromotion);
router.patch('/promotions/:id', verifyToken, restrictTo('ADMIN'), upload.single('image'), contentController.updatePromotion);

// Delete a promotion
router.delete('/promotions/:id', verifyToken, restrictTo('ADMIN'), contentController.deletePromotion);

module.exports = router;
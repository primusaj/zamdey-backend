const express = require('express');
const router = express.Router();
const contentController = require('../controllers/contentController');
const authMiddleware = require('../middleware/authMiddleware');
const upload = require('../middleware/uploadMiddleware'); // Assuming you have multer setup here

const verifyToken = authMiddleware.verifyToken || authMiddleware;

// ==========================================
// 📱 1. PUBLIC APP ROUTE
// ==========================================
// The mobile app calls this to load the Home Screen
router.get('/home', contentController.getHomeContent);

// ==========================================
// 🛠️ 2. ADMIN CATEGORY ROUTES
// ==========================================
// Get all categories for the admin table
router.get('/categories', verifyToken, contentController.getAllCategories);

// Create a new category
router.post('/categories', verifyToken, contentController.createCategory);

// Update an existing category
router.put('/categories/:id', verifyToken, contentController.updateCategory);

// Delete a category
router.delete('/categories/:id', verifyToken, contentController.deleteCategory);

// ==========================================
// 🖼️ 3. ADMIN PROMOTION ROUTES
// ==========================================
// Get all promotions for the admin table
router.get('/promotions', verifyToken, contentController.getAllPromotions);

// Create a new promotion (with image upload)
router.post('/promotions', verifyToken, upload.single('image'), contentController.createPromotion);

// Update an existing promotion (with optional image upload)
router.put('/promotions/:id', verifyToken, upload.single('image'), contentController.updatePromotion);

// Delete a promotion
router.delete('/promotions/:id', verifyToken, contentController.deletePromotion);

module.exports = router;
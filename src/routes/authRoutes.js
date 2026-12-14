const express = require('express');
const router = express.Router();
const authController = require('../controllers/authController');
const { verifyToken } = require('../middleware/authMiddleware');
const upload = require('../middleware/uploadMiddleware');

// 3. 🚨 EXACT MATCH TO OUR NEW FRONTEND & SCHEMA
const uploadFields = upload.fields([
  { name: 'idCardFront', maxCount: 1 },
  { name: 'idCardBack', maxCount: 1 },
  { name: 'drivingLicense', maxCount: 1 }
]);

// ==========================================
// 🚀 ROUTES
// ==========================================

// Public Routes
router.post('/register', uploadFields, authController.register);
router.post('/login', authController.login);

// Global Settings 
router.get('/support', authController.getSupportInfo); 

// Protected Profile & Admin Routes
router.patch('/support', verifyToken, authController.updateSupportInfo); 
router.get('/profile', verifyToken, authController.getProfile);
router.patch('/profile', verifyToken, authController.updateProfile);
router.delete('/profile', verifyToken, authController.deleteAccount); 

module.exports = router;
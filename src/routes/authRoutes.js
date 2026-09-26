const express = require('express');
const router = express.Router();
const authController = require('../controllers/authController');
const { verifyToken } = require('../middleware/authMiddleware');
const multer = require('multer');
const fs = require('fs');
const path = require('path');

// ==========================================
// 📂 MULTER FILE UPLOAD CONFIGURATION
// ==========================================

// 1. Ensure the 'uploads' directory exists
const uploadDir = 'uploads/';
if (!fs.existsSync(uploadDir)){
    fs.mkdirSync(uploadDir, { recursive: true });
}

// 2. Configure Storage Settings
const storage = multer.diskStorage({
  destination: function (req, file, cb) {
    cb(null, uploadDir); 
  },
  filename: function (req, file, cb) {
    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
    cb(null, file.fieldname + '-' + uniqueSuffix + path.extname(file.originalname));
  }
});

const upload = multer({ storage: storage });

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
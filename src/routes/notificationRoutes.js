const express = require('express');
const router = express.Router();
const notificationController = require('../controllers/notificationController');

// Handles both standard and destructured verifyToken exports depending on your middleware setup
const authMiddleware = require('../middleware/authMiddleware');
const verifyToken = authMiddleware.verifyToken || authMiddleware;

// 📥 Fetch user's notification history & unread count
router.get('/', verifyToken, notificationController.getNotifications);

// ✅ Mark a specific notification as read (when clicked)
router.patch('/:id/read', verifyToken, notificationController.markAsRead);

// 🚀 Mark ALL notifications as read
router.patch('/read-all', verifyToken, notificationController.markAllAsRead);

module.exports = router;
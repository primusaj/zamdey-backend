const express = require('express');
const router = express.Router();
const notificationController = require('../controllers/notificationController');

// Handles both standard and destructured verifyToken exports depending on your middleware setup
const authMiddleware = require('../middleware/authMiddleware');
const verifyToken = authMiddleware.verifyToken || authMiddleware;

// 📥 Fetch user's notification history & unread count
router.get('/', verifyToken, notificationController.getNotifications);

// 🔔 Register or clear mobile push token
router.post('/push-token', verifyToken, notificationController.registerPushToken);
router.delete('/push-token', verifyToken, notificationController.removePushToken);

// 🚀 Mark ALL notifications as read
router.patch('/read-all', verifyToken, notificationController.markAllAsRead);

// ✅ Mark a specific notification as read (when clicked)
router.patch('/:id/read', verifyToken, notificationController.markAsRead);

module.exports = router;
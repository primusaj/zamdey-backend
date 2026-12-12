const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();
const notificationService = require('../services/notificationService');

// ==========================================
// 📥 FETCH ALL NOTIFICATIONS
// ==========================================
exports.getNotifications = async (req, res) => {
    try {
        // Works for Admins, Vendors, Riders, and Customers
        const userId = req.user.id || req.user.userId; 
        
        const result = await notificationService.getUserNotifications(userId);
        
        if (!result.success) {
            return res.status(500).json(result);
        }
        
        res.json(result);
    } catch (error) {
        console.error("Controller Error:", error);
        res.status(500).json({ success: false, error: 'Server error fetching notifications' });
    }
};

// ==========================================
// 🔔 REGISTER / REMOVE EXPO PUSH TOKEN
// ==========================================
exports.registerPushToken = async (req, res) => {
    try {
        const userId = req.user.id || req.user.userId;
        const token = req.body.push_token ?? req.body.token;

        if (!token || typeof token !== 'string' || !token.trim()) {
            return res.status(400).json({ success: false, message: 'push_token is required' });
        }

        const cleanToken = token.trim();
        await prisma.user.update({
            where: { id: userId },
            data: { push_token: cleanToken }
        });

        res.json({ success: true, message: 'Push token registered', push_token: cleanToken });
    } catch (error) {
        console.error("Register Push Token Error:", error);
        res.status(500).json({ success: false, error: 'Server error saving push token' });
    }
};

exports.removePushToken = async (req, res) => {
    try {
        const userId = req.user.id || req.user.userId;

        await prisma.user.update({
            where: { id: userId },
            data: { push_token: null }
        });

        res.json({ success: true, message: 'Push token cleared' });
    } catch (error) {
        console.error("Remove Push Token Error:", error);
        res.status(500).json({ success: false, error: 'Server error removing push token' });
    }
};

// ==========================================
// ✅ MARK SINGLE NOTIFICATION AS READ
// ==========================================
exports.markAsRead = async (req, res) => {
    try {
        const userId = req.user.id || req.user.userId;
        const { id } = req.params;
        
        const result = await notificationService.markAsRead(id, userId);
        res.json(result);
    } catch (error) {
        res.status(500).json({ success: false, error: 'Server error marking notification as read' });
    }
};

// ==========================================
// 🚀 MARK ALL AS READ
// ==========================================
exports.markAllAsRead = async (req, res) => {
    try {
        const userId = req.user.id || req.user.userId;
        
        const result = await notificationService.markAllAsRead(userId);
        res.json(result);
    } catch (error) {
        res.status(500).json({ success: false, error: 'Server error marking all as read' });
    }
};
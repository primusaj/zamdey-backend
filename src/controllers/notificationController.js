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
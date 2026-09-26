const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

/**
 * 📢 THE MASTER BROADCASTER
 * Saves to DB, emits via Socket.io, and sends a Mobile Push Notification
 */
exports.sendNotification = async ({ userId, title, body, type = 'SYSTEM_ALERT', targetId = null, io = null }) => {
    try {
        // 1. Save to Database (Notification History)
        const notification = await prisma.notification.create({
            data: {
                user_id: userId,
                title,
                body,
                type,
                target_id: targetId
            }
        });

        // 2. Fetch User to check for Mobile Push Token and Role
        const user = await prisma.user.findUnique({
            where: { id: userId },
            select: { push_token: true, role: true }
        });

        if (!user) throw new Error("User not found");

        // 3. Emit via Socket.io (In-App Real-Time Web Alerts)
        if (io) {
            // Ping the specific private user room we defined in server.js
            const roomName = `${user.role.toLowerCase()}_${userId}`;
            io.to(roomName).emit('new_notification', notification);
        }

        // 4. Send via Expo Push API (For Mobile App Background Wake-up)
        // 🚨 FIX: We dynamically import Expo here because expo-server-sdk is now ESM-only
        if (user.push_token) {
            try {
                const { Expo } = await import('expo-server-sdk');
                const expo = new Expo();

                if (Expo.isExpoPushToken(user.push_token)) {
                    let messages = [{
                        to: user.push_token,
                        sound: 'default',
                        title: title,
                        body: body,
                        data: { targetId, type, notificationId: notification.id },
                    }];

                    let chunks = expo.chunkPushNotifications(messages);
                    // Fire and forget (don't await chunk sending to prevent slowing down the main thread)
                    (async () => {
                        for (let chunk of chunks) {
                            try {
                                await expo.sendPushNotificationsAsync(chunk);
                            } catch (pushError) {
                                console.error("❌ Expo Push Failed:", pushError);
                            }
                        }
                    })();
                }
            } catch (importError) {
                console.error("❌ Failed to dynamically import Expo SDK:", importError);
            }
        }

        return { success: true, notification };

    } catch (error) {
        console.error("❌ Notification Service Error:", error);
        return { success: false, error: error.message };
    }
};

/**
 * 📥 FETCH UNREAD NOTIFICATIONS (For the Bell Icon)
 */
exports.getUserNotifications = async (userId) => {
    try {
        const notifications = await prisma.notification.findMany({
            where: { user_id: userId },
            orderBy: { created_at: 'desc' },
            take: 50 // Limit to last 50 alerts
        });
        
        const unreadCount = notifications.filter(n => !n.is_read).length;

        return { success: true, notifications, unreadCount };
    } catch (error) {
        console.error("Fetch Notifications Error:", error);
        return { success: false, error: error.message };
    }
};

/**
 * ✅ MARK NOTIFICATION AS READ
 */
exports.markAsRead = async (notificationId, userId) => {
    try {
        const updated = await prisma.notification.updateMany({
            where: { 
                id: notificationId,
                user_id: userId // Security check
            },
            data: { is_read: true }
        });
        return { success: true, updatedCount: updated.count };
    } catch (error) {
        return { success: false, error: error.message };
    }
};

/**
 * ✅ MARK ALL AS READ
 */
exports.markAllAsRead = async (userId) => {
    try {
        const updated = await prisma.notification.updateMany({
            where: { user_id: userId, is_read: false },
            data: { is_read: true }
        });
        return { success: true, updatedCount: updated.count };
    } catch (error) {
        return { success: false, error: error.message };
    }
};
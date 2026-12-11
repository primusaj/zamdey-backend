const express = require('express');
const router = express.Router();
const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();
const { verifyToken, restrictTo, optionalAuth } = require('../middleware/authMiddleware');
const notificationService = require('../services/notificationService');

// GET /api/support - Public support contacts & platform settings
router.get('/', async (req, res) => {
  try {
    let settings = await prisma.platformSettings.findFirst();
    if (!settings) {
      settings = {
        support_phone: '+237670000000',
        support_whatsapp: '237670000000'
      };
    }

    res.json({
      success: true,
      support_phone: settings.support_phone,
      support_whatsapp: settings.support_whatsapp,
      contacts: {
        phone: settings.support_phone,
        whatsapp: settings.support_whatsapp
      }
    });
  } catch (error) {
    console.error('Support Fetch Error:', error);
    res.status(500).json({ success: false, message: 'Failed to fetch support settings' });
  }
});

// PUT / PATCH /api/support - Admin update support contacts + Socket.IO sync
const updateSupportHandler = async (req, res) => {
  try {
    const support_phone = req.body.support_phone ?? req.body.phone;
    const support_whatsapp = req.body.support_whatsapp ?? req.body.whatsapp;

    const existing = await prisma.platformSettings.findFirst();
    const saved = existing
      ? await prisma.platformSettings.update({
          where: { id: existing.id },
          data: {
            ...(support_phone !== undefined && { support_phone }),
            ...(support_whatsapp !== undefined && { support_whatsapp })
          }
        })
      : await prisma.platformSettings.create({
          data: {
            support_phone: support_phone || '+237670000000',
            support_whatsapp: support_whatsapp || '237670000000'
          }
        });

    req.app.get('socketio')?.emit('platform_settings_updated', saved);
    res.json({ success: true, settings: saved, contacts: { phone: saved.support_phone, whatsapp: saved.support_whatsapp } });
  } catch (error) {
    console.error('Support Update Error:', error);
    res.status(500).json({ success: false, message: 'Failed to update support settings' });
  }
};

router.put('/', verifyToken, restrictTo('ADMIN'), updateSupportHandler);
router.patch('/', verifyToken, restrictTo('ADMIN'), updateSupportHandler);

// POST /api/support - Submit a support ticket/message to admins
router.post('/', optionalAuth, async (req, res) => {
  try {
    const { subject, message, name, phone, email } = req.body;
    if (!message || !String(message).trim()) {
      return res.status(400).json({ success: false, message: 'Support message is required.' });
    }

    const io = req.app.get('socketio');
    const senderInfo = req.user?.email || email || phone || name || 'Anonymous User';
    const admins = await prisma.user.findMany({ where: { role: 'ADMIN' } });

    for (const admin of admins) {
      await notificationService.sendNotification({
        userId: admin.id,
        title: `Support Request: ${subject || 'General Help'}`,
        body: `From ${senderInfo}: ${String(message).trim()}`,
        type: 'SYSTEM_ALERT',
        io
      });
    }

    res.status(201).json({ success: true, message: 'Support request submitted.' });
  } catch (error) {
    console.error('Support Ticket Error:', error);
    res.status(500).json({ success: false, message: 'Failed to submit support request' });
  }
});

module.exports = router;

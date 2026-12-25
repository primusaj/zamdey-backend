const express = require('express');
const router = express.Router();
const prisma = require('../utils/prisma');
const { verifyToken, restrictTo, optionalAuth } = require('../middleware/authMiddleware');
const notificationService = require('../services/notificationService');

// GET /api/support - Public support contacts & platform settings
router.get('/', async (req, res) => {
  const defaultContacts = {
    support_phone: '+237670000000',
    support_whatsapp: '237670000000'
  };

  if (!prisma.isDatabaseConfigured()) {
    return res.json({
      success: true,
      support_phone: defaultContacts.support_phone,
      support_whatsapp: defaultContacts.support_whatsapp,
      contacts: {
        phone: defaultContacts.support_phone,
        whatsapp: defaultContacts.support_whatsapp
      }
    });
  }

  try {
    let settings = await prisma.platformSettings.findFirst();
    if (!settings) {
      settings = defaultContacts;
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

const VALID_TICKET_STATUSES = ['OPEN', 'IN_PROGRESS', 'RESOLVED', 'CLOSED'];

const formatTicket = (ticket) => ({
  ...ticket,
  name: ticket.name || ticket.user?.full_name || 'Anonymous User',
  email: ticket.email || ticket.user?.email || null,
  phone: ticket.phone || ticket.user?.phone || null
});

// GET /api/support/tickets - Fetch support tickets (admins see all, users see their own)
router.get('/tickets', verifyToken, async (req, res) => {
  try {
    const userId = req.user.id || req.user.userId;
    const isAdmin = (req.user.role || req.user.userRole || '').toUpperCase() === 'ADMIN';
    const rawStatus = req.query.status ? String(req.query.status).trim().toUpperCase() : null;

    const where = {
      ...(isAdmin ? {} : { user_id: userId }),
      ...(rawStatus && VALID_TICKET_STATUSES.includes(rawStatus) ? { status: rawStatus } : {})
    };

    const tickets = await prisma.supportTicket.findMany({
      where,
      include: {
        user: { select: { id: true, full_name: true, email: true, phone: true, role: true } }
      },
      orderBy: { created_at: 'desc' }
    });

    const formatted = tickets.map(formatTicket);
    res.json({ success: true, count: formatted.length, tickets: formatted });
  } catch (error) {
    console.error('Support Tickets Fetch Error:', error);
    res.status(500).json({ success: false, message: 'Failed to fetch support tickets' });
  }
});

// GET /api/support/tickets/:id - View a single ticket (admin or owner)
router.get('/tickets/:id', verifyToken, async (req, res) => {
  try {
    const userId = req.user.id || req.user.userId;
    const isAdmin = (req.user.role || req.user.userRole || '').toUpperCase() === 'ADMIN';

    const ticket = await prisma.supportTicket.findUnique({
      where: { id: req.params.id },
      include: {
        user: { select: { id: true, full_name: true, email: true, phone: true, role: true } }
      }
    });

    if (!ticket) {
      return res.status(404).json({ success: false, message: 'Support ticket not found' });
    }
    if (!isAdmin && ticket.user_id !== userId) {
      return res.status(403).json({ success: false, message: 'Access denied' });
    }

    res.json({ success: true, ticket: formatTicket(ticket) });
  } catch (error) {
    console.error('Support Ticket Fetch Error:', error);
    res.status(500).json({ success: false, message: 'Failed to fetch support ticket' });
  }
});

// PATCH / PUT /api/support/tickets/:id (+ /status) - Admin update ticket status
const updateTicketStatusHandler = async (req, res) => {
  try {
    const { id } = req.params;
    const status = String(req.body.status || '').trim().toUpperCase();
    if (!VALID_TICKET_STATUSES.includes(status)) {
      return res.status(400).json({
        success: false,
        message: `Invalid status. Allowed values: ${VALID_TICKET_STATUSES.join(', ')}`
      });
    }

    const existing = await prisma.supportTicket.findUnique({ where: { id } });
    if (!existing) {
      return res.status(404).json({ success: false, message: 'Support ticket not found' });
    }

    const updated = await prisma.supportTicket.update({
      where: { id },
      data: { status },
      include: {
        user: { select: { id: true, full_name: true, email: true, phone: true, role: true } }
      }
    });

    const formatted = formatTicket(updated);
    const io = req.app.get('socketio');
    if (io) {
      const admins = await prisma.user.findMany({ where: { role: 'ADMIN' }, select: { id: true } });
      for (const admin of admins) {
        io.to(`admin_${admin.id}`).emit('support_ticket_updated', formatted);
      }
    }

    res.json({ success: true, ticket: formatted });
  } catch (error) {
    console.error('Support Ticket Status Update Error:', error);
    res.status(500).json({ success: false, message: 'Failed to update support ticket' });
  }
};

router.patch('/tickets/:id', verifyToken, restrictTo('ADMIN'), updateTicketStatusHandler);
router.put('/tickets/:id', verifyToken, restrictTo('ADMIN'), updateTicketStatusHandler);
router.patch('/tickets/:id/status', verifyToken, restrictTo('ADMIN'), updateTicketStatusHandler);

// POST /api/support - Submit a support ticket/complaint to admins
router.post('/', optionalAuth, async (req, res) => {
  try {
    const { subject, name, phone, email } = req.body;
    const rawMessage = req.body.message ?? req.body.complaint ?? req.body.description ?? req.body.body;
    if (!rawMessage || !String(rawMessage).trim()) {
      return res.status(400).json({ success: false, message: 'Support message is required.' });
    }

    const cleanSubject = (subject && String(subject).trim()) || 'General Help';
    const cleanMessage = String(rawMessage).trim();
    const userId = req.user?.id || req.user?.userId || null;

    let profileUser = null;
    if (userId) {
      profileUser = await prisma.user.findUnique({
        where: { id: userId },
        select: { id: true, full_name: true, email: true, phone: true, role: true }
      });
    }

    const ticket = await prisma.supportTicket.create({
      data: {
        user_id: userId,
        name: name ? String(name).trim() : (profileUser?.full_name || null),
        email: email ? String(email).trim().toLowerCase() : (profileUser?.email || req.user?.email || null),
        phone: phone ? String(phone).trim() : (profileUser?.phone || null),
        subject: cleanSubject,
        message: cleanMessage
      },
      include: {
        user: { select: { id: true, full_name: true, email: true, phone: true, role: true } }
      }
    });

    const formatted = formatTicket(ticket);
    const io = req.app.get('socketio');
    const senderInfo = formatted.email || formatted.phone || formatted.name || 'Anonymous User';
    const admins = await prisma.user.findMany({ where: { role: 'ADMIN' }, select: { id: true } });

    for (const admin of admins) {
      if (io) {
        io.to(`admin_${admin.id}`).emit('support_ticket_created', formatted);
      }
      await notificationService.sendNotification({
        userId: admin.id,
        title: `Support Request: ${cleanSubject}`,
        body: `From ${senderInfo}: ${cleanMessage}`,
        type: 'SYSTEM_ALERT',
        targetId: ticket.id,
        io
      });
    }

    res.status(201).json({ success: true, message: 'Support request submitted.', ticket: formatted });
  } catch (error) {
    console.error('Support Ticket Error:', error);
    res.status(500).json({ success: false, message: 'Failed to submit support request' });
  }
});

module.exports = router;

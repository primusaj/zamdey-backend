const express = require('express');
const dotenv = require('dotenv');
dotenv.config();

const cors = require('cors');
const http = require('http'); 
const { Server } = require('socket.io'); 
const path = require('path'); 
const prisma = require('./utils/prisma');
const { ensureSchema } = require('./utils/ensureSchema');
const { ensureAdminSeeded } = require('./utils/seedAdmin');

// Import Routes
const authRoutes = require('./routes/authRoutes');
const adminRoutes = require('./routes/adminRoutes');
const restaurantRoutes = require('./routes/restaurantRoutes');
const riderRoutes = require('./routes/riderRoutes');
const orderRoutes = require('./routes/ordersRoutes'); 
const zoneRoutes = require('./routes/zoneRoutes');
const menuRoutes = require('./routes/menuRoutes');
const paymentRoutes = require('./routes/paymentRoutes'); 
const notificationRoutes = require('./routes/notificationRoutes'); // 🔔 1. IMPORT THIS
const contentRoutes = require('./routes/contentRoutes'); // 🖼️ IMPORT CONTENT ROUTES
const supportRoutes = require('./routes/supportRoutes');

const syncAndSeed = async () => {
  const ok = await ensureSchema();
  await ensureAdminSeeded().catch((err) => {
    console.error('⚠️ Startup admin seed warning:', err.message);
  });
  return ok;
};

let schemaReadyPromise = syncAndSeed().catch((err) => {
  console.error('⚠️ Startup schema sync warning:', err.message);
  return false;
});

const app = express();
app.set('trust proxy', 1);
const server = http.createServer(app); 

const normalizeOrigin = (origin) =>
  typeof origin === 'string' ? origin.trim().replace(/\/+$/, '').toLowerCase() : '';

const envOrigins = [
  process.env.FRONTEND_URL,
  process.env.DASHBOARD_URL,
  process.env.APP_URL,
  ...(process.env.ALLOWED_ORIGINS ? process.env.ALLOWED_ORIGINS.split(',') : [])
]
  .map(normalizeOrigin)
  .filter(Boolean);

const allowedOrigins = Array.from(new Set([
  'https://zamdey.com',
  'https://www.zamdey.com',
  'http://zamdey.com',
  'http://www.zamdey.com',
  'https://admin.zamdey.com',
  'https://vendor.zamdey.com',
  'https://dashboard.zamdey.com',
  'https://zamdey-dashboard.vercel.app',
  'https://zamdey-admin.vercel.app',
  'http://localhost:3000',
  'http://localhost:3001',
  'http://localhost:5173',
  'http://localhost:8081',
  'http://127.0.0.1:8081',
  'http://localhost:19006',
  ...envOrigins
]));

const isOriginAllowed = (origin) => {
  if (!origin) return true;
  const normalized = normalizeOrigin(origin);
  if (allowedOrigins.includes(normalized)) return true;
  if (/^https?:\/\/([a-z0-9-]+\.)?zamdey\.com$/i.test(normalized)) return true;
  if (/^https:\/\/([a-z0-9-]+\.)+run\.app$/i.test(normalized)) return true;
  return false;
};

const corsOptions = {
  origin: function (origin, callback) {
    // Allow requests with no origin (like mobile apps, curl, or Postman)
    if (isOriginAllowed(origin)) {
      callback(null, true);
    } else {
      // Return false instead of throwing so disallowed origins receive a clean 204/403 instead of HTTP 500
      callback(null, false);
    }
  },
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With', 'Accept', 'Origin'],
  credentials: true,
  optionsSuccessStatus: 204
};

// Configure Socket.io with CORS for Next.js dashboards
const io = new Server(server, {
  cors: {
    origin: corsOptions.origin,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
    credentials: true
  }
});

// Make 'io' globally accessible to all controllers
app.set('socketio', io);

// Middleware
app.use((req, res, next) => {
  if (req.method === 'OPTIONS' && req.headers.origin && !isOriginAllowed(req.headers.origin)) {
    return res.status(403).json({ success: false, message: 'Origin not allowed by CORS' });
  }
  next();
});
app.use(cors(corsOptions));
app.options(/.*/, cors(corsOptions));


// Serve local static files if cached on disk, otherwise serve persisted files from PostgreSQL
app.use('/uploads', express.static(path.join(process.cwd(), 'uploads'), {
  setHeaders: (res) => {
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  }
}));

app.get('/uploads/:filename', async (req, res) => {
  try {
    const filename = path.basename(req.params.filename || '');
    if (!filename || !prisma.isDatabaseConfigured()) {
      return res.status(404).json({ message: 'File not found' });
    }

    const media = await prisma.mediaFile.findUnique({ where: { filename } });
    if (!media || !media.data) {
      return res.status(404).json({ message: 'File not found' });
    }

    res.setHeader('Content-Type', media.mime_type || 'image/jpeg');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    return res.send(Buffer.from(media.data));
  } catch (error) {
    console.error('Serve Upload Error:', error);
    return res.status(500).json({ message: 'Failed to load image' });
  }
});

// 🛡️ CRITICAL SECURITY BYPASS: WEBHOOKS
app.use('/api/payments/pawapay/webhook', express.raw({ type: 'application/json' }));

// GLOBAL PARSERS
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ limit: '50mb', extended: true }));

// 🩺 ROOT & HEALTH CHECK ROUTES
app.get('/', (req, res) => {
  res.json({
    success: true,
    status: 'ok',
    service: 'zamdey-backend',
    databaseConfigured: prisma.isDatabaseConfigured()
  });
});

app.get('/health', (req, res) => {
  res.json({
    success: true,
    status: 'ok',
    service: 'zamdey-backend',
    databaseConfigured: prisma.isDatabaseConfigured()
  });
});

app.get('/api/health', (req, res) => {
  res.json({
    success: true,
    status: 'ok',
    service: 'zamdey-backend',
    databaseConfigured: prisma.isDatabaseConfigured(),
    timestamp: new Date().toISOString()
  });
});

// 🔄 ENSURE RUNTIME SCHEMA SYNC BEFORE API REQUESTS
app.use('/api', async (req, res, next) => {
  if (!prisma.isDatabaseConfigured()) {
    const isPublicSupportGet =
      req.method === 'GET' &&
      (req.path === '/support' || req.path === '/auth/support');
    if (isPublicSupportGet) {
      return next();
    }
    return res.status(503).json({
      success: false,
      message: 'Database is not configured. Please set the DATABASE_URL environment variable.'
    });
  }

  try {
    const ok = await schemaReadyPromise;
    if (!ok) {
      schemaReadyPromise = syncAndSeed().catch(() => false);
      await schemaReadyPromise;
    }
  } catch (err) {
    console.error('⚠️ Request schema check failed:', err.message);
  }
  next();
});

// --- MOUNT ROUTES ---
app.use('/api/auth', authRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/restaurant', restaurantRoutes);
app.use('/api/rider', riderRoutes); 
app.use('/api/orders', orderRoutes); 
app.use('/api/zones', zoneRoutes);
app.use('/api/menu', menuRoutes);
app.use('/api/payments', paymentRoutes);
app.use('/api/notifications', notificationRoutes); // 🔔 2. MOUNT THIS
app.use('/api/content', contentRoutes); // 🖼️ MOUNT CONTENT ROUTES
app.use('/api/support', supportRoutes);

// Global error handler for CORS, malformed JSON, and upload errors
app.use((err, req, res, next) => {
  if (err && err.message === 'Not allowed by CORS') {
    return res.status(403).json({ success: false, message: 'Origin not allowed by CORS' });
  }
  if (err && err.type === 'entity.parse.failed') {
    return res.status(400).json({ success: false, message: 'Invalid JSON request body' });
  }
  if (err && err.name === 'MulterError') {
    return res.status(400).json({ success: false, message: err.message });
  }
  if (err && err.message === 'Invalid file type. Only images are allowed!') {
    return res.status(400).json({ success: false, message: err.message });
  }
  console.error('Unhandled Express Error:', err?.message || err);
  return res.status(500).json({ success: false, message: 'Internal server error' });
});

// ============================================================
// 📡 SOCKET.IO INFRASTRUCTURE: OPERATION FLEETPULSE
// ============================================================
io.on('connection', (socket) => {
  console.log(`⚡ Client Connected to Socket: ${socket.id}`);
  
  // 📍 1. Geographic Rider Fleet Broadcast Room
  socket.on('join_zone_room', (zoneId) => {
    if (!zoneId) return;
    const roomName = `zone_${zoneId}`;
    socket.join(roomName);
    console.log(`🛵 Rider/Vendor ${socket.id} joined Broadcast Channel: ${roomName}`);
  });

  // 🔒 2. Private Targeted Profile Channel (For Direct Handshakes, Status Shifts, or Customer tracking)
  socket.on('join_profile_room', ({ role, profileId }) => {
    if (!role || !profileId) return;
    const roomName = `${role.toLowerCase()}_${profileId}`;
    socket.join(roomName);
    console.log(`🔑 Secure Channel opened for ${role}: ${roomName} (Socket: ${socket.id})`);
  });

  // Legacy fallback room for vendors if still referenced inside older dashboard builds
  socket.on('join_vendor_room', (restaurantId) => {
      if (!restaurantId) return;
      socket.join(restaurantId);
      console.log(`Vendor legacy room assignment for ID: ${restaurantId}`);
  });

  socket.on('disconnect', () => {
    console.log(`🔴 Client Disconnected from Gateway: ${socket.id}`);
  });
});

// 🚀 START SERVER
const PORT = process.env.PORT || 3000;

server.listen(PORT, '0.0.0.0', () => {
  console.log(`✅ Server & WebSockets running on port ${PORT}`);
});

module.exports = { app, server };
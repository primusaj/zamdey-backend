const fs = require('fs');
const path = require('path');
const prisma = require('./prisma');

const MIME_EXT_MAP = {
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/avif': '.avif',
  'image/svg+xml': '.svg',
  'image/heic': '.heic',
  'image/heif': '.heif',
};

const getBaseUrl = (req) => {
  const configured = (process.env.BACKEND_URL || process.env.PUBLIC_URL || '').trim().replace(/\/+$/, '');
  if (configured) return configured;

  if (!req) return '';

  const forwardedHost = req.headers?.['x-forwarded-host'];
  const host = (Array.isArray(forwardedHost) ? forwardedHost[0] : forwardedHost || req.get?.('host') || '')
    .split(',')[0]
    .trim();

  if (!host) return '';

  const forwardedProto = req.headers?.['x-forwarded-proto'];
  let proto = (Array.isArray(forwardedProto) ? forwardedProto[0] : forwardedProto || req.protocol || 'https')
    .split(',')[0]
    .trim()
    .toLowerCase();

  if (!proto || (!host.includes('localhost') && !host.startsWith('127.0.0.1'))) {
    proto = 'https';
  }

  return `${proto}://${host}`;
};

const resolveMediaUrl = (value, req) => {
  if (!value || typeof value !== 'string') return value;
  const trimmed = value.trim();
  if (!trimmed) return trimmed;
  if (/^(https?:\/\/|data:)/i.test(trimmed)) return trimmed;

  const normalizedPath = trimmed.replace(/\\/g, '/').replace(/^\/+/, '');
  const baseUrl = getBaseUrl(req);
  return baseUrl ? `${baseUrl}/${normalizedPath}` : `/${normalizedPath}`;
};

const getExtension = (file) => {
  const originalExt = path.extname(file?.originalname || '').toLowerCase();
  if (originalExt) return originalExt;
  return MIME_EXT_MAP[(file?.mimetype || '').toLowerCase()] || '.jpg';
};

const saveUploadedFile = async (file, req) => {
  if (!file) return null;

  const ext = getExtension(file);
  const uniqueSuffix = `${Date.now()}-${Math.round(Math.random() * 1e9)}`;
  const filename = `${file.fieldname || 'image'}-${uniqueSuffix}${ext}`;
  const mimeType = file.mimetype && file.mimetype !== 'application/octet-stream'
    ? file.mimetype
    : 'image/jpeg';

  let buffer = file.buffer;
  if (!buffer && file.path && fs.existsSync(file.path)) {
    buffer = fs.readFileSync(file.path);
  }

  if (buffer && prisma.isDatabaseConfigured && prisma.isDatabaseConfigured()) {
    await prisma.mediaFile.create({
      data: {
        filename,
        mime_type: mimeType,
        data: buffer,
      },
    });
  } else if (buffer) {
    const uploadDir = path.join(process.cwd(), 'uploads');
    if (!fs.existsSync(uploadDir)) {
      fs.mkdirSync(uploadDir, { recursive: true });
    }
    fs.writeFileSync(path.join(uploadDir, filename), buffer);
  }

  return resolveMediaUrl(`uploads/${filename}`, req);
};

module.exports = {
  getBaseUrl,
  resolveMediaUrl,
  saveUploadedFile,
};

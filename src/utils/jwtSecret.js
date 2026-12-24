const crypto = require('crypto');

const getJwtSecret = () => {
  const configured = (process.env.JWT_SECRET || '').trim();
  if (configured) {
    return configured;
  }

  if (process.env.NODE_ENV === 'production') {
    throw new Error('JWT_SECRET environment variable must be configured in production.');
  }

  if (!global.__zamdeyDevJwtSecret) {
    global.__zamdeyDevJwtSecret = crypto.randomBytes(32).toString('hex');
    console.warn('⚠️ JWT_SECRET not set. Using an ephemeral secret for non-production runtime.');
  }

  return global.__zamdeyDevJwtSecret;
};

module.exports = { getJwtSecret };

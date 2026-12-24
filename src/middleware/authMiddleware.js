const jwt = require('jsonwebtoken');
const { getJwtSecret } = require('../utils/jwtSecret');

// ==========================================
// 🛡️ WORKFLOW 1: STRICT AUTHENTICATION CHECK
// ==========================================
exports.verifyToken = (req, res, next) => {
  const authHeader = req.headers['authorization'];

  if (!authHeader) {
    return res.status(403).json({ success: false, message: 'No token provided' });
  }

  const token = authHeader.startsWith('Bearer ') ? authHeader.split(' ')[1] : authHeader;

  let secret;
  try {
    secret = getJwtSecret();
  } catch (err) {
    console.error('❌ Auth configuration error:', err.message);
    return res.status(500).json({ success: false, message: 'Server authentication misconfigured' });
  }

  jwt.verify(token, secret, (err, decoded) => {
    if (err) {
      return res.status(401).json({ success: false, message: 'Unauthorized or expired token' });
    }
    
    req.user = decoded;
    next();
  });
};

// ==========================================
// 🚦 WORKFLOW 2: ROLE-BASED ACCESS CONTROL (RBAC)
// ==========================================
exports.restrictTo = (...allowedRoles) => {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ success: false, message: 'Authentication required' });
    }

    const userRole = (req.user.role || req.user.userRole || '').toUpperCase();
    const normalizedAllowedRoles = allowedRoles.map(role => role.toUpperCase());

    if (!normalizedAllowedRoles.includes(userRole)) {
      return res.status(403).json({ 
        success: false, 
        message: `Access denied: Requires one of [${allowedRoles.join(', ')}], but got [${userRole}]` 
      });
    }

    next();
  };
};

// ==========================================
// 🔓 WORKFLOW 3: OPTIONAL AUTH (THE GHOST KILLER)
// ==========================================
exports.optionalAuth = (req, res, next) => {
  const authHeader = req.headers['authorization'];

  // If no token, just let them pass as a guest
  if (!authHeader) {
    return next();
  }

  const token = authHeader.startsWith('Bearer ') ? authHeader.split(' ')[1] : authHeader;

  let secret;
  try {
    secret = getJwtSecret();
  } catch {
    return next();
  }

  jwt.verify(token, secret, (err, decoded) => {
    // If the token is valid, attach the user. If it's expired/bad, ignore it and treat as guest.
    if (!err) {
      req.user = decoded;
    }
    next();
  });
};
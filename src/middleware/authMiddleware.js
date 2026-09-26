const jwt = require('jsonwebtoken');

const JWT_SECRET = process.env.JWT_SECRET || 'super_secret_key_123';

// ==========================================
// 🛡️ WORKFLOW 1: STRICT AUTHENTICATION CHECK
// ==========================================
exports.verifyToken = (req, res, next) => {
  const authHeader = req.headers['authorization'];

  if (!authHeader) {
    return res.status(403).json({ success: false, message: 'No token provided' });
  }

  const token = authHeader.startsWith('Bearer ') ? authHeader.split(' ')[1] : authHeader;

  jwt.verify(token, JWT_SECRET, (err, decoded) => {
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

  jwt.verify(token, JWT_SECRET, (err, decoded) => {
    // If the token is valid, attach the user. If it's expired/bad, ignore it and treat as guest.
    if (!err) {
      req.user = decoded;
    }
    next();
  });
};
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

const JWT_SECRET = process.env.JWT_SECRET || 'super_secret_zamdey_key_123';

// 1. Hash Password (Registration)
const hashPassword = async (password) => {
  const salt = await bcrypt.genSalt(10);
  return await bcrypt.hash(password, salt);
};

// 2. Compare Password (Login)
const comparePassword = async (rawPassword, hashedPassword) => {
  return await bcrypt.compare(rawPassword, hashedPassword);
};

// 3. Generate Token (Login success)
const generateToken = (user) => {
  return jwt.sign(
    { 
      id: user.id, 
      email: user.email, 
      role: user.role,
      restaurant_id: user.restaurant ? user.restaurant.id : null 
    },
    JWT_SECRET,
    { expiresIn: '30d' } // Token lasts 30 days
  );
};

// 4. Verify Token (Middleware)
const verifyToken = (token) => {
  return jwt.verify(token, JWT_SECRET);
};

module.exports = { hashPassword, comparePassword, generateToken, verifyToken };
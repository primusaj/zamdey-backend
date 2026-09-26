// src/controllers/addressController.js
const prisma = require('../utils/prisma');

// Add a new address
exports.addAddress = async (req, res) => {
  try {
    const { label, latitude, longitude, full_address } = req.body;
    const userId = req.user.userId;

    const newAddress = await prisma.address.create({
      data: {
        user_id: userId,
        label,
        latitude,
        longitude,
        full_address
      }
    });

    res.status(201).json(newAddress);
  } catch (error) {
    res.status(500).json({ error: 'Failed to add address' });
  }
};

// Get all my addresses
exports.getMyAddresses = async (req, res) => {
  try {
    const addresses = await prisma.address.findMany({
      where: { user_id: req.user.userId }
    });
    res.json(addresses);
  } catch (error) {
    res.status(500).json({ error: 'Could not fetch addresses' });
  }
};
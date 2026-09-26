const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

// ==========================================
// 1. GET ZONES (Public & Admin)
// ==========================================
// @desc    Get all zones
// @route   GET /api/zones?active=true
const getZones = async (req, res) => {
  try {
    const { active } = req.query;
    let whereClause = {};

    // 🔒 If the customer app requests active=true, hide disabled zones
    if (active === 'true') {
        whereClause.is_active = true;
    }

    const zones = await prisma.zone.findMany({
      where: whereClause,
      orderBy: { name: 'asc' }
    });
    res.json(zones);
  } catch (error) {
    res.status(500).json({ error: "Failed to fetch zones" });
  }
};

// ==========================================
// 2. CREATE ZONE (Admin)
// ==========================================
// @desc    Create a new zone
// @route   POST /api/zones
const createZone = async (req, res) => {
  try {
    const { name, base_price } = req.body;
    
    const existing = await prisma.zone.findUnique({ where: { name } });
    if (existing) return res.status(400).json({ error: "Zone name already exists" });

    const zone = await prisma.zone.create({
      data: { 
        name,
        // 🛠️ PATCHED: Safely handles 0 as a valid number for Free Delivery
        base_price: base_price !== undefined ? parseFloat(base_price) : 1000.0
      }
    });
    res.status(201).json(zone);
  } catch (error) {
    console.error(error);
    res.status(400).json({ error: "Failed to create zone" });
  }
};

// ==========================================
// 3. UPDATE ZONE (Admin)
// ==========================================
// @desc    Update a zone (Edit Price/Name)
// @route   PUT /api/zones/:id
const updateZone = async (req, res) => {
  try {
    const { id } = req.params;
    const { name, is_active, base_price } = req.body;

    const zone = await prisma.zone.update({
      where: { id },
      data: { 
        name, 
        is_active,
        // 🛠️ PATCHED: Safely handles 0 as a valid number
        base_price: base_price !== undefined ? parseFloat(base_price) : undefined
      }
    });
    res.json(zone);
  } catch (error) {
    res.status(400).json({ error: "Failed to update zone" });
  }
};

// ==========================================
// 4. DELETE ZONE (Admin)
// ==========================================
// @desc    Delete a zone
// @route   DELETE /api/zones/:id
const deleteZone = async (req, res) => {
  try {
    const { id } = req.params;
    await prisma.zone.delete({ where: { id } });
    res.json({ message: "Zone deleted successfully" });
  } catch (error) {
    // Usually fails if restaurants are linked to this zone
    res.status(400).json({ error: "Cannot delete zone. It is currently assigned to a restaurant." });
  }
};

module.exports = { 
  getZones, 
  createZone, 
  updateZone, 
  deleteZone 
};
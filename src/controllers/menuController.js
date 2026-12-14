const prisma = require('../utils/prisma');
const { resolveMediaUrl } = require('../utils/mediaStorage');

// GET /api/menu (Fetch popular items)
exports.getAllMenuItems = async (req, res) => {
  try {
    // Fetch top 20 items with their restaurant name
    const items = await prisma.menuItem.findMany({
      take: 20,
      include: {
        restaurant: {
          select: { restaurant_name: true }
        }
      }
    });

    // Format data for the App
    const formatted = items.map(item => ({
      id: item.id,
      name: item.name,
      description: item.description,
      price: item.price,
      // Use DB image or a fallback if missing
      image_url: resolveMediaUrl(item.image_url, req) || "https://images.unsplash.com/photo-1546069901-ba9599a7e63c?w=800",
      rating: 4.5,
      category: item.category,
      restaurant_name: item.restaurant?.restaurant_name
    }));

    res.json(formatted);
  } catch (error) {
    console.error("Menu Fetch Error:", error);
    res.status(500).json({ message: "Server Error" });
  }
};
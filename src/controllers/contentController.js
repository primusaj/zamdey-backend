const prisma = require('../utils/prisma');
const { saveUploadedFile, resolveMediaUrl } = require('../utils/mediaStorage');

// ==========================================
// 📱 1. PUBLIC APP ROUTE (For Mobile Home Screen)
// ==========================================

exports.getHomeContent = async (req, res) => {
    try {
        // Fetch active categories sorted by their sort_order
        const categories = await prisma.category.findMany({
            where: { is_active: true },
            orderBy: { sort_order: 'asc' }
        });

        // Fetch active promotions sorted by their sort_order
        const promotions = await prisma.promotion.findMany({
            where: { is_active: true },
            include: {
                restaurant: { select: { restaurant_name: true } } // Get vendor name if linked
            },
            orderBy: { sort_order: 'asc' }
        });

        const resolvedPromotions = promotions.map(p => ({
            ...p,
            image_url: resolveMediaUrl(p.image_url, req)
        }));

        res.json({ success: true, categories, promotions: resolvedPromotions });
    } catch (error) {
        console.error("Fetch Home Content Error:", error);
        res.status(500).json({ success: false, message: "Failed to load home content" });
    }
};

// ==========================================
// 🛠️ 2. ADMIN CATEGORY MANAGEMENT
// ==========================================

exports.getAllCategories = async (req, res) => {
    try {
        const categories = await prisma.category.findMany({ orderBy: { sort_order: 'asc' } });
        res.json({ success: true, categories });
    } catch (error) {
        res.status(500).json({ success: false, message: "Failed to fetch categories" });
    }
};

exports.createCategory = async (req, res) => {
    try {
        const { name, icon, color, icon_color, sort_order, is_active } = req.body;
        
        if (!name) return res.status(400).json({ success: false, message: "Category name is required" });

        const newCategory = await prisma.category.create({
            data: {
                name,
                icon: icon || "silverware-fork-knife",
                color: color || "#E0F2F1",
                icon_color: icon_color || "#00695C",
                sort_order: sort_order ? parseInt(sort_order) : 0,
                is_active: is_active !== undefined ? is_active === 'true' || is_active === true : true
            }
        });

        res.status(201).json({ success: true, category: newCategory });
    } catch (error) {
        if (error.code === 'P2002') return res.status(400).json({ success: false, message: "Category name already exists" });
        res.status(500).json({ success: false, message: "Failed to create category" });
    }
};

exports.updateCategory = async (req, res) => {
    try {
        const { id } = req.params;
        const { name, icon, color, icon_color, sort_order, is_active } = req.body;

        const updatedCategory = await prisma.category.update({
            where: { id },
            data: {
                name,
                icon,
                color,
                icon_color,
                sort_order: sort_order !== undefined ? parseInt(sort_order) : undefined,
                is_active: is_active !== undefined ? is_active === 'true' || is_active === true : undefined
            }
        });

        res.json({ success: true, category: updatedCategory });
    } catch (error) {
        res.status(500).json({ success: false, message: "Failed to update category" });
    }
};

exports.deleteCategory = async (req, res) => {
    try {
        const { id } = req.params;
        await prisma.category.delete({ where: { id } });
        res.json({ success: true, message: "Category deleted successfully" });
    } catch (error) {
        res.status(500).json({ success: false, message: "Failed to delete category" });
    }
};

// ==========================================
// 🖼️ 3. ADMIN PROMOTION (BANNER) MANAGEMENT
// ==========================================

exports.getAllPromotions = async (req, res) => {
    try {
        const promotions = await prisma.promotion.findMany({ 
            include: { restaurant: { select: { restaurant_name: true } } },
            orderBy: { sort_order: 'asc' } 
        });
        const resolvedPromotions = promotions.map(p => ({
            ...p,
            image_url: resolveMediaUrl(p.image_url, req)
        }));
        res.json({ success: true, promotions: resolvedPromotions });
    } catch (error) {
        res.status(500).json({ success: false, message: "Failed to fetch promotions" });
    }
};

exports.createPromotion = async (req, res) => {
    try {
        const { title, subtitle, color, sort_order, is_active, restaurant_id } = req.body;
        
        if (!title) return res.status(400).json({ success: false, message: "Promotion title is required" });

        // Handle Image Upload (Requires Multer middleware on the route)
        let image_url = "https://placehold.co/600x400"; 
        if (req.file) {
            image_url = await saveUploadedFile(req.file, req); 
        } else if (req.body.image_url && typeof req.body.image_url === 'string') {
            image_url = req.body.image_url; 
        }

        const newPromo = await prisma.promotion.create({
            data: {
                title,
                subtitle,
                color: color || "#00B14F",
                image_url,
                sort_order: sort_order ? parseInt(sort_order) : 0,
                is_active: is_active !== undefined ? is_active === 'true' || is_active === true : true,
                restaurant_id: restaurant_id || null
            },
            include: { restaurant: { select: { restaurant_name: true } } }
        });

        res.status(201).json({
            success: true,
            promotion: {
                ...newPromo,
                image_url: resolveMediaUrl(newPromo.image_url, req)
            }
        });
    } catch (error) {
        console.error("Create Promo Error:", error);
        res.status(500).json({ success: false, message: "Failed to create promotion" });
    }
};

exports.updatePromotion = async (req, res) => {
    try {
        const { id } = req.params;
        const { title, subtitle, color, sort_order, is_active, restaurant_id } = req.body;

        // Fetch existing to retain old image if a new one isn't uploaded
        const existingPromo = await prisma.promotion.findUnique({ where: { id } });
        if (!existingPromo) return res.status(404).json({ success: false, message: "Promotion not found" });

        let image_url = existingPromo.image_url; 
        if (req.file) {
            image_url = await saveUploadedFile(req.file, req); 
        } else if (req.body.image_url && typeof req.body.image_url === 'string') {
            image_url = req.body.image_url; 
        }

        const updatedPromo = await prisma.promotion.update({
            where: { id },
            data: {
                title,
                subtitle,
                color,
                image_url,
                sort_order: sort_order !== undefined ? parseInt(sort_order) : undefined,
                is_active: is_active !== undefined ? is_active === 'true' || is_active === true : undefined,
                restaurant_id: restaurant_id === 'null' || restaurant_id === '' ? null : restaurant_id // Allow unlinking
            },
            include: { restaurant: { select: { restaurant_name: true } } }
        });

        res.json({
            success: true,
            promotion: {
                ...updatedPromo,
                image_url: resolveMediaUrl(updatedPromo.image_url, req)
            }
        });
    } catch (error) {
        res.status(500).json({ success: false, message: "Failed to update promotion" });
    }
};

exports.deletePromotion = async (req, res) => {
    try {
        const { id } = req.params;
        await prisma.promotion.delete({ where: { id } });
        res.json({ success: true, message: "Promotion deleted successfully" });
    } catch (error) {
        res.status(500).json({ success: false, message: "Failed to delete promotion" });
    }
};
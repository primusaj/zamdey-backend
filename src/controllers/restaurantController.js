const prisma = require('../utils/prisma');
const { saveUploadedFile, resolveMediaUrl } = require('../utils/mediaStorage');
const { parseStrictWholeXaf, normalizeMomoProvider } = require('../utils/validation');
const notificationService = require('../services/notificationService');

// ==========================================
// 1. PUBLIC ROUTES (For Customer App)
// ==========================================

exports.getAllRestaurants = async (req, res) => {
  try {
    const requestedZoneRaw = req.query.user_zone_id || req.query.zone_id;
    let userZone = null;
    if (requestedZoneRaw && typeof requestedZoneRaw === 'string' && requestedZoneRaw.trim()) {
      const trimmed = requestedZoneRaw.trim();
      userZone = await prisma.zone.findUnique({ where: { id: trimmed } }).catch(() => null);
      if (!userZone) {
        userZone = await prisma.zone.findFirst({
          where: { name: { equals: trimmed, mode: 'insensitive' } }
        }).catch(() => null);
      }
    }

    const restaurants = await prisma.restaurantProfile.findMany({
      where: { 
          is_open: true,
          account_status: 'ACTIVE' 
      },
      select: {
        id: true,
        restaurant_name: true, 
        slogan: true,          
        cover_image: true,
        logo_url: true,        
        description: true,     
        prep_time: true,       
        rating: true,          
        address: true,
        tags: true,            
        operating_hours: true, 
        minimum_order_value: true, 
        zone_id: true,
        zone: { select: { id: true, name: true, base_price: true } } 
      }
    });

    const formatted = restaurants.map(r => {
      const coverUrl = resolveMediaUrl(r.cover_image, req) || "https://images.unsplash.com/photo-1517248135467-4c7edcad34c4?w=800";
      const logoUrl = resolveMediaUrl(r.logo_url, req) || "https://via.placeholder.com/150";
      const hasRestaurantZonePrice = r.zone && Number.isFinite(Number(r.zone.base_price));
      const hasUserZonePrice = userZone && Number.isFinite(Number(userZone.base_price));

      let feeAmount = 1000;
      if (hasUserZonePrice && hasRestaurantZonePrice) {
        feeAmount = r.zone_id === userZone.id
          ? Number(userZone.base_price)
          : Number(r.zone.base_price) + Number(userZone.base_price);
      } else if (hasUserZonePrice) {
        feeAmount = Number(userZone.base_price);
      } else if (hasRestaurantZonePrice) {
        feeAmount = Number(r.zone.base_price);
      }
      feeAmount = Math.round(feeAmount);

      return {
        id: r.id,
        name: r.restaurant_name, 
        title: r.restaurant_name, 
        restaurant_name: r.restaurant_name,
        slogan: r.slogan || "", 
        image: coverUrl,
        cover_image: coverUrl,
        logo: logoUrl, 
        logo_url: logoUrl,
        description: r.description || "Delicious meals prepared fresh daily.", 
        rating: r.rating || 4.5, 
        time: r.prep_time || '30-45 min', 
        operating_hours: r.operating_hours || "08:00 AM - 10:00 PM", 
        minOrderValue: r.minimum_order_value || 0, 
        deliveryFee: `${feeAmount} XAF`,
        delivery_fee: feeAmount,
        tags: r.tags && r.tags.length > 0 ? r.tags : ['General', 'Local'], 
        category: r.tags && r.tags.length > 0 ? r.tags[0] : 'General', 
        zone_id: r.zone_id,
        zone_name: r.zone?.name || null,
        location: r.address 
      };
    });

    res.json(formatted);
  } catch (error) {
    console.error("❌ Fetch Restaurants Error:", error.message);
    res.status(500).json({ message: "Server Error" });
  }
};

exports.getMenu = async (req, res) => {
  try {
    const menuItems = await prisma.menuItem.findMany({
      where: { 
          is_available: true,
          restaurant: { is_open: true, account_status: 'ACTIVE' } 
      },
      include: {
        restaurant: { 
          select: { 
            restaurant_name: true,
            logo_url: true,
            rating: true,
            prep_time: true
          } 
        }
      },
      orderBy: { created_at: 'desc' }
    });
    
    const formattedItems = menuItems.map(item => ({
        id: item.id,
        name: item.name,
        description: item.description,
        price: item.price,
        promo_price: item.promo_price,
        is_popular: item.is_popular,
        tags: item.tags,
        image_url: resolveMediaUrl(item.image_url, req) || "https://images.unsplash.com/photo-1546069901-ba9599a7e63c?w=800",
        rating: item.restaurant?.rating || 4.5,
        category: item.category,
        restaurant_name: item.restaurant?.restaurant_name,
        restaurant_id: item.restaurant_id,
        restaurant: item.restaurant ? {
          ...item.restaurant,
          logo_url: resolveMediaUrl(item.restaurant.logo_url, req)
        } : item.restaurant
    }));

    res.json(formattedItems);
  } catch (error) {
    res.status(500).json({ message: 'Error fetching menu' });
  }
};

// ==========================================
// 2. ANALYTICS & SALES
// ==========================================

exports.getDashboardStats = async (req, res) => {
  try {
    const userId = req.user.id || req.user.userId; 

    const profile = await prisma.restaurantProfile.findUnique({
      where: { user_id: userId }
    });

    if (!profile) return res.status(404).json({ message: "Restaurant Profile not found" });

    const financials = await prisma.order.aggregate({
      where: { restaurant_id: profile.id, status: 'DELIVERED' },
      _sum: { restaurant_profit: true, total_amount: true }
    });

    const payoutRequests = await prisma.payoutRequest.findMany({
      where: { restaurant_id: profile.id },
      orderBy: { created_at: 'desc' },
      take: 50
    });

    const totalEarned = financials._sum.restaurant_profit || 0;
    const availableWallet = Math.max(0, Math.floor(profile.wallet_balance || 0));

    const [activeOrders, completedOrders] = await Promise.all([
      prisma.order.count({ 
        where: { 
          restaurant_id: profile.id,
          status: { in: ['PENDING', 'CONFIRMED', 'PREPARING', 'READY_FOR_PICKUP', 'RIDER_ASSIGNED', 'ACCEPTED'] },
          payment_status: { in: ['IN_ESCROW', 'SETTLED'] }
        } 
      }),
      prisma.order.count({ 
        where: { restaurant_id: profile.id, status: 'DELIVERED' } 
      })
    ]);

    const recentOrders = await prisma.order.findMany({
      where: { restaurant_id: profile.id },
      take: 50,
      orderBy: { created_at: 'desc' },
      select: {
        id: true,
        ticket_number: true,
        status: true,
        restaurant_profit: true,
        created_at: true,
        items: {
            select: { menu_item: { select: { name: true } }, quantity: true }
        }
      }
    });

    res.json({
      net_earnings: availableWallet,
      wallet_balance: availableWallet,
      lifetime_earnings: totalEarned,
      active_count: activeOrders,
      completed_count: completedOrders,
      payout_requests: payoutRequests,
      orders: recentOrders.map(o => ({
         ...o,
         effective_profit: o.status === 'DELIVERED' ? (o.restaurant_profit || 0) : 0
      }))
    });

  } catch (error) {
    console.error("Vendor Stats Error:", error);
    res.status(500).json({ message: "Server Error" });
  }
};

// ==========================================
// 3. OPS DASHBOARD
// ==========================================

exports.getDashboard = async (req, res) => {
  try {
    const userId = req.user.id || req.user.userId;
    const profile = await prisma.restaurantProfile.findUnique({
      where: { user_id: userId }
    });

    if (!profile) return res.status(404).json({ message: 'Restaurant profile not found' });

    const activeOrders = await prisma.order.findMany({
      where: { 
        restaurant_id: profile.id, 
        // Show only paid orders ready for kitchen confirmation, preparation, or handover
        status: { in: ['PENDING', 'CONFIRMED', 'PREPARING', 'READY_FOR_PICKUP', 'RIDER_ASSIGNED', 'ACCEPTED'] },
        payment_status: { in: ['IN_ESCROW', 'SETTLED'] }
      }, 
      include: {
        items: { include: { menu_item: true } },
        customer: { include: { user: true } },
        // 🚨 FIX 2: Included Rider data so the UI can display who claimed the order!
        rider: { include: { user: true } }
      },
      orderBy: { created_at: 'asc' }
    });

    const pendingPaymentCount = typeof prisma.order.count === 'function'
      ? await prisma.order.count({
          where: {
            restaurant_id: profile.id,
            status: 'PENDING',
            payment_status: { in: ['PENDING', 'FAILED'] }
          }
        })
      : 0;

    res.json({ 
        profile, 
        orders: activeOrders,
        stats: {
          activeCount: activeOrders.length,
          pendingPaymentCount
        }
    });
  } catch (error) {
    res.status(500).json({ message: 'Server Error' });
  }
};

exports.updateOrderStatus = async (req, res) => {
  try {
    const userId = req.user?.id || req.user?.userId;
    const { id } = req.params;
    const { status } = req.body;
    
    // Updated to allow Cancellations from the vendor
    const allowedVendorStatuses = ['CONFIRMED', 'PREPARING', 'READY_FOR_PICKUP', 'CANCELLED'];
    
    if (!allowedVendorStatuses.includes(status)) {
        return res.status(403).json({ 
            error: `Vendors are not permitted to set status to ${status}. Allowed states: ${allowedVendorStatuses.join(', ')}` 
        });
    }

    const profile = await prisma.restaurantProfile.findUnique({ where: { user_id: userId } });
    if (!profile) return res.status(404).json({ message: 'Restaurant profile not found' });

    const existingOrder = await prisma.order.findUnique({
        where: { id },
        include: { customer: true }
    });
    if (!existingOrder) return res.status(404).json({ message: 'Order not found' });

    if (existingOrder.restaurant_id !== profile.id) {
        return res.status(403).json({ message: 'Not authorized to update this order' });
    }

    if (['DELIVERED', 'CANCELLED'].includes(existingOrder.status)) {
        return res.status(400).json({ message: `Cannot update an order that is already ${existingOrder.status}.` });
    }

    if (['CONFIRMED', 'PREPARING', 'READY_FOR_PICKUP'].includes(status)) {
        if (!['IN_ESCROW', 'SETTLED'].includes(existingOrder.payment_status)) {
            return res.status(400).json({ message: 'Cannot confirm, prepare, or dispatch an order before payment is confirmed.' });
        }

        const ALLOWED_VENDOR_TRANSITIONS = {
            PENDING: ['CONFIRMED'],
            CONFIRMED: ['PREPARING'],
            PREPARING: ['READY_FOR_PICKUP'],
        };
        const allowedNext = ALLOWED_VENDOR_TRANSITIONS[existingOrder.status] || [];
        if (existingOrder.status !== status && !allowedNext.includes(status)) {
            return res.status(400).json({
                message: `Invalid order step: cannot move from ${existingOrder.status} to ${status}. Follow PENDING → CONFIRMED → PREPARING → READY_FOR_PICKUP.`
            });
        }
    }

    const order = await prisma.order.update({
      where: { id: id },
      data: { status },
      include: {
        restaurant: { include: { zone: true } },
        items: { include: { menu_item: true } }
      }
    });

    const io = req.app.get('socketio');

    if (existingOrder.customer && ['CONFIRMED', 'PREPARING'].includes(status)) {
        const prepTime = order.restaurant?.prep_time || '20-40 min';
        await notificationService.sendNotification({
            userId: existingOrder.customer.user_id,
            title: status === 'CONFIRMED' ? "Order Confirmed! ✅" : "Kitchen is Cooking 🍳",
            body: status === 'CONFIRMED'
                ? `The kitchen has confirmed Order #${order.ticket_number}. Expected prep time: ${prepTime}.`
                : `Your Order #${order.ticket_number} is now being prepared (est. ${prepTime}).`,
            type: "ORDER_UPDATE",
            targetId: order.id,
            io: io
        });
    }
    
    // 🚀 OPERATION FLEETPULSE: THE BROADCAST TRIGGER
    if (status === 'READY_FOR_PICKUP' && ['IN_ESCROW', 'SETTLED'].includes(order.payment_status)) {
        if (io) {
            const broadcastPayload = {
                ...order,
                zone_id: order.restaurant?.zone_id || null,
                zone_name: order.restaurant?.zone?.name || null,
                restaurant_name: order.restaurant?.restaurant_name || null,
                restaurant_address: order.restaurant?.address || null,
            };
            if (order.restaurant?.zone_id) {
                const zoneRoom = `zone_${order.restaurant.zone_id}`;
                io.to(zoneRoom).emit('order_broadcast', broadcastPayload);
            }
            // Fallback broadcast for riders whose frontend hasn't joined a zone room yet
            io.emit('order_broadcast_global', broadcastPayload); 
        }
    }

    res.json({ message: 'Order status updated', order });
  } catch (error) {
    res.status(500).json({ message: 'Update failed' });
  }
};

// ==========================================
// 4. SETTINGS & PROFILE
// ==========================================

exports.getProfile = async (req, res) => {
  try {
    const userId = req.user.id || req.user.userId;
    const profile = await prisma.restaurantProfile.findUnique({
      where: { user_id: userId }
    });
    if (!profile) return res.status(404).json({ message: "Profile not found" });
    res.json({
      ...profile,
      logo_url: resolveMediaUrl(profile.logo_url, req),
      cover_image: resolveMediaUrl(profile.cover_image, req)
    });
  } catch (error) {
    res.status(500).json({ message: "Server Error" });
  }
};

exports.updateProfile = async (req, res) => {
  try {
    const userId = req.user.id || req.user.userId;
    
    const { 
        phone, address, zone_id, slogan, description, 
        prep_time, operating_hours, minimum_order_value, tags,
        momo_number, momo_provider, momo_account_name 
    } = req.body;

    let logo_url = req.body.logo_url;
    let cover_image = req.body.cover_image;

    if (req.files) {
        if (req.files.logo && req.files.logo[0]) {
            logo_url = await saveUploadedFile(req.files.logo[0], req); 
        }
        if (req.files.cover && req.files.cover[0]) {
            cover_image = await saveUploadedFile(req.files.cover[0], req); 
        }
    }

    let parsedTags;
    if (tags !== undefined) {
        try {
            if (Array.isArray(tags)) {
                parsedTags = tags.map((t) => String(t).trim()).filter(Boolean);
            } else if (typeof tags === 'string' && tags.trim()) {
                const decoded = JSON.parse(tags);
                if (Array.isArray(decoded)) {
                    parsedTags = decoded.map((t) => String(t).trim()).filter(Boolean);
                }
            } else {
                parsedTags = [];
            }
        } catch (e) {
            console.log("Failed to parse tags string:", tags);
        }
    }

    const normalizedNumber = momo_number !== undefined
        ? (momo_number ? String(momo_number).trim() : null)
        : undefined;
    const providerCheck = normalizeMomoProvider(momo_provider);
    if (!providerCheck.valid) {
        return res.status(400).json({ message: "Invalid MoMo provider. Use MTN or ORANGE." });
    }
    const resolvedProvider = normalizedNumber === null ? null : providerCheck.value;
    const normalizedAccountName = momo_account_name !== undefined
        ? (momo_account_name ? String(momo_account_name).trim() : null)
        : undefined;
    
    let zoneUpdate = undefined;
    if (zone_id !== undefined && zone_id !== null && String(zone_id).trim() !== "") {
        const cleanZoneId = String(zone_id).trim();
        const existingZone = await prisma.zone.findUnique({ where: { id: cleanZoneId } });
        if (!existingZone) {
            return res.status(400).json({ message: "Selected zone does not exist." });
        }
        zoneUpdate = { connect: { id: existingZone.id } };
    }

    const updated = await prisma.restaurantProfile.update({
      where: { user_id: userId },
      data: { 
          phone, 
          address, 
          zone: zoneUpdate, 
          slogan,
          description, 
          cover_image: cover_image || undefined, 
          logo_url: logo_url || undefined,    
          prep_time,
          operating_hours,
          minimum_order_value: minimum_order_value ? parseFloat(minimum_order_value) : undefined,
          ...(parsedTags !== undefined && { tags: parsedTags }),
          ...(normalizedNumber !== undefined && { momo_number: normalizedNumber }),
          ...(resolvedProvider !== undefined && { momo_provider: resolvedProvider }),
          ...(normalizedAccountName !== undefined && { momo_account_name: normalizedAccountName })
      }
    });
    
    res.json({
      ...updated,
      logo_url: resolveMediaUrl(updated.logo_url, req),
      cover_image: resolveMediaUrl(updated.cover_image, req)
    });
  } catch (error) {
    console.error("Profile Update Error:", error);
    res.status(500).json({ message: "Update failed" });
  }
};

exports.toggleStatus = async (req, res) => {
  try {
    const userId = req.user.id || req.user.userId;
    const profile = await prisma.restaurantProfile.findUnique({
      where: { user_id: userId }
    });
    
    const updated = await prisma.restaurantProfile.update({
      where: { id: profile.id },
      data: { is_open: !profile.is_open }
    });

    res.json({ 
      success: true, 
      is_open: updated.is_open,
      message: updated.is_open ? "Restaurant is now OPEN" : "Restaurant is now CLOSED" 
    });
  } catch (error) {
    res.status(500).json({ message: "Status update failed" });
  }
};

// ==========================================
// 5. INVENTORY MANAGEMENT
// ==========================================

exports.getMyMenu = async (req, res) => {
  try {
    const userId = req.user.id || req.user.userId;
    const profile = await prisma.restaurantProfile.findUnique({
      where: { user_id: userId }
    });
    if (!profile) return res.status(404).json({ message: "Profile not found" });

    const items = await prisma.menuItem.findMany({
      where: { restaurant_id: profile.id },
      orderBy: { created_at: 'desc' }
    });
    res.json(items.map(item => ({
      ...item,
      image_url: resolveMediaUrl(item.image_url, req)
    })));
  } catch (error) {
    res.status(500).json({ message: "Failed to load menu" });
  }
};

exports.addMenuItem = async (req, res) => {
  try {
    const userId = req.user.id || req.user.userId;
    const { name, price, promo_price, description, category, tags, is_popular } = req.body;
    
    let imageUrl = "https://placehold.co/600x400"; 
    if (req.file) {
        imageUrl = await saveUploadedFile(req.file, req); 
    } else if (req.body.image_url && typeof req.body.image_url === 'string') {
        imageUrl = req.body.image_url; 
    } else if (req.body.image && typeof req.body.image === 'string') {
        imageUrl = req.body.image;
    }
    
    if (!name || !price) return res.status(400).json({ message: "Item Name and Price are required" });

    const priceFloat = parseFloat(price);
    if (!Number.isFinite(priceFloat) || priceFloat < 0) {
      return res.status(400).json({ message: "Invalid price value" });
    }
    const promoFloat = promo_price && promo_price !== 'null' ? parseFloat(promo_price) : null;
    const isPopularBool = is_popular === 'true' || is_popular === true;
    
    let parsedTags = [];
    try {
        if (tags) parsedTags = typeof tags === 'string' ? JSON.parse(tags) : tags;
    } catch (e) {
        console.log("Failed to parse tags string:", tags);
    }

    const profile = await prisma.restaurantProfile.findUnique({
      where: { user_id: userId }
    });
    if (!profile) return res.status(404).json({ message: "Restaurant profile not found" });

    const newItem = await prisma.menuItem.create({
      data: {
        restaurant_id: profile.id,
        name,
        price: priceFloat,
        promo_price: promoFloat,
        description: description || "",
        category: category || "General",
        tags: Array.isArray(parsedTags) ? parsedTags : [],
        is_popular: isPopularBool,
        image_url: imageUrl,
        is_available: true
      }
    });

    res.status(201).json({
      ...newItem,
      image_url: resolveMediaUrl(newItem.image_url, req)
    });
  } catch (error) {
    console.error("Upload Error:", error);
    res.status(500).json({ message: "Failed to add item" });
  }
};

exports.updateMenuItem = async (req, res) => {
  try {
    const userId = req.user.id || req.user.userId;
    const { id } = req.params;
    const { name, price, promo_price, description, category, tags, is_popular } = req.body;
    
    const profile = await prisma.restaurantProfile.findUnique({
      where: { user_id: userId }
    });

    if (!profile) return res.status(404).json({ message: "Profile not found" });

    const existingItem = await prisma.menuItem.findUnique({
      where: { id }
    });

    if (!existingItem || existingItem.restaurant_id !== profile.id) {
      return res.status(403).json({ message: "Unauthorized or item not found" });
    }

    let imageUrl = existingItem.image_url; 
    if (req.file) {
        imageUrl = await saveUploadedFile(req.file, req); 
    } else if (req.body.image_url !== undefined && typeof req.body.image_url === 'string') {
        imageUrl = req.body.image_url; 
    } else if (req.body.image !== undefined && typeof req.body.image === 'string') {
        imageUrl = req.body.image;
    }

    const parsedPrice = price !== undefined && price !== '' ? parseFloat(price) : NaN;
    const resolvedPrice = Number.isFinite(parsedPrice) && parsedPrice >= 0 ? parsedPrice : existingItem.price;
    const resolvedPromo = promo_price === undefined
      ? existingItem.promo_price
      : (promo_price === null || promo_price === '' || promo_price === 'null'
          ? null
          : (Number.isFinite(parseFloat(promo_price)) ? parseFloat(promo_price) : existingItem.promo_price));
    const isPopularBool = is_popular !== undefined
      ? (is_popular === 'true' || is_popular === true)
      : existingItem.is_popular;
    const isAvailableBool = req.body.is_available !== undefined
      ? (req.body.is_available === true || req.body.is_available === 'true')
      : existingItem.is_available;
    
    let parsedTags = existingItem.tags;
    try {
        if (tags) {
             const candidate = typeof tags === 'string' ? JSON.parse(tags) : tags;
             if (Array.isArray(candidate)) parsedTags = candidate;
        }
    } catch (e) {
        console.log("Failed to parse tags:", tags);
    }

    const updatedItem = await prisma.menuItem.update({
      where: { id },
      data: {
        name: name || existingItem.name,
        price: resolvedPrice,
        promo_price: resolvedPromo,
        description: description !== undefined ? description : existingItem.description,
        category: category || existingItem.category,
        tags: parsedTags,
        is_popular: isPopularBool,
        image_url: imageUrl,
        is_available: isAvailableBool
      }
    });

    res.json({
      ...updatedItem,
      image_url: resolveMediaUrl(updatedItem.image_url, req)
    });
  } catch (error) {
    console.error("Update Item Error:", error);
    res.status(500).json({ message: "Failed to update item" });
  }
};

exports.deleteMenuItem = async (req, res) => {
  try {
    const userId = req.user?.id || req.user?.userId;
    const { id } = req.params;
    const profile = await prisma.restaurantProfile.findUnique({ where: { user_id: userId } });
    if (!profile) return res.status(404).json({ message: "Profile not found" });

    const item = await prisma.menuItem.findUnique({ where: { id } });
    if (!item) return res.status(404).json({ message: "Item not found" });
    if (item.restaurant_id !== profile.id) {
      return res.status(403).json({ message: "Unauthorized to delete this item" });
    }

    await prisma.$transaction(async (tx) => {
      await tx.orderItem.deleteMany({ where: { menu_item_id: id } });
      await tx.menuItem.delete({ where: { id } });
    });
    res.json({ message: "Item deleted" });
  } catch (error) {
    console.error("Delete Item Error:", error);
    res.status(500).json({ message: "Failed to delete item" });
  }
};

exports.toggleItemStatus = async (req, res) => {
  try {
    const userId = req.user?.id || req.user?.userId;
    const { id } = req.params;
    const profile = await prisma.restaurantProfile.findUnique({ where: { user_id: userId } });
    if (!profile) return res.status(404).json({ message: "Profile not found" });

    const item = await prisma.menuItem.findUnique({ where: { id } });
    if (!item) return res.status(404).json({ message: "Item not found" });
    if (item.restaurant_id !== profile.id) {
      return res.status(403).json({ message: "Unauthorized to update this item" });
    }
    
    const updated = await prisma.menuItem.update({
      where: { id },
      data: { is_available: !item.is_available }
    });
    res.json(updated);
  } catch (error) {
    res.status(500).json({ message: "Failed to update item" });
  }
};

// ==========================================
// 6. PAYOUTS & WALLET
// ==========================================

exports.getPayoutRequests = async (req, res) => {
  try {
    const userId = req.user.id || req.user.userId;
    const profile = await prisma.restaurantProfile.findUnique({
      where: { user_id: userId }
    });
    if (!profile) return res.status(404).json({ message: "Profile not found" });

    const requests = await prisma.payoutRequest.findMany({
      where: { restaurant_id: profile.id },
      orderBy: { created_at: 'desc' },
      take: 50
    });

    res.json(requests);
  } catch (error) {
    console.error("Get Vendor Payout Requests Error:", error);
    res.status(500).json({ message: "Failed to fetch payout requests" });
  }
};

exports.requestPayout = async (req, res) => {
  try {
    const userId = req.user.id || req.user.userId;
    const { amount } = req.body;
    const reqAmount = parseStrictWholeXaf(amount);

    if (!reqAmount || reqAmount < 1000) {
      return res.status(400).json({ message: "Enter a whole XAF amount of at least 1,000 XAF." });
    }

    const profile = await prisma.restaurantProfile.findUnique({
      where: { user_id: userId }
    });

    if (!profile) return res.status(404).json({ message: "Profile not found" });

    if (!profile.momo_number || !profile.momo_provider || !profile.momo_account_name) {
      return res.status(400).json({ message: "Please configure your MoMo details in Settings first." });
    }

    const providerCheck = normalizeMomoProvider(profile.momo_provider);
    if (!providerCheck.valid || !providerCheck.value) {
      return res.status(400).json({ message: "Please set a valid MoMo provider (MTN or ORANGE) in Settings first." });
    }

    const created = await prisma.$transaction(async (tx) => {
      const debited = await tx.restaurantProfile.updateMany({
        where: { id: profile.id, wallet_balance: { gte: reqAmount } },
        data: { wallet_balance: { decrement: reqAmount } },
      });
      if (debited.count === 0) {
        throw new Error('INSUFFICIENT_FUNDS');
      }
      return tx.payoutRequest.create({
        data: {
          requester_type: 'RESTAURANT',
          restaurant_id: profile.id,
          amount: reqAmount,
          status: 'PENDING',
          momo_number: String(profile.momo_number).trim(),
          momo_provider: providerCheck.value,
          momo_account_name: String(profile.momo_account_name).trim(),
        },
      });
    });

    const io = req.app.get('socketio');
    io?.emit('payout_requested', created);

    res.status(201).json({
      success: true,
      message: "Payout request submitted successfully. Awaiting Admin approval.",
      request: created
    });
  } catch (error) {
    if (error.message === 'INSUFFICIENT_FUNDS') {
      return res.status(400).json({ message: "Insufficient wallet balance for this withdrawal." });
    }
    console.error("Payout Request Error:", error);
    res.status(500).json({ message: "Failed to process payout request" });
  }
};
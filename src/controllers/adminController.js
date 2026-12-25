const prisma = require('../utils/prisma');
const { resolveMediaUrl } = require('../utils/mediaStorage');
const bcrypt = require('bcryptjs');
const pawaPayService = require('../services/pawaPayService'); // 🚀 INJECTED PAWAPAY SERVICE
const notificationService = require('../services/notificationService'); // 🔔 INJECTED NOTIFICATION ENGINE
const { parseStrictWholeXaf, normalizeMomoProvider } = require('../utils/validation');

// ==========================================
// 📊 1. ANALYTICS & FINANCES DASHBOARDS
// ==========================================

exports.getAnalytics = async (req, res) => {
  try {
    // 1. Total Net Profit & GMV from DELIVERED/SETTLED orders
    const financials = await prisma.order.aggregate({
      where: { status: 'DELIVERED' },
      _sum: { platform_profit: true, total_amount: true }
    });

    // 2. Pending & Processing Payouts from Payout Requests
    const pendingPayouts = await prisma.payoutRequest.aggregate({
      where: { status: { in: ['PENDING', 'PROCESSING'] } },
      _sum: { amount: true }
    });

    // 3. Fleet Status (Total vs Active)
    const totalRiders = await prisma.riderProfile.count();
    const activeFleet = await prisma.riderProfile.count({
      where: { status: { in: ['AVAILABLE', 'ON_DELIVERY'] } }
    });

    // 4. Completed Orders Count
    const settledCount = await prisma.order.count({
      where: { status: 'DELIVERED' }
    });

    // 5. Recent Orders for the Ledger
    const recentOrders = await prisma.order.findMany({
      take: 50,
      orderBy: { created_at: 'desc' },
      include: {
        restaurant: { select: { restaurant_name: true } },
        customer: { include: { user: { select: { full_name: true } } } }
      }
    });

    // 🚀 Send the exact structured data the React Dashboard expects
    res.json({
      metrics: {
        totalNet: financials._sum.platform_profit || 0,
        totalGMV: financials._sum.total_amount || 0,
        pendingPayouts: pendingPayouts._sum.amount || 0,
        totalRiders,
        activeFleet,
        settledCount
      },
      orders: recentOrders
    });

  } catch (error) {
    console.error("Analytics Error:", error);
    res.status(500).json({ message: "Failed to fetch analytics" });
  }
};

// Master Financial Ledger & Vendor/Rider Payout Queues (For Finances.jsx)
exports.getFinancesOverview = async (req, res) => {
  try {
    const [ledger, systemPayouts, inFlightPlatformPayouts, pendingRequests, payoutHistory] = await Promise.all([
      prisma.order.aggregate({
        where: { status: 'DELIVERED' },
        _sum: { total_amount: true, platform_profit: true, rider_profit: true }
      }),
      prisma.transaction.aggregate({
        where: { is_system_money: true, type: 'PAYOUT' },
        _sum: { amount: true }
      }),
      prisma.payoutRequest.aggregate({
        where: { requester_type: 'PLATFORM', status: 'PROCESSING' },
        _sum: { amount: true }
      }),
      prisma.payoutRequest.findMany({
        where: { status: { in: ['PENDING', 'PROCESSING'] } },
        orderBy: { created_at: 'desc' },
        include: {
          restaurant: {
            select: { id: true, restaurant_name: true, momo_number: true, momo_provider: true, momo_account_name: true }
          },
          rider: {
            select: {
              id: true,
              momo_number: true,
              momo_provider: true,
              momo_account_name: true,
              user: { select: { full_name: true } }
            }
          }
        }
      }),
      prisma.payoutRequest.findMany({
        where: { status: { in: ['COMPLETED', 'CANCELLED'] } },
        orderBy: { processed_at: 'desc' },
        take: 100,
        include: {
          restaurant: {
            select: { id: true, restaurant_name: true, momo_number: true, momo_provider: true, momo_account_name: true }
          },
          rider: {
            select: {
              id: true,
              momo_number: true,
              momo_provider: true,
              momo_account_name: true,
              user: { select: { full_name: true } }
            }
          }
        }
      })
    ]);

    const vendorRequests = pendingRequests.filter(
      (r) => r.requester_type === 'RESTAURANT' || (!r.requester_type && r.restaurant_id && !r.rider_id)
    );
    const riderRequests = pendingRequests.filter(
      (r) => r.requester_type === 'RIDER' || (!r.requester_type && Boolean(r.rider_id))
    );
    const platformRequests = pendingRequests.filter((r) => r.requester_type === 'PLATFORM');

    const pendingVendorTotal = vendorRequests.reduce((sum, r) => sum + (Number(r.amount) || 0), 0);
    const pendingRiderTotal = riderRequests.reduce((sum, r) => sum + (Number(r.amount) || 0), 0);
    const netRevenue = ledger._sum.platform_profit || 0;
    const withdrawnTotal = (systemPayouts._sum.amount || 0) + (inFlightPlatformPayouts._sum.amount || 0);

    res.json({
      gross_revenue: ledger._sum.total_amount || 0,
      net_revenue: netRevenue,
      available_platform_balance: Math.max(0, Math.floor(netRevenue - withdrawnTotal)),
      rider_payouts: ledger._sum.rider_profit || 0,
      pending_vendor_payouts: pendingVendorTotal,
      pending_rider_payouts: pendingRiderTotal,
      vendor_requests: vendorRequests,
      rider_requests: riderRequests,
      platform_requests: platformRequests,
      payout_history: payoutHistory
    });
  } catch (error) {
    console.error("Finances Fetch Error:", error);
    res.status(500).json({ message: "Server Error" });
  }
};

// ==========================================
// 📦 2. ORDER MANAGEMENT
// ==========================================

exports.getAllOrders = async (req, res) => {
  try {
    const orders = await prisma.order.findMany({
      orderBy: { created_at: 'desc' },
      include: {
        customer: { include: { user: { select: { full_name: true, phone: true } } } }, 
        restaurant: { select: { restaurant_name: true, phone: true, zone_id: true } },
        rider: { include: { user: { select: { full_name: true, phone: true } } } }
      }
    });
    res.json(orders);
  } catch (error) { res.status(500).json({ message: 'Error fetching orders' }); }
};

exports.assignOrder = async (req, res) => {
  try {
    const { order_id, rider_id } = req.body;
    let rider = await prisma.riderProfile.findUnique({ where: { id: rider_id }, include: { user: true } });
    if (!rider) rider = await prisma.riderProfile.findUnique({ where: { user_id: rider_id }, include: { user: true } });

    if (!rider) return res.status(404).json({ message: "Rider not found" });
    if (rider.account_status !== 'ACTIVE') return res.status(400).json({ message: "Rider is not Active" });
    if (rider.status === 'ON_DELIVERY') return res.status(400).json({ message: `⛔ ${rider.user.full_name} is locked on an active delivery.` });

    const order = await prisma.order.update({
      where: { id: order_id },
      data: { rider_id: rider.id, status: 'RIDER_ASSIGNED' },
      include: { rider: { include: { user: true } } }
    });

    // 🔔 NOTIFICATION: Alert the Rider of Manual Assignment
    await notificationService.sendNotification({
        userId: rider.user_id,
        title: "Mission Assigned 🛵",
        body: `Admin has manually assigned you to Order #${order.ticket_number}. Please proceed.`,
        type: "ORDER_UPDATE",
        targetId: order.id,
        io: req.app.get('socketio')
    });

    res.json({ message: 'Assignment successful', order });
  } catch (error) { res.status(500).json({ message: 'Assign failed' }); }
};

exports.assignBatchOrders = async (req, res) => {
  try {
    const { rider_id, order_ids } = req.body;
    if (!rider_id) return res.status(400).json({ message: "Rider ID is required" });
    if (!Array.isArray(order_ids) || order_ids.length === 0) return res.status(400).json({ message: "No orders selected" });

    let rider = await prisma.riderProfile.findUnique({ where: { id: rider_id }, include: { user: true } });
    if (!rider) rider = await prisma.riderProfile.findUnique({ where: { user_id: rider_id }, include: { user: true } });

    if (!rider || rider.account_status !== 'ACTIVE') return res.status(400).json({ message: "Rider not found or inactive" });
    if (rider.status === 'ON_DELIVERY') return res.status(400).json({ message: `⛔ ${rider.user.full_name} is locked on an active delivery.` });

    const result = await prisma.order.updateMany({
      where: { id: { in: order_ids } },
      data: { rider_id: rider.id, status: 'RIDER_ASSIGNED' }
    });

    // 🔔 NOTIFICATION: Alert the Rider of Batch Assignment
    await notificationService.sendNotification({
        userId: rider.user_id,
        title: "Batch Assigned 🛵",
        body: `Admin has manually assigned ${result.count} orders to you.`,
        type: "ORDER_UPDATE",
        io: req.app.get('socketio')
    });

    res.json({ success: true, message: `Assigned ${result.count} orders to ${rider.user.full_name}` });
  } catch (error) { res.status(500).json({ message: "Batch assignment failed" }); }
};

// ==========================================
// 👥 3. USER MANAGEMENT & GATEKEEPER
// ==========================================

exports.getPendingApprovals = async (req, res) => {
  try {
    const [restaurants, riders] = await Promise.all([
      prisma.restaurantProfile.findMany({ where: { account_status: 'PENDING' }, include: { user: { select: { full_name: true, email: true, phone: true } } } }),
      prisma.riderProfile.findMany({ where: { account_status: 'PENDING' }, include: { user: { select: { full_name: true, email: true, phone: true } } } })
    ]);
    res.json({ 
      restaurants: restaurants.map(r => ({ 
          id: r.id, 
          type: 'RESTAURANT', 
          name: r.restaurant_name, 
          owner: r.user.full_name, 
          email: r.user.email, 
          phone: r.phone || r.user.phone, 
          address: r.address,
          zone_id: r.zone_id,
          id_card_front_url: resolveMediaUrl(r.id_card_front_url, req),
          id_card_back_url: resolveMediaUrl(r.id_card_back_url, req),
          momo_number: r.momo_number,
          momo_provider: r.momo_provider,
          momo_account_name: r.momo_account_name
      })), 
      riders: riders.map(r => ({ 
          id: r.id, 
          type: 'RIDER', 
          name: r.user.full_name, 
          email: r.user.email, 
          phone: r.phone || r.user.phone, 
          vehicle: r.vehicle_type,
          current_zone: r.current_zone,
          id_card_front_url: resolveMediaUrl(r.id_card_front_url, req),
          id_card_back_url: resolveMediaUrl(r.id_card_back_url, req),
          license_url: resolveMediaUrl(r.license_url, req),
          momo_number: r.momo_number,
          momo_provider: r.momo_provider,
          momo_account_name: r.momo_account_name
      })) 
    });
  } catch (error) { res.status(500).json({ message: "Server Error" }); }
};

exports.getAllRiders = async (req, res) => {
  try {
    const riders = await prisma.riderProfile.findMany({
      include: { user: { select: { id: true, full_name: true, email: true, phone: true } } }
    });
    const formatted = riders.map(r => ({
      id: r.id,
      user_id: r.user.id,
      name: r.user.full_name,
      email: r.user.email,
      phone: r.phone || r.user.phone,
      current_zone: r.current_zone || "Unassigned",
      account_status: r.account_status,
      commission_rate: r.delivery_commission_rate,
      wallet_balance: r.wallet_balance,
      momo_number: r.momo_number,
      momo_provider: r.momo_provider,
      momo_account_name: r.momo_account_name,
      vehicle_type: r.vehicle_type,
      plate_number: r.plate_number,
      is_online: r.status !== 'OFFLINE',
      is_busy: r.status === 'ON_DELIVERY'
    }));
    res.json(formatted);
  } catch (error) { res.status(500).json({ message: 'Error fetching riders' }); }
};

exports.getAllRestaurants = async (req, res) => {
  try {
    const [restaurants, deliveredRevenues] = await Promise.all([
      prisma.restaurantProfile.findMany({
        include: { user: { select: { full_name: true, email: true, phone: true } }, zone: true }
      }),
      prisma.order.groupBy({
        by: ['restaurant_id'],
        where: { status: 'DELIVERED' },
        _sum: { total_amount: true }
      })
    ]);

    const revenueMap = new Map(
      deliveredRevenues.map(item => [item.restaurant_id, item._sum.total_amount || 0])
    );

    const formatted = restaurants.map(r => ({
      id: r.id,
      user_id: r.user_id,
      name: r.restaurant_name,
      owner: r.user?.full_name,
      email: r.user?.email,
      phone: r.phone || r.user?.phone,
      address: r.address,
      is_open: r.is_open,
      account_status: r.account_status,
      commission_rate: r.food_commission_rate,
      wallet_balance: r.wallet_balance,
      zone_id: r.zone_id,
      zone: r.zone ? r.zone.name : "No Zone",
      momo_number: r.momo_number,
      momo_provider: r.momo_provider,
      momo_account_name: r.momo_account_name,
      logo_url: resolveMediaUrl(r.logo_url, req),
      cover_image: resolveMediaUrl(r.cover_image, req),
      total_revenue: revenueMap.get(r.id) || 0
    }));
    res.json(formatted);
  } catch (error) { res.status(500).json({ message: 'Error fetching restaurants' }); }
};

exports.createRestaurant = async (req, res) => {
  try {
    const {
      full_name,
      email,
      password,
      phone,
      restaurant_name,
      address,
      zone_id,
      commission_rate,
      food_commission_rate,
      momo_number,
      momo_provider,
      momo_account_name
    } = req.body;

    if (!email || !password || !(restaurant_name || full_name)) {
      return res.status(400).json({ message: "Email, password, and restaurant name are required." });
    }

    const existing = await prisma.user.findUnique({ where: { email } });
    if (existing) {
      return res.status(400).json({ message: "A user with this email already exists." });
    }

    const rawRate = food_commission_rate !== undefined && food_commission_rate !== null && food_commission_rate !== ''
      ? food_commission_rate
      : commission_rate;
    const parsedRate = rawRate !== undefined && rawRate !== null && rawRate !== '' ? parseFloat(rawRate) : 10.0;
    const rate = Number.isFinite(parsedRate) ? parsedRate : 10.0;

    let resolvedZoneId = null;
    if (zone_id !== undefined && zone_id !== null && String(zone_id).trim() !== '') {
      const zone = await prisma.zone.findUnique({ where: { id: String(zone_id).trim() } });
      if (!zone) {
        return res.status(400).json({ message: "Selected zone does not exist." });
      }
      resolvedZoneId = zone.id;
    }

    const password_hash = await bcrypt.hash(password, 10);

    const createdUser = await prisma.user.create({
      data: {
        full_name: full_name || restaurant_name,
        email,
        phone: phone || null,
        password_hash,
        role: 'RESTAURANT',
        restaurant_profile: {
          create: {
            restaurant_name: restaurant_name || full_name,
            phone: phone || null,
            address: address || null,
            zone_id: resolvedZoneId,
            account_status: 'ACTIVE',
            is_open: true,
            food_commission_rate: rate,
            wallet_balance: 0.0,
            momo_number: momo_number || null,
            momo_provider: momo_provider ? String(momo_provider).trim().toUpperCase() : null,
            momo_account_name: momo_account_name || null
          }
        }
      },
      include: { restaurant_profile: { include: { zone: true } } }
    });

    res.status(201).json({
      success: true,
      message: "Restaurant created and activated.",
      restaurant: createdUser.restaurant_profile
    });
  } catch (error) {
    console.error("Create Restaurant Error:", error);
    res.status(500).json({ message: "Failed to create restaurant" });
  }
};

exports.createRider = async (req, res) => {
  try {
    const {
      full_name,
      email,
      password,
      phone,
      current_zone,
      zone_id,
      vehicle_type,
      plate_number,
      commission_rate,
      delivery_commission_rate,
      momo_number,
      momo_provider,
      momo_account_name
    } = req.body;

    if (!full_name || !email || !password) {
      return res.status(400).json({ message: "Full name, email, and password are required." });
    }

    const existing = await prisma.user.findUnique({ where: { email } });
    if (existing) {
      return res.status(400).json({ message: "A user with this email already exists." });
    }

    const rawRate = delivery_commission_rate !== undefined && delivery_commission_rate !== null && delivery_commission_rate !== ''
      ? delivery_commission_rate
      : commission_rate;
    const parsedRate = rawRate !== undefined && rawRate !== null && rawRate !== '' ? parseFloat(rawRate) : 15.0;
    const rate = Number.isFinite(parsedRate) ? parsedRate : 15.0;

    const password_hash = await bcrypt.hash(password, 10);

    const createdUser = await prisma.user.create({
      data: {
        full_name,
        email,
        phone: phone || null,
        password_hash,
        role: 'RIDER',
        rider_profile: {
          create: {
            phone: phone || null,
            current_zone: current_zone || zone_id || "Unassigned",
            vehicle_type: vehicle_type || "BIKE",
            plate_number: plate_number || null,
            account_status: 'ACTIVE',
            status: 'AVAILABLE',
            delivery_commission_rate: rate,
            wallet_balance: 0.0,
            momo_number: momo_number || null,
            momo_provider: momo_provider ? String(momo_provider).trim().toUpperCase() : null,
            momo_account_name: momo_account_name || null
          }
        }
      },
      include: { rider_profile: true }
    });

    res.status(201).json({
      success: true,
      message: "Rider created and activated.",
      rider: createdUser.rider_profile
    });
  } catch (error) {
    console.error("Create Rider Error:", error);
    res.status(500).json({ message: "Failed to create rider" });
  }
};

exports.updateRestaurantCommission = async (req, res) => {
  try {
    const { id } = req.params; const { rate } = req.body;
    const updated = await prisma.restaurantProfile.update({ where: { id }, data: { food_commission_rate: parseFloat(rate) } });
    res.json({ message: "Commission updated", restaurant: updated });
  } catch (error) { res.status(500).json({ message: "Failed to update commission" }); }
};

exports.updateRiderCommission = async (req, res) => {
  try {
    const { id } = req.params; const { rate } = req.body;
    const updated = await prisma.riderProfile.update({ where: { id }, data: { delivery_commission_rate: parseFloat(rate) } });
    res.json({ message: "Commission updated", rider: updated });
  } catch (error) { res.status(500).json({ message: "Failed to update commission" }); }
};

exports.updateRestaurantZone = async (req, res) => {
  try {
    const { id } = req.params;
    const { zone_id, zone_name } = req.body;

    let restaurant = await prisma.restaurantProfile.findUnique({ where: { id } });
    if (!restaurant) {
      restaurant = await prisma.restaurantProfile.findUnique({ where: { user_id: id } });
    }
    if (!restaurant) return res.status(404).json({ message: "Restaurant not found" });

    let zone = null;
    if (zone_id && String(zone_id).trim()) {
      zone = await prisma.zone.findUnique({ where: { id: String(zone_id).trim() } });
    } else if (zone_name && String(zone_name).trim()) {
      zone = await prisma.zone.findFirst({
        where: { name: { equals: String(zone_name).trim(), mode: 'insensitive' } }
      });
    } else {
      return res.status(400).json({ message: "zone_id is required" });
    }

    if (!zone) {
      return res.status(404).json({ message: "Zone not found" });
    }

    const updated = await prisma.restaurantProfile.update({
      where: { id: restaurant.id },
      data: { zone_id: zone.id },
      include: { zone: true }
    });

    res.json({
      success: true,
      message: "Restaurant zone updated",
      zone_id: updated.zone_id,
      zone: updated.zone?.name || null,
      delivery_fee: updated.zone ? Math.round(Number(updated.zone.base_price)) : 1000,
      restaurant: updated
    });
  } catch (error) {
    console.error("Update Restaurant Zone Error:", error);
    res.status(500).json({ message: "Failed to update restaurant zone" });
  }
};

exports.updateRiderZone = async (req, res) => {
  try {
    const { id } = req.params;
    const { current_zone, zone_id } = req.body;

    let rider = await prisma.riderProfile.findUnique({ where: { id } });
    if (!rider) {
      rider = await prisma.riderProfile.findUnique({ where: { user_id: id } });
    }
    if (!rider) return res.status(404).json({ message: "Rider not found" });

    let resolvedZone = null;
    if (zone_id && String(zone_id).trim()) {
      const zone = await prisma.zone.findUnique({ where: { id: String(zone_id).trim() } });
      if (!zone && !current_zone) {
        return res.status(404).json({ message: "Zone not found" });
      }
      resolvedZone = zone ? zone.name : String(current_zone).trim();
    } else if (current_zone !== undefined) {
      resolvedZone = String(current_zone).trim() || "Unassigned";
    } else {
      return res.status(400).json({ message: "current_zone or zone_id is required" });
    }

    const updated = await prisma.riderProfile.update({
      where: { id: rider.id },
      data: { current_zone: resolvedZone }
    });

    res.json({
      success: true,
      message: "Rider zone updated",
      current_zone: updated.current_zone,
      rider: updated
    });
  } catch (error) {
    console.error("Update Rider Zone Error:", error);
    res.status(500).json({ message: "Failed to update rider zone" });
  }
};

exports.approveUser = async (req, res) => {
  try {
    const { profile_id, type, commission_rate, zone_id, current_zone } = req.body; 
    const parsedRate = commission_rate !== undefined && commission_rate !== null && commission_rate !== ''
      ? parseFloat(commission_rate)
      : 15.0;
    const rate = Number.isFinite(parsedRate) ? parsedRate : 15.0;
    let userId = null;

    if (type === 'RIDER') {
        let resolvedZone = null;
        if (current_zone && String(current_zone).trim()) {
            resolvedZone = String(current_zone).trim();
        } else if (zone_id && String(zone_id).trim()) {
            const zone = await prisma.zone.findUnique({ where: { id: String(zone_id).trim() } });
            resolvedZone = zone ? zone.name : String(zone_id).trim();
        }

        const profile = await prisma.riderProfile.update({
            where: { id: profile_id },
            data: {
                account_status: 'ACTIVE',
                delivery_commission_rate: rate,
                status: 'AVAILABLE',
                ...(resolvedZone && { current_zone: resolvedZone })
            }
        });
        userId = profile.user_id;
    } else if (type === 'RESTAURANT') {
        let validZoneId = null;
        if (zone_id && String(zone_id).trim()) {
            const zone = await prisma.zone.findUnique({ where: { id: String(zone_id).trim() } });
            if (!zone) {
                return res.status(400).json({ message: "Selected zone does not exist." });
            }
            validZoneId = zone.id;
        }
        const profile = await prisma.restaurantProfile.update({
            where: { id: profile_id },
            data: {
                account_status: 'ACTIVE',
                food_commission_rate: rate,
                is_open: true,
                ...(validZoneId && { zone: { connect: { id: validZoneId } } })
            }
        });
        userId = profile.user_id;
    }

    // 🔔 NOTIFICATION: Alert the User their account is active
    if (userId) {
        await notificationService.sendNotification({
            userId: userId,
            title: "Account Approved! 🎉",
            body: "Your Zamdey account is now active. You can start operating immediately.",
            type: "SYSTEM_ALERT",
            io: req.app.get('socketio')
        });
    }

    res.json({ success: true, message: "Approved & Activated" });
  } catch (error) {
    console.error("Approval Error:", error);
    res.status(500).json({ message: "Approval failed" });
  }
};

exports.suspendUser = async (req, res) => {
  try {
    const { profile_id, type } = req.body; 
    let userId = null;

    if (type === 'RIDER') { 
        const profile = await prisma.riderProfile.update({ where: { id: profile_id }, data: { account_status: 'SUSPENDED', status: 'OFFLINE' } }); 
        userId = profile.user_id;
    } else { 
        const profile = await prisma.restaurantProfile.update({ where: { id: profile_id }, data: { account_status: 'SUSPENDED', is_open: false } }); 
        userId = profile.user_id;
    }

    if (userId) {
        await notificationService.sendNotification({
            userId: userId,
            title: "Account Suspended 🛑",
            body: "Your account has been suspended by the Admin. Please contact support.",
            type: "SYSTEM_ALERT",
            io: req.app.get('socketio')
        });
    }

    res.json({ message: "User Suspended" });
  } catch (error) { res.status(500).json({ message: "Suspend failed" }); }
};

exports.deleteRider = async (req, res) => {
    try {
        const { id } = req.params;
        const profile = await prisma.riderProfile.findFirst({
            where: { OR: [{ id }, { user_id: id }] }
        });
        if (!profile) return res.status(404).json({ message: "Rider not found" });

        await prisma.$transaction(async (tx) => {
            const activePayouts = await tx.payoutRequest.count({
                where: { rider_id: profile.id, status: { in: ['PENDING', 'PROCESSING'] } }
            });
            if (activePayouts > 0) {
                throw new Error('ACTIVE_PAYOUTS');
            }

            await tx.order.updateMany({
                where: {
                    rider_id: profile.id,
                    status: { in: ['RIDER_ASSIGNED', 'ACCEPTED', 'PICKED_UP', 'ON_THE_WAY'] }
                },
                data: {
                    status: 'READY_FOR_PICKUP',
                    rider_id: null,
                    accepted_at: null,
                    rider_confirmed_pickup: false,
                    restaurant_confirmed_handover: false
                }
            });

            await tx.order.updateMany({
                where: { rider_id: profile.id },
                data: { rider_id: null }
            });

            await tx.transaction.updateMany({
                where: { rider_id: profile.id },
                data: { rider_id: null }
            });

            await tx.payoutRequest.deleteMany({
                where: { rider_id: profile.id }
            });

            await tx.riderProfile.delete({ where: { id: profile.id } });
            await tx.user.deleteMany({ where: { id: profile.user_id } });
        });

        res.json({ success: true, message: "Deleted successfully" });
    } catch (error) {
        if (error.message === 'ACTIVE_PAYOUTS') {
            return res.status(409).json({
                message: "Cannot delete this rider while they have PENDING or PROCESSING payouts."
            });
        }
        console.error("Delete Rider Error:", error);
        res.status(500).json({ message: "Delete failed" });
    }
};

exports.deleteRestaurant = async (req, res) => {
    try {
        const { id } = req.params;
        const profile = await prisma.restaurantProfile.findFirst({
            where: { OR: [{ id }, { user_id: id }] }
        });
        if (!profile) return res.status(404).json({ message: "Restaurant not found" });

        await prisma.$transaction(async (tx) => {
            const activePayouts = await tx.payoutRequest.count({
                where: { restaurant_id: profile.id, status: { in: ['PENDING', 'PROCESSING'] } }
            });
            if (activePayouts > 0) {
                throw new Error('ACTIVE_PAYOUTS');
            }

            const [orders, menuItems] = await Promise.all([
                tx.order.findMany({
                    where: { restaurant_id: profile.id },
                    select: { id: true }
                }),
                tx.menuItem.findMany({
                    where: { restaurant_id: profile.id },
                    select: { id: true }
                })
            ]);

            const orderIds = orders.map(o => o.id);
            const menuItemIds = menuItems.map(m => m.id);

            if (orderIds.length > 0 || menuItemIds.length > 0) {
                const orFilters = [];
                if (orderIds.length > 0) orFilters.push({ order_id: { in: orderIds } });
                if (menuItemIds.length > 0) orFilters.push({ menu_item_id: { in: menuItemIds } });
                await tx.orderItem.deleteMany({ where: { OR: orFilters } });
            }

            await tx.order.deleteMany({ where: { restaurant_id: profile.id } });
            await tx.payoutRequest.deleteMany({ where: { restaurant_id: profile.id } });
            await tx.promotion.deleteMany({ where: { restaurant_id: profile.id } });
            await tx.menuItem.deleteMany({ where: { restaurant_id: profile.id } });
            await tx.transaction.deleteMany({ where: { restaurant_id: profile.id } });

            await tx.restaurantProfile.delete({ where: { id: profile.id } });
            await tx.user.deleteMany({ where: { id: profile.user_id } });
        });

        res.json({ success: true, message: "Deleted successfully" });
    } catch (error) {
        if (error.message === 'ACTIVE_PAYOUTS') {
            return res.status(409).json({
                message: "Cannot delete this restaurant while it has PENDING or PROCESSING payouts."
            });
        }
        console.error("Delete Restaurant Error:", error);
        res.status(500).json({ message: "Delete failed" });
    }
};

// ==========================================
// 💸 4. MASTER PAYOUT ENGINE
// ==========================================

// 🛵 RIDER PAYROLL (Batch Process)
exports.processRiderPayouts = async (req, res) => {
  try {
      const riders = await prisma.riderProfile.findMany({
          where: { wallet_balance: { gt: 0 } }
      });
      if (riders.length === 0) return res.status(400).json({ message: "No riders currently require payouts." });

      let successful = 0;
      let processing = 0;
      let failed = 0;
      const io = req.app.get('socketio');

      for (const rider of riders) {
          const payoutAmount = Math.floor(rider.wallet_balance || 0);
          const providerCheck = normalizeMomoProvider(rider.momo_provider);
          if (payoutAmount <= 0 || !rider.momo_number || !pawaPayService.isValidCameroonPhone(rider.momo_number) || !providerCheck.valid) {
              failed++;
              continue;
          }

          let payoutRequest;
          try {
              payoutRequest = await prisma.$transaction(async (tx) => {
                  const debited = await tx.riderProfile.updateMany({
                      where: { id: rider.id, wallet_balance: { gte: payoutAmount } },
                      data: { wallet_balance: { decrement: payoutAmount } }
                  });
                  if (debited.count === 0) {
                      throw new Error('INSUFFICIENT_FUNDS');
                  }
                  return tx.payoutRequest.create({
                      data: {
                          requester_type: 'RIDER',
                          rider_id: rider.id,
                          amount: payoutAmount,
                          status: 'PROCESSING',
                          momo_number: String(rider.momo_number).trim(),
                          momo_provider: providerCheck.value || null,
                          momo_account_name: rider.momo_account_name ? String(rider.momo_account_name).trim() : null
                      }
                  });
              });
          } catch (debitErr) {
              console.error(`Batch debit failed for Rider ${rider.id}:`, debitErr.message);
              failed++;
              continue;
          }

          // 🚀 FIRE REAL MONEY VIA PAWAPAY
          const payoutResult = await pawaPayService.initiatePayout(
              payoutAmount,
              rider.momo_number,
              `RIDER_${payoutRequest.id.substring(0, 8)}`,
              'Zamdey Fleet Pay',
              providerCheck.value
          );

          if (!payoutResult.success) {
              if (payoutResult.ambiguous && payoutResult.payoutId) {
                  const inFlight = await prisma.payoutRequest.update({
                      where: { id: payoutRequest.id },
                      data: { pawapay_reference: payoutResult.payoutId }
                  });
                  processing++;
                  io?.to(`rider_${rider.user_id}`).emit('payout_updated', inFlight);
                  io?.to(`rider_${rider.id}`).emit('payout_updated', inFlight);
                  continue;
              }
              await prisma.$transaction(async (tx) => {
                  const cancelled = await tx.payoutRequest.updateMany({
                      where: { id: payoutRequest.id, status: 'PROCESSING' },
                      data: { status: 'CANCELLED', processed_at: new Date() }
                  });
                  if (cancelled.count > 0) {
                      await tx.riderProfile.update({
                          where: { id: rider.id },
                          data: { wallet_balance: { increment: payoutAmount } }
                      });
                  }
              }).catch(() => {});
              console.error(`Payout Failed for Rider ${rider.id}:`, payoutResult.error);
              failed++;
              continue;
          }

          if (payoutResult.status === 'SIMULATED') {
              const completed = await prisma.$transaction(async (tx) => {
                  const reqUpdated = await tx.payoutRequest.update({
                      where: { id: payoutRequest.id },
                      data: {
                          status: 'COMPLETED',
                          pawapay_reference: payoutResult.payoutId,
                          processed_at: new Date()
                      }
                  });
                  await tx.transaction.create({
                      data: {
                          amount: payoutAmount,
                          type: 'PAYOUT',
                          description: `Zamdey Fleet Pay (PawaPay: ${payoutResult.payoutId})`,
                          rider_id: rider.id,
                          is_system_money: false
                      }
                  });
                  return reqUpdated;
              });
              successful++;
              io?.to(`rider_${rider.user_id}`).emit('payout_updated', completed);
              io?.to(`rider_${rider.id}`).emit('payout_updated', completed);
              await notificationService.sendNotification({
                  userId: rider.user_id,
                  title: "Payroll Processed 💸",
                  body: `Your earnings of ${payoutAmount.toLocaleString()} XAF have been sent to your Mobile Money account!`,
                  type: "PAYOUT_UPDATE",
                  targetId: payoutRequest.id,
                  io: io
              });
          } else {
              const inFlight = await prisma.payoutRequest.update({
                  where: { id: payoutRequest.id },
                  data: { pawapay_reference: payoutResult.payoutId }
              });
              processing++;
              successful++;
              io?.to(`rider_${rider.user_id}`).emit('payout_updated', inFlight);
              io?.to(`rider_${rider.id}`).emit('payout_updated', inFlight);
              await notificationService.sendNotification({
                  userId: rider.user_id,
                  title: "Payroll Processing ⏳",
                  body: `Your payout of ${payoutAmount.toLocaleString()} XAF is being sent to your Mobile Money account.`,
                  type: "PAYOUT_UPDATE",
                  targetId: payoutRequest.id,
                  io: io
              });
          }
      }

      res.json({
          success: true,
          message: processing > 0
              ? `Payroll initiated: ${processing} processing, ${failed} failed.`
              : `Payroll processed: ${successful} paid, ${failed} failed.`
      });
  } catch (error) {
      console.error("Rider payroll processing failed:", error);
      res.status(500).json({ message: "Rider payroll processing failed" });
  }
};

// 🛵 SINGLE RIDER SETTLE (POST /api/admin/payout/:id)
exports.processSingleRiderPayout = async (req, res) => {
  try {
      const { id } = req.params;
      const { amount, paymentMethod, referenceNote, momo_provider } = req.body;

      let rider = await prisma.riderProfile.findUnique({ where: { id }, include: { user: true } });
      if (!rider) {
          rider = await prisma.riderProfile.findUnique({ where: { user_id: id }, include: { user: true } });
      }
      if (!rider) return res.status(404).json({ message: "Rider not found." });

      const reqAmount = parseStrictWholeXaf(amount);
      if (!reqAmount || reqAmount < 500) {
          return res.status(400).json({ message: "Enter a whole XAF amount of at least 500 XAF." });
      }
      if (reqAmount > (rider.wallet_balance || 0)) {
          return res.status(400).json({ message: `Insufficient balance. Available: ${Math.floor(rider.wallet_balance || 0)} XAF` });
      }

      const method = String(paymentMethod || 'MOMO').trim().toUpperCase();
      const io = req.app.get('socketio');

      if (method === 'CASH') {
          const result = await prisma.$transaction(async (tx) => {
              const debited = await tx.riderProfile.updateMany({
                  where: { id: rider.id, wallet_balance: { gte: reqAmount } },
                  data: { wallet_balance: { decrement: reqAmount } }
              });
              if (debited.count === 0) {
                  throw new Error('INSUFFICIENT_FUNDS');
              }

              const requestRecord = await tx.payoutRequest.create({
                  data: {
                      requester_type: 'RIDER',
                      rider_id: rider.id,
                      amount: reqAmount,
                      status: 'COMPLETED',
                      processed_at: new Date(),
                      momo_number: rider.momo_number || null,
                      momo_provider: rider.momo_provider || null,
                      momo_account_name: rider.momo_account_name || null
                  }
              });

              const txLog = await tx.transaction.create({
                  data: {
                      amount: reqAmount,
                      type: 'PAYOUT',
                      description: referenceNote
                          ? `Rider settlement (CASH): ${referenceNote}`
                          : `Rider settlement (CASH)`,
                      rider_id: rider.id,
                      is_system_money: false
                  }
              });

              return { requestRecord, txLog };
          });

          io?.to(`rider_${rider.user_id}`).emit('payout_updated', result.requestRecord);
          io?.to(`rider_${rider.id}`).emit('payout_updated', result.requestRecord);

          await notificationService.sendNotification({
              userId: rider.user_id,
              title: "Payout Processed 💸",
              body: `${reqAmount.toLocaleString()} XAF has been settled (CASH) from your rider wallet.`,
              type: "PAYOUT_UPDATE",
              targetId: result.requestRecord.id,
              io: io
          });

          return res.json({
              success: true,
              message: `Successfully settled ${reqAmount.toLocaleString()} XAF for ${rider.user?.full_name || 'Rider'}.`,
              payoutId: null,
              request: result.requestRecord,
              transaction: result.txLog
          });
      }

      if (!rider.momo_number || !pawaPayService.isValidCameroonPhone(rider.momo_number)) {
          return res.status(400).json({ message: "Rider has no valid Cameroon MoMo number configured." });
      }

      const explicitProviderCheck = normalizeMomoProvider(momo_provider !== undefined ? momo_provider : rider.momo_provider);
      if (!explicitProviderCheck.valid) {
          return res.status(400).json({ message: "Invalid MoMo provider. Select MTN or ORANGE." });
      }
      const selectedProvider = explicitProviderCheck.value;

      // Atomically debit wallet and record PROCESSING payout request BEFORE calling PawaPay
      const payoutRequest = await prisma.$transaction(async (tx) => {
          const debited = await tx.riderProfile.updateMany({
              where: { id: rider.id, wallet_balance: { gte: reqAmount } },
              data: { wallet_balance: { decrement: reqAmount } }
          });
          if (debited.count === 0) {
              throw new Error('INSUFFICIENT_FUNDS');
          }

          return tx.payoutRequest.create({
              data: {
                  requester_type: 'RIDER',
                  rider_id: rider.id,
                  amount: reqAmount,
                  status: 'PROCESSING',
                  momo_number: String(rider.momo_number).trim(),
                  momo_provider: selectedProvider || null,
                  momo_account_name: rider.momo_account_name ? String(rider.momo_account_name).trim() : null
              }
          });
      });

      const payoutResult = await pawaPayService.initiatePayout(
          reqAmount,
          rider.momo_number,
          `RIDER_${payoutRequest.id.substring(0, 8)}`,
          referenceNote ? String(referenceNote).slice(0, 22) : 'Zamdey Rider Pay',
          selectedProvider
      );

      if (!payoutResult.success) {
          if (payoutResult.ambiguous && payoutResult.payoutId) {
              const inFlight = await prisma.payoutRequest.update({
                  where: { id: payoutRequest.id },
                  data: { pawapay_reference: payoutResult.payoutId }
              });
              io?.to(`rider_${rider.user_id}`).emit('payout_updated', inFlight);
              io?.to(`rider_${rider.id}`).emit('payout_updated', inFlight);
              return res.status(202).json({
                  success: true,
                  status: 'PROCESSING',
                  message: 'PawaPay timed out; payout is kept in PROCESSING until confirmed.',
                  payoutId: payoutResult.payoutId,
                  request: inFlight
              });
          }
          await prisma.$transaction(async (tx) => {
              const cancelled = await tx.payoutRequest.updateMany({
                  where: { id: payoutRequest.id, status: 'PROCESSING' },
                  data: { status: 'CANCELLED', processed_at: new Date() }
              });
              if (cancelled.count > 0) {
                  await tx.riderProfile.update({
                      where: { id: rider.id },
                      data: { wallet_balance: { increment: reqAmount } }
                  });
              }
          }).catch(() => {});

          return res.status(502).json({ message: `PawaPay transfer failed: ${payoutResult.error}` });
      }

      if (payoutResult.status === 'SIMULATED') {
          const result = await prisma.$transaction(async (tx) => {
              const requestRecord = await tx.payoutRequest.update({
                  where: { id: payoutRequest.id },
                  data: {
                      status: 'COMPLETED',
                      pawapay_reference: payoutResult.payoutId,
                      processed_at: new Date()
                  }
              });

              const txLog = await tx.transaction.create({
                  data: {
                      amount: reqAmount,
                      type: 'PAYOUT',
                      description: referenceNote
                          ? `Rider settlement (${method}): ${referenceNote} [${payoutResult.payoutId}]`
                          : `Rider settlement (${method}) [${payoutResult.payoutId}]`,
                      rider_id: rider.id,
                      is_system_money: false
                  }
              });

              return { requestRecord, txLog };
          });

          io?.to(`rider_${rider.user_id}`).emit('payout_updated', result.requestRecord);
          io?.to(`rider_${rider.id}`).emit('payout_updated', result.requestRecord);

          await notificationService.sendNotification({
              userId: rider.user_id,
              title: "Payout Processed 💸",
              body: `${reqAmount.toLocaleString()} XAF has been settled (${method}) from your rider wallet.`,
              type: "PAYOUT_UPDATE",
              targetId: result.requestRecord.id,
              io: io
          });

          return res.json({
              success: true,
              message: `Successfully settled ${reqAmount.toLocaleString()} XAF for ${rider.user?.full_name || 'Rider'}.`,
              payoutId: payoutResult.payoutId,
              request: result.requestRecord,
              transaction: result.txLog
          });
      }

      const inFlight = await prisma.payoutRequest.update({
          where: { id: payoutRequest.id },
          data: { pawapay_reference: payoutResult.payoutId }
      });

      io?.to(`rider_${rider.user_id}`).emit('payout_updated', inFlight);
      io?.to(`rider_${rider.id}`).emit('payout_updated', inFlight);

      await notificationService.sendNotification({
          userId: rider.user_id,
          title: "Payout Processing ⏳",
          body: `Your transfer of ${reqAmount.toLocaleString()} XAF via Mobile Money is processing.`,
          type: "PAYOUT_UPDATE",
          targetId: inFlight.id,
          io: io
      });

      res.json({
          success: true,
          status: 'PROCESSING',
          message: `Payout of ${reqAmount.toLocaleString()} XAF submitted to PawaPay and is processing.`,
          payoutId: payoutResult.payoutId,
          request: inFlight
      });
  } catch (error) {
      if (error.message === 'INSUFFICIENT_FUNDS') {
          return res.status(400).json({ message: "Insufficient rider wallet balance." });
      }
      console.error("Single Rider Payout Error:", error);
      res.status(500).json({ message: "Failed to process rider payout" });
  }
};

// 🏢🛵 GENERALIZED PAYOUT APPROVAL (Handles both RESTAURANT and RIDER PayoutRequests)
exports.approveVendorPayout = async (req, res) => {
  const { id } = req.params;
  let lockedByMe = false;

  try {
      const request = await prisma.payoutRequest.findUnique({
          where: { id },
          include: {
              restaurant: true,
              rider: { include: { user: true } }
          }
      });

      if (!request) {
          return res.status(404).json({ message: "Payout request not found." });
      }

      if (request.requester_type === 'PLATFORM') {
          return res.status(400).json({ message: "Platform withdrawals cannot be approved via this route." });
      }

      const isRider = request.requester_type === 'RIDER' || Boolean(request.rider_id);
      const party = isRider ? request.rider : request.restaurant;

      if (!party) {
          return res.status(404).json({ message: `${isRider ? 'Rider' : 'Restaurant'} profile not found.` });
      }

      const destinationNumber = request.momo_number || party.momo_number;
      const destinationProviderRaw = request.momo_provider || party.momo_provider;

      if (!destinationNumber || !pawaPayService.isValidCameroonPhone(destinationNumber)) {
          return res.status(400).json({ message: `${isRider ? 'Rider' : 'Restaurant'} has no valid Cameroon MoMo number configured.` });
      }

      const providerCheck = normalizeMomoProvider(destinationProviderRaw);
      if (!providerCheck.valid) {
          return res.status(400).json({ message: `${isRider ? 'Rider' : 'Restaurant'} has an invalid MoMo provider configured.` });
      }

      // 🔒 ATOMIC LOCK: Prevent two admins from paying the same request concurrently
      const locked = await prisma.payoutRequest.updateMany({
          where: { id, status: 'PENDING' },
          data: { status: 'PROCESSING' }
      });

      if (locked.count === 0) {
          return res.status(400).json({ message: "Invalid or already processed request." });
      }
      lockedByMe = true;

      // 🚀 FIRE REAL MONEY VIA PAWAPAY
      const refPrefix = isRider ? 'RIDER' : 'VENDOR';
      const payoutResult = await pawaPayService.initiatePayout(
          request.amount,
          destinationNumber,
          `${refPrefix}_${request.id.substring(0, 8)}`,
          'Zamdey Payout',
          providerCheck.value
      );

      if (!payoutResult.success) {
          if (payoutResult.ambiguous && payoutResult.payoutId) {
              const inFlight = await prisma.payoutRequest.update({
                  where: { id },
                  data: { status: 'PROCESSING', pawapay_reference: payoutResult.payoutId }
              });
              lockedByMe = false;
              const io = req.app.get('socketio');
              const roleLower = isRider ? 'rider' : 'restaurant';
              io?.to(`${roleLower}_${party.user_id}`).emit('payout_updated', inFlight);
              io?.to(`${roleLower}_${party.id}`).emit('payout_updated', inFlight);
              return res.status(202).json({
                  success: true,
                  status: 'PROCESSING',
                  message: 'PawaPay timed out; payout is kept in PROCESSING until confirmed.',
                  payoutId: payoutResult.payoutId,
                  request: inFlight
              });
          }
          await prisma.payoutRequest.update({
              where: { id },
              data: { status: 'PENDING' }
          });
          lockedByMe = false;
          return res.status(502).json({ message: `PawaPay transfer failed: ${payoutResult.error}` });
      }

      const io = req.app.get('socketio');
      const roleLower = isRider ? 'rider' : 'restaurant';

      if (payoutResult.status === 'SIMULATED') {
          const [updatedRequest] = await prisma.$transaction([
              prisma.payoutRequest.update({
                  where: { id },
                  data: {
                      status: 'COMPLETED',
                      pawapay_reference: payoutResult.payoutId,
                      processed_at: new Date()
                  }
              }),
              prisma.transaction.create({
                  data: {
                      amount: request.amount,
                      type: 'PAYOUT',
                      description: `${isRider ? 'Rider' : 'Vendor'} payout approved by Admin (PawaPay: ${payoutResult.payoutId})`,
                      restaurant_id: isRider ? null : request.restaurant_id,
                      rider_id: isRider ? request.rider_id : null,
                      is_system_money: false
                  }
              })
          ]);

          if (io) {
              io.to(`${roleLower}_${party.user_id}`).emit('payout_updated', updatedRequest);
              io.to(`${roleLower}_${party.id}`).emit('payout_updated', updatedRequest);
          }

          await notificationService.sendNotification({
              userId: party.user_id,
              title: "Payout Approved 💸",
              body: `Your withdrawal of ${Number(request.amount).toLocaleString()} XAF has been processed and sent to your account!`,
              type: "PAYOUT_UPDATE",
              targetId: request.id,
              io: io
          });

          return res.json({
              success: true,
              status: 'COMPLETED',
              message: `${isRider ? 'Rider' : 'Vendor'} payout completed (simulated).`,
              request: updatedRequest
          });
      }

      // Live PawaPay transfer stays PROCESSING until webhook confirms COMPLETED or FAILED
      const updatedRequest = await prisma.payoutRequest.update({
          where: { id },
          data: {
              status: 'PROCESSING',
              pawapay_reference: payoutResult.payoutId
          }
      });

      if (io) {
          io.to(`${roleLower}_${party.user_id}`).emit('payout_updated', updatedRequest);
          io.to(`${roleLower}_${party.id}`).emit('payout_updated', updatedRequest);
      }

      await notificationService.sendNotification({
          userId: party.user_id,
          title: "Payout Processing ⏳",
          body: `Your withdrawal of ${Number(request.amount).toLocaleString()} XAF has been submitted to Mobile Money and is awaiting confirmation.`,
          type: "PAYOUT_UPDATE",
          targetId: request.id,
          io: io
      });

      res.json({
          success: true,
          status: 'PROCESSING',
          message: `${isRider ? 'Rider' : 'Vendor'} payout submitted to PawaPay and is processing.`,
          payoutId: payoutResult.payoutId,
          request: updatedRequest
      });
  } catch (error) {
      if (lockedByMe) {
          await prisma.payoutRequest.updateMany({
              where: { id, status: 'PROCESSING', pawapay_reference: null },
              data: { status: 'PENDING' }
          }).catch(() => {});
      }
      console.error("Failed to approve payout:", error);
      res.status(500).json({ message: "Failed to approve payout" });
  }
};

// 🛑 GENERALIZED REJECT & REFUND PAYOUT (Handles both RESTAURANT and RIDER)
exports.rejectVendorPayout = async (req, res) => {
  try {
      const { id } = req.params;

      const request = await prisma.payoutRequest.findUnique({
          where: { id },
          include: { restaurant: true, rider: true }
      });

      if (!request) {
          return res.status(404).json({ message: "Payout request not found." });
      }

      if (request.requester_type === 'PLATFORM') {
          return res.status(400).json({ message: "Platform withdrawals cannot be rejected via this route." });
      }

      const isRider = request.requester_type === 'RIDER' || Boolean(request.rider_id);
      const party = isRider ? request.rider : request.restaurant;

      const cancelledRequest = await prisma.$transaction(async (tx) => {
          const cancelled = await tx.payoutRequest.updateMany({
              where: { id, status: 'PENDING' },
              data: { status: 'CANCELLED', processed_at: new Date() }
          });

          if (cancelled.count === 0) {
              throw new Error('ALREADY_PROCESSED');
          }

          if (isRider && request.rider_id) {
              await tx.riderProfile.update({
                  where: { id: request.rider_id },
                  data: { wallet_balance: { increment: request.amount } }
              });
          } else if (request.restaurant_id) {
              await tx.restaurantProfile.update({
                  where: { id: request.restaurant_id },
                  data: { wallet_balance: { increment: request.amount } }
              });
          }

          return tx.payoutRequest.findUnique({ where: { id } });
      });

      const io = req.app.get('socketio');
      if (party) {
          const roleLower = isRider ? 'rider' : 'restaurant';
          if (io) {
              io.to(`${roleLower}_${party.user_id}`).emit('payout_updated', cancelledRequest);
              io.to(`${roleLower}_${party.id}`).emit('payout_updated', cancelledRequest);
          }

          await notificationService.sendNotification({
              userId: party.user_id,
              title: "Payout Rejected ❌",
              body: `Your withdrawal request for ${Number(request.amount).toLocaleString()} XAF was rejected. The funds have been safely returned to your virtual wallet.`,
              type: "PAYOUT_UPDATE",
              targetId: request.id,
              io: io
          });
      }

      res.json({
          success: true,
          message: `Payout rejected. Funds have been refunded to the ${isRider ? 'rider' : 'vendor'}'s virtual wallet.`,
          request: cancelledRequest
      });
  } catch (error) {
      if (error.message === 'ALREADY_PROCESSED') {
          return res.status(400).json({ message: "Invalid or already processed request." });
      }
      console.error("Failed to reject payout:", error);
      res.status(500).json({ message: "Failed to reject payout" });
  }
};

exports.withdrawPlatformFunds = async (req, res) => {
    try {
        const { amount, phone_number, momo_number, momo_provider, description } = req.body;
        const reqAmount = parseStrictWholeXaf(amount);

        if (!reqAmount || reqAmount < 500) {
            return res.status(400).json({ message: "Enter a whole XAF amount of at least 500 XAF." });
        }

        const targetPhone = momo_number || phone_number || process.env.PLATFORM_MOMO_NUMBER;
        if (!targetPhone || !pawaPayService.isValidCameroonPhone(targetPhone)) {
            return res.status(400).json({ message: "A valid Cameroon target MoMo phone number is required." });
        }

        const providerRaw = momo_provider !== undefined ? momo_provider : process.env.PLATFORM_MOMO_PROVIDER;
        const providerCheck = normalizeMomoProvider(providerRaw);
        if (!providerCheck.valid) {
            return res.status(400).json({ message: "Invalid MoMo provider. Use MTN or ORANGE." });
        }

        const { payoutRequest, remainingAfterReserve } = await prisma.$transaction(async (tx) => {
            if (typeof tx.$executeRawUnsafe === 'function') {
                await tx.$executeRawUnsafe('SELECT pg_advisory_xact_lock(7042001)');
            }

            const [earned, withdrawn, inFlight] = await Promise.all([
                tx.order.aggregate({
                    where: { status: 'DELIVERED' },
                    _sum: { platform_profit: true }
                }),
                tx.transaction.aggregate({
                    where: { is_system_money: true, type: 'PAYOUT' },
                    _sum: { amount: true }
                }),
                tx.payoutRequest.aggregate({
                    where: { requester_type: 'PLATFORM', status: 'PROCESSING' },
                    _sum: { amount: true }
                })
            ]);

            const availableBalance = Math.floor(
                (earned._sum.platform_profit || 0) -
                (withdrawn._sum.amount || 0) -
                (inFlight._sum.amount || 0)
            );

            if (reqAmount > availableBalance) {
                const err = new Error(`Insufficient platform net balance. Available: ${Math.max(0, availableBalance)} XAF`);
                err.code = 'INSUFFICIENT_FUNDS';
                throw err;
            }

            const created = await tx.payoutRequest.create({
                data: {
                    requester_type: 'PLATFORM',
                    amount: reqAmount,
                    status: 'PROCESSING',
                    momo_number: String(targetPhone).trim(),
                    momo_provider: providerCheck.value || null,
                    momo_account_name: 'Platform Treasury'
                }
            });

            return {
                payoutRequest: created,
                remainingAfterReserve: Math.max(0, availableBalance - reqAmount)
            };
        });

        const payoutResult = await pawaPayService.initiatePayout(
            reqAmount,
            targetPhone,
            `PLAT_${payoutRequest.id.substring(0, 8)}`,
            description || 'Zamdey Platform Pay',
            providerCheck.value
        );

        if (!payoutResult.success) {
            if (payoutResult.ambiguous && payoutResult.payoutId) {
                const inFlightReq = await prisma.payoutRequest.update({
                    where: { id: payoutRequest.id },
                    data: { pawapay_reference: payoutResult.payoutId }
                });
                req.app.get('socketio')?.emit('payout_updated', inFlightReq);
                return res.status(202).json({
                    success: true,
                    status: 'PROCESSING',
                    message: 'PawaPay timed out; withdrawal is kept in PROCESSING until confirmed.',
                    payoutId: payoutResult.payoutId,
                    request: inFlightReq,
                    remaining_balance: remainingAfterReserve
                });
            }
            await prisma.payoutRequest.updateMany({
                where: { id: payoutRequest.id, status: 'PROCESSING' },
                data: { status: 'CANCELLED', processed_at: new Date() }
            }).catch(() => {});
            return res.status(502).json({ message: `PawaPay transfer failed: ${payoutResult.error}` });
        }

        const io = req.app.get('socketio');

        if (payoutResult.status === 'SIMULATED') {
            const [completedReq, txRecord] = await prisma.$transaction([
                prisma.payoutRequest.update({
                    where: { id: payoutRequest.id },
                    data: {
                        status: 'COMPLETED',
                        pawapay_reference: payoutResult.payoutId,
                        processed_at: new Date()
                    }
                }),
                prisma.transaction.create({
                    data: {
                        amount: reqAmount,
                        type: 'PAYOUT',
                        description: `Platform net withdrawal (PawaPay: ${payoutResult.payoutId})`,
                        is_system_money: true
                    }
                })
            ]);

            io?.emit('payout_updated', completedReq);

            return res.json({
                success: true,
                status: 'COMPLETED',
                message: "Platform net funds transferred (simulated).",
                payoutId: payoutResult.payoutId,
                request: completedReq,
                transaction: txRecord,
                remaining_balance: remainingAfterReserve
            });
        }

        const inFlightReq = await prisma.payoutRequest.update({
            where: { id: payoutRequest.id },
            data: { pawapay_reference: payoutResult.payoutId }
        });

        io?.emit('payout_updated', inFlightReq);

        res.json({
            success: true,
            status: 'PROCESSING',
            message: "Platform net withdrawal submitted to PawaPay and is processing.",
            payoutId: payoutResult.payoutId,
            request: inFlightReq,
            remaining_balance: remainingAfterReserve
        });
    } catch (error) {
        if (error.code === 'INSUFFICIENT_FUNDS') {
            return res.status(400).json({ message: error.message });
        }
        console.error("Platform Withdrawal Error:", error);
        res.status(500).json({ message: "Platform withdrawal failed" });
    }
};

// ==========================================
// 🚨 5. THE EMERGENCY OVERRIDE
// ==========================================

exports.resetRiderLock = async (req, res) => {
    try {
        const { id } = req.params;
        await prisma.riderProfile.update({ where: { id: id }, data: { status: 'AVAILABLE', active_route_queue: { set: [] } } });
        await prisma.order.updateMany({
            where: { rider_id: id, status: { in: ['RIDER_ASSIGNED', 'ACCEPTED', 'PICKED_UP', 'ON_THE_WAY'] } },
            data: { rider_id: null, status: 'READY_FOR_PICKUP' }
        });
        res.json({ success: true, message: "Rider lock broken and queue cleared." });
    } catch (error) { res.status(500).json({ error: "Failed to reset rider." }); }
};

// ==========================================
// 👥 6. CUSTOMER INTELLIGENCE
// ==========================================

exports.getAllCustomers = async (req, res) => {
  try {
    const customers = await prisma.customerProfile.findMany({
      include: {
        user: { select: { full_name: true, phone: true, email: true } },
        orders: { select: { id: true, total_amount: true, status: true, created_at: true }, orderBy: { created_at: 'desc' } }
      }
    });

    const formatted = customers.map(c => {
      const validOrders = c.orders || [];
      const ltv = validOrders.reduce((sum, order) => sum + (parseFloat(order.total_amount) || 0), 0);
      return {
        id: c.id, name: c.user?.full_name || "Unknown User", phone: c.user?.phone || "No Phone", email: c.user?.email || "No Email", status: "Active", orders: validOrders.length, ltv: ltv,
        history: validOrders.map(o => ({ id: o.id, date: new Date(o.created_at).toLocaleDateString(), total: `${(parseFloat(o.total_amount) || 0).toLocaleString()} XAF`, status: o.status }))
      };
    });
    res.json(formatted);
  } catch (error) { res.status(500).json({ message: "Failed to fetch customers" }); }
};

// ==========================================
// ⚙️ 7. PLATFORM GLOBAL SETTINGS
// ==========================================

exports.getPlatformSettings = async (req, res) => {
  try {
    let settings = await prisma.platformSettings.findFirst();
    if (!settings) {
      settings = await prisma.platformSettings.create({
        data: {
          support_phone: "+237600000000",
          support_whatsapp: "237600000000"
        }
      });
    }
    res.json(settings);
  } catch (error) {
    console.error("Fetch Settings Error:", error);
    res.status(500).json({ message: "Failed to load settings" });
  }
};

exports.updatePlatformSettings = async (req, res) => {
  try {
    const { support_phone, support_whatsapp } = req.body;
    const settings = await prisma.platformSettings.findFirst();

    const saved = settings
      ? await prisma.platformSettings.update({
          where: { id: settings.id },
          data: { support_phone, support_whatsapp }
        })
      : await prisma.platformSettings.create({
          data: { support_phone, support_whatsapp }
        });

    req.app.get('socketio')?.emit('platform_settings_updated', saved);
    res.json(saved);
  } catch (error) {
    console.error("Update Settings Error:", error);
    res.status(500).json({ message: "Failed to update settings" });
  }
};

// ==========================================
// 🎫 8. SUPPORT TICKETS / COMPLAINTS
// ==========================================

const VALID_TICKET_STATUSES = ['OPEN', 'IN_PROGRESS', 'RESOLVED', 'CLOSED'];

const formatTicket = (ticket) => ({
  ...ticket,
  name: ticket.name || ticket.user?.full_name || 'Anonymous User',
  email: ticket.email || ticket.user?.email || null,
  phone: ticket.phone || ticket.user?.phone || null
});

exports.getSupportTickets = async (req, res) => {
  try {
    const rawStatus = req.query.status ? String(req.query.status).trim().toUpperCase() : null;
    const where = rawStatus && VALID_TICKET_STATUSES.includes(rawStatus)
      ? { status: rawStatus }
      : {};

    const tickets = await prisma.supportTicket.findMany({
      where,
      include: {
        user: { select: { id: true, full_name: true, email: true, phone: true, role: true } }
      },
      orderBy: { created_at: 'desc' }
    });

    const formatted = tickets.map(formatTicket);
    res.json({ success: true, count: formatted.length, tickets: formatted });
  } catch (error) {
    console.error("Admin Support Tickets Fetch Error:", error);
    res.status(500).json({ success: false, message: "Failed to fetch support tickets" });
  }
};

exports.getSupportTicketById = async (req, res) => {
  try {
    const ticket = await prisma.supportTicket.findUnique({
      where: { id: req.params.id },
      include: {
        user: { select: { id: true, full_name: true, email: true, phone: true, role: true } }
      }
    });
    if (!ticket) {
      return res.status(404).json({ success: false, message: "Support ticket not found" });
    }
    res.json({ success: true, ticket: formatTicket(ticket) });
  } catch (error) {
    console.error("Admin Support Ticket Fetch Error:", error);
    res.status(500).json({ success: false, message: "Failed to fetch support ticket" });
  }
};

exports.updateSupportTicketStatus = async (req, res) => {
  try {
    const { id } = req.params;
    const status = String(req.body.status || '').trim().toUpperCase();
    if (!VALID_TICKET_STATUSES.includes(status)) {
      return res.status(400).json({
        success: false,
        message: `Invalid status. Allowed values: ${VALID_TICKET_STATUSES.join(', ')}`
      });
    }

    const existing = await prisma.supportTicket.findUnique({ where: { id } });
    if (!existing) {
      return res.status(404).json({ success: false, message: "Support ticket not found" });
    }

    const updated = await prisma.supportTicket.update({
      where: { id },
      data: { status },
      include: {
        user: { select: { id: true, full_name: true, email: true, phone: true, role: true } }
      }
    });

    const formatted = formatTicket(updated);
    const io = req.app.get('socketio');
    if (io) {
      const admins = await prisma.user.findMany({ where: { role: 'ADMIN' }, select: { id: true } });
      for (const admin of admins) {
        io.to(`admin_${admin.id}`).emit('support_ticket_updated', formatted);
      }
    }

    res.json({ success: true, ticket: formatted });
  } catch (error) {
    console.error("Admin Update Support Ticket Error:", error);
    res.status(500).json({ success: false, message: "Failed to update support ticket" });
  }
};
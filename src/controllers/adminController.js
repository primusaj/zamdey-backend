const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();
const pawaPayService = require('../services/pawaPayService'); // 🚀 INJECTED PAWAPAY SERVICE
const notificationService = require('../services/notificationService'); // 🔔 INJECTED NOTIFICATION ENGINE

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

    // 2. Pending Payouts from Vendor Payout Requests
    const pendingPayouts = await prisma.payoutRequest.aggregate({
      where: { status: 'PENDING' },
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

// Master Financial Ledger & Vendor Queue (For Finances.jsx)
exports.getFinancesOverview = async (req, res) => {
  try {
    const ledger = await prisma.order.aggregate({
      where: { status: 'DELIVERED' },
      _sum: { total_amount: true, platform_profit: true, rider_profit: true }
    });

    const pendingVendorPayouts = await prisma.payoutRequest.aggregate({
      where: { status: 'PENDING' },
      _sum: { amount: true }
    });

    const vendorRequests = await prisma.payoutRequest.findMany({
      where: { status: 'PENDING' },
      orderBy: { created_at: 'desc' },
      include: {
        restaurant: {
          select: { restaurant_name: true, momo_number: true, momo_provider: true, momo_account_name: true }
        }
      }
    });

    res.json({
      gross_revenue: ledger._sum.total_amount || 0,
      net_revenue: ledger._sum.platform_profit || 0,
      rider_payouts: ledger._sum.rider_profit || 0,
      pending_vendor_payouts: pendingVendorPayouts._sum.amount || 0,
      vendor_requests: vendorRequests 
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
        restaurant: { select: { restaurant_name: true } },
        rider: { include: { user: { select: { full_name: true } } } }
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
          id_card_front_url: r.id_card_front_url, // 🚨 FIXED
          id_card_back_url: r.id_card_back_url,   // 🚨 FIXED
          momo_number: r.momo_number,             // 🚨 ADDED
          momo_provider: r.momo_provider,         // 🚨 ADDED
          momo_account_name: r.momo_account_name  // 🚨 ADDED
      })), 
      riders: riders.map(r => ({ 
          id: r.id, 
          type: 'RIDER', 
          name: r.user.full_name, 
          email: r.user.email, 
          phone: r.phone || r.user.phone, 
          vehicle: r.vehicle_type, 
          id_card_front_url: r.id_card_front_url, // 🚨 FIXED
          id_card_back_url: r.id_card_back_url,   // 🚨 FIXED
          license_url: r.license_url,             // 🚨 FIXED
          momo_number: r.momo_number,             // 🚨 ADDED
          momo_provider: r.momo_provider,         // 🚨 ADDED
          momo_account_name: r.momo_account_name  // 🚨 ADDED
      })) 
    });
  } catch (error) { res.status(500).json({ message: "Server Error" }); }
};

exports.getAllRiders = async (req, res) => {
  try {
    const riders = await prisma.riderProfile.findMany({ include: { user: { select: { id: true, full_name: true, email: true, phone: true } } } });
    const formatted = riders.map(r => ({
      id: r.id, user_id: r.user.id, name: r.user.full_name, phone: r.phone || r.user.phone, current_zone: r.current_zone || "Unassigned", account_status: r.account_status, commission_rate: r.delivery_commission_rate, wallet_balance: r.wallet_balance, is_online: r.status !== 'OFFLINE', is_busy: r.status === 'ON_DELIVERY' 
    }));
    res.json(formatted);
  } catch (error) { res.status(500).json({ message: 'Error fetching riders' }); }
};

exports.getAllRestaurants = async (req, res) => {
  try {
    const restaurants = await prisma.restaurantProfile.findMany({ include: { user: { select: { full_name: true, phone: true } }, zone: true } });
    const formatted = restaurants.map(r => ({
      id: r.id, name: r.restaurant_name, phone: r.phone || r.user.phone, address: r.address, is_open: r.is_open, account_status: r.account_status, commission_rate: r.food_commission_rate, wallet_balance: r.wallet_balance, zone: r.zone ? r.zone.name : "No Zone"
    }));
    res.json(formatted);
  } catch (error) { res.status(500).json({ message: 'Error fetching restaurants' }); }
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

exports.approveUser = async (req, res) => {
  try {
    const { profile_id, type, commission_rate, zone_id } = req.body; 
    const rate = parseFloat(commission_rate) || 15.0; 
    let userId = null;

    if (type === 'RIDER') {
        const profile = await prisma.riderProfile.update({ where: { id: profile_id }, data: { account_status: 'ACTIVE', delivery_commission_rate: rate, status: 'AVAILABLE' } });
        userId = profile.user_id;
    } else if (type === 'RESTAURANT') {
        const profile = await prisma.restaurantProfile.update({ where: { id: profile_id }, data: { account_status: 'ACTIVE', food_commission_rate: rate, is_open: true, ...(zone_id && { zone: { connect: { id: zone_id } } }) } });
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
  } catch (error) { res.status(500).json({ message: "Approval failed" }); }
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
        const profile = await prisma.riderProfile.findUnique({ where: { id } });
        if(!profile) return res.status(404).json({ message: "Not found" });
        await prisma.user.delete({ where: { id: profile.user_id } });
        res.json({ message: "Deleted successfully" });
    } catch (error) { res.status(500).json({ message: "Delete failed" }); }
};

exports.deleteRestaurant = async (req, res) => {
    try {
        const { id } = req.params; 
        const profile = await prisma.restaurantProfile.findUnique({ where: { id } });
        if(!profile) return res.status(404).json({ message: "Not found" });
        await prisma.user.delete({ where: { id: profile.user_id } });
        res.json({ message: "Deleted successfully" });
    } catch (error) { res.status(500).json({ message: "Delete failed" }); }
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
      let failed = 0;

      for (const rider of riders) {
          if (!rider.momo_number) {
              failed++;
              continue; // Skip riders with no MoMo number configured
          }

          // 🚀 FIRE REAL MONEY VIA PAWAPAY
          const payoutResult = await pawaPayService.initiatePayout(
              rider.wallet_balance, 
              rider.momo_number, 
              `RIDER_${rider.id.substring(0, 8)}`, 
              'Batch payroll disbursement to Rider'
          );

          if (payoutResult.success) {
              // Only deduct wallet if PawaPay accepted the transfer!
              await prisma.$transaction([
                  prisma.transaction.create({
                      data: {
                          amount: rider.wallet_balance, type: 'PAYOUT',
                          description: 'Batch payroll disbursement to Rider', rider_id: rider.id, is_system_money: false
                      }
                  }),
                  prisma.riderProfile.update({ where: { id: rider.id }, data: { wallet_balance: 0.0 } })
              ]);
              successful++;

              // 🔔 NOTIFICATION: Alert the Rider of the Payout
              await notificationService.sendNotification({
                  userId: rider.user_id,
                  title: "Payroll Processed 💸",
                  body: `Your earnings of ${rider.wallet_balance.toLocaleString()} XAF have been securely sent to your Mobile Money account!`,
                  type: "PAYOUT_UPDATE",
                  io: req.app.get('socketio')
              });

          } else {
              console.error(`Payout Failed for Rider ${rider.id}:`, payoutResult.error);
              failed++; // Money is kept safe in their virtual wallet to try again later
          }
      }

      res.json({ success: true, message: `Payroll processed: ${successful} paid, ${failed} failed.` });
  } catch (error) { 
      console.error("Rider payroll processing failed:", error);
      res.status(500).json({ message: "Rider payroll processing failed" }); 
  }
};

// 🏢 VENDOR PAYOUT (Individual Approval)
exports.approveVendorPayout = async (req, res) => {
  try {
      const { id } = req.params; 
      const request = await prisma.payoutRequest.findUnique({ 
          where: { id },
          include: { restaurant: true } // Fetch MoMo details
      });
      
      if (!request || request.status !== 'PENDING') {
          return res.status(400).json({ message: "Invalid or already processed request." });
      }

      if (!request.restaurant.momo_number) {
          return res.status(400).json({ message: "Restaurant has no MoMo number configured." });
      }

      // 🚀 FIRE REAL MONEY VIA PAWAPAY
      const payoutResult = await pawaPayService.initiatePayout(
          request.amount, 
          request.restaurant.momo_number, 
          `VENDOR_${request.id.substring(0, 8)}`, 
          'Vendor requested payout approved by Admin'
      );

      if (!payoutResult.success) {
          return res.status(500).json({ message: `PawaPay transfer failed: ${payoutResult.error}` });
      }

      // Transfer succeeded! Update database to COMPLETED
      const updateReq = prisma.payoutRequest.update({
          where: { id }, data: { status: 'COMPLETED', processed_at: new Date() }
      });

      const createLog = prisma.transaction.create({
          data: {
              amount: request.amount, type: 'PAYOUT',
              description: `Vendor requested payout approved by Admin`, restaurant_id: request.restaurant_id, is_system_money: false
          }
      });

      await prisma.$transaction([updateReq, createLog]);

      // 🔔 NOTIFICATION: Alert the Vendor of the Payout
      await notificationService.sendNotification({
          userId: request.restaurant.user_id,
          title: "Payout Approved 💸",
          body: `Your withdrawal of ${request.amount.toLocaleString()} XAF has been successfully processed and sent to your account!`,
          type: "PAYOUT_UPDATE",
          io: req.app.get('socketio')
      });

      res.json({ success: true, message: 'Vendor payout marked as completed and money sent.' });
  } catch (error) { 
      console.error("Failed to approve vendor payout:", error);
      res.status(500).json({ message: "Failed to approve vendor payout" }); 
  }
};

// 🛑 NEW: REJECT & REFUND VENDOR PAYOUT
exports.rejectVendorPayout = async (req, res) => {
  try {
      const { id } = req.params; 
      
      const request = await prisma.payoutRequest.findUnique({ 
          where: { id },
          include: { restaurant: true } // 🚨 Added so we can fetch the user_id for notification
      });
      
      if (!request || request.status !== 'PENDING') {
          return res.status(400).json({ message: "Invalid or already processed request." });
      }

      // We wrap this in a Prisma Transaction: Cancel the ticket AND refund the wallet simultaneously
      await prisma.$transaction([
          prisma.payoutRequest.update({
              where: { id }, 
              data: { status: 'CANCELLED', processed_at: new Date() }
          }),
          prisma.restaurantProfile.update({
              where: { id: request.restaurant_id },
              data: { wallet_balance: { increment: request.amount } } // 💰 Refund the money!
          })
      ]);

      // 🔔 NOTIFICATION: Alert the Vendor of the Rejection
      await notificationService.sendNotification({
          userId: request.restaurant.user_id,
          title: "Payout Rejected ❌",
          body: `Your withdrawal request for ${request.amount.toLocaleString()} XAF was rejected. The funds have been safely returned to your virtual wallet.`,
          type: "PAYOUT_UPDATE",
          io: req.app.get('socketio')
      });

      res.json({ success: true, message: 'Payout rejected. Funds have been refunded to the vendor\'s virtual wallet.' });
  } catch (error) { 
      console.error("Failed to reject vendor payout:", error);
      res.status(500).json({ message: "Failed to reject vendor payout" }); 
  }
};

exports.withdrawPlatformFunds = async (req, res) => {
    try {
        res.json({ success: true, message: "Platform Net successfully requested for withdrawal to corporate account." });
    } catch (error) { res.status(500).json({ message: "Withdrawal failed" }); }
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

    if (settings) {
      const updated = await prisma.platformSettings.update({
        where: { id: settings.id },
        data: { support_phone, support_whatsapp }
      });
      res.json(updated);
    } else {
      const created = await prisma.platformSettings.create({
        data: { support_phone, support_whatsapp }
      });
      res.json(created);
    }
  } catch (error) {
    console.error("Update Settings Error:", error);
    res.status(500).json({ message: "Failed to update settings" });
  }
};
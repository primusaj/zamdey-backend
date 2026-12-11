const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

// ==========================================
// 0. GET PROFILE
// ==========================================
exports.getProfile = async (req, res) => {
  try {
    const userId = req.user.id || req.user.userId;
    
    const profile = await prisma.riderProfile.findUnique({
      where: { user_id: userId },
      include: { user: { select: { full_name: true, phone: true, email: true } } }
    });

    if (!profile) return res.status(404).json({ message: "Profile not found" });

    // 🛠️ DATA MAP: The frontend expects a boolean 'is_online'. We derive it from the Enum.
    res.json({
        ...profile,
        is_online: profile.status !== 'OFFLINE',
        is_busy: profile.status === 'ON_DELIVERY'
    });
  } catch (error) {
    console.error("Get Profile Error:", error);
    res.status(500).json({ message: "Server Error" });
  }
};

// ==========================================
// 1. OPERATION FLEETPULSE: GET RADAR & MISSIONS
// ==========================================
exports.getRiderOrders = async (req, res) => {
  try {
    const userId = req.user.id || req.user.userId;
    
    const profile = await prisma.riderProfile.findUnique({ where: { user_id: userId } });
    if (!profile) return res.status(404).json({ message: "Rider profile not found" });

    // 🚀 ARRAY 1: Active Missions (Orders this specific rider has CLAIMED)
    const activeMissions = await prisma.order.findMany({
      where: { 
        rider_id: profile.id,
        status: { in: ['ACCEPTED', 'PICKED_UP', 'ON_THE_WAY'] } 
      },
      include: {
        restaurant: { select: { restaurant_name: true, phone: true, address: true } },
        customer: { include: { user: { select: { full_name: true, phone: true } } } },
        items: { include: { menu_item: true } } // 🚨 Added to fetch food items for frontend
      },
      orderBy: { created_at: 'desc' }
    });

    // ==========================================
    // 🕵️ RADAR DIAGNOSTIC LOGGING
    // ==========================================
    console.log(`\n--- 🕵️ RADAR DIAGNOSTIC ---`);
    console.log(`Rider ID: ${profile.id}`);
    console.log(`Rider Name: ${profile.user?.full_name || 'Unknown'}`);
    console.log(`Rider Status: '${profile.status}' (Must be 'AVAILABLE' to see broadcasts)`);
    console.log(`Rider Zone: '${profile.current_zone}'`);

    // 🚀 ARRAY 2: Radar Broadcasts (Orders waiting for ANY rider in this zone)
    let broadcasts = [];
    
    // 🔒 STRICT ZONE LOCK: Rider MUST be AVAILABLE and MUST have a current_zone assigned
    if (profile.status === 'AVAILABLE' && profile.current_zone) {
        broadcasts = await prisma.order.findMany({
            where: {
                status: 'READY_FOR_PICKUP',
                // 🚨 THE FIX: A smart OR query that checks both the Zone UUID and the Zone Name text
                OR: [
                    { restaurant: { zone_id: profile.current_zone } },
                    { restaurant: { zone: { name: profile.current_zone } } }
                ]
            },
            include: {
                restaurant: { select: { restaurant_name: true, address: true, zone_id: true } },
                items: { include: { menu_item: true } } // 🚨 Added to fetch food items for frontend
            },
            orderBy: { created_at: 'asc' } // Oldest broadcasts first
        });

        console.log(`✅ Radar Active: Found ${broadcasts.length} broadcasts for zone '${profile.current_zone}'`);

        // If 0 broadcasts found, check what's actually in the database to expose any remaining mismatch!
        if (broadcasts.length === 0) {
            const allWaiting = await prisma.order.findMany({
                where: { status: 'READY_FOR_PICKUP' },
                include: { restaurant: { select: { restaurant_name: true, zone_id: true, zone: { select: { name: true } } } } }
            });
            console.log(`⚠️ System Check: There are ${allWaiting.length} total READY_FOR_PICKUP orders in the DB across all zones.`);
            allWaiting.forEach(o => {
                console.log(`   - Order #${o.ticket_number} | Waiting in Restaurant Zone ID: '${o.restaurant?.zone_id}' (Name: '${o.restaurant?.zone?.name}')`);
            });
        }

    } else {
        console.log(`❌ Radar Blocked: Rider is either NOT AVAILABLE or has NO ZONE ASSIGNED.`);
    }
    console.log(`---------------------------\n`);
    // ==========================================

    const formatOrder = (order, isBroadcast = false) => {
      const isActive = ['ACCEPTED', 'PICKED_UP', 'ON_THE_WAY'].includes(order.status);
      return {
        ...order, // 🚨 Pass through ALL fields (items, created_at) to prevent silent frontend crashes
        id: order.id,
        ticket_number: order.ticket_number, 
        status: order.status,
        
        // 💰 FINANCIALS
        delivery_fee: order.delivery_fee,
        rider_profit: order.rider_profit, 
        total_amount: order.total_amount, 

        // 📍 PICKUP
        restaurant_name: order.restaurant.restaurant_name,
        restaurant_address: order.restaurant.address,
        restaurant_phone: isBroadcast ? "🔒 Accept to View" : order.restaurant.phone,

        // 👤 CUSTOMER (Hidden until Accepted)
        customer_name: isActive ? (order.customer?.user?.full_name || order.guest_name) : "🔒 Accept to View",
        customer_phone: isActive ? (order.customer?.user?.phone || order.guest_phone) : "🔒 Locked",
        guest_name: isActive ? (order.guest_name) : "🔒", 
        guest_phone: isActive ? (order.guest_phone) : "🔒", 
        
        // 🚚 LOGISTICS
        delivery_address: isActive ? order.delivery_address : `🔒 Zone: ${order.customer_location || "General Area"}`,
        delivery_instructions: isActive ? order.delivery_instructions : null,
      };
    };

    // Return a combined array of safe, formatted orders
    const combinedOrders = [
        ...broadcasts.map(o => formatOrder(o, true)), 
        ...activeMissions.map(o => formatOrder(o, false))
    ];

    res.json(combinedOrders);
  } catch (error) {
    console.error("Fetch Orders Error:", error);
    res.status(500).json({ message: "Failed to fetch orders" });
  }
};

// ==========================================
// 2. TOGGLE STATUS
// ==========================================
exports.toggleStatus = async (req, res) => {
  try {
    const userId = req.user.id || req.user.userId;
    const profile = await prisma.riderProfile.findUnique({ where: { user_id: userId } });

    if (!profile) return res.status(404).json({ message: "Profile not found" });

    // 🔒 GUARD: Prevent toggling if currently carrying an order
    if (profile.status === 'ON_DELIVERY') {
        return res.status(400).json({ message: "Cannot go offline while on an active delivery" });
    }

    // 🛠️ ENUM TOGGLE: Switch between AVAILABLE and OFFLINE
    const newStatus = profile.status === 'OFFLINE' ? 'AVAILABLE' : 'OFFLINE';

    const updated = await prisma.riderProfile.update({
      where: { id: profile.id },
      data: { status: newStatus }
    });

    res.json({ success: true, is_online: updated.status !== 'OFFLINE' });
  } catch (error) {
    console.error("Status Toggle Error:", error);
    res.status(500).json({ message: "Status update failed" });
  }
};

// ==========================================
// 3. REJECT MISSION (Drop from Active back to Broadcast)
// ==========================================
exports.rejectOrder = async (req, res) => {
  try {
    const { order_id } = req.body;
    
    // We execute an atomic transaction to ensure the rider status goes back to available
    const [updatedOrder, updatedRider] = await prisma.$transaction(async (tx) => {
        const order = await tx.order.findUnique({ where: { id: order_id }});
        if (!order || !order.rider_id) throw new Error("Order not found or not assigned.");

        const resetOrder = await tx.order.update({
            where: { id: order_id },
            data: { 
                status: 'READY_FOR_PICKUP', 
                rider_id: null,
                accepted_at: null,
                rider_confirmed_pickup: false,
                restaurant_confirmed_handover: false
            } 
        });

        await tx.riderProfile.update({
            where: { id: order.rider_id },
            data: { status: 'AVAILABLE' }
        });

        return [resetOrder, null];
    });

    res.json({ success: true, message: "Mission Rejected and re-broadcasted." });
  } catch (error) {
    console.error("Reject Mission Error:", error);
    res.status(500).json({ message: "Reject failed" });
  }
};

// ==========================================
// 4. MOMO PROFILE & ATOMIC PAYOUTS
// ==========================================
exports.updateMomoDetails = async (req, res) => {
  try {
    const userId = req.user.id || req.user.userId;
    const { momo_provider, momo_number, momo_account_name } = req.body;

    const profile = await prisma.riderProfile.findUnique({ where: { user_id: userId } });
    if (!profile) return res.status(404).json({ message: "Rider profile not found" });

    const updated = await prisma.riderProfile.update({
      where: { id: profile.id },
      data: {
        ...(momo_provider !== undefined && {
          momo_provider: momo_provider ? String(momo_provider).trim().toUpperCase() : null
        }),
        ...(momo_number !== undefined && {
          momo_number: momo_number ? String(momo_number).trim() : null
        }),
        ...(momo_account_name !== undefined && {
          momo_account_name: momo_account_name ? String(momo_account_name).trim() : null
        })
      }
    });

    res.json({
      success: true,
      ...updated,
      is_online: updated.status !== 'OFFLINE',
      is_busy: updated.status === 'ON_DELIVERY'
    });
  } catch (error) {
    console.error("Update Rider MoMo Error:", error);
    res.status(500).json({ message: "Failed to update MoMo details" });
  }
};

exports.getPayoutRequests = async (req, res) => {
  try {
    const userId = req.user.id || req.user.userId;
    const profile = await prisma.riderProfile.findUnique({ where: { user_id: userId } });
    if (!profile) return res.status(404).json({ message: "Rider profile not found" });

    const requests = await prisma.payoutRequest.findMany({
      where: { rider_id: profile.id },
      orderBy: { created_at: 'desc' },
      take: 50
    });

    res.json(requests);
  } catch (error) {
    console.error("Rider Payout History Error:", error);
    res.status(500).json({ message: "Failed to fetch payout requests" });
  }
};

exports.requestPayout = async (req, res) => {
  try {
    const userId = req.user.id || req.user.userId;
    const { amount } = req.body;
    const reqAmount = Math.round(parseFloat(amount));

    if (!Number.isFinite(reqAmount) || reqAmount < 1000) {
      return res.status(400).json({ message: "Minimum withdrawal is 1,000 XAF." });
    }

    const profile = await prisma.riderProfile.findUnique({ where: { user_id: userId } });
    if (!profile) return res.status(404).json({ message: "Rider profile not found" });

    if (!profile.momo_number || !profile.momo_provider || !profile.momo_account_name) {
      return res.status(400).json({ message: "Please configure your MoMo details in Settings first." });
    }

    const created = await prisma.$transaction(async (tx) => {
      const debited = await tx.riderProfile.updateMany({
        where: { id: profile.id, wallet_balance: { gte: reqAmount } },
        data: { wallet_balance: { decrement: reqAmount } }
      });
      if (debited.count === 0) {
        throw new Error('INSUFFICIENT_FUNDS');
      }
      return tx.payoutRequest.create({
        data: {
          requester_type: 'RIDER',
          rider_id: profile.id,
          amount: reqAmount,
          status: 'PENDING'
        }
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
    console.error("Rider Payout Request Error:", error);
    res.status(500).json({ message: "Failed to process payout request" });
  }
};

// ==========================================
// 5. DEPRECATED ROUTING
// ==========================================
exports.acceptOrder = async (req, res) => {
    res.status(400).json({ error: "Use /orders/:id/accept for FleetPulse atomic claim" });
};
exports.updateOrderStatus = async (req, res) => {
     res.status(400).json({ error: "Use /orders/:id/handshake and /orders/:id/verify-delivery" });
};
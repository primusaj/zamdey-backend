const prisma = require('../utils/prisma');
const { sendWhatsApp } = require('../services/whatsappService');
const accountingService = require('../services/accountingService'); // 🚀 INJECTED ACCOUNTING SERVICE
const notificationService = require('../services/notificationService'); // 🔔 INJECTED NOTIFICATION ENGINE
const { parseStrictPositiveInt, validateOrderPaymentMethod } = require('../utils/validation');

// 🚨 GLOBAL CONFIG: Platform cut on Rider Delivery Fees
const RIDER_COMMISSION_RATE = 0.15; // 15%

const findZoneByIdOrName = async (rawZone) => {
    if (!rawZone || typeof rawZone !== 'string') return null;
    const trimmed = rawZone.trim();
    if (!trimmed) return null;

    let zone = await prisma.zone.findUnique({ where: { id: trimmed } }).catch(() => null);
    if (!zone) {
        zone = await prisma.zone.findFirst({
            where: { name: { equals: trimmed, mode: 'insensitive' } }
        }).catch(() => null);
    }
    return zone;
};

const calculateDeliveryFee = async (restaurantId, userZoneId) => {
    const restaurant = await prisma.restaurantProfile.findUnique({
        where: { id: restaurantId },
        include: { zone: true }
    });
    const userZone = await findZoneByIdOrName(userZoneId);

    const hasUserZonePrice = userZone && Number.isFinite(Number(userZone.base_price));
    const hasRestaurantZonePrice = restaurant?.zone && Number.isFinite(Number(restaurant.zone.base_price));

    if (hasUserZonePrice && hasRestaurantZonePrice) {
        if (restaurant.zone_id === userZone.id) {
            return Number(userZone.base_price);
        }
        return Number(restaurant.zone.base_price) + Number(userZone.base_price);
    }

    // Even if restaurant.zone_id is null, honor the live selected user zone price
    if (hasUserZonePrice) {
        return Number(userZone.base_price);
    }

    if (hasRestaurantZonePrice) {
        return Number(restaurant.zone.base_price);
    }

    return 1000.0;
};

const isPickupOrder = (deliveryMode, deliveryAddress) => {
    if (typeof deliveryMode === 'string' && deliveryMode.trim().toLowerCase() === 'pickup') return true;
    if (typeof deliveryAddress === 'string' && deliveryAddress.trim().toUpperCase() === 'PICKUP') return true;
    return false;
};

const buildValidatedOrderItems = async (restaurantId, rawItems, { requireAvailable = false } = {}) => {
    if (!restaurantId || typeof restaurantId !== 'string') {
        const err = new Error('Invalid restaurant_id');
        err.statusCode = 400;
        throw err;
    }

    if (!Array.isArray(rawItems) || rawItems.length === 0) {
        const err = new Error('At least one order item is required');
        err.statusCode = 400;
        throw err;
    }

    const restProfile = await prisma.restaurantProfile.findUnique({ where: { id: restaurantId } });
    if (!restProfile) {
        const err = new Error('Restaurant not found');
        err.statusCode = 404;
        throw err;
    }

    const normalizedRequests = [];
    const requestedIds = new Set();

    for (const item of rawItems) {
        const menuItemId = typeof (item?.menu_item_id || item?.id) === 'string'
            ? (item.menu_item_id || item.id).trim()
            : '';
        if (!menuItemId) {
            const err = new Error('Each item must include a valid menu_item_id');
            err.statusCode = 400;
            throw err;
        }

        const qty = parseStrictPositiveInt(item?.quantity);
        if (!qty) {
            const err = new Error('Each item quantity must be a positive whole number');
            err.statusCode = 400;
            throw err;
        }

        normalizedRequests.push({ menu_item_id: menuItemId, quantity: qty });
        requestedIds.add(menuItemId);
    }

    const dbMenuItems = await prisma.menuItem.findMany({
        where: {
            id: { in: Array.from(requestedIds) },
            restaurant_id: restaurantId
        }
    });

    const menuMap = new Map(dbMenuItems.map((m) => [m.id, m]));
    let foodTotal = 0;
    const orderItemsData = [];

    for (const entry of normalizedRequests) {
        const menuItem = menuMap.get(entry.menu_item_id);
        if (!menuItem) {
            const err = new Error('One or more menu items do not exist for this restaurant');
            err.statusCode = 400;
            throw err;
        }

        if (requireAvailable && !menuItem.is_available) {
            const err = new Error(`Menu item "${menuItem.name}" is currently unavailable`);
            err.statusCode = 400;
            throw err;
        }

        const hasValidPromo = menuItem.promo_price != null && Number(menuItem.promo_price) > 0 && Number(menuItem.promo_price) < Number(menuItem.price);
        const unitPrice = hasValidPromo ? Number(menuItem.promo_price) : Number(menuItem.price);
        if (!Number.isFinite(unitPrice) || unitPrice < 0) {
            const err = new Error(`Invalid price configured for "${menuItem.name}"`);
            err.statusCode = 400;
            throw err;
        }

        foodTotal += Math.round(unitPrice) * entry.quantity;
        orderItemsData.push({
            menu_item_id: menuItem.id,
            quantity: entry.quantity,
            price_at_time: Math.round(unitPrice)
        });
    }

    return { restProfile, orderItemsData, foodTotal: Math.round(foodTotal) };
};

// ==========================================
// 1. CUSTOMER: CHECKOUT
// ==========================================
const getOrderPreview = async (req, res) => {
    try {
        const { restaurant_id, items, user_zone_id, delivery_mode, delivery_address } = req.body;
        const pickup = isPickupOrder(delivery_mode, delivery_address);

        if (!restaurant_id || !Array.isArray(items) || items.length === 0 || (!pickup && !user_zone_id)) {
            return res.status(400).json({ error: "Missing required fields" });
        }

        const { foodTotal } = await buildValidatedOrderItems(restaurant_id, items, { requireAvailable: false });
        const deliveryFee = pickup ? 0 : Math.round(await calculateDeliveryFee(restaurant_id, user_zone_id));

        res.json({
            success: true,
            delivery_mode: pickup ? 'pickup' : 'delivery',
            delivery_fee: deliveryFee,
            food_total: foodTotal,
            total_amount: foodTotal + deliveryFee
        });
    } catch (error) {
        if (error.statusCode) {
            return res.status(error.statusCode).json({ error: error.message });
        }
        console.error("Preview Error:", error);
        res.status(500).json({ error: "Failed to generate price preview" });
    }
};

const createOrder = async (req, res) => {
  try {
    const {
      restaurant_id,
      items,
      delivery_address,
      delivery_mode,
      customer_phone,
      customer_name,
      user_zone_id,
      payment_method,
      momo_provider
    } = req.body;
    const pickup = isPickupOrder(delivery_mode, delivery_address);

    const paymentCheck = validateOrderPaymentMethod(payment_method ?? momo_provider);
    if (!paymentCheck.valid) {
        return res.status(400).json({ success: false, error: paymentCheck.error });
    }

    if (!restaurant_id || !customer_phone || !Array.isArray(items) || items.length === 0 || (!pickup && !user_zone_id)) {
        return res.status(400).json({ error: "Missing required fields" });
    }

    const { restProfile, orderItemsData, foodTotal } = await buildValidatedOrderItems(restaurant_id, items, { requireAvailable: true });
    const deliveryFee = pickup ? 0 : Math.round(await calculateDeliveryFee(restaurant_id, user_zone_id));
    const totalAmount = foodTotal + deliveryFee;

    // We still calculate an estimate here for the UI, but the FINAL math happens at delivery
    const vendorCommissionRate = Number(restProfile?.food_commission_rate ?? 0) / 100;
    const riderCommissionRate = Number(RIDER_COMMISSION_RATE ?? 0.15);

    const platformFoodShare = Math.round(foodTotal * vendorCommissionRate);
    const vendorShare = Math.round(foodTotal - platformFoodShare);
    const platformDeliveryShare = Math.round(deliveryFee * riderCommissionRate);
    const riderShare = Math.round(deliveryFee - platformDeliveryShare);
    const totalPlatformShare = Math.round(platformFoodShare + platformDeliveryShare);

    let customerId = null;
    if (req.user) {
        const profile = await prisma.customerProfile.findUnique({ where: { user_id: req.user.id || req.user.userId } });
        if (profile) customerId = profile.id;
    }

    const newOrder = await prisma.order.create({
      data: {
        customer_id: customerId,
        restaurant_id,
        guest_phone: customer_phone,
        guest_name: customer_name || "Guest",
        total_amount: totalAmount,
        delivery_address: pickup ? "PICKUP" : (delivery_address || "Pickup"),
        status: 'PENDING',
        payment_status: 'PENDING',
        delivery_fee: deliveryFee,
        restaurant_profit: vendorShare,
        platform_profit: totalPlatformShare,
        rider_profit: riderShare,
        delivery_otp: Math.floor(1000 + Math.random() * 9000).toString(),
        items: { create: orderItemsData }
      }
    });

    const restaurantMeta = await prisma.restaurantProfile.findUnique({
      where: { id: restaurant_id },
      select: { prep_time: true }
    }).catch(() => null);
    const prepTime = restaurantMeta?.prep_time || '20-40 min';

    // Kitchen will be alerted ONLY once payment is confirmed in escrow (paymentController.lockOrderEscrow)
    res.status(201).json({
      success: true,
      orderId: newOrder.id,
      order_id: newOrder.id,
      ticket_number: newOrder.ticket_number,
      fee: deliveryFee,
      total_amount: totalAmount,
      status: newOrder.status,
      order_status: newOrder.status,
      payment_status: newOrder.payment_status,
      payment_required: true,
      awaiting_payment: true,
      awaiting_kitchen_confirmation: false,
      next_step: 'PAY_ORDER',
      status_label: 'Waiting for Payment',
      prep_time: prepTime
    });

  } catch (error) {
    if (error.statusCode) {
        return res.status(error.statusCode).json({ error: error.message });
    }
    console.error("Order Creation Error:", error);
    res.status(500).json({ error: "Order creation failed" });
  }
};

// ==========================================
// 2. TRACKING & HISTORY
// ==========================================
const getMyOrderHistory = async (req, res) => {
    try {
        const userId = req.user.id || req.user.userId;
        const customer = await prisma.customerProfile.findUnique({ where: { user_id: userId } });

        if (!customer) return res.status(404).json({ success: false, message: "Customer profile not found" });

        const history = await prisma.order.findMany({
            where: { customer_id: customer.id },
            include: { 
                restaurant: { select: { restaurant_name: true, address: true } }, 
                items: { include: { menu_item: { select: { name: true, image_url: true } } } },
                rider: { include: { user: { select: { full_name: true, phone: true } } } }
            },
            orderBy: { created_at: 'desc' }
        });

        res.json({ success: true, history });
    } catch (error) {
        console.error("History Error:", error);
        res.status(500).json({ error: "Failed to fetch order history" });
    }
};

const assignUserToOrder = async (req, res) => {
    try {
        const { id } = req.params;
        const authUserId = req.user?.id || req.user?.userId;
        if (!authUserId) return res.status(401).json({ success: false, error: "Authentication required" });

        const targetUserId = (req.user?.role === 'ADMIN' && req.body?.user_id) ? req.body.user_id : authUserId;
        const customer = await prisma.customerProfile.findUnique({ where: { user_id: targetUserId } });
        if (!customer) return res.status(404).json({ success: false, error: "Customer not found" });

        const existingOrder = await prisma.order.findUnique({ where: { id } });
        if (!existingOrder) return res.status(404).json({ success: false, error: "Order not found" });

        if (existingOrder.customer_id) {
            if (existingOrder.customer_id === customer.id) {
                return res.json({ success: true, order: existingOrder });
            }
            return res.status(409).json({ success: false, error: "Order is already linked to another customer account" });
        }

        const claimed = await prisma.order.updateMany({
            where: { id, customer_id: null },
            data: { customer_id: customer.id }
        });

        if (claimed.count === 0) {
            return res.status(409).json({ success: false, error: "Order is already linked to another customer account" });
        }

        const updated = await prisma.order.findUnique({ where: { id } });
        res.json({ success: true, order: updated });
    } catch (error) {
        console.error("Assign User Error:", error);
        res.status(500).json({ error: "Failed to link order to user" });
    }
};

const getOrderWorkflowMeta = (order) => {
    const isPaid = ['IN_ESCROW', 'SETTLED'].includes(order.payment_status);
    let currentStep = 1;
    let statusLabel = "Order Placed";
    let nextStep = "PAY_ORDER";
    let showRider = false;

    switch (order.status) {
        case 'PENDING':
            currentStep = 1;
            if (order.payment_status === 'FAILED') {
                statusLabel = "Payment Failed — Tap to Retry";
                nextStep = "RETRY_PAYMENT";
            } else if (order.payment_status === 'PENDING') {
                statusLabel = "Waiting for Payment";
                nextStep = order.pawapay_reference ? "CONFIRM_MOMO_PIN" : "PAY_ORDER";
            } else {
                statusLabel = "Paid — Waiting for Kitchen Confirmation";
                nextStep = "WAIT_FOR_KITCHEN";
            }
            break;
        case 'CONFIRMED':
            currentStep = 2;
            statusLabel = "Order Confirmed by Kitchen";
            nextStep = "KITCHEN_PREPARING";
            break;
        case 'PREPARING':
            currentStep = 2;
            statusLabel = "Kitchen is Preparing";
            nextStep = "KITCHEN_PREPARING";
            break;
        case 'READY_FOR_PICKUP':
            currentStep = 3;
            statusLabel = "Finding a nearby Rider...";
            nextStep = "FINDING_RIDER";
            break;
        case 'RIDER_ASSIGNED':
        case 'ACCEPTED':
            currentStep = 4;
            statusLabel = "Rider is heading to the kitchen";
            nextStep = "RIDER_TO_KITCHEN";
            showRider = true;
            break;
        case 'PICKED_UP':
        case 'ON_THE_WAY':
            currentStep = 5;
            statusLabel = "Rider is on the way to you!";
            nextStep = "RIDER_ON_THE_WAY";
            showRider = true;
            break;
        case 'DELIVERED':
            currentStep = 6;
            statusLabel = "Delivered. Enjoy your meal!";
            nextStep = "DELIVERED";
            showRider = true;
            break;
        case 'CANCELLED':
            currentStep = 0;
            statusLabel = isPaid ? "Order Cancelled & Refunded" : "Order Cancelled";
            nextStep = "CANCELLED";
            break;
        default:
            currentStep = 0;
            statusLabel = "Order Cancelled";
            nextStep = "CANCELLED";
    }

    return {
        isPaid,
        currentStep,
        statusLabel,
        nextStep,
        showRider,
        awaiting_payment: order.status === 'PENDING' && ['PENDING', 'FAILED'].includes(order.payment_status),
        awaiting_kitchen_confirmation: order.status === 'PENDING' && isPaid,
        payment_required: order.status === 'PENDING' && ['PENDING', 'FAILED'].includes(order.payment_status),
        can_retry_payment: order.status === 'PENDING' && order.payment_status === 'FAILED',
    };
};

const formatTrackedOrder = (order) => {
    const meta = getOrderWorkflowMeta(order);
    const prepTime = order.restaurant?.prep_time || '20-40 min';

    return {
        id: order.id,
        ticket: order.ticket_number,
        ticket_number: order.ticket_number,
        status: order.status,
        order_status: order.status,
        payment_status: order.payment_status,
        payment_required: meta.payment_required,
        awaiting_payment: meta.awaiting_payment,
        awaiting_kitchen_confirmation: meta.awaiting_kitchen_confirmation,
        can_retry_payment: meta.can_retry_payment,
        next_step: meta.nextStep,
        prep_time: prepTime,
        estimated_time: prepTime,
        total: order.total_amount,
        delivery_fee: order.delivery_fee,
        date: new Date(order.created_at).toLocaleString(),
        currentStep: meta.currentStep,
        statusLabel: meta.statusLabel,
        status_label: meta.statusLabel,
        delivery_address: order.delivery_address,
        restaurant_location: order.restaurant?.address || null,
        delivery_otp: meta.isPaid ? order.delivery_otp : null,
        rider: (meta.showRider && order.rider) ? {
            name: order.rider.user.full_name,
            phone: order.rider.user.phone,
            plate: order.rider.plate_number || "Motorbike",
            whatsapp: `https://wa.me/${order.rider.user.phone?.replace(/\D/g, '')}`
        } : null,
        restaurant: {
            name: order.restaurant?.restaurant_name || "Unknown Store",
            phone: order.restaurant?.phone || null,
            prep_time: prepTime
        },
        items: (order.items || []).map(i => `${i.quantity}x ${i.menu_item.name}`)
    };
};

const trackOrder = async (req, res) => {
  try {
    const order = await prisma.order.findUnique({
      where: { id: req.params.id },
      include: {
        restaurant: { select: { restaurant_name: true, phone: true, address: true, prep_time: true } },
        rider: { include: { user: { select: { full_name: true, phone: true } } } },
        items: { include: { menu_item: true } }
      }
    });

    if (!order) return res.status(404).json({ success: false, message: "Order not found" });

    res.json({
        success: true,
        order: formatTrackedOrder(order)
    });
  } catch (error) { res.status(500).json({ message: "Server Error" }); }
};

const lookupOrder = async (req, res) => {
  try {
    const rawRef = String(req.params.ref || '').trim().replace(/^#/, '');
    if (!rawRef) {
      return res.status(400).json({ success: false, message: "Order reference is required" });
    }

    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(rawRef);
    const isTicketNumber = /^\d+$/.test(rawRef);

    if (!isUuid && !isTicketNumber) {
      return res.status(404).json({ success: false, message: "Order not found" });
    }

    const where = isUuid
      ? { id: rawRef }
      : { ticket_number: parseInt(rawRef, 10) };

    const order = await prisma.order.findFirst({
      where,
      include: {
        restaurant: { select: { restaurant_name: true, phone: true, address: true, prep_time: true } },
        rider: { include: { user: { select: { full_name: true, phone: true } } } },
        items: { include: { menu_item: true } }
      }
    });

    if (!order) return res.status(404).json({ success: false, message: "Order not found" });

    res.json({
      success: true,
      order: formatTrackedOrder(order)
    });
  } catch (error) {
    console.error("Lookup Order Error:", error);
    res.status(500).json({ success: false, message: "Server Error" });
  }
};

// ==========================================
// 3. UNIFIED FEED
// ==========================================
const getOrders = async (req, res) => {
  try {
    const { restaurant, status, rider, riderId, restaurantId } = req.query;
    let whereClause = {};

    if (restaurantId) {
        whereClause.restaurant_id = restaurantId;
    } else if (restaurant) {
      const restProfile = await prisma.restaurantProfile.findFirst({ where: { restaurant_name: restaurant } });
      if (restProfile) whereClause.restaurant_id = restProfile.id;
    }

    if (status) {
      whereClause.status = status === 'active' ? { in: ['CONFIRMED', 'PREPARING', 'READY_FOR_PICKUP'] } : status;
    }

    if (riderId) {
      whereClause.rider_id = String(riderId).trim();
    } else if (rider) {
      const riderProfile = await prisma.riderProfile.findFirst({ where: { user: { full_name: rider } } });
      if (riderProfile) whereClause.rider_id = riderProfile.id;
    }

    const orders = await prisma.order.findMany({
      where: whereClause,
      include: { items: { include: { menu_item: true } }, restaurant: { select: { restaurant_name: true } }, customer: { include: { user: { select: { full_name: true, phone: true } } } } },
      orderBy: { created_at: 'desc' }
    });

    res.json(orders.map(o => ({
      ...o, restaurant: o.restaurant?.restaurant_name || "Unknown Store", customer_name: o.customer?.user?.full_name || o.guest_name || "Guest", customer_phone: o.customer?.user?.phone || o.guest_phone || "N/A"
    })));
  } catch (error) { res.status(500).json({ error: "Failed to fetch orders" }); }
};

// ==========================================
// 4. STATUS UPDATE (INC. TRIGGERING FLEET BROADCAST)
// ==========================================
const updateStatus = async (req, res) => {
  try {
    const { id } = req.params;
    const { status } = req.body;
    const userId = req.user?.id || req.user?.userId;
    const userRole = String(req.user?.role || '').toUpperCase();

    if (status === 'DELIVERED') return res.status(403).json({ error: "Use /verify-delivery endpoint" });

    const existingOrder = await prisma.order.findUnique({
        where: { id },
        include: { customer: true, restaurant: true, rider: true }
    });
    if (!existingOrder) return res.status(404).json({ error: "Order not found" });

    const isAdmin = userRole === 'ADMIN';
    const isOwningVendor = Boolean(userId && existingOrder.restaurant?.user_id === userId);
    const isAssignedRider = Boolean(userId && existingOrder.rider?.user_id === userId);
    if (!isAdmin && !isOwningVendor && !isAssignedRider) {
        return res.status(403).json({ error: "Not authorized to update this order" });
    }

    if (['DELIVERED', 'CANCELLED'].includes(existingOrder.status)) {
        return res.status(400).json({ error: `Cannot update an order that is already ${existingOrder.status}.` });
    }

    const KITCHEN_STAGES = ['CONFIRMED', 'PREPARING', 'READY_FOR_PICKUP'];
    const ALLOWED_STAGE_TRANSITIONS = {
        PENDING: ['CONFIRMED'],
        CONFIRMED: ['PREPARING'],
        PREPARING: ['READY_FOR_PICKUP'],
    };

    if (KITCHEN_STAGES.includes(status)) {
        if (!isAdmin && !isOwningVendor) {
            return res.status(403).json({ error: "Only the kitchen or an admin can confirm, prepare, or mark an order ready." });
        }
        if (!['IN_ESCROW', 'SETTLED'].includes(existingOrder.payment_status)) {
            return res.status(400).json({ error: "Cannot confirm, prepare, or dispatch an order before payment is confirmed." });
        }
        const allowedNext = ALLOWED_STAGE_TRANSITIONS[existingOrder.status] || [];
        if (existingOrder.status !== status && !allowedNext.includes(status)) {
            return res.status(400).json({
                error: `Invalid order step: cannot jump from ${existingOrder.status} to ${status}. Follow PENDING → CONFIRMED → PREPARING → READY_FOR_PICKUP.`
            });
        }
    }

    if (status === 'CANCELLED') {
        await prisma.order.update({
            where: { id },
            data: { status: 'CANCELLED' }
        });

        // 🔔 NOTIFICATION: Alert Customer of Cancellation
        if (existingOrder.customer) {
            await notificationService.sendNotification({
                userId: existingOrder.customer.user_id,
                title: "Order Cancelled ❌",
                body: "Your order has been cancelled.",
                type: "ORDER_UPDATE",
                targetId: existingOrder.id,
                io: req.app.get('socketio')
            });
        }
        return res.json({ success: true, status: 'CANCELLED', message: "Order rejected." });
    }

    // UPDATE DATABASE
    const updated = await prisma.order.update({ 
        where: { id }, 
        data: { status },
        include: {
            restaurant: { include: { zone: true } },
            customer: true,
            items: { include: { menu_item: true } }
        }
    });

    // 🔔 NOTIFICATION: Alert Customer of general status updates
    if (updated.customer) {
        const prepTime = updated.restaurant?.prep_time || '20-40 min';
        let msg = `Your order is now ${status.replace(/_/g, ' ')}.`;
        if (status === 'CONFIRMED') {
            msg = `The kitchen has confirmed your order! Expected preparation time: ${prepTime}.`;
        }
        if (status === 'PREPARING') msg = `The kitchen is preparing your food now (est. ${prepTime}).`;
        if (status === 'READY_FOR_PICKUP') msg = `Your food is ready! Looking for a nearby rider.`;

        if (['CONFIRMED', 'PREPARING', 'READY_FOR_PICKUP'].includes(status)) {
            await notificationService.sendNotification({
                userId: updated.customer.user_id,
                title: "Order Update",
                body: msg,
                type: "ORDER_UPDATE",
                targetId: updated.id,
                io: req.app.get('socketio')
            });
        }
    }

    // 🚀 OPERATION FLEETPULSE: THE BROADCAST TRIGGER
    if (status === 'READY_FOR_PICKUP' && ['IN_ESCROW', 'SETTLED'].includes(updated.payment_status)) {
        const io = req.app.get('socketio');
        if (io) {
            const broadcastPayload = {
                ...updated,
                zone_id: updated.restaurant?.zone_id || null,
                zone_name: updated.restaurant?.zone?.name || null,
                restaurant_name: updated.restaurant?.restaurant_name || null,
                restaurant_address: updated.restaurant?.address || null,
            };
            if (updated.restaurant?.zone_id) {
                const zoneRoom = `zone_${updated.restaurant.zone_id}`;
                io.to(zoneRoom).emit('order_broadcast', broadcastPayload);
            }
            io.emit('order_broadcast_global', broadcastPayload);
        }
    }

    res.json({ success: true, status: updated.status, order: updated });
  } catch (error) { 
    console.error("Status Update Error:", error);
    res.status(500).json({ error: "Failed to update status" }); 
  }
};

// ==========================================
// 5. OPERATION FLEETPULSE: ATOMIC RIDER CLAIM
// ==========================================
const acceptOrderBroadcast = async (req, res) => {
    const { id: orderId } = req.params;
    const userId = req.user.id || req.user.userId;

    try {
        const updatedOrder = await prisma.$transaction(async (tx) => {
            const order = await tx.order.findUnique({
                where: { id: orderId },
                include: { restaurant: true, customer: true }
            });

            if (!order) throw new Error('ORDER_NOT_FOUND');
            if (order.status !== 'READY_FOR_PICKUP') throw new Error('ORDER_ALREADY_CLAIMED');

            const rider = await tx.riderProfile.findUnique({ where: { user_id: userId }, include: { user: true } });
            if (!rider) throw new Error('NOT_A_RIDER');
            if (rider.status === 'ON_DELIVERY') throw new Error('RIDER_ALREADY_BUSY');

            // Lock order and set SLA Timer
            const finalizedOrder = await tx.order.update({
                where: { id: orderId },
                data: {
                    rider_id: rider.id,
                    status: 'ACCEPTED',
                    accepted_at: new Date(), 
                },
                include: { customer: true }
            });

            // Lock Rider profile
            await tx.riderProfile.update({
                where: { id: rider.id },
                data: { status: 'ON_DELIVERY' }
            });

            return { finalizedOrder, rider, zone_id: order.restaurant.zone_id };
        });

        const io = req.app.get('socketio');
        
        // Remove from everyone's radar
        if (io && updatedOrder.zone_id) {
            io.to(`zone_${updatedOrder.zone_id}`).emit('broadcast_removed', { orderId });
        }
        
        // 🔔 NOTIFICATION: Tell the Customer a Rider has claimed it
        if (updatedOrder.finalizedOrder.customer) {
            await notificationService.sendNotification({
                userId: updatedOrder.finalizedOrder.customer.user_id,
                title: "Rider Assigned 🛵",
                body: `${updatedOrder.rider.user.full_name} is heading to the kitchen to pick up your order!`,
                type: "ORDER_UPDATE",
                targetId: updatedOrder.finalizedOrder.id,
                io: io
            });
        }

        res.json({ success: true, message: "Order successfully claimed" });
    } catch (error) {
        console.error("Accept Broadcast Error:", error);
        res.status(400).json({ error: error.message || "Failed to claim order" });
    }
};

// ==========================================
// 6. OPERATION FLEETPULSE: THE HANDSHAKE
// ==========================================
const processPickupHandshake = async (req, res) => {
    const { id: orderId } = req.params;
    const userId = req.user.id || req.user.userId;

    try {
        const order = await prisma.order.findUnique({
            where: { id: orderId },
            include: { rider: true, restaurant: true, customer: true }
        });

        if (!order) return res.status(404).json({ error: "Order not found" });

        let updateData = {};
        const isRider = order.rider && order.rider.user_id === userId;
        const isVendor = order.restaurant && order.restaurant.user_id === userId;

        if (isRider) {
            updateData.rider_confirmed_pickup = true;
        } else if (isVendor) {
            updateData.restaurant_confirmed_handover = true;
        } else {
            return res.status(403).json({ error: "Unauthorized handshake participant" });
        }

        // If this action completes the handshake, update status to ON_THE_WAY
        if ((isRider && order.restaurant_confirmed_handover) || (isVendor && order.rider_confirmed_pickup) || (isRider && !isVendor)) { 
            // NOTE: In some simplified flows, we let the Rider's single tap push it to ON_THE_WAY.
            // Adjust condition depending on strictness. Here we push it forward on Rider tap.
            updateData.status = 'ON_THE_WAY';
            updateData.picked_up_at = new Date();
        } else {
            updateData.status = 'PICKED_UP'; // Half-handshake state
        }

        const updatedOrder = await prisma.order.update({
            where: { id: orderId },
            data: updateData,
            include: { customer: true }
        });

        const io = req.app.get('socketio');
        if (io && order.restaurant?.zone_id) {
            io.to(`zone_${order.restaurant.zone_id}`).emit('handshake_complete', { orderId });
        }

        // 🔔 NOTIFICATION: Tell Customer food is on the way!
        if (updatedOrder.status === 'ON_THE_WAY' && updatedOrder.customer) {
            await notificationService.sendNotification({
                userId: updatedOrder.customer.user_id,
                title: "Food is on the way! 🚀",
                body: `The rider has picked up your food. Have your PIN (${updatedOrder.delivery_otp}) ready!`,
                type: "ORDER_UPDATE",
                targetId: updatedOrder.id,
                io: io
            });
        }

        res.json({ success: true, status: updatedOrder.status });
    } catch (error) {
        console.error("Handshake Error:", error);
        res.status(500).json({ error: "Handshake failed" });
    }
};

// ==========================================
// 7. ESCROW RELEASE (Verify Delivery)
// ==========================================
const verifyDelivery = async (req, res) => {
    try {
        const { id } = req.params;
        const { otp } = req.body;
        const userId = req.user?.id || req.user?.userId;
        const userRole = String(req.user?.role || '').toUpperCase();

        if (!userId) return res.status(401).json({ error: "Authentication required" });

        const order = await prisma.order.findUnique({
            where: { id },
            include: { customer: true, rider: true }
        });

        if (!order) return res.status(404).json({ error: "Order not found" });

        const isAdmin = userRole === 'ADMIN';
        const isAssignedRider = Boolean(order.rider && order.rider.user_id === userId);
        if (!isAdmin && !isAssignedRider) {
            return res.status(403).json({ error: "Only the assigned rider or an admin can verify delivery" });
        }

        if (order.status === 'DELIVERED') return res.status(400).json({ error: "Already delivered" });
        if (order.payment_status !== 'IN_ESCROW') {
            return res.status(400).json({ error: "Order payment must be secured in escrow before completing delivery" });
        }

        const submittedOtp = otp !== undefined && otp !== null ? String(otp).trim() : '';
        if (!order.delivery_otp || submittedOtp !== String(order.delivery_otp).trim()) {
            return res.status(400).json({ error: "Invalid Delivery PIN" });
        }

        // 1. 💸 SETTLE ORDER & CREDITS ATOMICALLY BEFORE RELEASING RIDER
        const accountingResult = await accountingService.finalizeOrderFinancials(id);
        
        if (!accountingResult.success) {
            return res.status(409).json({ error: `Accounting failure: ${accountingResult.error}` });
        }

        // 2. Release Rider Lock ONLY AFTER accounting succeeds
        if (order.rider_id) {
            await prisma.riderProfile.update({
                where: { id: order.rider_id },
                data: { status: 'AVAILABLE' }
            });
        }

        // 🔔 NOTIFICATION: Tell Customer the delivery is complete
        if (order.customer) {
            await notificationService.sendNotification({
                userId: order.customer.user_id,
                title: "Order Delivered! ✅",
                body: "Enjoy your meal! Thank you for using Zamdey.",
                type: "ORDER_UPDATE",
                targetId: order.id,
                io: req.app.get('socketio')
            });
        }

        res.json({ success: true, message: "Delivery verified and financials settled." });
    } catch (error) {
        console.error("Verification Error:", error);
        res.status(500).json({ error: "Failed to verify delivery" });
    }
};

// ==========================================
// 8. ADMIN EMERGENCY: UNASSIGN RIDER
// ==========================================
const adminForceUnassignRider = async (req, res) => {
    try {
        const { id } = req.params;
        
        const order = await prisma.order.findUnique({ 
            where: { id },
            include: { restaurant: true }
        });

        if (!order) return res.status(404).json({ error: "Order not found" });

        // 1. Release Rider Lock
        if (order.rider_id) {
            await prisma.riderProfile.update({
                where: { id: order.rider_id },
                data: { status: 'AVAILABLE' }
            });
        }

        // 2. Reset Order back to Radar
        const updatedOrder = await prisma.order.update({
            where: { id },
            data: { 
                status: 'READY_FOR_PICKUP', 
                rider_id: null, 
                accepted_at: null,
                rider_confirmed_pickup: false,
                restaurant_confirmed_handover: false
            }
        });

        // 3. Re-Broadcast to Zone
        const io = req.app.get('socketio');
        if (io && order.restaurant) {
            const zoneRoom = `zone_${order.restaurant.zone_id}`;
            io.to(zoneRoom).emit('order_broadcast', updatedOrder);
        }

        res.json({ success: true, message: "Rider unassigned and order rebroadcasted.", order: updatedOrder });
    } catch (error) {
        console.error("Force Unassign Error:", error);
        res.status(500).json({ error: "Failed to unassign rider" });
    }
};

module.exports = { 
    getOrderPreview, 
    createOrder, 
    trackOrder, 
    lookupOrder,
    getMyOrderHistory, 
    assignUserToOrder, 
    getOrders, 
    updateStatus, 
    acceptOrderBroadcast, 
    processPickupHandshake, 
    verifyDelivery, 
    adminForceUnassignRider 
};
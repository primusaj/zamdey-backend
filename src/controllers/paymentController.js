const prisma = require('../utils/prisma');
const pawaPayService = require('../services/pawaPayService');
const notificationService = require('../services/notificationService');
const { normalizeMomoProvider } = require('../utils/validation');

const IN_FLIGHT_PAWAPAY_STATUSES = [
    'ACCEPTED',
    'SUBMITTED',
    'ENQUEUED',
    'PENDING',
    'PROCESSING',
    'IN_RECONCILIATION'
];
const FAILED_PAWAPAY_STATUSES = ['FAILED', 'REJECTED', 'CANCELLED'];

// ==========================================
// 1. INITIATE PAYMENT (Called by Customer App)
// ==========================================
exports.initiatePayment = async (req, res) => {
    try {
        const order_id = req.body.order_id || req.body.orderId;
        const phone_number = req.body.phone_number || req.body.phone || req.body.customer_phone;
        const momo_provider = req.body.momo_provider || req.body.provider || req.body.payment_method;

        if (!order_id || !phone_number) {
            return res.status(400).json({ error: "order_id and phone_number are required" });
        }

        if (!pawaPayService.isValidCameroonPhone(phone_number)) {
            return res.status(400).json({ error: "Please enter a valid Cameroon Mobile Money number." });
        }

        const providerCheck = normalizeMomoProvider(momo_provider);
        if (!providerCheck.valid) {
            return res.status(400).json({ error: "Invalid mobile money provider. Use MTN or ORANGE." });
        }

        const order = await prisma.order.findUnique({ where: { id: order_id } });
        if (!order) return res.status(404).json({ error: "Order not found" });

        if (order.status === 'CANCELLED' || order.status === 'DELIVERED') {
            return res.status(400).json({ error: "Cannot initiate payment for a cancelled or delivered order" });
        }

        if (order.payment_status === 'IN_ESCROW' || order.payment_status === 'SETTLED') {
            return res.status(400).json({
                alreadyPaid: true,
                error: "Order is already paid"
            });
        }

        if (!['PENDING', 'CONFIRMED'].includes(order.status)) {
            return res.status(400).json({
                error: "This order is no longer eligible for payment."
            });
        }

        const cleanPhone = pawaPayService.formatPhone(phone_number);
        const selectedProvider = pawaPayService.getProvider(cleanPhone, providerCheck.value);
        const prefixProvider = pawaPayService.getPhonePrefixProvider(cleanPhone);
        if (prefixProvider && prefixProvider !== selectedProvider) {
            console.warn(
                `⚠️ PawaPay provider mismatch warning for order ${order.id}: phone prefix looks like ${prefixProvider}, but ${selectedProvider} was requested.`
            );
        }

        if (order.pawapay_reference && ['PENDING', 'FAILED'].includes(order.payment_status)) {
            const existingStatus = await pawaPayService.checkDepositStatus(order.pawapay_reference);
            if (existingStatus.success && existingStatus.status === 'COMPLETED') {
                await lockOrderEscrow(order, req.app?.get('socketio'));
                return res.status(409).json({
                    success: false,
                    alreadyPaid: true,
                    depositId: order.pawapay_reference,
                    orderId: order.id,
                    error: "Order payment has already been completed."
                });
            }

            if (existingStatus.success && IN_FLIGHT_PAWAPAY_STATUSES.includes(existingStatus.status)) {
                return res.status(409).json({
                    success: false,
                    inFlight: true,
                    depositId: order.pawapay_reference,
                    orderId: order.id,
                    pawapay_status: existingStatus.status,
                    error: "A payment prompt is already active for this order. Please enter your PIN on your phone before retrying."
                });
            }

            const canReplace =
                order.payment_status === 'FAILED' ||
                FAILED_PAWAPAY_STATUSES.includes(existingStatus.status) ||
                existingStatus.status === 'NOT_FOUND';
            if (!canReplace && pawaPayService.isTokenConfigured()) {
                return res.status(502).json({
                    error: "Could not verify the previous payment attempt. Please check its status and try again shortly."
                });
            }
        }

        const paymentResult = await pawaPayService.initiateCharge(
            order.total_amount,
            cleanPhone,
            order.id,
            selectedProvider
        );

        if (!paymentResult.success) {
            return res.status(502).json({
                success: false,
                error: paymentResult.error || "Failed to initiate mobile money prompt",
                failure_code: paymentResult.failureCode || null,
                failure_message: paymentResult.error || "Failed to initiate mobile money prompt",
                can_retry: true
            });
        }

        const updated = await prisma.order.updateMany({
            where: {
                id: order_id,
                payment_status: { in: ['PENDING', 'FAILED'] },
                status: { in: ['PENDING', 'CONFIRMED'] },
                pawapay_reference: order.pawapay_reference
            },
            data: {
                pawapay_reference: paymentResult.depositId,
                payment_status: 'PENDING'
            }
        });

        if (updated.count === 0) {
            return res.status(409).json({
                success: false,
                error: "Order payment state changed while initiating payment. Please refresh and try again."
            });
        }

        res.json({
            success: true,
            message: "USSD Prompt sent to your phone. Enter your Mobile Money PIN to confirm.",
            depositId: paymentResult.depositId,
            orderId: order.id,
            order_id: order.id,
            status: 'PENDING',
            order_status: order.status,
            payment_status: 'PENDING',
            pawapay_status: paymentResult.status || 'PENDING',
            provider: selectedProvider,
            amount: Math.round(Number(order.total_amount)),
            currency: 'XAF',
            awaiting_payment: true,
            awaiting_kitchen_confirmation: false,
            next_step: 'CONFIRM_MOMO_PIN',
            status_label: 'Enter your Mobile Money PIN on your phone to confirm payment.',
            simulated: paymentResult.status === 'SIMULATED'
        });

    } catch (error) {
        console.error("Payment Initiation Error:", error);
        res.status(500).json({ error: "Payment initiation failed" });
    }
};

const lockOrderEscrow = async (existingOrder, io) => {
    if (!existingOrder || !['PENDING', 'FAILED'].includes(existingOrder.payment_status)) return null;

    const generatedOtp = existingOrder.delivery_otp || Math.floor(1000 + Math.random() * 9000).toString();

    const claimed = await prisma.order.updateMany({
        where: { id: existingOrder.id, payment_status: { in: ['PENDING', 'FAILED'] } },
        data: {
            payment_status: 'IN_ESCROW',
            delivery_otp: generatedOtp
        }
    });

    if (claimed.count === 0) return null;

    const updatedOrder = await prisma.order.findUnique({
        where: { id: existingOrder.id },
        include: {
            items: { include: { menu_item: { select: { name: true } } } }
        }
    });
    if (!updatedOrder) return null;

    const restaurant = await prisma.restaurantProfile.findUnique({
        where: { id: updatedOrder.restaurant_id },
        select: { user_id: true, restaurant_name: true, prep_time: true }
    });
    const prepTime = restaurant?.prep_time || '20-40 min';

    console.log(`✅ Escrow Locked. Order ${updatedOrder.id} status preserved (${updatedOrder.status}). Prep time: ${prepTime}. OTP ready.`);

    const paidPayload = {
        orderId: updatedOrder.id,
        id: updatedOrder.id,
        ticketNumber: updatedOrder.ticket_number,
        ticket_number: updatedOrder.ticket_number,
        status: updatedOrder.status,
        order_status: updatedOrder.status,
        paymentStatus: updatedOrder.payment_status,
        payment_status: updatedOrder.payment_status,
        awaiting_payment: false,
        awaiting_kitchen_confirmation: true,
        next_step: 'WAIT_FOR_KITCHEN',
        status_label: 'Paid — Waiting for Kitchen Confirmation',
        prepTime,
        prep_time: prepTime,
        total_amount: updatedOrder.total_amount,
        delivery_fee: updatedOrder.delivery_fee,
        deliveryOtp: updatedOrder.delivery_otp,
        delivery_otp: updatedOrder.delivery_otp,
        items: (updatedOrder.items || []).map(i => ({
            quantity: i.quantity,
            name: i.menu_item?.name || 'Item'
        })),
        message: "NEW PAID ORDER! Confirm availability and start preparing."
    };

    if (io) {
        io.to(`restaurant_${updatedOrder.restaurant_id}`).emit('kitchen_wake_up', paidPayload);
        io.to(updatedOrder.restaurant_id).emit('kitchen_wake_up', paidPayload);
        io.to(`restaurant_${updatedOrder.restaurant_id}`).emit('order_paid', paidPayload);
        io.to(updatedOrder.restaurant_id).emit('order_paid', paidPayload);
        // Also target the restaurant account's user_id room in case the dashboard joined with user.id
        if (restaurant?.user_id && restaurant.user_id !== updatedOrder.restaurant_id) {
            io.to(`restaurant_${restaurant.user_id}`).emit('kitchen_wake_up', paidPayload);
            io.to(`restaurant_${restaurant.user_id}`).emit('order_paid', paidPayload);
        }
        io.to(`order_${updatedOrder.id}`).emit('order_paid', paidPayload);
    }

    if (restaurant?.user_id) {
        await notificationService.sendNotification({
            userId: restaurant.user_id,
            title: "New Paid Order! 🔥",
            body: `Order #${updatedOrder.ticket_number} has been paid. Please confirm and prepare within ${prepTime}.`,
            type: "ORDER_UPDATE",
            targetId: updatedOrder.id,
            io: io
        });
    }

    if (updatedOrder.customer_id) {
        const customer = await prisma.customerProfile.findUnique({
            where: { id: updatedOrder.customer_id },
            select: { user_id: true }
        });
        if (customer?.user_id) {
            if (io) {
                io.to(`customer_${customer.user_id}`).emit('order_paid', paidPayload);
            }
            await notificationService.sendNotification({
                userId: customer.user_id,
                title: "Payment Confirmed! ✅",
                body: `We received your payment for Order #${updatedOrder.ticket_number}. Waiting for the kitchen to confirm (est. ${prepTime}).`,
                type: "ORDER_UPDATE",
                targetId: updatedOrder.id,
                io: io
            });
        }
    }

    const admins = await prisma.user.findMany({ where: { role: 'ADMIN' } });
    for (const admin of admins) {
        await notificationService.sendNotification({
            userId: admin.id,
            title: "🛒 Order Paid",
            body: `Order #${updatedOrder.ticket_number} has been paid and sent to the kitchen for confirmation.`,
            type: "SYSTEM_ALERT",
            targetId: updatedOrder.id,
            io: io
        });
    }

    return updatedOrder;
};

// Keep order in PENDING state so the customer can see the failure reason and retry payment
// without the order being permanently auto-cancelled.
const markOrderPaymentFailed = async (depositId, failureInfo = {}, io = null) => {
    const existingOrder = await prisma.order.findUnique({
        where: { pawapay_reference: depositId }
    });

    if (!existingOrder || existingOrder.payment_status !== 'PENDING') return null;

    const result = await prisma.order.updateMany({
        where: { pawapay_reference: depositId, payment_status: 'PENDING' },
        data: {
            payment_status: 'FAILED'
        }
    });

    if (result.count > 0) {
        const code = failureInfo?.failureCode || null;
        const message = failureInfo?.failureMessage || 'Payment failed or was not approved on your phone. Please try again.';
        console.warn(`⚠️ Payment attempt ${depositId} failed for order ${existingOrder.id} (${code || 'NO_CODE'}): ${message}. Order kept PENDING for retry.`);

        if (io) {
            const failPayload = {
                orderId: existingOrder.id,
                depositId,
                order_status: existingOrder.status,
                payment_status: 'FAILED',
                failure_code: code,
                failure_message: message,
                can_retry: true
            };
            io.to(`order_${existingOrder.id}`).emit('payment_failed', failPayload);
            if (existingOrder.customer_id) {
                const customer = await prisma.customerProfile.findUnique({
                    where: { id: existingOrder.customer_id },
                    select: { user_id: true }
                });
                if (customer?.user_id) {
                    io.to(`customer_${customer.user_id}`).emit('payment_failed', failPayload);
                }
            }
        }

        return prisma.order.findUnique({ where: { id: existingOrder.id } });
    }
    return null;
};

// ==========================================
// 2. CHECK PAYMENT STATUS (Polled by Customer App)
// ==========================================
exports.getPaymentStatus = async (req, res) => {
    try {
        const { depositId } = req.params;
        if (!depositId) {
            return res.status(400).json({ success: false, message: 'Deposit ID is required' });
        }

        let order = await prisma.order.findUnique({
            where: { pawapay_reference: depositId },
            include: {
                restaurant: { select: { restaurant_name: true, prep_time: true } }
            }
        });

        if (!order) {
            return res.status(404).json({ success: false, message: 'Payment record not found' });
        }

        const io = req.app?.get ? req.app.get('socketio') : null;
        let pawapayStatus = null;
        let failureCode = null;
        let failureMessage = null;

        if (order.payment_status === 'PENDING') {
            const remote = await pawaPayService.checkDepositStatus(depositId);
            pawapayStatus = remote.status || null;
            failureCode = remote.failureCode || null;
            failureMessage = remote.failureMessage || null;

            if (remote.success && remote.status === 'COMPLETED') {
                const locked = await lockOrderEscrow(order, io);
                order = locked
                    ? { ...locked, restaurant: order.restaurant }
                    : await prisma.order.findUnique({
                        where: { id: order.id },
                        include: { restaurant: { select: { restaurant_name: true, prep_time: true } } }
                    });
            } else if (remote.success && FAILED_PAWAPAY_STATUSES.includes(remote.status)) {
                const failed = await markOrderPaymentFailed(depositId, { failureCode, failureMessage }, io);
                order = failed
                    ? { ...failed, restaurant: order.restaurant }
                    : await prisma.order.findUnique({
                        where: { id: order.id },
                        include: { restaurant: { select: { restaurant_name: true, prep_time: true } } }
                    });
            }
        } else if (order.payment_status === 'FAILED') {
            const remote = await pawaPayService.checkDepositStatus(depositId);
            pawapayStatus = remote.status || null;
            failureCode = remote.failureCode || null;
            failureMessage = remote.failureMessage || null;
            if (remote.success && remote.status === 'COMPLETED') {
                const locked = await lockOrderEscrow(order, io);
                order = locked
                    ? { ...locked, restaurant: order.restaurant }
                    : await prisma.order.findUnique({
                        where: { id: order.id },
                        include: { restaurant: { select: { restaurant_name: true, prep_time: true } } }
                    });
            }
        }

        const isPaid = ['IN_ESCROW', 'SETTLED'].includes(order.payment_status);
        const canRetry = order.payment_status === 'FAILED' && ['PENDING', 'CONFIRMED'].includes(order.status);
        let nextStep = 'CONFIRM_MOMO_PIN';
        let statusLabel = 'Waiting for Mobile Money PIN confirmation.';
        if (order.status === 'CANCELLED') {
            nextStep = 'CANCELLED';
            statusLabel = isPaid ? 'Order Cancelled & Refunded' : 'Order Cancelled';
        } else if (order.status === 'DELIVERED') {
            nextStep = 'DELIVERED';
            statusLabel = 'Delivered. Enjoy your meal!';
        } else if (['PICKED_UP', 'ON_THE_WAY'].includes(order.status)) {
            nextStep = 'RIDER_ON_THE_WAY';
            statusLabel = 'Rider is on the way to you!';
        } else if (['RIDER_ASSIGNED', 'ACCEPTED'].includes(order.status)) {
            nextStep = 'RIDER_TO_KITCHEN';
            statusLabel = 'Rider is heading to the kitchen';
        } else if (order.status === 'READY_FOR_PICKUP') {
            nextStep = 'FINDING_RIDER';
            statusLabel = 'Finding a nearby Rider...';
        } else if (['CONFIRMED', 'PREPARING'].includes(order.status)) {
            nextStep = 'KITCHEN_PREPARING';
            statusLabel = order.status === 'CONFIRMED' ? 'Order Confirmed by Kitchen' : 'Kitchen is Preparing';
        } else if (isPaid) {
            nextStep = 'WAIT_FOR_KITCHEN';
            statusLabel = 'Paid — Waiting for Kitchen Confirmation';
        } else if (order.payment_status === 'FAILED') {
            nextStep = 'RETRY_PAYMENT';
            statusLabel = failureMessage || 'Payment Failed — Tap to Retry';
        }

        res.json({
            success: true,
            depositId,
            orderId: order.id,
            ticket_number: order.ticket_number,
            order_status: order.status,
            payment_status: order.payment_status,
            status: order.payment_status,
            pawapay_status: pawapayStatus,
            failure_code: failureCode,
            failure_message: failureMessage,
            error: order.payment_status === 'FAILED' ? (failureMessage || 'Payment was not completed. Please try again.') : null,
            can_retry: canRetry,
            awaiting_payment: order.status === 'PENDING' && ['PENDING', 'FAILED'].includes(order.payment_status),
            awaiting_kitchen_confirmation: order.status === 'PENDING' && isPaid,
            next_step: nextStep,
            status_label: statusLabel,
            prep_time: order.restaurant?.prep_time || '20-40 min',
            delivery_otp: isPaid ? order.delivery_otp : null
        });
    } catch (error) {
        console.error("Payment Status Check Error:", error);
        res.status(500).json({ success: false, error: "Failed to check payment status" });
    }
};

// ==========================================
// 3. THE WEBHOOK CATCHER (Called by PawaPay)
// ==========================================
exports.pawapayWebhook = async (req, res) => {
    try {
        const rawBody = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : JSON.stringify(req.body || {});
        const hmacHeader = req.headers?.['x-pawapay-signature'];
        const hasRfc9421Signature = Boolean(req.headers?.['signature-input'] && req.headers?.['signature']);

        if (hmacHeader || !hasRfc9421Signature) {
            const sigCheck = pawaPayService.verifyWebhookSignature(rawBody, hmacHeader || req.headers?.['signature']);
            if (sigCheck.enforced && !sigCheck.valid) {
                console.warn('⚠️ Rejected PawaPay webhook with invalid signature.');
                return res.status(401).send('Invalid signature');
            }
        } else {
            console.log('ℹ️ Received PawaPay v2 RFC-9421 signed webhook; proceeding with direct API verification.');
        }

        const parsed = typeof req.body === 'object' && !Buffer.isBuffer(req.body)
            ? req.body
            : JSON.parse(rawBody || '{}');

        const events = Array.isArray(parsed) ? parsed : [parsed];
        const io = req.app?.get ? req.app.get('socketio') : null;

        for (const payload of events) {
            const { depositId, payoutId } = payload || {};
            const claimedStatus = payload?.status ? String(payload.status).trim().toUpperCase() : '';

            // ------------------------------------------
            // A. DEPOSIT WEBHOOK (Customer Order Payment)
            // ------------------------------------------
            if (depositId) {
                console.log(`📥 PawaPay Webhook Received: Deposit ${depositId} reports ${claimedStatus || 'UNKNOWN'}`);

                const existingOrder = await prisma.order.findUnique({
                    where: { pawapay_reference: depositId }
                });

                if (existingOrder && ['PENDING', 'FAILED'].includes(existingOrder.payment_status)) {
                    // Always re-verify deposit status directly with PawaPay before locking escrow or marking failed
                    const verified = await pawaPayService.checkDepositStatus(depositId);
                    if (!verified.success || !verified.status) {
                        console.warn(`⚠️ Skipping unverified deposit webhook for ${depositId}: ${verified.error || 'no status'}`);
                    } else if (verified.status === 'COMPLETED') {
                        await lockOrderEscrow(existingOrder, io);
                    } else if (FAILED_PAWAPAY_STATUSES.includes(verified.status)) {
                        await markOrderPaymentFailed(depositId, {
                            failureCode: verified.failureCode,
                            failureMessage: verified.failureMessage
                        }, io);
                    }
                }
            }

            // ------------------------------------------
            // B. PAYOUT WEBHOOK (Vendor / Rider / Platform Disbursement)
            // ------------------------------------------
            if (payoutId) {
                console.log(`📥 PawaPay Webhook Received: Payout ${payoutId} reports ${claimedStatus || 'UNKNOWN'}`);

                const payoutReq = await prisma.payoutRequest.findUnique({
                    where: { pawapay_reference: payoutId },
                    include: { restaurant: true, rider: true }
                });

                if (payoutReq && payoutReq.status !== 'CANCELLED') {
                    const isPlatform = payoutReq.requester_type === 'PLATFORM';
                    const isRider = !isPlatform && (payoutReq.requester_type === 'RIDER' || Boolean(payoutReq.rider_id));
                    const party = isPlatform ? null : (isRider ? payoutReq.rider : payoutReq.restaurant);

                    // Always re-verify payout status directly with PawaPay before completing or refunding
                    const verified = await pawaPayService.checkPayoutStatus(payoutId);
                    if (!verified.success || !verified.status) {
                        console.warn(`⚠️ Skipping unverified payout webhook for ${payoutId}: ${verified.error || 'no status'}`);
                        continue;
                    }

                    if (verified.status === 'COMPLETED' && payoutReq.status !== 'COMPLETED') {
                        const completedReq = await prisma.$transaction(async (tx) => {
                            const updated = await tx.payoutRequest.updateMany({
                                where: {
                                    id: payoutReq.id,
                                    status: { notIn: ['COMPLETED', 'CANCELLED'] }
                                },
                                data: { status: 'COMPLETED', processed_at: new Date() }
                            });

                            if (updated.count === 0) return null;

                            await tx.transaction.create({
                                data: {
                                    amount: payoutReq.amount,
                                    type: 'PAYOUT',
                                    description: isPlatform
                                        ? `Platform net withdrawal (PawaPay: ${payoutId})`
                                        : `${isRider ? 'Rider' : 'Vendor'} payout completed (PawaPay: ${payoutId})`,
                                    restaurant_id: isPlatform || isRider ? null : payoutReq.restaurant_id,
                                    rider_id: isPlatform ? null : (isRider ? payoutReq.rider_id : null),
                                    is_system_money: isPlatform
                                }
                            });

                            return tx.payoutRequest.findUnique({ where: { id: payoutReq.id } });
                        });

                        if (completedReq && io && party) {
                            const roleLower = isRider ? 'rider' : 'restaurant';
                            io.to(`${roleLower}_${party.user_id}`).emit('payout_updated', completedReq);
                            io.to(`${roleLower}_${party.id}`).emit('payout_updated', completedReq);
                        }
                        if (completedReq && party) {
                            await notificationService.sendNotification({
                                userId: party.user_id,
                                title: "Payout Completed 💸",
                                body: `Your withdrawal of ${Number(payoutReq.amount).toLocaleString()} XAF has been delivered to your Mobile Money account.`,
                                type: "PAYOUT_UPDATE",
                                targetId: payoutReq.id,
                                io: io
                            });
                        }
                        if (completedReq && io && isPlatform) {
                            io.emit('payout_updated', completedReq);
                        }
                    } else if (FAILED_PAWAPAY_STATUSES.includes(verified.status)) {
                        const refundedReq = await prisma.$transaction(async (tx) => {
                            const cancelled = await tx.payoutRequest.updateMany({
                                where: {
                                    id: payoutReq.id,
                                    status: { not: 'CANCELLED' }
                                },
                                data: {
                                    status: 'CANCELLED',
                                    processed_at: new Date()
                                }
                            });

                            if (cancelled.count === 0) {
                                return null;
                            }

                            if (isPlatform) {
                                await tx.transaction.deleteMany({
                                    where: {
                                        is_system_money: true,
                                        type: 'PAYOUT',
                                        description: { contains: payoutId }
                                    }
                                });
                            } else if (isRider && payoutReq.rider_id) {
                                await tx.riderProfile.update({
                                    where: { id: payoutReq.rider_id },
                                    data: { wallet_balance: { increment: payoutReq.amount } }
                                });
                            } else if (payoutReq.restaurant_id) {
                                await tx.restaurantProfile.update({
                                    where: { id: payoutReq.restaurant_id },
                                    data: { wallet_balance: { increment: payoutReq.amount } }
                                });
                            }

                            return tx.payoutRequest.findUnique({ where: { id: payoutReq.id } });
                        });

                        if (refundedReq) {
                            if (party) {
                                const roleLower = isRider ? 'rider' : 'restaurant';
                                if (io) {
                                    io.to(`${roleLower}_${party.user_id}`).emit('payout_updated', refundedReq);
                                    io.to(`${roleLower}_${party.id}`).emit('payout_updated', refundedReq);
                                }
                                await notificationService.sendNotification({
                                    userId: party.user_id,
                                    title: "Payout Failed & Refunded ⚠️",
                                    body: `Your Mobile Money transfer of ${Number(payoutReq.amount).toLocaleString()} XAF failed. The funds have been returned to your wallet.`,
                                    type: "PAYOUT_UPDATE",
                                    targetId: payoutReq.id,
                                    io: io
                                });
                                console.log(`❌ Payout ${payoutId} failed asynchronously. Wallet refunded.`);
                            } else if (isPlatform) {
                                io?.emit('payout_updated', refundedReq);
                                console.log(`❌ Platform payout ${payoutId} failed asynchronously. Balance restored.`);
                            }
                        }
                    }
                }
            }
        }

        res.status(200).send('OK');

    } catch (error) {
        console.error("Webhook Processing Error:", error);
        res.status(200).send('OK');
    }
};
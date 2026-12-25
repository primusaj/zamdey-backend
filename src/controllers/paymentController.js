const prisma = require('../utils/prisma');
const pawaPayService = require('../services/pawaPayService');
const notificationService = require('../services/notificationService');
const { normalizeMomoProvider } = require('../utils/validation');

const IN_FLIGHT_PAWAPAY_STATUSES = ['ACCEPTED', 'SUBMITTED', 'ENQUEUED', 'PENDING', 'PROCESSING'];
const FAILED_PAWAPAY_STATUSES = ['FAILED', 'REJECTED', 'CANCELLED'];

// ==========================================
// 1. INITIATE PAYMENT (Called by Customer App)
// ==========================================
exports.initiatePayment = async (req, res) => {
    try {
        const { order_id, phone_number, momo_provider } = req.body;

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
            return res.status(400).json({ error: "Order is already paid" });
        }

        if (!['PENDING', 'CONFIRMED'].includes(order.status)) {
            return res.status(400).json({
                error: "This order is no longer eligible for payment."
            });
        }

        if (order.pawapay_reference && order.payment_status === 'PENDING') {
            const existingStatus = await pawaPayService.checkDepositStatus(order.pawapay_reference);
            if (existingStatus.success && existingStatus.status === 'COMPLETED') {
                await lockOrderEscrow(order, req.app?.get('socketio'));
                return res.status(409).json({
                    success: false,
                    alreadyPaid: true,
                    depositId: order.pawapay_reference,
                    error: "Order payment has already been completed."
                });
            }

            if (existingStatus.success && IN_FLIGHT_PAWAPAY_STATUSES.includes(existingStatus.status)) {
                return res.status(409).json({
                    success: false,
                    inFlight: true,
                    depositId: order.pawapay_reference,
                    error: "A payment prompt is already active for this order. Please approve it on your phone before retrying."
                });
            }

            const canReplace = FAILED_PAWAPAY_STATUSES.includes(existingStatus.status) || existingStatus.status === 'NOT_FOUND';
            if (!canReplace && pawaPayService.isTokenConfigured()) {
                return res.status(502).json({
                    error: "Could not verify the previous payment attempt. Please check its status and try again shortly."
                });
            }
        }

        const paymentResult = await pawaPayService.initiateCharge(
            order.total_amount,
            phone_number,
            order.id,
            providerCheck.value
        );

        if (!paymentResult.success) {
            return res.status(502).json({ error: paymentResult.error || "Failed to initiate mobile money prompt" });
        }

        const updated = await prisma.order.updateMany({
            where: {
                id: order_id,
                payment_status: 'PENDING',
                status: { in: ['PENDING', 'CONFIRMED'] },
                pawapay_reference: order.pawapay_reference
            },
            data: { pawapay_reference: paymentResult.depositId }
        });

        if (updated.count === 0) {
            return res.status(409).json({
                success: false,
                error: "Order payment state changed while initiating payment. Please refresh and try again."
            });
        }

        res.json({
            success: true,
            message: "USSD Prompt sent to phone",
            depositId: paymentResult.depositId
        });

    } catch (error) {
        console.error("Payment Initiation Error:", error);
        res.status(500).json({ error: "Payment initiation failed" });
    }
};

const lockOrderEscrow = async (existingOrder, io) => {
    if (!existingOrder || existingOrder.payment_status !== 'PENDING') return null;

    const generatedOtp = existingOrder.delivery_otp || Math.floor(1000 + Math.random() * 9000).toString();

    const claimed = await prisma.order.updateMany({
        where: { id: existingOrder.id, payment_status: 'PENDING' },
        data: {
            payment_status: 'IN_ESCROW',
            delivery_otp: generatedOtp
        }
    });

    if (claimed.count === 0) return null;

    const updatedOrder = await prisma.order.findUnique({ where: { id: existingOrder.id } });
    if (!updatedOrder) return null;

    console.log(`✅ Escrow Locked. Order status preserved (${updatedOrder.status}). OTP preserved/generated: ${updatedOrder.delivery_otp}`);

    if (io) {
        const wakePayload = {
            orderId: updatedOrder.id,
            ticketNumber: updatedOrder.ticket_number,
            status: updatedOrder.status,
            paymentStatus: updatedOrder.payment_status,
            message: "NEW PAID ORDER! Confirm availability and start preparing."
        };
        io.to(`restaurant_${updatedOrder.restaurant_id}`).emit('kitchen_wake_up', wakePayload);
        io.to(updatedOrder.restaurant_id).emit('kitchen_wake_up', wakePayload);
        io.to(`restaurant_${updatedOrder.restaurant_id}`).emit('order_paid', wakePayload);
        io.to(updatedOrder.restaurant_id).emit('order_paid', wakePayload);
    }

    const restaurant = await prisma.restaurantProfile.findUnique({
        where: { id: updatedOrder.restaurant_id },
        select: { user_id: true }
    });
    if (restaurant?.user_id) {
        await notificationService.sendNotification({
            userId: restaurant.user_id,
            title: "New Paid Order! 🔥",
            body: `Order #${updatedOrder.ticket_number} has been paid. Please confirm and start preparing.`,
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
            await notificationService.sendNotification({
                userId: customer.user_id,
                title: "Payment Confirmed! ✅",
                body: `We received your payment for Order #${updatedOrder.ticket_number}. Waiting for the kitchen to confirm.`,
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

const markOrderPaymentFailed = async (depositId) => {
    const result = await prisma.order.updateMany({
        where: { pawapay_reference: depositId, payment_status: 'PENDING' },
        data: {
            payment_status: 'FAILED',
            status: 'CANCELLED'
        }
    });
    if (result.count > 0) {
        console.log(`❌ Payment Failed. Order Cancelled.`);
    }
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
            where: { pawapay_reference: depositId }
        });

        if (!order) {
            return res.status(404).json({ success: false, message: 'Payment record not found' });
        }

        if (order.payment_status === 'PENDING') {
            const remote = await pawaPayService.checkDepositStatus(depositId);
            if (remote.success && remote.status === 'COMPLETED') {
                const locked = await lockOrderEscrow(order, req.app?.get('socketio'));
                order = locked || await prisma.order.findUnique({ where: { id: order.id } });
            } else if (remote.success && FAILED_PAWAPAY_STATUSES.includes(remote.status)) {
                await markOrderPaymentFailed(depositId);
                order = await prisma.order.findUnique({ where: { id: order.id } });
            }
        }

        res.json({
            success: true,
            depositId,
            orderId: order.id,
            ticket_number: order.ticket_number,
            order_status: order.status,
            payment_status: order.payment_status,
            status: order.payment_status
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
        const signatureHeader = req.headers?.['x-pawapay-signature'] || req.headers?.['signature'];
        const sigCheck = pawaPayService.verifyWebhookSignature(rawBody, signatureHeader);

        if (sigCheck.enforced && !sigCheck.valid) {
            console.warn('⚠️ Rejected PawaPay webhook with invalid signature.');
            return res.status(401).send('Invalid signature');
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

                if (existingOrder && existingOrder.payment_status === 'PENDING') {
                    // Always re-verify deposit status directly with PawaPay before locking escrow or cancelling
                    const verified = await pawaPayService.checkDepositStatus(depositId);
                    if (!verified.success || !verified.status) {
                        console.warn(`⚠️ Skipping unverified deposit webhook for ${depositId}: ${verified.error || 'no status'}`);
                    } else if (verified.status === 'COMPLETED') {
                        await lockOrderEscrow(existingOrder, io);
                    } else if (FAILED_PAWAPAY_STATUSES.includes(verified.status)) {
                        await markOrderPaymentFailed(depositId);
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
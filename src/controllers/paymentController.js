const prisma = require('../utils/prisma');
const pawaPayService = require('../services/pawaPayService');
const notificationService = require('../services/notificationService'); // 🚨 ADD THIS IMPORT

// ==========================================
// 1. INITIATE PAYMENT (Called by Customer App)
// ==========================================
exports.initiatePayment = async (req, res) => {
    try {
        const { order_id, phone_number, momo_provider } = req.body;

        if (!order_id || !phone_number) {
            return res.status(400).json({ error: "order_id and phone_number are required" });
        }

        const order = await prisma.order.findUnique({ where: { id: order_id } });
        if (!order) return res.status(404).json({ error: "Order not found" });

        if (order.payment_status === 'IN_ESCROW' || order.payment_status === 'SETTLED') {
            return res.status(400).json({ error: "Order is already paid" });
        }

        const paymentResult = await pawaPayService.initiateCharge(order.total_amount, phone_number, order.id, momo_provider);

        if (!paymentResult.success) {
            return res.status(502).json({ error: paymentResult.error || "Failed to initiate mobile money prompt" });
        }

        await prisma.order.update({
            where: { id: order_id },
            data: { pawapay_reference: paymentResult.depositId }
        });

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
            status: 'PENDING',
            delivery_otp: generatedOtp
        }
    });

    if (claimed.count === 0) return null;

    const updatedOrder = await prisma.order.findUnique({ where: { id: existingOrder.id } });
    if (!updatedOrder) return null;

    console.log(`✅ Escrow Locked. Order PENDING. OTP preserved/generated: ${updatedOrder.delivery_otp}`);

    if (io) {
        io.to(`restaurant_${updatedOrder.restaurant_id}`).emit('kitchen_wake_up', {
            orderId: updatedOrder.id,
            message: "NEW PAID ORDER! Review and Accept!"
        });

        io.to(updatedOrder.restaurant_id).emit('kitchen_wake_up', {
            orderId: updatedOrder.id,
            message: "NEW PAID ORDER! Review and Accept!"
        });
    }

    const admins = await prisma.user.findMany({ where: { role: 'ADMIN' } });
    for (const admin of admins) {
        await notificationService.sendNotification({
            userId: admin.id,
            title: "🛒 New Paid Order",
            body: `Order #${updatedOrder.ticket_number} has been paid and sent to the kitchen.`,
            type: "SYSTEM_ALERT",
            io: io
        });
    }

    return updatedOrder;
};

const markOrderPaymentFailed = async (depositId) => {
    await prisma.order.updateMany({
        where: { pawapay_reference: depositId, payment_status: 'PENDING' },
        data: {
            payment_status: 'FAILED',
            status: 'CANCELLED'
        }
    });
    console.log(`❌ Payment Failed. Order Cancelled.`);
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
            } else if (remote.success && ['FAILED', 'REJECTED', 'CANCELLED'].includes(remote.status)) {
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
        const parsed = typeof req.body === 'object' && !Buffer.isBuffer(req.body)
            ? req.body
            : JSON.parse(rawBody || '{}');

        const events = Array.isArray(parsed) ? parsed : [parsed];
        const io = req.app.get('socketio');

        for (const payload of events) {
            const { depositId, payoutId } = payload || {};
            const status = payload?.status ? String(payload.status).trim().toUpperCase() : '';

            // ------------------------------------------
            // A. DEPOSIT WEBHOOK (Customer Order Payment)
            // ------------------------------------------
            if (depositId) {
                console.log(`📥 PawaPay Webhook Received: Deposit ${depositId} is ${status}`);

                if (status === 'COMPLETED') {
                    const existingOrder = await prisma.order.findUnique({
                        where: { pawapay_reference: depositId }
                    });

                    await lockOrderEscrow(existingOrder, io);
                } else if (['FAILED', 'REJECTED', 'CANCELLED'].includes(status)) {
                    await markOrderPaymentFailed(depositId);
                }
            }

            // ------------------------------------------
            // B. PAYOUT WEBHOOK (Vendor / Rider Disbursement)
            // ------------------------------------------
            if (payoutId) {
                console.log(`📥 PawaPay Webhook Received: Payout ${payoutId} is ${status}`);

                const payoutReq = await prisma.payoutRequest.findUnique({
                    where: { pawapay_reference: payoutId },
                    include: { restaurant: true, rider: true }
                });

                if (payoutReq) {
                    const isRider = payoutReq.requester_type === 'RIDER' || Boolean(payoutReq.rider_id);
                    const party = isRider ? payoutReq.rider : payoutReq.restaurant;

                    if (status === 'COMPLETED' && payoutReq.status !== 'COMPLETED' && payoutReq.status !== 'CANCELLED') {
                        const completedReq = await prisma.payoutRequest.update({
                            where: { id: payoutReq.id },
                            data: { status: 'COMPLETED', processed_at: new Date() }
                        });

                        if (io && party) {
                            const roleLower = isRider ? 'rider' : 'restaurant';
                            io.to(`${roleLower}_${party.user_id}`).emit('payout_updated', completedReq);
                            io.to(`${roleLower}_${party.id}`).emit('payout_updated', completedReq);
                        }
                    } else if (['FAILED', 'REJECTED', 'CANCELLED'].includes(status)) {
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

                        if (isRider && payoutReq.rider_id) {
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

                    if (refundedReq && party) {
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
                    }
                    console.log(`❌ Payout ${payoutId} Failed asynchronously. Wallet refunded.`);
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
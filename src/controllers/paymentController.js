const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();
const pawaPayService = require('../services/pawaPayService');
const notificationService = require('../services/notificationService'); // 🚨 ADD THIS IMPORT

// ==========================================
// 1. INITIATE PAYMENT (Called by Customer App)
// ==========================================
exports.initiatePayment = async (req, res) => {
    try {
        const { order_id, phone_number, momo_provider } = req.body;

        const order = await prisma.order.findUnique({ where: { id: order_id } });
        if (!order) return res.status(404).json({ error: "Order not found" });

        const paymentResult = await pawaPayService.initiateCharge(order.total_amount, phone_number, order.id, momo_provider);

        if (!paymentResult.success) {
            return res.status(500).json({ error: "Failed to initiate mobile money prompt" });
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

// ==========================================
// 2. THE WEBHOOK CATCHER (Called by PawaPay)
// ==========================================
exports.pawapayWebhook = async (req, res) => {
    try {
        const rawBody = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : JSON.stringify(req.body || {});
        const payload = typeof req.body === 'object' && !Buffer.isBuffer(req.body)
            ? req.body
            : JSON.parse(rawBody || '{}');

        const { depositId, payoutId, status } = payload;
        const io = req.app.get('socketio');

        // ------------------------------------------
        // A. DEPOSIT WEBHOOK (Customer Order Payment)
        // ------------------------------------------
        if (depositId) {
            console.log(`📥 PawaPay Webhook Received: Deposit ${depositId} is ${status}`);

            if (status === 'COMPLETED') {
                const existingOrder = await prisma.order.findUnique({
                    where: { pawapay_reference: depositId }
                });

                if (existingOrder && existingOrder.payment_status === 'PENDING') {
                    const generatedOtp = Math.floor(1000 + Math.random() * 9000).toString();

                    const updatedOrder = await prisma.order.update({
                        where: { pawapay_reference: depositId },
                        data: {
                            payment_status: 'IN_ESCROW',
                            status: 'PENDING',
                            delivery_otp: generatedOtp
                        }
                    });

                    console.log(`✅ Escrow Locked. Order PENDING. OTP generated: ${generatedOtp}`);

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
                }
            } else if (status === 'FAILED') {
                await prisma.order.updateMany({
                    where: { pawapay_reference: depositId, payment_status: 'PENDING' },
                    data: {
                        payment_status: 'FAILED',
                        status: 'CANCELLED'
                    }
                });
                console.log(`❌ Payment Failed. Order Cancelled.`);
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
                } else if (status === 'FAILED') {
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

        res.status(200).send('OK');

    } catch (error) {
        console.error("Webhook Processing Error:", error);
        res.status(200).send('OK'); 
    }
};
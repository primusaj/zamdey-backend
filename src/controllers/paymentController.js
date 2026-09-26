const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();
const pawaPayService = require('../services/pawaPayService');
const notificationService = require('../services/notificationService'); // 🚨 ADD THIS IMPORT

// ==========================================
// 1. INITIATE PAYMENT (Called by Customer App)
// ==========================================
exports.initiatePayment = async (req, res) => {
    try {
        const { order_id, phone_number } = req.body;

        const order = await prisma.order.findUnique({ where: { id: order_id } });
        if (!order) return res.status(404).json({ error: "Order not found" });

        const paymentResult = await pawaPayService.initiateCharge(order.total_amount, phone_number, order.id);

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
        const rawBody = req.body.toString('utf8');
        const payload = JSON.parse(rawBody);

        const depositId = payload.depositId;
        const status = payload.status;

        console.log(`📥 PawaPay Webhook Received: Deposit ${depositId} is ${status}`);

        if (status === 'COMPLETED') {
            const generatedOtp = Math.floor(1000 + Math.random() * 9000).toString();

            const updatedOrder = await prisma.order.update({
                where: { pawapay_reference: depositId },
                data: {
                    payment_status: 'IN_ESCROW',
                    status: 'PENDING', // 🚨 FIX: Dropped back to PENDING so vendor must manually accept
                    delivery_otp: generatedOtp
                }
            });

            console.log(`✅ Escrow Locked. Order PENDING. OTP generated: ${generatedOtp}`);
            
            const io = req.app.get('socketio');

            // 🚨 ALARM 1: Wake up the Kitchen
            if (io) {
                // Emit to the new structured private profile room we created
                io.to(`restaurant_${updatedOrder.restaurant_id}`).emit('kitchen_wake_up', {
                    orderId: updatedOrder.id,
                    message: "NEW PAID ORDER! Review and Accept!"
                });
                
                // Fallback for legacy connections
                io.to(updatedOrder.restaurant_id).emit('kitchen_wake_up', {
                    orderId: updatedOrder.id,
                    message: "NEW PAID ORDER! Review and Accept!"
                });
            }

            // 🚨 ALARM 2: WAKE UP THE ADMIN (ADD THIS BLOCK)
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
        else if (status === 'FAILED') {
            await prisma.order.update({
                where: { pawapay_reference: depositId },
                data: {
                    payment_status: 'FAILED',
                    status: 'CANCELLED'
                }
            });
            console.log(`❌ Payment Failed. Order Cancelled.`);
        }

        res.status(200).send('OK');

    } catch (error) {
        console.error("Webhook Processing Error:", error);
        res.status(200).send('OK'); 
    }
};
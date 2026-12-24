const prisma = require('../utils/prisma');

/**
 * Executes the financial split when an order is successfully delivered.
 * Uses an atomic escrow claim inside a Prisma transaction so concurrent calls
 * can never double-credit vendor or rider wallets.
 */
exports.finalizeOrderFinancials = async (orderId) => {
    try {
        const result = await prisma.$transaction(async (tx) => {
            // 1. Fetch the Order, Restaurant, and Rider
            const order = await tx.order.findUnique({
                where: { id: orderId },
                include: {
                    restaurant: true,
                    rider: true
                }
            });

            if (!order) throw new Error("Order not found");
            if (order.status === 'DELIVERED') throw new Error("Financials already finalized for this order");
            if (order.payment_status !== 'IN_ESCROW') {
                throw new Error("Order payment must be secured in escrow before settlement");
            }

            // 2. Define the base amounts
            const deliveryFee = Math.max(0, Math.round(Number(order.delivery_fee ?? 0)));
            const mealCost = Math.max(0, Math.round(Number(order.total_amount ?? 0) - deliveryFee));

            // 3. Fetch dynamic commission rates from schema fields (preserve 0%!)
            const vendorCommissionRate = Math.min(100, Math.max(0, Number(order.restaurant?.food_commission_rate ?? 10)));
            const riderCommissionRate = Math.min(100, Math.max(0, Number(order.rider?.delivery_commission_rate ?? 15)));

            // 4. Calculate the Splits (rounded to integer XAF)
            const vendorCommissionAmount = Math.round(mealCost * (vendorCommissionRate / 100));
            const riderCommissionAmount = Math.round(deliveryFee * (riderCommissionRate / 100));

            const netVendorProfit = Math.round(mealCost - vendorCommissionAmount);
            const netRiderProfit = Math.round(deliveryFee - riderCommissionAmount);
            const totalPlatformRevenue = Math.round(vendorCommissionAmount + riderCommissionAmount);

            // 5. Atomically claim settlement so concurrent requests cannot double-credit
            const claimed = await tx.order.updateMany({
                where: {
                    id: orderId,
                    status: { not: 'DELIVERED' },
                    payment_status: 'IN_ESCROW'
                },
                data: {
                    status: 'DELIVERED',
                    payment_status: 'SETTLED',
                    restaurant_profit: netVendorProfit,
                    rider_profit: netRiderProfit,
                    platform_profit: totalPlatformRevenue
                }
            });

            if (claimed.count !== 1) {
                throw new Error("Order has already been settled or is no longer in escrow");
            }

            const finalizedOrder = await tx.order.findUnique({ where: { id: orderId } });

            // 6. Credit the Restaurant's Virtual Wallet
            if (order.restaurant_id && netVendorProfit > 0) {
                await tx.restaurantProfile.update({
                    where: { id: order.restaurant_id },
                    data: { wallet_balance: { increment: netVendorProfit } }
                });
            }

            // 7. Credit the Rider's Virtual Wallet
            if (order.rider_id && netRiderProfit > 0) {
                await tx.riderProfile.update({
                    where: { id: order.rider_id },
                    data: { wallet_balance: { increment: netRiderProfit } }
                });
            }

            return finalizedOrder;
        });

        console.log(`✅ Order ${orderId} Financials Finalized. Platform Profit: ${result.platform_profit}`);
        return { success: true, order: result };

    } catch (error) {
        console.error("❌ Accounting Error:", error.message);
        return { success: false, error: error.message };
    }
};
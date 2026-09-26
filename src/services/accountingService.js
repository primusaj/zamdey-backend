const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

/**
 * Executes the financial split when an order is successfully delivered.
 * Uses a Prisma Transaction to ensure money is safely routed.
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

            // 2. Define the base amounts
            const deliveryFee = order.delivery_fee || 0;
            const mealCost = order.total_amount - deliveryFee;

            // 3. Fetch dynamic commission rates from your EXACT schema fields
            const vendorCommissionRate = order.restaurant.food_commission_rate || 10; 
            const riderCommissionRate = order.rider.delivery_commission_rate || 15;

            // 4. Calculate the Splits
            const vendorCommissionAmount = mealCost * (vendorCommissionRate / 100);
            const riderCommissionAmount = deliveryFee * (riderCommissionRate / 100);

            const netVendorProfit = mealCost - vendorCommissionAmount;
            const netRiderProfit = deliveryFee - riderCommissionAmount;
            const totalPlatformRevenue = vendorCommissionAmount + riderCommissionAmount;

            // 5. Update the Order to lock in the historical financial record
            const finalizedOrder = await tx.order.update({
                where: { id: orderId },
                data: {
                    status: 'DELIVERED',
                    payment_status: 'SETTLED', // 🚨 Updated to match your PaymentStatus enum
                    restaurant_profit: netVendorProfit,
                    rider_profit: netRiderProfit,
                    platform_profit: totalPlatformRevenue // 🚨 Updated to match your schema
                }
            });

            // 6. Credit the Restaurant's Virtual Wallet
            if (order.restaurant_id) {
                await tx.restaurantProfile.update({
                    where: { id: order.restaurant_id },
                    data: { wallet_balance: { increment: netVendorProfit } }
                });
            }

            // 7. Credit the Rider's Virtual Wallet
            if (order.rider_id) {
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
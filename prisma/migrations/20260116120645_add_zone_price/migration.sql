/*
  Warnings:

  - The values [ARRIVED_AT_RESTAURANT] on the enum `OrderStatus` will be removed. If these variants are still used in the database, this will fail.
  - You are about to drop the column `restaurant_payout` on the `Order` table. All the data in the column will be lost.
  - You are about to drop the column `zamdey_commission` on the `Order` table. All the data in the column will be lost.
  - You are about to drop the column `commission_rate` on the `RestaurantProfile` table. All the data in the column will be lost.
  - You are about to drop the column `description` on the `RestaurantProfile` table. All the data in the column will be lost.
  - A unique constraint covering the columns `[tracking_code]` on the table `Order` will be added. If there are existing duplicate values, this will fail.
  - Added the required column `guest_phone` to the `Order` table without a default value. This is not possible if the table is not empty.
  - Added the required column `updated_at` to the `Zone` table without a default value. This is not possible if the table is not empty.

*/
-- CreateEnum
CREATE TYPE "AccountStatus" AS ENUM ('PENDING', 'ACTIVE', 'SUSPENDED', 'REJECTED');

-- CreateEnum
CREATE TYPE "TransactionType" AS ENUM ('DEPOSIT', 'PAYOUT', 'ORDER_EARNING', 'PLATFORM_FEE');

-- AlterEnum
BEGIN;
CREATE TYPE "OrderStatus_new" AS ENUM ('PENDING', 'CONFIRMED', 'PREPARING', 'READY_FOR_PICKUP', 'RIDER_ASSIGNED', 'ACCEPTED', 'REJECTED_BY_RIDER', 'PICKED_UP', 'ON_THE_WAY', 'DELIVERED', 'CANCELLED');
ALTER TABLE "public"."Order" ALTER COLUMN "status" DROP DEFAULT;
ALTER TABLE "Order" ALTER COLUMN "status" TYPE "OrderStatus_new" USING ("status"::text::"OrderStatus_new");
ALTER TYPE "OrderStatus" RENAME TO "OrderStatus_old";
ALTER TYPE "OrderStatus_new" RENAME TO "OrderStatus";
DROP TYPE "public"."OrderStatus_old";
ALTER TABLE "Order" ALTER COLUMN "status" SET DEFAULT 'PENDING';
COMMIT;

-- DropForeignKey
ALTER TABLE "AdminProfile" DROP CONSTRAINT "AdminProfile_user_id_fkey";

-- DropForeignKey
ALTER TABLE "CustomerProfile" DROP CONSTRAINT "CustomerProfile_user_id_fkey";

-- DropForeignKey
ALTER TABLE "Order" DROP CONSTRAINT "Order_customer_id_fkey";

-- DropForeignKey
ALTER TABLE "RestaurantProfile" DROP CONSTRAINT "RestaurantProfile_user_id_fkey";

-- DropForeignKey
ALTER TABLE "RiderProfile" DROP CONSTRAINT "RiderProfile_user_id_fkey";

-- AlterTable
ALTER TABLE "Order" DROP COLUMN "restaurant_payout",
DROP COLUMN "zamdey_commission",
ADD COLUMN     "delivery_instructions" TEXT,
ADD COLUMN     "guest_email" TEXT,
ADD COLUMN     "guest_name" TEXT,
ADD COLUMN     "guest_phone" TEXT NOT NULL,
ADD COLUMN     "platform_profit" DOUBLE PRECISION,
ADD COLUMN     "restaurant_profit" DOUBLE PRECISION,
ADD COLUMN     "rider_profit" DOUBLE PRECISION,
ADD COLUMN     "tracking_code" TEXT,
ALTER COLUMN "customer_id" DROP NOT NULL;

-- AlterTable
ALTER TABLE "RestaurantProfile" DROP COLUMN "commission_rate",
DROP COLUMN "description",
ADD COLUMN     "account_status" "AccountStatus" NOT NULL DEFAULT 'PENDING',
ADD COLUMN     "business_license_url" TEXT,
ADD COLUMN     "food_commission_rate" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
ADD COLUMN     "wallet_balance" DOUBLE PRECISION NOT NULL DEFAULT 0.0;

-- AlterTable
ALTER TABLE "RiderProfile" ADD COLUMN     "account_status" "AccountStatus" NOT NULL DEFAULT 'PENDING',
ADD COLUMN     "delivery_commission_rate" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
ADD COLUMN     "id_card_url" TEXT,
ADD COLUMN     "is_busy" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "license_url" TEXT,
ADD COLUMN     "plate_number" TEXT,
ADD COLUMN     "vehicle_type" TEXT;

-- AlterTable
ALTER TABLE "Zone" ADD COLUMN     "base_price" DOUBLE PRECISION NOT NULL DEFAULT 1000.0,
ADD COLUMN     "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "updated_at" TIMESTAMP(3) NOT NULL;

-- CreateTable
CREATE TABLE "Transaction" (
    "id" TEXT NOT NULL,
    "amount" DOUBLE PRECISION NOT NULL,
    "type" "TransactionType" NOT NULL,
    "description" TEXT NOT NULL,
    "rider_id" TEXT,
    "restaurant_id" TEXT,
    "is_system_money" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Transaction_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Order_tracking_code_key" ON "Order"("tracking_code");

-- AddForeignKey
ALTER TABLE "AdminProfile" ADD CONSTRAINT "AdminProfile_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RestaurantProfile" ADD CONSTRAINT "RestaurantProfile_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RiderProfile" ADD CONSTRAINT "RiderProfile_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerProfile" ADD CONSTRAINT "CustomerProfile_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Order" ADD CONSTRAINT "Order_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "CustomerProfile"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Transaction" ADD CONSTRAINT "Transaction_rider_id_fkey" FOREIGN KEY ("rider_id") REFERENCES "RiderProfile"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Transaction" ADD CONSTRAINT "Transaction_restaurant_id_fkey" FOREIGN KEY ("restaurant_id") REFERENCES "RestaurantProfile"("id") ON DELETE SET NULL ON UPDATE CASCADE;

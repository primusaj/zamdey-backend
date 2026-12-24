const prisma = require('./prisma');

let hasSucceeded = false;
let inFlightPromise = null;

const DDL_STATEMENTS = [
  `ALTER TYPE "OrderStatus" ADD VALUE IF NOT EXISTS 'RIDER_ASSIGNED';`,
  `ALTER TYPE "PayoutRequestStatus" ADD VALUE IF NOT EXISTS 'PROCESSING';`,
  `DO $$
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'PayoutRequesterType') THEN
      CREATE TYPE "PayoutRequesterType" AS ENUM ('RESTAURANT', 'RIDER', 'PLATFORM');
    END IF;
  END $$;`,
  `ALTER TYPE "PayoutRequesterType" ADD VALUE IF NOT EXISTS 'PLATFORM';`,
  `DO $$
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'SupportTicketStatus') THEN
      CREATE TYPE "SupportTicketStatus" AS ENUM ('OPEN', 'IN_PROGRESS', 'RESOLVED', 'CLOSED');
    END IF;
  END $$;`,
  `ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "push_token" TEXT;`,
  `ALTER TABLE "Zone" ADD COLUMN IF NOT EXISTS "base_price" DOUBLE PRECISION NOT NULL DEFAULT 1000.0;`,
  `ALTER TABLE "RestaurantProfile" ADD COLUMN IF NOT EXISTS "zone_id" TEXT;`,
  `ALTER TABLE "CustomerProfile" ADD COLUMN IF NOT EXISTS "saved_addresses" TEXT;`,
  `ALTER TABLE "PayoutRequest" ADD COLUMN IF NOT EXISTS "requester_type" "PayoutRequesterType" NOT NULL DEFAULT 'RESTAURANT';`,
  `ALTER TABLE "PayoutRequest" ALTER COLUMN "restaurant_id" DROP NOT NULL;`,
  `ALTER TABLE "PayoutRequest" ADD COLUMN IF NOT EXISTS "rider_id" TEXT;`,
  `ALTER TABLE "PayoutRequest" ADD COLUMN IF NOT EXISTS "pawapay_reference" TEXT;`,
  `ALTER TABLE "PayoutRequest" ADD COLUMN IF NOT EXISTS "momo_number" TEXT;`,
  `ALTER TABLE "PayoutRequest" ADD COLUMN IF NOT EXISTS "momo_provider" TEXT;`,
  `ALTER TABLE "PayoutRequest" ADD COLUMN IF NOT EXISTS "momo_account_name" TEXT;`,
  `ALTER TABLE "Order" DROP CONSTRAINT IF EXISTS "Order_delivery_otp_key";`,
  `DROP INDEX IF EXISTS "Order_delivery_otp_key";`,
  `DO $$
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'PayoutRequest_rider_id_fkey') THEN
      ALTER TABLE "PayoutRequest"
      ADD CONSTRAINT "PayoutRequest_rider_id_fkey"
      FOREIGN KEY ("rider_id") REFERENCES "RiderProfile"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
  END $$;`,
  `UPDATE "PayoutRequest" SET "pawapay_reference" = NULL WHERE "pawapay_reference" = '';`,
  `WITH ranked AS (
    SELECT "id", ROW_NUMBER() OVER (PARTITION BY "pawapay_reference" ORDER BY "created_at" DESC) AS rn
    FROM "PayoutRequest"
    WHERE "pawapay_reference" IS NOT NULL
  )
  UPDATE "PayoutRequest" p
  SET "pawapay_reference" = NULL
  FROM ranked r
  WHERE p."id" = r."id" AND r.rn > 1;`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "PayoutRequest_pawapay_reference_key" ON "PayoutRequest"("pawapay_reference");`,
  `CREATE TABLE IF NOT EXISTS "SupportTicket" (
    "id" TEXT NOT NULL,
    "user_id" TEXT,
    "name" TEXT,
    "email" TEXT,
    "phone" TEXT,
    "subject" TEXT NOT NULL DEFAULT 'General Help',
    "message" TEXT NOT NULL,
    "status" "SupportTicketStatus" NOT NULL DEFAULT 'OPEN',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SupportTicket_pkey" PRIMARY KEY ("id")
  );`,
  `DO $$
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'SupportTicket_user_id_fkey') THEN
      ALTER TABLE "SupportTicket"
      ADD CONSTRAINT "SupportTicket_user_id_fkey"
      FOREIGN KEY ("user_id") REFERENCES "User"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
    END IF;
  END $$;`,
  `CREATE TABLE IF NOT EXISTS "MediaFile" (
    "id" TEXT NOT NULL,
    "filename" TEXT NOT NULL,
    "mime_type" TEXT NOT NULL,
    "data" BYTEA NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MediaFile_pkey" PRIMARY KEY ("id")
  );`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "MediaFile_filename_key" ON "MediaFile"("filename");`
];

const ensureSchema = async ({ force = false } = {}) => {
  if (!prisma.isDatabaseConfigured || !prisma.isDatabaseConfigured()) {
    return false;
  }

  if (hasSucceeded && !force) {
    return true;
  }

  if (inFlightPromise && !force) {
    return inFlightPromise;
  }

  inFlightPromise = (async () => {
    let hadError = false;
    for (const sql of DDL_STATEMENTS) {
      try {
        await prisma.$executeRawUnsafe(sql);
      } catch (err) {
        hadError = true;
        console.error('⚠️ Schema auto-sync statement warning:', err.message);
      }
    }

    if (!hadError) {
      hasSucceeded = true;
    }
    return !hadError;
  })();

  try {
    return await inFlightPromise;
  } finally {
    inFlightPromise = null;
  }
};

module.exports = { ensureSchema };

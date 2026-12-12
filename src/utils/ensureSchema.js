const prisma = require('./prisma');
const bcrypt = require('bcryptjs');

let hasSucceeded = false;
let inFlightPromise = null;

const DDL_STATEMENTS = [
  `ALTER TYPE "OrderStatus" ADD VALUE IF NOT EXISTS 'RIDER_ASSIGNED';`,
  `ALTER TYPE "PayoutRequestStatus" ADD VALUE IF NOT EXISTS 'PROCESSING';`,
  `DO $$
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'PayoutRequesterType') THEN
      CREATE TYPE "PayoutRequesterType" AS ENUM ('RESTAURANT', 'RIDER');
    END IF;
  END $$;`,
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
  `DO $$
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'PayoutRequest_rider_id_fkey') THEN
      ALTER TABLE "PayoutRequest"
      ADD CONSTRAINT "PayoutRequest_rider_id_fkey"
      FOREIGN KEY ("rider_id") REFERENCES "RiderProfile"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
  END $$;`,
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
  END $$;`
];

const ensureDefaultAdmin = async () => {
  try {
    const adminCount = await prisma.user.count({ where: { role: 'ADMIN' } });
    if (adminCount > 0) return;

    const hashedPassword = await bcrypt.hash('admin123', 10);
    const existing = await prisma.user.findUnique({
      where: { email: 'admin@zamdey.com' },
      include: { admin_profile: true }
    });

    if (existing) {
      await prisma.user.update({
        where: { id: existing.id },
        data: {
          role: 'ADMIN',
          password_hash: hashedPassword,
          admin_profile: existing.admin_profile ? undefined : { create: {} }
        }
      });
    } else {
      await prisma.user.create({
        data: {
          full_name: 'Fleet Commander',
          email: 'admin@zamdey.com',
          password_hash: hashedPassword,
          phone: '+237600000000',
          role: 'ADMIN',
          admin_profile: { create: {} }
        }
      });
    }
    console.log('✅ Default Master Admin ensured (admin@zamdey.com)');
  } catch (err) {
    console.error('⚠️ Default admin check warning:', err.message);
  }
};

const ensureSchema = async ({ force = false } = {}) => {
  if (!process.env.DATABASE_URL) {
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

    await ensureDefaultAdmin();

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

module.exports = { ensureSchema, ensureDefaultAdmin };

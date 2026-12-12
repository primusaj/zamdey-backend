const { execSync } = require('child_process');
const { PrismaClient } = require('@prisma/client');

async function main() {
  if (!process.env.DATABASE_URL) {
    console.log('ℹ️ DATABASE_URL not set; skipping database schema sync.');
    return;
  }

  const prisma = new PrismaClient();
  try {
    await prisma.$executeRawUnsafe(`
      DO $$
      BEGIN
        IF EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_name = 'PayoutRequest' AND column_name = 'pawapay_reference'
        ) THEN
          UPDATE "PayoutRequest" SET "pawapay_reference" = NULL WHERE "pawapay_reference" = '';
          WITH ranked AS (
            SELECT "id", ROW_NUMBER() OVER (PARTITION BY "pawapay_reference" ORDER BY "created_at" DESC) AS rn
            FROM "PayoutRequest"
            WHERE "pawapay_reference" IS NOT NULL
          )
          UPDATE "PayoutRequest" p
          SET "pawapay_reference" = NULL
          FROM ranked r
          WHERE p."id" = r."id" AND r.rn > 1;
        END IF;
      END $$;
    `);
  } catch (err) {
    console.warn('⚠️ Pre-push cleanup skipped:', err.message);
  } finally {
    await prisma.$disconnect();
  }

  execSync('npx prisma db push --accept-data-loss', { stdio: 'inherit' });
}

main().catch((err) => {
  console.error('❌ Database sync failed:', err.message);
  process.exit(1);
});

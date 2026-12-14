require('dotenv').config();
const { PrismaClient } = require('@prisma/client');
const bcrypt = require('bcryptjs');

const prisma = new PrismaClient();

const ADMIN_EMAIL = (process.env.ADMIN_SEED_EMAIL || 'zamdeysarl@gmail.com').trim().toLowerCase();
const ADMIN_PASSWORD = process.env.ADMIN_SEED_PASSWORD || 'Holyspirit123&4';

const ALL_TABLES = [
  '"Notification"',
  '"SupportTicket"',
  '"OrderItem"',
  '"Order"',
  '"Transaction"',
  '"PayoutRequest"',
  '"Address"',
  '"MenuItem"',
  '"Promotion"',
  '"Category"',
  '"PlatformSettings"',
  '"AdminProfile"',
  '"RestaurantProfile"',
  '"RiderProfile"',
  '"CustomerProfile"',
  '"Zone"',
  '"User"',
  '"MediaFile"',
];

async function cleanDatabase() {
  console.log('🧹 Cleaning all database tables...');
  await prisma.$executeRawUnsafe(
    `TRUNCATE TABLE ${ALL_TABLES.join(', ')} RESTART IDENTITY CASCADE;`
  );
  console.log('✅ All tables cleaned.');
}

async function main() {
  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl || !dbUrl.trim() || /@HOST(?::\d+)?\/DATABASE\b/i.test(dbUrl)) {
    throw new Error('DATABASE_URL is not configured with a live PostgreSQL/Neon connection string.');
  }

  const shouldClean = process.argv.includes('--clean');
  if (shouldClean) {
    await cleanDatabase();
  }

  console.log('🌱 Seeding Master Admin...');
  const hashedPassword = await bcrypt.hash(ADMIN_PASSWORD, 10);

  const existing = await prisma.user.findUnique({
    where: { email: ADMIN_EMAIL },
    include: { admin_profile: true },
  });

  let admin;
  if (existing) {
    admin = await prisma.user.update({
      where: { id: existing.id },
      data: {
        full_name: 'Zamdey Admin',
        password_hash: hashedPassword,
        role: 'ADMIN',
      },
    });
    if (!existing.admin_profile) {
      await prisma.adminProfile.create({ data: { user_id: existing.id } });
    }
  } else {
    admin = await prisma.user.create({
      data: {
        full_name: 'Zamdey Admin',
        email: ADMIN_EMAIL,
        password_hash: hashedPassword,
        phone: '+237600000000',
        role: 'ADMIN',
        admin_profile: {
          create: {},
        },
      },
    });
  }

  console.log('✅ Admin Seeded Successfully!');
  console.log('---------------------------------');
  console.log(`📧 Email: ${admin.email}`);
  console.log('---------------------------------');
}

main()
  .catch((e) => {
    console.error('❌ Seeding failed:', e.message || e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
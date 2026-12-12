const prisma = require('../src/utils/prisma');
const { ensureSchema } = require('../src/utils/ensureSchema');
const bcrypt = require('bcryptjs');

async function main() {
  if (!process.env.DATABASE_URL) {
    throw new Error('DATABASE_URL environment variable is required');
  }

  console.log('🧹 Clearing all application data...');
  await ensureSchema({ force: true });

  await prisma.$transaction([
    prisma.supportTicket.deleteMany(),
    prisma.notification.deleteMany(),
    prisma.orderItem.deleteMany(),
    prisma.order.deleteMany(),
    prisma.transaction.deleteMany(),
    prisma.payoutRequest.deleteMany(),
    prisma.promotion.deleteMany(),
    prisma.menuItem.deleteMany(),
    prisma.address.deleteMany(),
    prisma.category.deleteMany(),
    prisma.platformSettings.deleteMany(),
    prisma.adminProfile.deleteMany(),
    prisma.restaurantProfile.deleteMany(),
    prisma.riderProfile.deleteMany(),
    prisma.customerProfile.deleteMany(),
    prisma.zone.deleteMany(),
    prisma.user.deleteMany()
  ]);

  console.log('🌱 Seeding Master Admin...');
  const hashedPassword = await bcrypt.hash('admin123', 10);

  await prisma.user.create({
    data: {
      full_name: 'Fleet Commander',
      email: 'admin@zamdey.com',
      password_hash: hashedPassword,
      phone: '+237600000000',
      role: 'ADMIN',
      admin_profile: {
        create: {}
      }
    }
  });

  console.log('✅ Database cleared and Master Admin seeded!');
  console.log('📧 Email: admin@zamdey.com');
  console.log('🔑 Password: admin123');
}

main()
  .catch((e) => {
    console.error('❌ Reset & seed failed:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });

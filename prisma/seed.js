const { PrismaClient } = require('@prisma/client');
const bcrypt = require('bcryptjs'); // or 'bcrypt' depending on what you have installed

const prisma = new PrismaClient();

async function main() {
  console.log('🌱 Seeding Master Admin...');

  const hashedPassword = await bcrypt.hash('admin123', 10);

  // Use upsert so it doesn't crash if you run it twice
  const admin = await prisma.user.upsert({
    where: { email: 'admin@zamdey.com' },
    update: {},
    create: {
      full_name: 'Fleet Commander',
      email: 'admin@zamdey.com',
      password_hash: hashedPassword,
      phone: '+237600000000', // Standard Cameroon prefix
      role: 'ADMIN',
      admin_profile: {
        create: {} // Automatically creates the linked AdminProfile
      }
    }
  });

  console.log('✅ Admin Seeded Successfully!');
  console.log('---------------------------------');
  console.log('📧 Email:    admin@zamdey.com');
  console.log('🔑 Password: admin123');
  console.log('---------------------------------');
}

main()
  .catch((e) => {
    console.error('❌ Seeding failed:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
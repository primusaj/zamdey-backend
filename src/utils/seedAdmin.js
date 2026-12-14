const bcrypt = require('bcryptjs');
const prisma = require('./prisma');

const DEFAULT_ADMIN_EMAIL = (process.env.ADMIN_SEED_EMAIL || 'zamdeysarl@gmail.com').trim().toLowerCase();
const DEFAULT_ADMIN_PASSWORD = process.env.ADMIN_SEED_PASSWORD || 'Holyspirit123&4';

const ensureAdminSeeded = async () => {
  if (!prisma.isDatabaseConfigured || !prisma.isDatabaseConfigured()) {
    return false;
  }

  const existingUser = await prisma.user.findUnique({
    where: { email: DEFAULT_ADMIN_EMAIL },
    include: { admin_profile: true }
  });

  if (existingUser && existingUser.role === 'ADMIN') {
    if (!existingUser.admin_profile) {
      await prisma.adminProfile.create({ data: { user_id: existingUser.id } });
    }
    return false;
  }

  const passwordHash = await bcrypt.hash(DEFAULT_ADMIN_PASSWORD, 10);

  if (existingUser) {
    await prisma.user.update({
      where: { id: existingUser.id },
      data: {
        role: 'ADMIN',
        password_hash: passwordHash
      }
    });
    if (!existingUser.admin_profile) {
      await prisma.adminProfile.create({ data: { user_id: existingUser.id } });
    }
  } else {
    await prisma.user.create({
      data: {
        full_name: 'Zamdey Admin',
        email: DEFAULT_ADMIN_EMAIL,
        password_hash: passwordHash,
        phone: '+237600000000',
        role: 'ADMIN',
        admin_profile: {
          create: {}
        }
      }
    });
  }

  console.log(`✅ Initial admin seeded: ${DEFAULT_ADMIN_EMAIL}`);
  return true;
};

module.exports = { ensureAdminSeeded };

// src/utils/prisma.js
const isDatabaseConfigured = () => {
  const url = process.env.DATABASE_URL;
  if (!url || !url.trim()) return false;
  if (/@HOST(?::\d+)?\/DATABASE\b/i.test(url)) return false;
  return true;
};

const createMockPrisma = () => {
  console.warn('[AI Studio] Database not connected — using mock');
  const noOp = {
    findMany: async () => [],
    findFirst: async () => null,
    findUnique: async () => null,
    create: async (d) => d?.data ?? {},
    update: async (d) => d?.data ?? {},
    updateMany: async () => ({ count: 0 }),
    upsert: async (d) => d?.create ?? d?.update ?? {},
    delete: async () => ({}),
    deleteMany: async () => ({ count: 0 }),
    count: async () => 0,
    aggregate: async () => ({ _sum: {}, _avg: {}, _count: 0, _min: {}, _max: {} }),
  };

  const mockProxy = new Proxy(
    {},
    {
      get: (target, prop) => {
        if (prop === 'isDatabaseConfigured') return isDatabaseConfigured;
        if (prop in target) return target[prop];
        if (prop === '$transaction') {
          return async (fnOrArr) =>
            typeof fnOrArr === 'function' ? fnOrArr(mockProxy) : Promise.all(fnOrArr);
        }
        if (prop === '$executeRawUnsafe' || prop === '$executeRaw') return async () => 0;
        if (prop === '$queryRawUnsafe' || prop === '$queryRaw') return async () => [];
        if (prop === '$connect' || prop === '$disconnect') return async () => {};
        return noOp;
      },
    }
  );
  return mockProxy;
};

const globalForPrisma = global;

let prisma;
try {
  if (!isDatabaseConfigured()) {
    prisma = createMockPrisma();
  } else {
    const { PrismaClient } = require('@prisma/client');
    prisma = globalForPrisma.prisma || new PrismaClient();
    if (process.env.NODE_ENV !== 'production') {
      globalForPrisma.prisma = prisma;
    }
  }
} catch {
  prisma = createMockPrisma();
}

prisma.isDatabaseConfigured = isDatabaseConfigured;

module.exports = prisma;
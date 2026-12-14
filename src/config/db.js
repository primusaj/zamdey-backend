// src/config/db.js
const { Pool } = require('pg');
require('dotenv').config();

let pool;
try {
  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl || !dbUrl.trim() || /@HOST(?::\d+)?\/DATABASE\b/i.test(dbUrl)) {
    throw new Error('DATABASE_URL not configured');
  }
  pool = new Pool({
    connectionString: dbUrl,
    ssl: {
      rejectUnauthorized: false // Required for Supabase/Cloud DBs
    }
  });
} catch {
  console.warn('[AI Studio] DB not connected — mock active');
  pool = {
    query: async () => ({ rows: [] }),
    connect: async () => ({ query: async () => ({ rows: [] }), release: () => {} }),
    end: async () => {}
  };
}

module.exports = pool;
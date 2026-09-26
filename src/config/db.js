// src/config/db.js
const { Pool } = require('pg');
require('dotenv').config();

// Connect to Supabase (or your local Postgres)
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: {
    rejectUnauthorized: false // Required for Supabase/Cloud DBs
  }
});

module.exports = pool;
const { Pool } = require('pg');
const { managedPoolOptions } = require('./managed-connection');

const db = new Pool(managedPoolOptions(process.env.DATABASE_URL, process.env));

db.on('error', err => {
  console.error('Unexpected DB pool error:', err);
});

module.exports = { db };

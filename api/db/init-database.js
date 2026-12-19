require('../../config/load-env').loadEnv();

const { db } = require('./config');
const {
  ensureCurrentMatchTable,
  ensureStorageTable,
} = require('../services/bot-storage-service');
const {
  ensureWorldCupPredictionTables,
} = require('../services/world-cup-predictions-service');
const { ensureMatchMediaTables } = require('../services/match-media-service');
const { ensureTwoNikeTable } = require('../routes/two-nikes');
const { ensureWebhookEventsTable } = require('../routes/webhook-events');
const {
  ensurePaymentSessionTable,
  ensurePaymentTables,
} = require('../routes/payments');
const {
  ensureZaloAnnouncementTables,
} = require('../routes/zalo-announcements');
const { ensureZaloGreetingsTable } = require('../routes/zalo-greetings');
const {
  ensureMatchPlayerUserIdColumn,
  ensureMatchResultColumns,
} = require('../routes/matches');

async function ensurePlayersAvatarColumn() {
  await db.query(
    'ALTER TABLE IF EXISTS players ADD COLUMN IF NOT EXISTS avatar TEXT'
  );
}

async function ensurePlayersZaloUserIdColumn() {
  await db.query(
    'ALTER TABLE IF EXISTS players ADD COLUMN IF NOT EXISTS zalo_user_id TEXT'
  );
  await db.query(
    'CREATE UNIQUE INDEX IF NOT EXISTS players_zalo_user_id_key ON players (zalo_user_id) WHERE zalo_user_id IS NOT NULL'
  );
}

/**
 * Verify Supabase connection.
 * Schema is managed directly in Supabase Dashboard (SQL Editor).
 */
async function initDatabase() {
  try {
    const result = await db.query('SELECT NOW() AS now');
    await ensurePlayersAvatarColumn();
    await ensurePlayersZaloUserIdColumn();
    await ensureMatchResultColumns();
    await ensureMatchPlayerUserIdColumn();
    await ensureStorageTable();
    await ensureCurrentMatchTable();
    await ensureWorldCupPredictionTables();
    await ensureMatchMediaTables();
    await ensureTwoNikeTable();
    await ensureWebhookEventsTable();
    await ensurePaymentTables();
    // Includes the public.payment_sessions archive and its RLS/grant rules.
    await ensurePaymentSessionTable();
    await ensureZaloAnnouncementTables();
    await ensureZaloGreetingsTable();
    console.log(
      '✅ Supabase connection successful. Server time:',
      result.rows[0].now
    );
    console.log('✅ Ensured players.avatar column exists');
    console.log('✅ Ensured players.zalo_user_id column exists');
    console.log('✅ Ensured match result columns exist');
    console.log('✅ Ensured match player user_id column exists');
    console.log('✅ Ensured storage table exists');
    console.log('✅ Ensured current_match table exists');
    console.log('✅ Ensured World Cup prediction tables exist');
    console.log('✅ Ensured match media tables exist');
    console.log('✅ Ensured 2nike table exists');
    console.log('✅ Ensured webhook event table exists');
    console.log(
      '✅ Ensured payment account and completed payment session tables exist'
    );
    console.log('✅ Ensured Zalo subscriber and announcement tables exist');
    console.log('✅ Ensured Zalo greeting table exists');
  } catch (err) {
    console.error('❌ Failed to connect to Supabase:', err);
    throw err;
  }
}

if (require.main === module) {
  initDatabase()
    .then(() => {
      console.log('🎉 Database connection verified!');
      process.exit(0);
    })
    .catch(() => process.exit(1));
}

module.exports = {
  initDatabase,
  ensurePlayersAvatarColumn,
  ensurePlayersZaloUserIdColumn,
};

const { db } = require('../db/config');
const {
  getSelectedVoteOption,
  isComingVoteOption,
} = require('../../shared/vote-options');

const CURRENT_MATCH_ROW_ID = 1;
const STORAGE_ROW_ID = 1;
const STORAGE_SELECT_COLUMNS = `
  bench,
  "teamA",
  "teamB",
  "team3A",
  "team3B",
  "team3C",
  manifest,
  san,
  tiensan,
  tiennuoc,
  "teamThua",
  "activeVote",
  "paymentSession",
  "completedPaymentMarker",
  "lastPaymentCodePrefix",
  "lastUpdated"
`;

function createDefaultBotStorage() {
  return {
    bench: [],
    teamA: [],
    teamB: [],
    team3A: [],
    team3B: [],
    team3C: [],
    manifest: null,
    san: null,
    tiensan: 0,
    tiennuoc: 0,
    teamThua: null,
    activeVote: null,
    paymentSession: null,
    completedPaymentMarker: null,
    lastPaymentCodePrefix: null,
    lastUpdated: null,
  };
}

function getCurrentVietnamTimestamp() {
  const vietnamOffset = 7 * 60;
  const localOffset = new Date().getTimezoneOffset();
  const now = new Date(Date.now() + (vietnamOffset + localOffset) * 60000);
  return now.toISOString().replace('Z', '+07:00');
}

function buildStoragePayload(payload, { touch = true } = {}) {
  return {
    ...createDefaultBotStorage(),
    ...payload,
    lastUpdated: touch
      ? getCurrentVietnamTimestamp()
      : (payload?.lastUpdated ?? null),
  };
}

function serializeJsonColumn(value) {
  return value == null ? null : JSON.stringify(value);
}

function storageRowToPayload(row) {
  if (!row) {
    return null;
  }

  return {
    ...createDefaultBotStorage(),
    bench: row.bench ?? [],
    teamA: row.teamA ?? [],
    teamB: row.teamB ?? [],
    team3A: row.team3A ?? [],
    team3B: row.team3B ?? [],
    team3C: row.team3C ?? [],
    manifest: row.manifest ?? null,
    san: row.san ?? null,
    tiensan: row.tiensan ?? 0,
    tiennuoc: row.tiennuoc ?? 0,
    teamThua: row.teamThua ?? null,
    activeVote: row.activeVote ?? null,
    paymentSession: row.paymentSession ?? null,
    completedPaymentMarker: row.completedPaymentMarker ?? null,
    lastPaymentCodePrefix: row.lastPaymentCodePrefix ?? null,
    lastUpdated: row.lastUpdated ?? null,
  };
}

const storageSchemaCache = new WeakMap();

function ensureStorageTable() {
  const query = db.query;
  const cached = storageSchemaCache.get(db);

  if (cached?.query === query) {
    return cached.promise;
  }

  const entry = { query, promise: ensureStorageTableUncached(query.bind(db)) };
  storageSchemaCache.set(db, entry);
  entry.promise.catch(() => {
    if (storageSchemaCache.get(db) === entry) {
      storageSchemaCache.delete(db);
    }
  });

  return entry.promise;
}

async function ensureStorageTableUncached(query) {
  await query(`
    CREATE TABLE IF NOT EXISTS storage (
      id SMALLINT PRIMARY KEY CHECK (id = 1),
      bench JSONB,
      "teamA" JSONB,
      "teamB" JSONB,
      "team3A" JSONB,
      "team3B" JSONB,
      "team3C" JSONB,
      manifest JSONB,
      san TEXT,
      tiensan INTEGER,
      tiennuoc INTEGER,
      "teamThua" TEXT,
      "activeVote" JSONB,
      "paymentSession" JSONB,
      "completedPaymentMarker" JSONB,
      "lastPaymentCodePrefix" TEXT,
      "lastUpdated" TEXT
    )
  `);

  await query('ALTER TABLE storage ADD COLUMN IF NOT EXISTS bench JSONB');
  await query('ALTER TABLE storage ADD COLUMN IF NOT EXISTS "teamA" JSONB');
  await query('ALTER TABLE storage ADD COLUMN IF NOT EXISTS "teamB" JSONB');
  await query('ALTER TABLE storage ADD COLUMN IF NOT EXISTS "team3A" JSONB');
  await query('ALTER TABLE storage ADD COLUMN IF NOT EXISTS "team3B" JSONB');
  await query('ALTER TABLE storage ADD COLUMN IF NOT EXISTS "team3C" JSONB');
  await query('ALTER TABLE storage ADD COLUMN IF NOT EXISTS manifest JSONB');
  await query('ALTER TABLE storage ADD COLUMN IF NOT EXISTS san TEXT');
  await query('ALTER TABLE storage ADD COLUMN IF NOT EXISTS tiensan INTEGER');
  await query('ALTER TABLE storage ADD COLUMN IF NOT EXISTS tiennuoc INTEGER');
  await query('ALTER TABLE storage ADD COLUMN IF NOT EXISTS "teamThua" TEXT');
  await query(
    'ALTER TABLE storage ADD COLUMN IF NOT EXISTS "activeVote" JSONB'
  );
  await query(
    'ALTER TABLE storage ADD COLUMN IF NOT EXISTS "paymentSession" JSONB'
  );
  await query(
    'ALTER TABLE storage ADD COLUMN IF NOT EXISTS "completedPaymentMarker" JSONB'
  );
  await query(
    'ALTER TABLE storage ADD COLUMN IF NOT EXISTS "lastPaymentCodePrefix" TEXT'
  );
  await query(
    'ALTER TABLE storage ADD COLUMN IF NOT EXISTS "lastUpdated" TEXT'
  );
}

async function readBotStorageFromDb() {
  await ensureStorageTable();
  const result = await db.query(
    `
      SELECT ${STORAGE_SELECT_COLUMNS}
      FROM storage
      WHERE id = $1
    `,
    [STORAGE_ROW_ID]
  );

  return storageRowToPayload(result.rows[0]);
}

function createStateConflict() {
  return Object.assign(new Error('Bot storage changed.'), {
    code: 'STATE_CONFLICT',
    statusCode: 409,
  });
}

function countComingVotes(votes) {
  return Object.values(votes || {}).filter(voter =>
    isComingVoteOption(getSelectedVoteOption(voter))
  ).length;
}

function mergeActiveVotePatch(currentVote, patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw new TypeError('Bot storage active-vote patch is invalid.');
  }

  const hasQuestion = patch.question != null;
  const hasVote = patch.vote != null;

  if (!hasQuestion && !hasVote) {
    throw new TypeError('Bot storage active-vote patch is empty.');
  }

  let next = { ...(currentVote || {}) };

  if (hasQuestion) {
    const question = String(patch.question ?? '').trim();

    if (!question) {
      throw new TypeError('Bot storage poll question is invalid.');
    }

    next.question = question;
  }

  if (hasVote) {
    const vote = patch.vote;

    if (
      typeof vote !== 'object' ||
      Array.isArray(vote) ||
      typeof vote.key !== 'string' ||
      !vote.key
    ) {
      throw new TypeError('Bot storage vote patch is invalid.');
    }

    const hasValue = Object.hasOwn(vote, 'value');
    const hasFields = Object.hasOwn(vote, 'patch');

    if (hasValue === hasFields) {
      throw new TypeError('Bot storage vote patch must set value or patch.');
    }

    if (
      hasValue &&
      vote.value != null &&
      (typeof vote.value !== 'object' || Array.isArray(vote.value))
    ) {
      throw new TypeError('Bot storage vote value is invalid.');
    }

    if (
      hasFields &&
      (!vote.patch ||
        typeof vote.patch !== 'object' ||
        Array.isArray(vote.patch))
    ) {
      throw new TypeError('Bot storage vote field patch is invalid.');
    }

    const votes = { ...(next.votes || {}) };
    if (hasFields) {
      if (!Object.hasOwn(votes, vote.key)) {
        throw createStateConflict();
      }

      votes[vote.key] = { ...votes[vote.key], ...vote.patch };
    } else if (vote.value == null) {
      delete votes[vote.key];
    } else {
      votes[vote.key] = vote.value;
    }

    next = {
      ...next,
      votes,
      totalVoters: countComingVotes(votes),
    };
  }

  return next;
}

async function writeBotStorageToDb(
  storage,
  queryable = db,
  {
    writePaymentSession = false,
    writeCompletedPaymentMarker = false,
    writeLastPaymentCodePrefix = false,
  } = {}
) {
  if (queryable === db) {
    await ensureStorageTable();
  }
  const result = await queryable.query(
    `
      INSERT INTO storage (
        id,
        bench,
        "teamA",
        "teamB",
        "team3A",
        "team3B",
        "team3C",
        manifest,
        san,
        tiensan,
        tiennuoc,
        "teamThua",
        "activeVote",
        "paymentSession",
        "completedPaymentMarker",
        "lastPaymentCodePrefix",
        "lastUpdated"
      )
      VALUES (
        $1,
        $2::jsonb,
        $3::jsonb,
        $4::jsonb,
        $5::jsonb,
        $6::jsonb,
        $7::jsonb,
        $8::jsonb,
        $9,
        $10,
        $11,
        $12,
        $13::jsonb,
        $14::jsonb,
        $15::jsonb,
        $16,
        $17
      )
      ON CONFLICT (id)
      DO UPDATE SET
        bench = EXCLUDED.bench,
        "teamA" = EXCLUDED."teamA",
        "teamB" = EXCLUDED."teamB",
        "team3A" = EXCLUDED."team3A",
        "team3B" = EXCLUDED."team3B",
        "team3C" = EXCLUDED."team3C",
        manifest = EXCLUDED.manifest,
        san = EXCLUDED.san,
        tiensan = EXCLUDED.tiensan,
        tiennuoc = EXCLUDED.tiennuoc,
        "teamThua" = EXCLUDED."teamThua",
        "activeVote" = EXCLUDED."activeVote",
        "paymentSession" = CASE
          WHEN $18 THEN EXCLUDED."paymentSession"
          ELSE storage."paymentSession"
        END,
        "completedPaymentMarker" = CASE
          WHEN $19 THEN EXCLUDED."completedPaymentMarker"
          ELSE storage."completedPaymentMarker"
        END,
        "lastPaymentCodePrefix" = CASE
          WHEN $20 THEN EXCLUDED."lastPaymentCodePrefix"
          ELSE storage."lastPaymentCodePrefix"
        END,
        "lastUpdated" = EXCLUDED."lastUpdated"
      RETURNING ${STORAGE_SELECT_COLUMNS}
    `,
    [
      STORAGE_ROW_ID,
      serializeJsonColumn(storage.bench),
      serializeJsonColumn(storage.teamA),
      serializeJsonColumn(storage.teamB),
      serializeJsonColumn(storage.team3A),
      serializeJsonColumn(storage.team3B),
      serializeJsonColumn(storage.team3C),
      serializeJsonColumn(storage.manifest),
      storage.san ?? null,
      storage.tiensan ?? null,
      storage.tiennuoc ?? null,
      storage.teamThua ?? null,
      serializeJsonColumn(storage.activeVote),
      serializeJsonColumn(storage.paymentSession),
      serializeJsonColumn(storage.completedPaymentMarker),
      storage.lastPaymentCodePrefix ?? null,
      storage.lastUpdated ?? null,
      writePaymentSession,
      writeCompletedPaymentMarker,
      writeLastPaymentCodePrefix,
    ]
  );

  return storageRowToPayload(result.rows[0]);
}

async function ensureCurrentMatchTable() {
  await db.query(`
    CREATE TABLE IF NOT EXISTS current_match (
      id SMALLINT PRIMARY KEY CHECK (id = 1),
      active_vote JSONB,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
}

async function updateActiveVoteInDb(activeVote, lastUpdated, queryable = db) {
  await queryable.query(
    `
      UPDATE storage
      SET
        "activeVote" = $2::jsonb,
        "lastUpdated" = $3
      WHERE id = $1
    `,
    [STORAGE_ROW_ID, serializeJsonColumn(activeVote), lastUpdated ?? null]
  );
}

async function writeActiveVoteToDb(activeVote, queryable = db) {
  if (queryable === db) {
    await ensureCurrentMatchTable();
  }
  await queryable.query(
    `
      INSERT INTO current_match (id, active_vote, updated_at)
      VALUES ($1, $2::jsonb, NOW())
      ON CONFLICT (id)
      DO UPDATE SET
        active_vote = EXCLUDED.active_vote,
        updated_at = NOW()
    `,
    [CURRENT_MATCH_ROW_ID, JSON.stringify(activeVote)]
  );
}

function requireStorageDatabase() {
  if (!process.env.DATABASE_URL?.trim()) {
    const error = new Error('DATABASE_URL is required for bot storage');
    error.code = 'DATABASE_NOT_CONFIGURED';
    console.error('[storage]', error.message);
    throw error;
  }
}

async function readBotStorage() {
  requireStorageDatabase();
  return (await readBotStorageFromDb()) ?? createDefaultBotStorage();
}

async function writeBotStorage(payload) {
  requireStorageDatabase();
  const storagePayload = { ...payload };
  const clearPaymentSession = storagePayload.clearPaymentSession === true;
  const writeCompletedPaymentMarker = Object.hasOwn(
    payload || {},
    'completedPaymentMarker'
  );
  const writeLastPaymentCodePrefix = Object.hasOwn(
    payload || {},
    'lastPaymentCodePrefix'
  );
  delete storagePayload.clearPaymentSession;
  delete storagePayload.expectedActiveVoteId;
  delete storagePayload.vote;
  delete storagePayload.question;
  const expectedActiveVoteId = payload?.expectedActiveVoteId;

  if (expectedActiveVoteId == null) {
    const toSave = buildStoragePayload(storagePayload);
    await writeBotStorageToDb(toSave, db, {
      writePaymentSession: clearPaymentSession,
      writeCompletedPaymentMarker,
      writeLastPaymentCodePrefix,
    });
    try {
      await writeActiveVoteToDb(toSave.activeVote ?? null);
    } catch (error) {
      console.error('❌ Failed to save activeVote to current_match:', error);
    }
    return toSave;
  }

  await ensureStorageTable();
  await ensureCurrentMatchTable();
  const client = await db.connect();

  try {
    await client.query('BEGIN');
    const result = await client.query(
      `
        SELECT ${STORAGE_SELECT_COLUMNS}
        FROM storage
        WHERE id = $1
        FOR UPDATE
      `,
      [STORAGE_ROW_ID]
    );
    const current = storageRowToPayload(result.rows[0]);

    if (
      String(current?.activeVote?.id ?? '') !== String(expectedActiveVoteId)
    ) {
      throw createStateConflict();
    }

    const activeVote = mergeActiveVotePatch(current.activeVote, {
      question: payload.question,
      vote: payload.vote,
    });
    const toSave = buildStoragePayload({ ...current, activeVote });

    await updateActiveVoteInDb(toSave.activeVote, toSave.lastUpdated, client);
    await writeActiveVoteToDb(toSave.activeVote ?? null, client);
    await client.query('COMMIT');

    return toSave;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      /* Keep the original storage error. */
    }
    throw error;
  } finally {
    client.release();
  }
}

async function updatePaymentSession(mutator) {
  requireStorageDatabase();

  if (typeof mutator !== 'function') {
    throw new TypeError('Payment session mutator must be a function.');
  }

  await ensureStorageTable();
  const client = await db.connect();

  try {
    await client.query('BEGIN');
    const result = await client.query(
      `
        SELECT ${STORAGE_SELECT_COLUMNS}
        FROM storage
        WHERE id = $1
        FOR UPDATE
      `,
      [STORAGE_ROW_ID]
    );
    const current = storageRowToPayload(result.rows[0]);
    const outcome = await mutator(current.paymentSession ?? null, current, {
      client,
    });
    const session =
      outcome && Object.hasOwn(outcome, 'session') ? outcome.session : outcome;
    const hasCompletedPaymentMarker =
      outcome &&
      Object.hasOwn(outcome, 'completedPaymentMarker') &&
      outcome.completedPaymentMarker !== undefined;
    const completedPaymentMarker = hasCompletedPaymentMarker
      ? outcome.completedPaymentMarker
      : current.completedPaymentMarker;
    const hasLastPaymentCodePrefix =
      outcome &&
      Object.hasOwn(outcome, 'lastPaymentCodePrefix') &&
      outcome.lastPaymentCodePrefix !== undefined;
    const lastPaymentCodePrefix = hasLastPaymentCodePrefix
      ? outcome.lastPaymentCodePrefix
      : current.lastPaymentCodePrefix;
    const extra = outcome?.result ?? null;
    const lastUpdated = getCurrentVietnamTimestamp();

    await client.query(
      `
        UPDATE storage
        SET
          "paymentSession" = $2::jsonb,
          "completedPaymentMarker" = CASE
            WHEN $4 THEN $3::jsonb
            ELSE storage."completedPaymentMarker"
          END,
          "lastPaymentCodePrefix" = CASE
            WHEN $6 THEN $5
            ELSE storage."lastPaymentCodePrefix"
          END,
          "lastUpdated" = $7
        WHERE id = $1
      `,
      [
        STORAGE_ROW_ID,
        serializeJsonColumn(session),
        serializeJsonColumn(completedPaymentMarker),
        hasCompletedPaymentMarker,
        lastPaymentCodePrefix,
        hasLastPaymentCodePrefix,
        lastUpdated,
      ]
    );
    await client.query('COMMIT');

    return {
      session: session ?? null,
      completedPaymentMarker,
      lastPaymentCodePrefix,
      result: extra,
      lastUpdated,
    };
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      /* Keep the original storage error. */
    }
    throw error;
  } finally {
    client.release();
  }
}

async function writePaymentSession(session) {
  const saved = await updatePaymentSession(() => ({ session }));
  return saved.session;
}

async function resetBotStorage() {
  requireStorageDatabase();
  const defaultStorage = createDefaultBotStorage();
  await writeBotStorageToDb(defaultStorage, db, {
    writePaymentSession: true,
    writeCompletedPaymentMarker: true,
  });
  try {
    await writeActiveVoteToDb(null);
  } catch (error) {
    console.error('❌ Failed to clear activeVote in current_match:', error);
  }
  return defaultStorage;
}

async function syncBotStorageFromVote() {
  const storage = await readBotStorage();
  const activeVote = storage.activeVote;

  if (!activeVote) {
    return {
      ok: false,
      statusCode: 400,
      body: { error: 'NO_ACTIVE_VOTE' },
    };
  }

  const benchMap = new Map(storage.bench || []);
  const voters = Object.values(activeVote.votes || {});
  let addedCount = 0;
  let skippedCount = 0;
  const addedNames = [];
  const skippedNames = [];

  voters.forEach(voter => {
    const userId = voter.id;
    const userName = voter.name;
    const voteOption = getSelectedVoteOption(voter);

    if (!isComingVoteOption(voteOption)) return;

    if (benchMap.has(userId)) {
      skippedCount++;
      skippedNames.push(userName);
    } else {
      benchMap.set(userId, { name: userName, userId });
      addedCount++;
      addedNames.push(userName);
    }

    if (voteOption >= 2) {
      const friendsCount = voteOption - 1;
      for (let i = 1; i <= friendsCount; i++) {
        const friendName = `${userName} ${i}`;
        const friendId = `${userId}_friend_${i}`;
        if (benchMap.has(friendId)) {
          skippedCount++;
          skippedNames.push(friendName);
        } else {
          benchMap.set(friendId, { name: friendName });
          addedCount++;
          addedNames.push(friendName);
        }
      }
    }
  });

  storage.bench = Array.from(benchMap.entries());
  storage.lastUpdated = getCurrentVietnamTimestamp();
  await writeBotStorage(storage);

  return {
    ok: true,
    statusCode: 200,
    body: {
      ok: true,
      addedCount,
      skippedCount,
      addedNames,
      skippedNames,
      storage,
    },
  };
}

module.exports = {
  createDefaultBotStorage,
  ensureStorageTable,
  ensureCurrentMatchTable,
  readBotStorage,
  writeBotStorage,
  updatePaymentSession,
  writePaymentSession,
  resetBotStorage,
  syncBotStorageFromVote,
};

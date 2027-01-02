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
  "customFees",
  "activeVote",
  "paymentSession",
  "completedPaymentMarker",
  "lastPaymentCodePrefix",
  "lastUpdated"
`;

const STORAGE_PATCH_FIELDS = Object.freeze({
  bench: Object.freeze({ column: 'bench', json: true }),
  teamA: Object.freeze({ column: '"teamA"', json: true }),
  teamB: Object.freeze({ column: '"teamB"', json: true }),
  team3A: Object.freeze({ column: '"team3A"', json: true }),
  team3B: Object.freeze({ column: '"team3B"', json: true }),
  team3C: Object.freeze({ column: '"team3C"', json: true }),
  manifest: Object.freeze({ column: 'manifest', json: true }),
  san: Object.freeze({ column: 'san', json: false }),
  tiensan: Object.freeze({ column: 'tiensan', json: false }),
  tiennuoc: Object.freeze({ column: 'tiennuoc', json: false }),
  teamThua: Object.freeze({ column: '"teamThua"', json: false }),
  customFees: Object.freeze({ column: '"customFees"', json: true }),
  activeVote: Object.freeze({ column: '"activeVote"', json: true }),
  completedPaymentMarker: Object.freeze({
    column: '"completedPaymentMarker"',
    json: true,
  }),
  lastPaymentCodePrefix: Object.freeze({
    column: '"lastPaymentCodePrefix"',
    json: false,
  }),
});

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
    customFees: null,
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
    customFees: row.customFees ?? null,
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
      "customFees" JSONB,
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
    'ALTER TABLE storage ADD COLUMN IF NOT EXISTS "customFees" JSONB'
  );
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

function stableSerialize(value) {
  if (value === undefined || value === null) {
    return 'null';
  }

  if (Array.isArray(value)) {
    return `[${value.map(item => stableSerialize(item)).join(',')}]`;
  }

  if (typeof value === 'object') {
    const keys = Object.keys(value)
      .filter(key => value[key] !== undefined)
      .sort();
    return `{${keys
      .map(key => `${JSON.stringify(key)}:${stableSerialize(value[key])}`)
      .join(',')}}`;
  }

  return JSON.stringify(value);
}

function assertExpectedStorageState(current, payload) {
  if (
    Object.hasOwn(payload, 'expectedLastUpdated') &&
    payload.expectedLastUpdated !== undefined &&
    (current.lastUpdated ?? null) !== (payload.expectedLastUpdated ?? null)
  ) {
    throw createStateConflict();
  }

  const expectedState = payload?.expectedState;
  if (
    expectedState &&
    typeof expectedState === 'object' &&
    !Array.isArray(expectedState)
  ) {
    for (const [key, expectedValue] of Object.entries(expectedState)) {
      if (
        !Object.hasOwn(STORAGE_PATCH_FIELDS, key) &&
        key !== 'paymentSession'
      ) {
        continue;
      }

      if (
        stableSerialize(current[key] ?? null) !==
        stableSerialize(expectedValue ?? null)
      ) {
        throw createStateConflict();
      }
    }
  }
}

async function patchBotStorageInDb(payload) {
  const clearPaymentSession = payload?.clearPaymentSession === true;
  const hasActiveVote = Object.hasOwn(payload || {}, 'activeVote');

  await ensureStorageTable();
  if (hasActiveVote) {
    await ensureCurrentMatchTable();
  }

  const client = await db.connect();

  try {
    await client.query('BEGIN');
    await client.query(
      `
        INSERT INTO storage (id)
        VALUES ($1)
        ON CONFLICT (id) DO NOTHING
      `,
      [STORAGE_ROW_ID]
    );
    const result = await client.query(
      `
        SELECT ${STORAGE_SELECT_COLUMNS}
        FROM storage
        WHERE id = $1
        FOR UPDATE
      `,
      [STORAGE_ROW_ID]
    );
    const current =
      storageRowToPayload(result.rows[0]) ?? createDefaultBotStorage();

    assertExpectedStorageState(current, payload || {});

    const setClauses = [];
    const values = [STORAGE_ROW_ID];
    let paramIndex = 2;

    for (const [key, meta] of Object.entries(STORAGE_PATCH_FIELDS)) {
      if (!Object.hasOwn(payload || {}, key)) {
        continue;
      }

      const rawValue = payload[key];
      if (meta.json) {
        setClauses.push(`${meta.column} = $${paramIndex}::jsonb`);
        values.push(serializeJsonColumn(rawValue));
      } else {
        setClauses.push(`${meta.column} = $${paramIndex}`);
        values.push(rawValue ?? null);
      }
      paramIndex += 1;
    }

    if (clearPaymentSession) {
      setClauses.push('"paymentSession" = NULL');
    }

    const lastUpdated = getCurrentVietnamTimestamp();
    setClauses.push(`"lastUpdated" = $${paramIndex}`);
    values.push(lastUpdated);

    const updated = await client.query(
      `
        UPDATE storage
        SET ${setClauses.join(', ')}
        WHERE id = $1
        RETURNING ${STORAGE_SELECT_COLUMNS}
      `,
      values
    );
    const saved =
      storageRowToPayload(updated.rows[0]) ??
      buildStoragePayload(
        { ...current, ...payload, lastUpdated },
        { touch: false }
      );

    if (hasActiveVote) {
      await writeActiveVoteToDb(saved.activeVote ?? null, client);
    }

    await client.query('COMMIT');
    return saved;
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
    writeCustomFees = false,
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
        "lastUpdated",
        "customFees"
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
        $17,
        $21::jsonb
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
        "customFees" = CASE
          WHEN $22 THEN EXCLUDED."customFees"
          ELSE storage."customFees"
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
      serializeJsonColumn(storage.customFees),
      writeCustomFees,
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
  const expectedActiveVoteId = payload?.expectedActiveVoteId;

  if (expectedActiveVoteId == null && payload?.patch === true) {
    return patchBotStorageInDb(payload);
  }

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
  delete storagePayload.expectedLastUpdated;
  delete storagePayload.expectedState;
  delete storagePayload.patch;
  delete storagePayload.vote;
  delete storagePayload.question;

  if (expectedActiveVoteId == null) {
    const toSave = buildStoragePayload(storagePayload);
    await writeBotStorageToDb(toSave, db, {
      writePaymentSession: clearPaymentSession,
      writeCompletedPaymentMarker,
      writeLastPaymentCodePrefix,
      writeCustomFees: Object.hasOwn(payload || {}, 'customFees'),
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
      !current?.activeVote ||
      String(current.activeVote.id ?? '') !== String(expectedActiveVoteId)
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
  const saved = await writeBotStorageToDb(defaultStorage, db, {
    writePaymentSession: false,
    writeCompletedPaymentMarker: true,
    writeCustomFees: true,
  });
  try {
    await writeActiveVoteToDb(null);
  } catch (error) {
    console.error('❌ Failed to clear activeVote in current_match:', error);
  }
  return saved ?? defaultStorage;
}

async function syncBotStorageFromVote() {
  requireStorageDatabase();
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
    const storage =
      storageRowToPayload(result.rows[0]) ?? createDefaultBotStorage();
    const activeVote = storage.activeVote;

    if (!activeVote) {
      await client.query('COMMIT');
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

    const nextBench = Array.from(benchMap.entries());
    const lastUpdated = getCurrentVietnamTimestamp();
    const updated = await client.query(
      `
        UPDATE storage
        SET
          bench = $2::jsonb,
          "lastUpdated" = $3
        WHERE id = $1
        RETURNING ${STORAGE_SELECT_COLUMNS}
      `,
      [STORAGE_ROW_ID, serializeJsonColumn(nextBench), lastUpdated]
    );
    await client.query('COMMIT');

    const savedStorage = storageRowToPayload(updated.rows[0]) ?? {
      ...storage,
      bench: nextBench,
      lastUpdated,
    };

    return {
      ok: true,
      statusCode: 200,
      body: {
        ok: true,
        addedCount,
        skippedCount,
        addedNames,
        skippedNames,
        storage: savedStorage,
      },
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

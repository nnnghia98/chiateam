const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { db } = require('../db/config');

const temporaryDirectory = fs.mkdtempSync(
  path.join(os.tmpdir(), 'chiateam-bot-storage-')
);
process.env.BOT_STATE_FILE = path.join(temporaryDirectory, 'storage.json');
delete process.env.DATABASE_URL;

const {
  readBotStorage,
  updatePaymentSession,
  writeBotStorage,
  resetBotStorage,
} = require('./bot-storage-service');

test.after(() => {
  fs.rmSync(temporaryDirectory, { recursive: true, force: true });
});

test('bot storage requires DATABASE_URL for read, write, and reset', async t => {
  const originalError = console.error;
  const logs = [];
  console.error = (...args) => logs.push(args.join(' '));
  t.after(() => {
    console.error = originalError;
  });
  for (const value of [undefined, '   ']) {
    if (value === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = value;
    for (const operation of [
      readBotStorage,
      () => writeBotStorage({ san: 'Sân số 8' }),
      resetBotStorage,
    ]) {
      await assert.rejects(
        operation,
        error => error.code === 'DATABASE_NOT_CONFIGURED'
      );
    }
  }
  delete process.env.DATABASE_URL;
  assert.equal(logs.length, 6);
  assert.ok(logs.every(message => message.includes('DATABASE_URL')));
  assert.equal(fs.existsSync(process.env.BOT_STATE_FILE), false);
});

test('database storage never reads, writes, or resets a legacy storage file', async t => {
  const originalQuery = db.query;
  process.env.DATABASE_URL = 'postgres://storage-test';
  const legacy = JSON.stringify({ san: 'Legacy venue' });
  fs.writeFileSync(process.env.BOT_STATE_FILE, legacy);
  let row = null;
  let fail = false;
  db.query = async statement => {
    const sql = String(statement);
    if (fail) throw new Error('database unavailable');
    if (sql.includes('FROM storage')) return { rows: row ? [row] : [] };
    return { rows: [] };
  };
  t.after(() => {
    db.query = originalQuery;
    delete process.env.DATABASE_URL;
  });
  assert.equal((await readBotStorage()).san, null);
  row = { san: 'Database venue' };
  assert.equal((await readBotStorage()).san, 'Database venue');
  await writeBotStorage({ san: 'New venue' });
  await resetBotStorage();
  assert.equal(fs.readFileSync(process.env.BOT_STATE_FILE, 'utf8'), legacy);
  fail = true;
  for (const operation of [
    readBotStorage,
    () => writeBotStorage({}),
    resetBotStorage,
  ]) {
    await assert.rejects(operation, /database unavailable/);
  }
  assert.equal(fs.readFileSync(process.env.BOT_STATE_FILE, 'utf8'), legacy);
});

test('database storage writes the venue text column', async t => {
  const originalQuery = db.query;
  const queries = [];
  process.env.DATABASE_URL = 'postgres://storage-test';
  db.query = async (statement, values = []) => {
    const sql = String(statement);
    queries.push({ sql, values });

    if (sql.includes('INSERT INTO storage')) {
      return { rows: [{ san: values[8] }] };
    }

    return { rows: [] };
  };
  t.after(() => {
    db.query = originalQuery;
    delete process.env.DATABASE_URL;
  });

  await writeBotStorage({ san: 'Sân số 9' });

  const insert = queries.find(({ sql }) => sql.includes('INSERT INTO storage'));
  assert.ok(insert);
  assert.match(insert.sql, /manifest,\s+san,\s+tiensan/);
  assert.equal(insert.values[8], 'Sân số 9');
});

function createLockedStorageClient({ activeVote, row = {}, queries }) {
  const lockedRow = { activeVote, ...row };
  return {
    async query(statement, values = []) {
      const sql = String(statement);
      queries.push({ sql, values, client: true });
      if (sql.includes('FROM storage')) {
        return { rows: [lockedRow] };
      }
      return { rows: [] };
    },
    release() {
      queries.push({ sql: 'RELEASE', values: [], client: true });
    },
  };
}

test('guarded storage write rejects a replaced poll without writing', async t => {
  const originalConnect = db.connect;
  const originalQuery = db.query;
  process.env.DATABASE_URL = 'postgres://storage-test';
  const queries = [];
  const client = createLockedStorageClient({
    activeVote: { id: 'poll-2', question: 'New poll', votes: {} },
    queries,
  });
  db.query = async (statement, values = []) => {
    queries.push({ sql: String(statement), values, client: false });
    return { rows: [] };
  };
  db.connect = async () => client;
  t.after(() => {
    db.connect = originalConnect;
    db.query = originalQuery;
    delete process.env.DATABASE_URL;
  });

  await assert.rejects(
    writeBotStorage({
      expectedActiveVoteId: 'poll-1',
      vote: {
        key: 'zalo:user-1',
        value: { id: 'user-1', name: 'Nghia', choice: '1', options: [1] },
      },
      activeVote: { id: 'poll-1', question: 'Old poll', votes: {} },
    }),
    error => error.code === 'STATE_CONFLICT' && error.statusCode === 409
  );

  assert.ok(queries.some(entry => entry.client && entry.sql === 'BEGIN'));
  assert.ok(queries.some(entry => entry.client && entry.sql === 'ROLLBACK'));
  assert.ok(queries.some(entry => entry.client && entry.sql === 'RELEASE'));
  assert.equal(
    queries.some(
      entry =>
        entry.client &&
        (entry.sql.includes('INSERT INTO storage') ||
          entry.sql.includes('UPDATE storage'))
    ),
    false
  );
});

test('guarded storage write merges the voter into the locked poll', async t => {
  const originalConnect = db.connect;
  const originalQuery = db.query;
  process.env.DATABASE_URL = 'postgres://storage-test';
  const queries = [];
  const currentVote = {
    id: 'poll-1',
    platform: 'telegram',
    question: 'Old poll',
    options: ['0', '1'],
    totalVoters: 1,
    votes: {
      other: {
        id: 'other',
        platform: 'telegram',
        name: 'Lan',
        choice: '1',
        optionIndex: 1,
        options: [1],
      },
    },
  };
  const client = createLockedStorageClient({
    activeVote: currentVote,
    queries,
  });
  db.query = async (statement, values = []) => {
    queries.push({ sql: String(statement), values, client: false });
    return { rows: [] };
  };
  db.connect = async () => client;
  t.after(() => {
    db.connect = originalConnect;
    db.query = originalQuery;
    delete process.env.DATABASE_URL;
  });

  await writeBotStorage({
    expectedActiveVoteId: 'poll-1',
    vote: {
      key: 'zalo:user-1',
      value: {
        id: 'user-1',
        platform: 'zalo',
        name: 'Nghia',
        choice: '1',
        optionIndex: 1,
        options: [1],
      },
    },
    activeVote: {
      id: 'poll-1',
      question: 'Old poll',
      options: ['0', '1'],
      votes: {
        'zalo:user-1': {
          id: 'user-1',
          platform: 'zalo',
          name: 'Nghia',
          choice: '1',
          optionIndex: 1,
          options: [1],
        },
      },
    },
  });

  const update = queries.find(
    entry => entry.client && entry.sql.includes('UPDATE storage')
  );
  assert.ok(update);
  const savedVote = JSON.parse(update.values[1]);
  assert.deepEqual(Object.keys(savedVote.votes).sort(), [
    'other',
    'zalo:user-1',
  ]);
  assert.equal(savedVote.totalVoters, 2);

  const mirror = queries.find(
    entry => entry.client && entry.sql.includes('INSERT INTO current_match')
  );
  assert.ok(mirror);
  const mirroredVote = JSON.parse(mirror.values[1]);
  assert.deepEqual(Object.keys(mirroredVote.votes).sort(), [
    'other',
    'zalo:user-1',
  ]);
  assert.ok(queries.some(entry => entry.client && entry.sql === 'COMMIT'));
});

test('guarded storage write leaves concurrent bench and venue untouched', async t => {
  const originalConnect = db.connect;
  const originalQuery = db.query;
  process.env.DATABASE_URL = 'postgres://storage-test';
  const queries = [];
  const locked = {
    bench: [['member-1', { name: 'Lan' }]],
    teamA: [['member-1', { name: 'Lan' }]],
    teamB: [],
    team3A: [],
    team3B: [],
    team3C: [],
    manifest: null,
    san: 'Locked venue',
    tiensan: 100000,
    tiennuoc: 50000,
    teamThua: null,
  };
  const client = createLockedStorageClient({
    activeVote: {
      id: 'poll-1',
      question: 'Old poll',
      options: ['0', '1'],
      votes: {},
    },
    row: locked,
    queries,
  });
  db.query = async (statement, values = []) => {
    queries.push({ sql: String(statement), values, client: false });
    return { rows: [] };
  };
  db.connect = async () => client;
  t.after(() => {
    db.connect = originalConnect;
    db.query = originalQuery;
    delete process.env.DATABASE_URL;
  });

  const saved = await writeBotStorage({
    expectedActiveVoteId: 'poll-1',
    vote: {
      key: 'zalo:user-1',
      value: {
        id: 'user-1',
        platform: 'zalo',
        name: 'Nghia',
        choice: '1',
        optionIndex: 1,
        options: [1],
      },
    },
    bench: [],
    teamA: [],
    san: 'Stale venue',
    activeVote: {
      id: 'poll-1',
      question: 'Old poll',
      options: ['0', '1'],
      votes: {},
    },
  });

  const update = queries.find(
    entry => entry.client && entry.sql.includes('UPDATE storage')
  );
  assert.ok(update);
  assert.match(update.sql, /"activeVote"/);
  assert.match(update.sql, /"lastUpdated"/);
  assert.doesNotMatch(update.sql, /bench|"teamA"|"san"/);

  const savedVote = JSON.parse(update.values[1]);
  assert.deepEqual(Object.keys(savedVote.votes), ['zalo:user-1']);
  assert.deepEqual(saved.bench, locked.bench);
  assert.equal(saved.san, 'Locked venue');
  assert.deepEqual(saved.teamA, locked.teamA);
});

function isStorageSchemaQuery(sql) {
  return (
    sql.includes('CREATE TABLE IF NOT EXISTS storage') ||
    sql.includes('ALTER TABLE storage')
  );
}

test('storage schema DDL runs once per db query function', async t => {
  const originalQuery = db.query;
  process.env.DATABASE_URL = 'postgres://storage-test';
  let ddl = 0;
  db.query = async statement => {
    const sql = String(statement);
    if (isStorageSchemaQuery(sql)) ddl += 1;
    if (sql.includes('SELECT') && sql.includes('FROM storage')) {
      return { rows: [] };
    }
    return { rows: [] };
  };
  t.after(() => {
    db.query = originalQuery;
    delete process.env.DATABASE_URL;
  });

  await readBotStorage();
  const ddlAfterFirstRead = ddl;
  assert.ok(ddlAfterFirstRead > 0);

  await readBotStorage();
  await writeBotStorage({ san: 'Venue' });
  await writeBotStorage({ san: 'Venue 2' });

  assert.equal(ddl, ddlAfterFirstRead);
});

test('failed storage schema initialization retries on the next call', async t => {
  const originalQuery = db.query;
  process.env.DATABASE_URL = 'postgres://storage-test';
  let fail = true;
  let ddl = 0;
  db.query = async statement => {
    const sql = String(statement);
    if (isStorageSchemaQuery(sql)) {
      ddl += 1;
      if (fail && sql.includes('CREATE TABLE IF NOT EXISTS storage')) {
        throw new Error('schema failed');
      }
    }
    if (sql.includes('SELECT') && sql.includes('FROM storage')) {
      return { rows: [] };
    }
    return { rows: [] };
  };
  t.after(() => {
    db.query = originalQuery;
    delete process.env.DATABASE_URL;
  });

  await assert.rejects(readBotStorage(), /schema failed/);
  const ddlAfterFailure = ddl;
  assert.equal(ddlAfterFailure, 1);

  fail = false;
  const state = await readBotStorage();
  assert.equal(state.san, null);
  assert.ok(ddl > ddlAfterFailure);
});

test('guarded storage write updates only the poll question', async t => {
  const originalConnect = db.connect;
  const originalQuery = db.query;
  process.env.DATABASE_URL = 'postgres://storage-test';
  const queries = [];
  const locked = {
    bench: [['member-1', { name: 'Lan' }]],
    teamA: [['member-1', { name: 'Lan' }]],
    teamB: [],
    team3A: [],
    team3B: [],
    team3C: [],
    manifest: null,
    san: 'Locked venue',
    tiensan: 100000,
    tiennuoc: 50000,
    teamThua: null,
  };
  const currentVote = {
    id: 'poll-1',
    platform: 'telegram',
    question: 'Old question',
    options: ['0', '1'],
    totalVoters: 1,
    votes: {
      'telegram:1': {
        id: 'telegram:1',
        platform: 'telegram',
        name: 'Lan',
        choice: '1',
        optionIndex: 1,
        options: [1],
      },
    },
  };
  const client = createLockedStorageClient({
    activeVote: currentVote,
    row: locked,
    queries,
  });
  db.query = async (statement, values = []) => {
    queries.push({ sql: String(statement), values, client: false });
    return { rows: [] };
  };
  db.connect = async () => client;
  t.after(() => {
    db.connect = originalConnect;
    db.query = originalQuery;
    delete process.env.DATABASE_URL;
  });

  const saved = await writeBotStorage({
    expectedActiveVoteId: 'poll-1',
    question: 'New question',
    activeVote: { ...currentVote, question: 'New question' },
  });

  const update = queries.find(
    entry => entry.client && entry.sql.includes('UPDATE storage')
  );
  assert.ok(update);
  assert.doesNotMatch(update.sql, /bench|"teamA"|"san"/);
  const savedVote = JSON.parse(update.values[1]);
  assert.equal(savedVote.question, 'New question');
  assert.equal(savedVote.votes['telegram:1'].name, 'Lan');
  assert.equal(savedVote.totalVoters, 1);
  assert.deepEqual(saved.bench, locked.bench);
  assert.equal(saved.san, 'Locked venue');
});

async function attemptGuardedVote({
  lockedVote,
  lockedRow = {},
  vote,
  activeVote,
}) {
  const originalConnect = db.connect;
  const originalQuery = db.query;
  process.env.DATABASE_URL = 'postgres://storage-test';
  const queries = [];
  const client = createLockedStorageClient({
    activeVote: lockedVote,
    row: lockedRow,
    queries,
  });
  db.query = async (statement, values = []) => {
    queries.push({ sql: String(statement), values, client: false });
    return { rows: [] };
  };
  db.connect = async () => client;

  try {
    const saved = await writeBotStorage({
      expectedActiveVoteId: lockedVote.id,
      vote,
      activeVote,
    });
    return { saved, queries };
  } catch (error) {
    return { error, queries };
  } finally {
    db.connect = originalConnect;
    db.query = originalQuery;
    delete process.env.DATABASE_URL;
  }
}

function lockedVoter(name, choice) {
  const optionIndex = Number(choice);
  return {
    id: 'telegram:1',
    platform: 'telegram',
    name,
    choice,
    optionIndex,
    options: [optionIndex],
  };
}

test('rename preserves a concurrent attendance change under the lock', async () => {
  const key = 'telegram:1';
  const lockedVote = {
    id: 'poll-1',
    question: 'Q',
    options: ['0', '1'],
    votes: { [key]: lockedVoter('Old name', '1') },
  };
  const staleVote = {
    ...lockedVote,
    votes: { [key]: lockedVoter('Old name', '0') },
  };

  const { saved } = await attemptGuardedVote({
    lockedVote,
    vote: { key, patch: { name: 'New name' } },
    activeVote: staleVote,
  });

  assert.equal(saved.activeVote.votes[key].name, 'New name');
  assert.equal(saved.activeVote.votes[key].choice, '1');
});

test('set preserves a concurrent rename under the lock', async () => {
  const key = 'telegram:1';
  const lockedVote = {
    id: 'poll-1',
    question: 'Q',
    options: ['0', '1'],
    votes: { [key]: lockedVoter('New name', '1') },
  };
  const staleVote = {
    ...lockedVote,
    votes: { [key]: lockedVoter('Old name', '1') },
  };

  const { saved } = await attemptGuardedVote({
    lockedVote,
    vote: {
      key,
      patch: { choice: '0', optionIndex: 0, options: [0] },
    },
    activeVote: staleVote,
  });

  assert.equal(saved.activeVote.votes[key].name, 'New name');
  assert.equal(saved.activeVote.votes[key].choice, '0');
});

test('field patch rejects a voter removed before the locked write', async () => {
  const result = await attemptGuardedVote({
    lockedVote: {
      id: 'poll-1',
      question: 'Q',
      options: ['0', '1'],
      votes: {},
    },
    vote: { key: 'telegram:gone', patch: { name: 'New name' } },
    activeVote: {
      id: 'poll-1',
      question: 'Q',
      votes: { 'telegram:gone': lockedVoter('Old name', '1') },
    },
  });

  assert.equal(result.error.code, 'STATE_CONFLICT');
  assert.equal(result.error.statusCode, 409);
  assert.ok(
    result.queries.some(entry => entry.client && entry.sql === 'ROLLBACK')
  );
  assert.equal(
    result.queries.some(
      entry => entry.client && entry.sql.includes('UPDATE storage')
    ),
    false
  );
});

test('ordinary writes preserve the payment column unless an explicit clear is sent', async t => {
  const originalQuery = db.query;
  process.env.DATABASE_URL = 'postgres://storage-test';
  let savedValues = null;
  let savedSql = null;
  db.query = async (statement, values = []) => {
    const sql = String(statement);
    if (sql.includes('INSERT INTO storage')) {
      savedValues = values;
      savedSql = sql;
      return {
        rows: [
          {
            san: values[8],
            paymentSession: values[13] ? JSON.parse(values[13]) : null,
          },
        ],
      };
    }
    return { rows: [] };
  };
  t.after(() => {
    db.query = originalQuery;
    delete process.env.DATABASE_URL;
  });

  await writeBotStorage({ san: 'Sân mới' });
  assert.equal(savedValues[17], false);
  assert.equal(savedValues[18], false);
  assert.equal(savedValues[19], false);

  await writeBotStorage({ san: 'Sân mới', clearPaymentSession: true });
  assert.equal(savedValues[17], true);
  assert.match(savedSql, /CASE[\s\S]*storage\."paymentSession"/);

  await writeBotStorage({
    san: 'Sân mới',
    completedPaymentMarker: {
      sessionId: 'abc123',
      rosterFingerprint: '1234abcd',
    },
  });
  assert.equal(savedValues[18], true);
  assert.deepEqual(JSON.parse(savedValues[14]), {
    sessionId: 'abc123',
    rosterFingerprint: '1234abcd',
  });
  assert.match(savedSql, /CASE[\s\S]*storage\."completedPaymentMarker"/);

  await writeBotStorage({ san: 'Sân mới', lastPaymentCodePrefix: '7K4' });
  assert.equal(savedValues[15], '7K4');
  assert.equal(savedValues[19], true);
  assert.match(savedSql, /CASE[\s\S]*storage\."lastPaymentCodePrefix"/);
});

test('payment archive uses the storage transaction client and rolls back on write failure', async t => {
  const originalQuery = db.query;
  const originalConnect = db.connect;
  process.env.DATABASE_URL = 'postgres://storage-test';
  const statements = [];
  const client = {
    async query(statement) {
      const sql = String(statement);
      statements.push(sql);
      if (sql.includes('SELECT') && sql.includes('FROM storage')) {
        return {
          rows: [
            {
              paymentSession: {
                sessionId: 'abc123',
                active: true,
                players: [{ key: 'p1', status: 'paid' }],
              },
            },
          ],
        };
      }
      if (sql.includes('INSERT INTO public.payment_sessions')) {
        return { rows: [] };
      }
      if (sql.includes('UPDATE storage')) {
        throw new Error('storage write failed');
      }
      return { rows: [] };
    },
    release() {},
  };
  db.query = async () => ({ rows: [] });
  db.connect = async () => client;
  t.after(() => {
    db.query = originalQuery;
    db.connect = originalConnect;
    delete process.env.DATABASE_URL;
  });

  await assert.rejects(
    updatePaymentSession(async (current, storage, transaction) => {
      assert.equal(transaction.client, client);
      await transaction.client.query(
        'INSERT INTO public.payment_sessions (session_id) VALUES ($1)',
        ['abc123']
      );
      return { session: null, result: { ok: true } };
    }),
    /storage write failed/
  );

  assert.ok(
    statements.some(sql => sql.includes('INSERT INTO public.payment_sessions'))
  );
  assert.ok(statements.includes('ROLLBACK'));
  assert.equal(statements.includes('COMMIT'), false);
});

test('payment session update commits the marker and clear together', async t => {
  const originalQuery = db.query;
  const originalConnect = db.connect;
  process.env.DATABASE_URL = 'postgres://storage-test';
  const updates = [];
  const client = {
    async query(statement, params = []) {
      const sql = String(statement);
      if (sql.includes('SELECT') && sql.includes('FROM storage')) {
        return { rows: [{ paymentSession: { sessionId: 'abc123' } }] };
      }
      if (sql.includes('UPDATE storage')) {
        updates.push(params);
        return { rows: [] };
      }
      return { rows: [] };
    },
    release() {},
  };
  db.query = async () => ({ rows: [] });
  db.connect = async () => client;
  t.after(() => {
    db.query = originalQuery;
    db.connect = originalConnect;
    delete process.env.DATABASE_URL;
  });

  const marker = {
    sessionId: 'abc123',
    rosterFingerprint: '1234abcd',
    completedAt: '2026-08-06T12:00:00.000Z',
  };
  const saved = await updatePaymentSession(() => ({
    session: null,
    completedPaymentMarker: marker,
    lastPaymentCodePrefix: '7K4',
    result: { ok: true },
  }));

  assert.equal(saved.session, null);
  assert.deepEqual(saved.completedPaymentMarker, marker);
  assert.equal(saved.lastPaymentCodePrefix, '7K4');
  assert.equal(updates.length, 1);
  assert.equal(updates[0][1], null);
  assert.deepEqual(JSON.parse(updates[0][2]), marker);
  assert.equal(updates[0][3], true);
  assert.equal(updates[0][4], '7K4');
  assert.equal(updates[0][5], true);
});

function createTransactionalStorageDb(initialRow = {}) {
  const state = {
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
    ...structuredClone(initialRow),
  };
  let lockChain = Promise.resolve();
  const operations = [];

  async function connect() {
    let releaseLock = null;
    let working = null;

    return {
      async query(statement, values = []) {
        const sql = String(statement);
        operations.push({ sql, values });

        if (sql === 'BEGIN') {
          let unlock;
          const prev = lockChain;
          lockChain = new Promise(resolve => {
            unlock = resolve;
          });
          await prev;
          releaseLock = unlock;
          working = structuredClone(state);
          return { rows: [] };
        }

        if (sql === 'COMMIT') {
          Object.assign(state, working);
          working = null;
          releaseLock?.();
          releaseLock = null;
          return { rows: [] };
        }

        if (sql === 'ROLLBACK') {
          working = null;
          releaseLock?.();
          releaseLock = null;
          return { rows: [] };
        }

        if (sql.includes('INSERT INTO storage (id)')) {
          return { rows: [] };
        }

        if (sql.includes('SELECT') && sql.includes('FROM storage')) {
          return { rows: [structuredClone(working ?? state)] };
        }

        if (sql.includes('UPDATE storage')) {
          const setClause = sql.slice(
            sql.indexOf('SET') + 3,
            sql.indexOf('WHERE')
          );
          const assignments = setClause.split(',').map(part => part.trim());
          for (const assignment of assignments) {
            const match = assignment.match(/^"?([A-Za-z0-9_]+)"?\s*=\s*(.+)$/);
            if (!match) continue;
            const [, column, rhs] = match;
            if (rhs === 'NULL') {
              working[column] = null;
              continue;
            }
            const paramMatch = rhs.match(/^\$(\d+)(::jsonb)?$/);
            if (!paramMatch) continue;
            const value = values[Number(paramMatch[1]) - 1];
            working[column] =
              paramMatch[2] && value != null ? JSON.parse(value) : value;
          }
          return { rows: [structuredClone(working)] };
        }

        return { rows: [] };
      },
      release() {
        releaseLock?.();
        releaseLock = null;
      },
    };
  }

  return { state, connect, operations };
}

test('partial storage patches preserve concurrent unrelated updates', async t => {
  const originalConnect = db.connect;
  const originalQuery = db.query;
  process.env.DATABASE_URL = 'postgres://storage-test';
  const harness = createTransactionalStorageDb({
    bench: [],
    san: null,
    tiensan: 100000,
    paymentSession: { sessionId: 'keep-me', active: true },
  });
  db.query = async () => ({ rows: [] });
  db.connect = harness.connect;
  t.after(() => {
    db.connect = originalConnect;
    db.query = originalQuery;
    delete process.env.DATABASE_URL;
  });

  await Promise.all([
    writeBotStorage({
      patch: true,
      san: 'Sân số 9',
      expectedState: { san: null },
    }),
    writeBotStorage({
      patch: true,
      bench: [['1', { name: 'Alice' }]],
      expectedState: { bench: [] },
    }),
  ]);

  assert.equal(harness.state.san, 'Sân số 9');
  assert.deepEqual(harness.state.bench, [['1', { name: 'Alice' }]]);
  assert.equal(harness.state.tiensan, 100000);
  assert.deepEqual(harness.state.paymentSession, {
    sessionId: 'keep-me',
    active: true,
  });
});

test('partial storage patch rejects a stale read-modify-write on the same field', async t => {
  const originalConnect = db.connect;
  const originalQuery = db.query;
  process.env.DATABASE_URL = 'postgres://storage-test';
  const harness = createTransactionalStorageDb({
    bench: [['1', { name: 'Alice' }]],
  });
  db.query = async () => ({ rows: [] });
  db.connect = harness.connect;
  t.after(() => {
    db.connect = originalConnect;
    db.query = originalQuery;
    delete process.env.DATABASE_URL;
  });

  await assert.rejects(
    writeBotStorage({
      patch: true,
      bench: [['2', { name: 'Bob' }]],
      expectedState: { bench: [] },
    }),
    error => error.code === 'STATE_CONFLICT' && error.statusCode === 409
  );

  assert.deepEqual(harness.state.bench, [['1', { name: 'Alice' }]]);
});

test('concurrent guarded votes survive under row locking', async t => {
  const originalConnect = db.connect;
  const originalQuery = db.query;
  process.env.DATABASE_URL = 'postgres://storage-test';
  const harness = createTransactionalStorageDb({
    activeVote: {
      id: 'poll-1',
      question: 'Sân A 20h',
      options: ['0', '1'],
      totalVoters: 0,
      votes: {},
    },
  });
  db.query = async () => ({ rows: [] });
  db.connect = harness.connect;
  t.after(() => {
    db.connect = originalConnect;
    db.query = originalQuery;
    delete process.env.DATABASE_URL;
  });

  await Promise.all([
    writeBotStorage({
      expectedActiveVoteId: 'poll-1',
      vote: {
        key: 'zalo:1',
        value: {
          id: '1',
          platform: 'zalo',
          name: 'Alice',
          choice: '1',
          optionIndex: 1,
          options: [1],
        },
      },
    }),
    writeBotStorage({
      expectedActiveVoteId: 'poll-1',
      vote: {
        key: 'telegram:2',
        value: {
          id: '2',
          platform: 'telegram',
          name: 'Bob',
          choice: '1',
          optionIndex: 1,
          options: [1],
        },
      },
    }),
  ]);

  assert.deepEqual(Object.keys(harness.state.activeVote.votes).sort(), [
    'telegram:2',
    'zalo:1',
  ]);
  assert.equal(harness.state.activeVote.totalVoters, 2);
});

test('resetBotStorage preserves an unfinished payment session and its history', async t => {
  const originalQuery = db.query;
  process.env.DATABASE_URL = 'postgres://storage-test';
  const unfinishedSession = {
    sessionId: 'sess-unfinished',
    active: true,
    players: [
      { key: 'p1', name: 'Alice', paidAmount: 50000, status: 'unpaid' },
    ],
    processed: [{ eventId: 'evt-1', amount: 50000 }],
    review: [{ eventId: 'evt-2', amount: 30000 }],
  };
  let savedRow = {
    bench: [['1', { name: 'Alice' }]],
    san: 'Sân 8',
    tiensan: 500000,
    activeVote: { id: 'poll-1', votes: {} },
    paymentSession: unfinishedSession,
    completedPaymentMarker: null,
    lastPaymentCodePrefix: '7K4',
  };
  let writePaymentFlag = null;
  let writeMarkerFlag = null;

  db.query = async (statement, values = []) => {
    const sql = String(statement);
    if (sql.includes('INSERT INTO storage')) {
      writePaymentFlag = values[17];
      writeMarkerFlag = values[18];
      savedRow = {
        ...savedRow,
        bench: JSON.parse(values[1]),
        teamA: JSON.parse(values[2]),
        teamB: JSON.parse(values[3]),
        team3A: JSON.parse(values[4]),
        team3B: JSON.parse(values[5]),
        team3C: JSON.parse(values[6]),
        manifest: values[7] ? JSON.parse(values[7]) : null,
        san: values[8],
        tiensan: values[9],
        tiennuoc: values[10],
        teamThua: values[11],
        activeVote: values[12] ? JSON.parse(values[12]) : null,
        paymentSession: writePaymentFlag
          ? values[13]
            ? JSON.parse(values[13])
            : null
          : savedRow.paymentSession,
        completedPaymentMarker: writeMarkerFlag
          ? values[14]
            ? JSON.parse(values[14])
            : null
          : savedRow.completedPaymentMarker,
      };
      return { rows: [savedRow] };
    }
    return { rows: [] };
  };
  t.after(() => {
    db.query = originalQuery;
    delete process.env.DATABASE_URL;
  });

  const reset = await resetBotStorage();

  assert.equal(writePaymentFlag, false);
  assert.equal(writeMarkerFlag, true);
  assert.deepEqual(reset.bench, []);
  assert.equal(reset.san, null);
  assert.equal(reset.activeVote, null);
  assert.deepEqual(reset.paymentSession, unfinishedSession);
  assert.equal(reset.lastPaymentCodePrefix, '7K4');
});

test('resetBotStorage clears completedPaymentMarker after a completed session while keeping paymentSession null', async t => {
  const originalQuery = db.query;
  process.env.DATABASE_URL = 'postgres://storage-test';
  let savedRow = {
    bench: [['1', { name: 'Alice' }]],
    san: 'Sân 8',
    paymentSession: null,
    completedPaymentMarker: {
      sessionId: 'sess-done',
      rosterFingerprint: 'abcd1234',
      completedAt: '2026-12-31T00:00:00.000Z',
    },
    lastPaymentCodePrefix: '9M2',
  };

  db.query = async (statement, values = []) => {
    const sql = String(statement);
    if (sql.includes('INSERT INTO storage')) {
      const writePaymentFlag = values[17];
      const writeMarkerFlag = values[18];
      savedRow = {
        ...savedRow,
        bench: JSON.parse(values[1]),
        san: values[8],
        paymentSession: writePaymentFlag ? null : savedRow.paymentSession,
        completedPaymentMarker: writeMarkerFlag
          ? null
          : savedRow.completedPaymentMarker,
      };
      return { rows: [savedRow] };
    }
    return { rows: [] };
  };
  t.after(() => {
    db.query = originalQuery;
    delete process.env.DATABASE_URL;
  });

  const reset = await resetBotStorage();

  assert.equal(reset.paymentSession, null);
  assert.equal(reset.completedPaymentMarker, null);
  assert.equal(reset.lastPaymentCodePrefix, '9M2');
  assert.deepEqual(reset.bench, []);
  assert.equal(reset.san, null);
});

test('full storage writes keep custom fees unless the payload includes them', async t => {
  const originalQuery = db.query;
  process.env.DATABASE_URL = 'postgres://storage-test';
  const inserts = [];
  db.query = async (statement, values = []) => {
    if (String(statement).includes('INSERT INTO storage')) inserts.push(values);
    return { rows: [] };
  };
  t.after(() => {
    db.query = originalQuery;
    delete process.env.DATABASE_URL;
  });
  const customFees = { draft: null, items: [] };

  await writeBotStorage({ san: 'Sân 1' });
  await writeBotStorage({ customFees });
  await resetBotStorage();

  assert.deepEqual(
    inserts.map(values => values.slice(20)),
    [
      [null, false],
      [JSON.stringify(customFees), true],
      [null, true],
    ]
  );
});

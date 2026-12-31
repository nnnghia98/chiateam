const test = require('node:test');
const assert = require('node:assert/strict');

const {
  createPaymentRepository,
  ensurePaymentAccountTables,
  ensurePaymentSessionTable,
  ensurePaymentTransferEventTable,
} = require('./payments');

test('findActiveAccount prefers an active VietQR row over an earlier other provider', async () => {
  const rows = [
    {
      id: 1,
      label: 'old',
      provider: 'legacy',
      bank_bin: '970422',
      bank_name: 'Old Bank',
      account_number: '111111',
      account_name: 'OLD ACCOUNT',
      is_active: true,
      created_at: null,
      updated_at: null,
    },
    {
      id: 2,
      label: 'vietqr',
      provider: 'vietqr',
      bank_bin: '970423',
      bank_name: 'VietQR Bank',
      account_number: '222222',
      account_name: 'VIETQR ACCOUNT',
      is_active: true,
      created_at: null,
      updated_at: null,
    },
  ];
  const queries = [];
  const database = {
    async query(sql) {
      queries.push(sql);
      if (sql.includes('CREATE TABLE')) return { rows: [] };
      if (sql.includes('DO $payment_roles$')) return { rows: [] };
      if (sql.includes('SELECT')) {
        assert.match(
          sql,
          /ORDER BY CASE WHEN provider = 'vietqr' THEN 0 ELSE 1 END, id ASC/
        );
        return {
          rows: [...rows].sort((left, right) => {
            const rank = row => (row.provider === 'vietqr' ? 0 : 1);
            return rank(left) - rank(right) || left.id - right.id;
          }),
        };
      }
      throw new Error('Unexpected query');
    },
  };
  const repository = createPaymentRepository({ database });

  const account = await repository.findActiveAccount();

  assert.equal(
    queries.some(sql => sql.includes('SELECT')),
    true
  );
  assert.equal(account.id, 2);
  assert.equal(account.bankBin, '970423');
  assert.equal(account.accountNumber, '222222');
});

function createArchive(overrides = {}) {
  return {
    sessionId: 'abc123',
    matchDate: '2026-08-06',
    san: 'San A',
    tiensan: 300000,
    tiennuoc: 50000,
    teamThua: 'HOME',
    totalExpected: 400000,
    totalPaid: 400000,
    playerCount: 2,
    entries: [{ name: 'Alice', status: 'paid' }],
    reviewItems: [],
    completedBy: 'admin-1',
    sessionCreatedAt: '2026-08-06T10:00:00.000Z',
    completedAt: '2026-08-06T12:00:00.000Z',
    ...overrides,
  };
}

function fakeRow(overrides = {}) {
  return {
    id: 9,
    session_id: 'abc123',
    match_date: '2026-08-06',
    san: 'San A',
    tiensan: '300000',
    tiennuoc: '50000',
    team_thua: 'HOME',
    total_expected: '400000',
    total_paid: '400000',
    player_count: 2,
    entries: [{ name: 'Alice', status: 'paid' }],
    review_items: [],
    completed_by: 'admin-1',
    session_created_at: '2026-08-06T10:00:00.000Z',
    completed_at: '2026-08-06T12:00:00.000Z',
    created_at: '2026-08-06T12:00:01.000Z',
    ...overrides,
  };
}

function createFakeDatabase({
  insertRows = [],
  selectRows = [],
  listRows = [],
  total = 0,
  insertError = null,
} = {}) {
  const queries = [];
  const database = {
    async query(sql, params = []) {
      queries.push({ sql, params });
      if (insertError && sql.includes('INSERT INTO public.payment_sessions')) {
        throw insertError;
      }
      if (sql.includes('CREATE TABLE IF NOT EXISTS public.payment_sessions')) {
        return { rows: [] };
      }
      if (sql.includes('DO $payment_session_roles$')) return { rows: [] };
      if (sql.includes('INSERT INTO public.payment_sessions')) {
        return { rows: insertRows };
      }
      if (sql.includes('WHERE session_id = $1')) {
        return { rows: selectRows };
      }
      if (sql.includes('COUNT(*)')) return { rows: [{ count: total }] };
      if (sql.includes('ORDER BY completed_at DESC')) {
        return { rows: listRows };
      }
      return { rows: [] };
    },
  };
  return { database, queries };
}

test('payment_sessions table enables RLS and revokes API roles', async () => {
  const { database, queries } = createFakeDatabase();
  await ensurePaymentSessionTable(database);

  assert.match(
    queries[0].sql,
    /CREATE TABLE IF NOT EXISTS public\.payment_sessions/
  );
  assert.match(queries[0].sql, /ENABLE ROW LEVEL SECURITY/);
  assert.match(
    queries[1].sql,
    /REVOKE ALL PRIVILEGES ON TABLE public\.payment_sessions/
  );
  assert.match(
    queries[1].sql,
    /REVOKE ALL PRIVILEGES ON SEQUENCE public\.payment_sessions_id_seq/
  );
});

test('archive repository inserts the structured snapshot and maps the row', async () => {
  const { database, queries } = createFakeDatabase({ insertRows: [fakeRow()] });
  const repository = createPaymentRepository({ database });

  const archived = await repository.archiveCompletedSession(createArchive());

  assert.equal(archived.id, 9);
  assert.equal(archived.sessionId, 'abc123');
  assert.equal(archived.totalExpected, 400000);
  assert.deepEqual(archived.entries, [{ name: 'Alice', status: 'paid' }]);
  const insert = queries.find(query =>
    query.sql.includes('INSERT INTO public.payment_sessions')
  );
  assert.match(insert.sql, /ON CONFLICT \(session_id\) DO NOTHING/);
  assert.equal(insert.params[0], 'abc123');
  assert.equal(insert.params[9], JSON.stringify(createArchive().entries));
});

test('archive repository is idempotent on session_id', async () => {
  const { database, queries } = createFakeDatabase({
    insertRows: [],
    selectRows: [fakeRow()],
  });
  const repository = createPaymentRepository({ database });

  const archived = await repository.archiveCompletedSession(
    createArchive({ completedAt: '2026-08-06T13:00:00.000Z' })
  );

  assert.equal(archived.sessionId, 'abc123');
  assert.ok(
    queries.some(query => query.sql.includes('WHERE session_id = $1')),
    'expected a fallback select for the existing archive row'
  );
});

test('archive repository propagates insert failure', async () => {
  const { database } = createFakeDatabase({
    insertError: new Error('database unavailable'),
  });
  const repository = createPaymentRepository({ database });

  await assert.rejects(
    repository.archiveCompletedSession(createArchive()),
    /database unavailable/
  );
});

test('listCompletedSessions returns rows with pagination totals', async () => {
  const { database, queries } = createFakeDatabase({
    listRows: [fakeRow(), fakeRow({ id: 10, session_id: 'def456' })],
    total: 12,
  });
  const repository = createPaymentRepository({ database });

  const result = await repository.listCompletedSessions({
    limit: 5,
    offset: 10,
  });

  assert.equal(result.total, 12);
  assert.equal(result.limit, 5);
  assert.equal(result.offset, 10);
  assert.deepEqual(
    result.sessions.map(session => session.sessionId),
    ['abc123', 'def456']
  );
  const list = queries.find(query =>
    query.sql.includes('ORDER BY completed_at DESC')
  );
  assert.deepEqual(list.params, [5, 10]);
});

test('archive repository uses the supplied transaction client without pool DDL', async () => {
  const { database, queries } = createFakeDatabase();
  const clientQueries = [];
  const client = {
    async query(sql, params) {
      clientQueries.push({ sql, params });
      return { rows: [fakeRow()] };
    },
  };
  const repository = createPaymentRepository({ database });

  const archived = await repository.archiveCompletedSession(createArchive(), {
    client,
  });

  assert.equal(archived.sessionId, 'abc123');
  assert.equal(
    queries.some(query =>
      query.sql.includes('CREATE TABLE IF NOT EXISTS public.payment_sessions')
    ),
    false
  );
  assert.ok(
    clientQueries.some(query =>
      query.sql.includes('INSERT INTO public.payment_sessions')
    )
  );
});

test('rejected table-init promises are evicted and retried on next call', async () => {
  for (const [label, ensureFn] of [
    ['account', ensurePaymentAccountTables],
    ['session', ensurePaymentSessionTable],
    ['transfer-event', ensurePaymentTransferEventTable],
  ]) {
    let calls = 0;
    const database = {
      async query() {
        calls += 1;
        if (calls === 1) throw new Error(`${label} outage`);
        return { rows: [] };
      },
    };

    await assert.rejects(ensureFn(database), new RegExp(`${label} outage`));
    await ensureFn(database);
    assert.equal(calls, 3, `expected ${label} init to retry after rejection`);
  }
});

test('payment_transfer_events table enables RLS and revokes API roles', async () => {
  const queries = [];
  const database = {
    async query(sql) {
      queries.push(sql);
      return { rows: [] };
    },
  };

  await ensurePaymentTransferEventTable(database);

  assert.match(
    queries[0],
    /CREATE TABLE IF NOT EXISTS public\.payment_transfer_events/
  );
  assert.match(queries[0], /UNIQUE \(event_id\)/);
  assert.match(queries[0], /ENABLE ROW LEVEL SECURITY/);
  assert.match(
    queries[1],
    /REVOKE ALL PRIVILEGES ON TABLE public\.payment_transfer_events/
  );
  assert.match(
    queries[1],
    /REVOKE ALL PRIVILEGES ON SEQUENCE public\.payment_transfer_events_id_seq/
  );
});

test('claimTransferEvent deduplicates by event_id and content window', async () => {
  const eventIds = new Set();
  const rows = [];
  let nextId = 1;
  const queries = [];

  const handleQuery = async (sql, params = []) => {
    queries.push({ sql, params });
    if (sql.includes('pg_advisory_xact_lock')) return { rows: [] };
    if (sql.includes('FROM public.payment_transfer_events')) {
      const [fp, ts, win] = params;
      const hit = rows.find(
        row =>
          row.content_fingerprint === fp &&
          Math.abs(row.received_at_ms - ts) < win
      );
      return {
        rows: hit ? [{ id: hit.id, received_at_ms: hit.received_at_ms }] : [],
      };
    }
    if (sql.includes('INSERT INTO public.payment_transfer_events')) {
      const [eventId, fp, ts, amount, memo] = params;
      if (eventId != null && eventIds.has(eventId)) return { rows: [] };
      const row = {
        id: nextId++,
        event_id: eventId,
        content_fingerprint: fp,
        received_at_ms: ts,
        amount,
        memo,
      };
      if (eventId != null) eventIds.add(eventId);
      rows.push(row);
      return { rows: [{ id: row.id }] };
    }
    return { rows: [] };
  };

  const poolQueries = [];
  const database = {
    async query(sql, params) {
      poolQueries.push(sql);
      return handleQuery(sql, params);
    },
  };
  const client = { query: handleQuery };
  const repository = createPaymentRepository({ database });

  const first = await repository.claimTransferEvent(
    {
      eventId: 'bank-1',
      contentFingerprint: 'hash:abc',
      receivedAtMs: 1000,
      duplicateWindowMs: 600000,
      amount: 100000,
      memo: 'CHIATEAM Alice',
    },
    { client }
  );
  assert.deepEqual(first, { claimed: true, duplicate: false, id: 1 });
  assert.equal(
    poolQueries.some(sql => sql.includes('CREATE TABLE')),
    false
  );

  const sameEvent = await repository.claimTransferEvent(
    {
      eventId: 'bank-1',
      contentFingerprint: 'hash:other',
      receivedAtMs: 9999999,
      duplicateWindowMs: 600000,
      amount: 100000,
      memo: 'CHIATEAM Alice',
    },
    { client }
  );
  assert.deepEqual(sameEvent, { claimed: false, duplicate: true });

  const sameContentNullEvent = await repository.claimTransferEvent(
    {
      eventId: null,
      contentFingerprint: 'hash:abc',
      receivedAtMs: 2000,
      duplicateWindowMs: 600000,
      amount: 100000,
      memo: 'CHIATEAM Alice',
    },
    { client }
  );
  assert.deepEqual(sameContentNullEvent, { claimed: false, duplicate: true });
  assert.ok(queries.some(q => q.sql.includes('pg_advisory_xact_lock')));

  const afterWindow = await repository.claimTransferEvent(
    {
      eventId: null,
      contentFingerprint: 'hash:abc',
      receivedAtMs: 700000,
      duplicateWindowMs: 600000,
      amount: 100000,
      memo: 'CHIATEAM Alice',
    },
    { client }
  );
  assert.deepEqual(afterWindow, { claimed: true, duplicate: false, id: 2 });

  const suppressedId = await repository.claimTransferEvent(
    {
      eventId: 'bank-suppressed',
      contentFingerprint: 'hash:abc',
      receivedAtMs: 705000,
      duplicateWindowMs: 600000,
      amount: 100000,
      memo: 'CHIATEAM Alice',
    },
    { client }
  );
  assert.deepEqual(suppressedId, { claimed: false, duplicate: true });

  const replayedSuppressedAfterWindow = await repository.claimTransferEvent(
    {
      eventId: 'bank-suppressed',
      contentFingerprint: 'hash:abc',
      receivedAtMs: 2000000,
      duplicateWindowMs: 600000,
      amount: 100000,
      memo: 'CHIATEAM Alice',
    },
    { client }
  );
  assert.deepEqual(replayedSuppressedAfterWindow, {
    claimed: false,
    duplicate: true,
  });
});

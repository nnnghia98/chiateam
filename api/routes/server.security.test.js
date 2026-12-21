const test = require('node:test');
const assert = require('node:assert/strict');

const TOKEN = 'security-route-test-token';
const FULL_PLAYER = {
  id: 7,
  user_id: 'telegram-7',
  number: 10,
  name: 'Minh Tran',
  username: 'minhtran',
  avatar: 'https://cdn.example/avatar.png',
  created_at: '2026-01-01T00:00:00.000Z',
};
let application;
let baseUrl;
const completedCalls = [];
const completeCalls = [];
let completeResult = {
  ok: true,
  session: null,
  archived: { id: 1, sessionId: 'abc123' },
};
const completedSession = {
  id: 1,
  sessionId: 'abc123',
  matchDate: '2026-08-06',
  totalExpected: 400000,
  totalPaid: 400000,
  playerCount: 2,
};

test.before(async () => {
  process.env.INTERNAL_API_AUTH_TOKEN = TOKEN;
  process.env.NODE_ENV = 'test';
  process.env.MAINTENANCE_MODE = 'false';
  const { createUiApiServer } = require('./server');
  application = createUiApiServer({
    getAllPlayers: async () => [FULL_PLAYER],
    getPlayerByNumber: async number =>
      number === FULL_PLAYER.number ? FULL_PLAYER : null,
    readBotStorage: async () => ({
      activeVote: { id: 'vote-1' },
      paymentSession: { sessionId: 'pay-1', players: [] },
    }),
    paymentSessionService: {
      async completeSession(payload) {
        completeCalls.push(payload);
        return completeResult;
      },
      async listCompletedSessions({ limit, offset }) {
        completedCalls.push({ limit, offset });
        return {
          ok: true,
          sessions: [completedSession],
          total: 1,
          limit,
          offset,
        };
      },
    },
  });
  const started = await application.start(0, '127.0.0.1');
  baseUrl = `http://127.0.0.1:${started.port}`;
});

test.after(async () => {
  await application?.stop();
  delete process.env.INTERNAL_API_AUTH_TOKEN;
  delete process.env.MAINTENANCE_MODE;
});

function get(path, headers = {}) {
  return fetch(`${baseUrl}${path}`, { headers });
}

function post(path, body, headers = {}) {
  return fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
}

test('retired settings routes cannot read or alter the running API', async () => {
  const headers = {
    'x-internal-api-auth': TOKEN,
    'x-admin-role': 'admin',
  };
  for (const path of [
    '/api/settings',
    '/api/management',
    '/api/management/runtime/api',
  ]) {
    assert.equal((await get(path, headers)).status, 404, path);
  }
  for (const path of ['/api/settings', '/api/management/apply']) {
    const response = await post(path, { maintenanceMode: true }, headers);
    assert.equal(response.status, 404, path);
  }

  const response = await get('/api/status');
  assert.equal(response.status, 200);
  const status = await response.json();
  assert.equal(status.online, true);
  assert.equal(status.maintenanceMode, false);
  assert.equal(status.maintenanceUntil, null);
  assert.equal('settings' in status, false);
});

test('browser access advertises only supported authentication headers', async () => {
  const origin = 'http://localhost:3000';
  const response = await fetch(`${baseUrl}/api/status`, {
    method: 'OPTIONS',
    headers: { origin },
  });
  assert.equal(response.status, 204);
  assert.equal(response.headers.get('access-control-allow-origin'), origin);
  const allowed = response.headers.get('access-control-allow-headers');
  assert.match(allowed, /x-internal-api-auth/i);
  assert.match(allowed, /x-admin-role/i);
  assert.doesNotMatch(allowed, /x-management-/i);
});

test('public player list exposes only safe fields', async () => {
  const response = await get('/api/players');
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), [
    {
      number: 10,
      name: 'Minh Tran',
      username: 'minhtran',
      avatar: 'https://cdn.example/avatar.png',
    },
  ]);
});

test('public single player exposes only safe fields', async () => {
  const response = await get('/api/players/10');
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    number: 10,
    name: 'Minh Tran',
    username: 'minhtran',
    avatar: 'https://cdn.example/avatar.png',
  });
});

test('authenticated players keep internal fields for bot and admin callers', async () => {
  for (const headers of [
    { 'x-internal-api-auth': TOKEN, 'x-admin-role': 'viewer' },
    { 'x-internal-api-auth': TOKEN, 'x-admin-role': 'admin' },
    { 'x-internal-api-auth': TOKEN },
  ]) {
    const list = await get('/api/players', headers);
    assert.equal(list.status, 200);
    assert.equal(list.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await list.json(), [FULL_PLAYER]);

    const single = await get('/api/players/10', headers);
    assert.equal(single.status, 200);
    assert.equal(single.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await single.json(), FULL_PLAYER);
  }
});

test('full bot storage requires internal authentication', async () => {
  const denied = await get('/api/bot-storage');
  assert.equal(denied.status, 401);
  assert.deepEqual(await denied.json(), {
    error: 'UNAUTHORIZED',
    message: 'Authenticated admin session required',
  });

  const auth = await get('/api/bot-storage', {
    'x-internal-api-auth': TOKEN,
    'x-admin-role': 'viewer',
  });
  assert.equal(auth.status, 200);
  assert.equal(auth.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await auth.json(), {
    activeVote: { id: 'vote-1' },
    paymentSession: { sessionId: 'pay-1', players: [] },
  });
});

test('completed payment sessions require internal auth and use no-store', async () => {
  const denied = await get('/api/payment-sessions');
  assert.equal(denied.status, 401);

  const auth = await get('/api/payment-sessions?limit=5&offset=10', {
    'x-internal-api-auth': TOKEN,
    'x-admin-role': 'viewer',
  });
  assert.equal(auth.status, 200);
  assert.equal(auth.headers.get('cache-control'), 'no-store');
  assert.deepEqual(completedCalls, [{ limit: 5, offset: 10 }]);
  assert.deepEqual(await auth.json(), {
    ok: true,
    sessions: [completedSession],
    pagination: { limit: 5, offset: 10, total: 1 },
  });

  const bounded = await get('/api/payment-sessions?offset=999999', {
    'x-internal-api-auth': TOKEN,
    'x-admin-role': 'viewer',
  });
  assert.equal(bounded.status, 200);
  assert.deepEqual(completedCalls.at(-1), { limit: 20, offset: 10000 });
  assert.equal((await bounded.json()).pagination.offset, 10000);
});

test('complete payment session is admin-only and returns unpaid counts', async () => {
  const authHeaders = {
    'x-internal-api-auth': TOKEN,
    'x-admin-role': 'admin',
    'x-admin-user-id': 'admin-1',
  };
  const ok = await post(
    '/api/payment-session',
    { action: 'complete', sessionId: 'abc123' },
    authHeaders
  );
  assert.equal(ok.status, 200);
  assert.deepEqual(completeCalls.at(-1), {
    sessionId: 'abc123',
    completedBy: 'admin-1',
  });
  assert.deepEqual(await ok.json(), {
    ok: true,
    session: null,
    archived: { id: 1, sessionId: 'abc123' },
  });

  completeResult = {
    ok: false,
    code: 'UNPAID_PLAYERS_REMAINING',
    data: { unpaidCount: 1 },
  };
  const unpaid = await post(
    '/api/payment-session',
    { action: 'mark-done', sessionId: 'abc123' },
    authHeaders
  );
  assert.equal(unpaid.status, 409);
  assert.deepEqual(await unpaid.json(), {
    ok: false,
    error: 'UNPAID_PLAYERS_REMAINING',
    data: { unpaidCount: 1 },
  });

  const viewer = await post(
    '/api/payment-session',
    { action: 'complete', sessionId: 'abc123' },
    { 'x-internal-api-auth': TOKEN, 'x-admin-role': 'viewer' }
  );
  assert.equal(viewer.status, 403);
});

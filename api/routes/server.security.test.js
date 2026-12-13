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

const test = require('node:test');
const assert = require('node:assert/strict');

const TOKEN = 'incoming-payment-routes-test-token';
const ADMIN_HEADERS = {
  'x-internal-api-auth': TOKEN,
  'x-admin-role': 'admin',
  'content-type': 'application/json',
};

async function startServer(t, overrides) {
  const previous = {
    INTERNAL_API_AUTH_TOKEN: process.env.INTERNAL_API_AUTH_TOKEN,
    MAINTENANCE_MODE: process.env.MAINTENANCE_MODE,
    PAYMENT_WEBHOOK_SECRET: process.env.PAYMENT_WEBHOOK_SECRET,
  };
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  process.env.INTERNAL_API_AUTH_TOKEN = TOKEN;
  process.env.MAINTENANCE_MODE = 'false';
  process.env.PAYMENT_WEBHOOK_SECRET = 'webhook-secret';

  const { createUiApiServer } = require('./server');
  const application = createUiApiServer({
    ...overrides,
  });
  t.after(() => application.stop());
  const { port } = await application.start(0, '127.0.0.1');
  return `http://127.0.0.1:${port}`;
}

test('incoming payment webhook bypasses admin auth and returns structured results', async t => {
  const calls = [];
  const baseUrl = await startServer(t, {
    incomingPaymentService: {
      async handleWebhook({ headers, payload }) {
        calls.push({ headers, payload });
        return {
          statusCode: 200,
          body: { ok: true, matched: true, review: false, duplicate: false },
        };
      },
    },
  });

  const response = await fetch(`${baseUrl}/webhooks/payments/incoming`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: 'Bearer webhook-secret',
    },
    body: JSON.stringify({ text: 'bank transfer +50,000 VND ND: Alice' }),
  });

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    ok: true,
    matched: true,
    review: false,
    duplicate: false,
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].payload.text, 'bank transfer +50,000 VND ND: Alice');
  assert.equal(calls[0].headers.authorization, 'Bearer webhook-secret');

  const wrongMethod = await fetch(`${baseUrl}/webhooks/payments/incoming`);
  assert.equal(wrongMethod.status, 405);
});

test('payment webhook rejects an unauthenticated body before parsing', async t => {
  const calls = [];
  const baseUrl = await startServer(t, {
    incomingPaymentService: {
      async handleWebhook({ payload }) {
        calls.push(payload);
        return { statusCode: 200, body: { ok: true } };
      },
    },
  });

  const response = await fetch(`${baseUrl}/webhooks/payments/incoming`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{"text":"bank transfer secret bank content"',
  });

  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), {
    ok: false,
    error: 'UNAUTHORIZED',
  });
  assert.equal(calls.length, 0);
});

test('payment session API requires admin and dispatches actions', async t => {
  const actions = [];
  const baseUrl = await startServer(t, {
    incomingPaymentService: {
      async handleWebhook() {
        return { statusCode: 200, body: { ok: true } };
      },
    },
    paymentSessionService: {
      async getSession() {
        return { id: 'pay-1' };
      },
      async startSession(payload) {
        actions.push(['start', payload]);
        return { ok: true, session: { id: 'pay-1' } };
      },
      async markPlayerPaid(sessionId, playerKey, paid) {
        actions.push(['mark', sessionId, playerKey, paid]);
        return { ok: true, session: { id: 'pay-1' } };
      },
      async assignReviewToPlayer(sessionId, reviewId, playerKey) {
        actions.push(['assign', sessionId, reviewId, playerKey]);
        return { ok: true, session: { id: 'pay-1' } };
      },
      async dismissReviewTransfer(sessionId, reviewId) {
        actions.push(['dismiss', sessionId, reviewId]);
        return { ok: true, session: { id: 'pay-1' } };
      },
      async postChecklist(sessionId) {
        actions.push(['post', sessionId]);
        return { ok: true, session: { id: 'pay-1' } };
      },
    },
  });

  const denied = await fetch(`${baseUrl}/api/payment-session`);
  assert.equal(denied.status, 403);

  const read = await fetch(`${baseUrl}/api/payment-session`, {
    headers: ADMIN_HEADERS,
  });
  assert.equal(read.status, 200);
  assert.deepEqual(await read.json(), {
    ok: true,
    session: { id: 'pay-1' },
  });

  for (const body of [
    { action: 'start', chatId: '-100', threadId: '10', sessionId: 'abc123' },
    { action: 'mark', sessionId: 'abc123', playerKey: 'p1', paid: true },
    {
      action: 'assign',
      sessionId: 'abc123',
      reviewId: 'r1',
      playerKey: 'p1',
    },
    { action: 'dismiss', sessionId: 'abc123', reviewId: 'r1' },
    { action: 'post', sessionId: 'abc123' },
  ]) {
    const response = await fetch(`${baseUrl}/api/payment-session`, {
      method: 'POST',
      headers: ADMIN_HEADERS,
      body: JSON.stringify(body),
    });
    assert.equal(response.status, 200);
  }

  assert.deepEqual(actions, [
    ['start', { chatId: '-100', threadId: '10', sessionId: 'abc123' }],
    ['mark', 'abc123', 'p1', true],
    ['assign', 'abc123', 'r1', 'p1'],
    ['dismiss', 'abc123', 'r1'],
    ['post', 'abc123'],
  ]);
});

test('invalid webhook JSON is logged by code without bank content', async t => {
  const baseUrl = await startServer(t, {
    incomingPaymentService: {
      async handleWebhook() {
        return { statusCode: 200, body: { ok: true } };
      },
    },
  });
  const previousError = console.error;
  const logs = [];
  console.error = (...args) => logs.push(args.join(' '));
  t.after(() => {
    console.error = previousError;
  });

  const response = await fetch(`${baseUrl}/webhooks/payments/incoming`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: 'Bearer webhook-secret',
    },
    body: '{"text":"bank transfer secret bank content"',
  });

  assert.equal(response.status, 400);
  assert.equal(
    logs.some(line => line.includes('INVALID_JSON')),
    true
  );
  assert.equal(
    logs.some(line => line.includes('bank transfer secret bank content')),
    false
  );
});

test('payment QR action returns a QR target and paid notice', async t => {
  const calls = [];
  const baseUrl = await startServer(t, {
    iosShortcutPaymentService: {
      async handleWebhook() {
        return { statusCode: 200, body: { ok: true } };
      },
    },
    incomingPaymentService: {
      async handleWebhook() {
        return { statusCode: 200, body: { ok: true } };
      },
    },
    paymentQrService: {
      async resolveQrTarget(payload) {
        calls.push(payload);
        if (payload.playerKey === 'paid') {
          return {
            ok: false,
            code: 'ALREADY_PAID',
            player: { name: 'Alice', expectedAmount: 150000 },
          };
        }
        return {
          ok: true,
          caption: 'QR caption',
          qrImageBase64:
            'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
          filename: 'vietqr.png',
          contentType: 'image/png',
        };
      },
    },
  });

  const qr = await fetch(`${baseUrl}/api/payment-session`, {
    method: 'POST',
    headers: ADMIN_HEADERS,
    body: JSON.stringify({
      action: 'qr',
      rosterFingerprint: 'deadbeef',
      playerKey: 'p1a2b3',
      sessionId: 'abc123',
    }),
  });
  assert.equal(qr.status, 200);
  const qrBody = await qr.json();
  assert.equal(
    Buffer.from(qrBody.qr.qrImageBase64, 'base64')
      .subarray(0, 4)
      .toString('hex'),
    '89504e47'
  );

  const paid = await fetch(`${baseUrl}/api/payment-session`, {
    method: 'POST',
    headers: ADMIN_HEADERS,
    body: JSON.stringify({
      action: 'qr',
      rosterFingerprint: 'deadbeef',
      playerKey: 'paid',
    }),
  });
  assert.equal(paid.status, 200);
  assert.equal((await paid.json()).alreadyPaid, true);
  assert.equal(calls.length, 2);
});

test('Zalo QR action resolves only the requesting Zalo user', async t => {
  const calls = [];
  const baseUrl = await startServer(t, {
    paymentQrService: {
      async resolveZaloQr(payload) {
        calls.push(payload);
        return {
          ok: true,
          caption: 'Số tiền: 50.000 VND',
          photoUrl: 'https://cdn.example/qr.png',
        };
      },
    },
  });

  const response = await fetch(`${baseUrl}/api/payment-session`, {
    method: 'POST',
    headers: ADMIN_HEADERS,
    body: JSON.stringify({
      action: 'zalo-qr',
      zaloUserId: 'zalo-user-1',
      zaloDisplayName: 'Minh Tran',
      uploadPhoto: true,
    }),
  });

  assert.equal(response.status, 200);
  assert.equal(
    (await response.json()).qr.photoUrl,
    'https://cdn.example/qr.png'
  );
  assert.deepEqual(calls, [
    {
      zaloUserId: 'zalo-user-1',
      zaloDisplayName: 'Minh Tran',
      uploadPhoto: true,
    },
  ]);
});

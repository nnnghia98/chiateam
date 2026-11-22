const test = require('node:test');
const assert = require('node:assert/strict');

const TOKEN = 'payment-routes-test-token';
const ADMIN_HEADERS = {
  'x-internal-api-auth': TOKEN,
  'x-admin-role': 'admin',
  'content-type': 'application/json',
};

function createFakePaymentService() {
  const webhookCalls = [];
  return {
    webhookCalls,
    async handleWebhook({ provider, rawBody, headers }) {
      webhookCalls.push({ provider, rawBody });
      if (headers['x-test-signature'] !== 'valid') {
        return {
          ok: false,
          statusCode: 401,
          body: { success: false, message: 'Unauthorized' },
        };
      }
      return {
        ok: true,
        statusCode: 200,
        body: { success: true, received: 1, duplicates: 0 },
      };
    },
    async providerStatus() {
      return { ok: true, stopPercent: 80, providers: [], warnings: [] };
    },
    async listOrders() {
      return { ok: true, orders: [] };
    },
    async listEvents() {
      return { ok: true, events: [] };
    },
    async getOrder(reference) {
      return { ok: true, order: { reference } };
    },
    async createOrder() {
      return { ok: true, order: { reference: 'CT12345678901' } };
    },
    async resolveOrder({ reference, decision }) {
      return { ok: true, order: { reference, status: decision } };
    },
    async listAccounts() {
      return { ok: true, accounts: [] };
    },
    async createAccount() {
      return { ok: false, code: 'INVALID_BANK_BIN', statusCode: 400 };
    },
    async setAccountActive(_id, active) {
      return { ok: true, account: { isActive: active } };
    },
  };
}

async function startServer(t, paymentService) {
  const previous = {
    INTERNAL_API_AUTH_TOKEN: process.env.INTERNAL_API_AUTH_TOKEN,
    MAINTENANCE_MODE: process.env.MAINTENANCE_MODE,
  };
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  process.env.INTERNAL_API_AUTH_TOKEN = TOKEN;
  process.env.MAINTENANCE_MODE = 'false';

  const { createUiApiServer } = require('./server');
  const application = createUiApiServer({ paymentService });
  t.after(() => application.stop());
  const { port } = await application.start(0, '127.0.0.1');
  return `http://127.0.0.1:${port}`;
}

test('payment webhooks bypass admin auth and use provider verification', async t => {
  const paymentService = createFakePaymentService();
  const baseUrl = await startServer(t, paymentService);

  const unauthorized = await fetch(`${baseUrl}/webhooks/payments/sepay`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 1 }),
  });
  assert.equal(unauthorized.status, 401);

  const accepted = await fetch(`${baseUrl}/webhooks/payments/sepay`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-test-signature': 'valid',
    },
    body: JSON.stringify({ id: 1, transferAmount: 1000 }),
  });
  assert.equal(accepted.status, 200);
  assert.deepEqual(await accepted.json(), {
    success: true,
    received: 1,
    duplicates: 0,
  });
  assert.equal(paymentService.webhookCalls.length, 2);
  assert.equal(paymentService.webhookCalls[1].provider, 'sepay');

  const wrongMethod = await fetch(`${baseUrl}/webhooks/payments/sepay`);
  assert.equal(wrongMethod.status, 405);
});

test('payment admin routes require the admin role', async t => {
  const baseUrl = await startServer(t, createFakePaymentService());

  const anonymous = await fetch(`${baseUrl}/api/payment-providers`);
  assert.equal(anonymous.status, 403);

  const viewer = await fetch(`${baseUrl}/api/payment-orders`, {
    headers: { 'x-internal-api-auth': TOKEN, 'x-admin-role': 'viewer' },
  });
  assert.equal(viewer.status, 403);

  const admin = await fetch(`${baseUrl}/api/payment-providers`, {
    headers: ADMIN_HEADERS,
  });
  assert.equal(admin.status, 200);
  assert.equal((await admin.json()).ok, true);

  const events = await fetch(`${baseUrl}/api/payment-events?status=review`, {
    headers: ADMIN_HEADERS,
  });
  assert.equal(events.status, 200);
  assert.deepEqual(await events.json(), { ok: true, events: [] });

  const created = await fetch(`${baseUrl}/api/payment-orders`, {
    method: 'POST',
    headers: ADMIN_HEADERS,
    body: JSON.stringify({ amount: 50000 }),
  });
  assert.equal(created.status, 200);
  assert.equal((await created.json()).order.reference, 'CT12345678901');

  const accounts = await fetch(`${baseUrl}/api/payment-accounts`, {
    method: 'POST',
    headers: ADMIN_HEADERS,
    body: JSON.stringify({ provider: 'sepay' }),
  });
  assert.equal(accounts.status, 400);
  assert.deepEqual(await accounts.json(), { error: 'INVALID_BANK_BIN' });

  const resolved = await fetch(
    `${baseUrl}/api/payment-orders/CT12345678901/resolve`,
    {
      method: 'POST',
      headers: ADMIN_HEADERS,
      body: JSON.stringify({ decision: 'paid' }),
    }
  );
  assert.equal(resolved.status, 200);
  assert.equal((await resolved.json()).order.status, 'paid');
});

const test = require('node:test');
const assert = require('node:assert/strict');

const { createPaymentClient } = require('./payment-client');

test('payment client completes a session and forwards unpaid details', async () => {
  const calls = [];
  let failure = null;
  const client = createPaymentClient({
    async request(path, options) {
      calls.push({ path, options });
      if (failure) throw failure;
      return { ok: true, archived: { id: 1 } };
    },
  });

  const completed = await client.complete('abc123');
  assert.deepEqual(completed, { ok: true, archived: { id: 1 } });
  assert.deepEqual(calls[0], {
    path: '/api/payment-session',
    options: {
      method: 'POST',
      body: { action: 'complete', sessionId: 'abc123' },
    },
  });

  failure = Object.assign(new Error('conflict'), {
    statusCode: 409,
    responseBody: {
      error: 'UNPAID_PLAYERS_REMAINING',
      data: { unpaidCount: 2 },
    },
  });
  const unpaid = await client.complete('abc123');
  assert.deepEqual(unpaid, {
    ok: false,
    error: 'UNPAID_PLAYERS_REMAINING',
    data: { unpaidCount: 2 },
  });
});

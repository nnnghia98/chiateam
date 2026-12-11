const test = require('node:test');
const assert = require('node:assert/strict');

const {
  createIncomingPaymentWebhookService,
} = require('./incoming-payment-webhook-service');

const SECRET = 'test-secret';
const ENV = { PAYMENT_WEBHOOK_SECRET: SECRET };

function createService({ result = {} } = {}) {
  const calls = [];
  const paymentSessions = {
    async recordTransfer(parsed, options) {
      calls.push({ parsed, options });
      return {
        ok: true,
        matched: false,
        review: false,
        ...result,
      };
    },
  };
  return {
    calls,
    service: createIncomingPaymentWebhookService({
      paymentSessions,
      env: ENV,
    }),
  };
}

test('webhook auth accepts bearer or header and rejects unconfigured/invalid', async () => {
  const harness = createService();
  const configured = createIncomingPaymentWebhookService({
    paymentSessions: {
      async recordTransfer() {
        return { ok: true };
      },
    },
    env: {},
  });

  assert.equal(
    (await configured.handleWebhook({ payload: {} })).statusCode,
    503
  );
  assert.equal(
    (await harness.service.handleWebhook({ headers: {}, payload: {} }))
      .statusCode,
    401
  );
  assert.equal(
    (
      await harness.service.handleWebhook({
        headers: { authorization: 'Bearer wrong' },
        payload: { text: '+50,000 VND ND: Alice' },
      })
    ).statusCode,
    401
  );
  assert.equal(
    (
      await harness.service.handleWebhook({
        headers: { 'x-webhook-secret': SECRET },
        payload: { text: '+50,000 VND ND: Alice' },
      })
    ).statusCode,
    200
  );
});

test('webhook ignores outgoing transfers before matching', async () => {
  const harness = createService();

  const result = await harness.service.handleWebhook({
    headers: { authorization: `Bearer ${SECRET}` },
    payload: { text: '-50,000 VND ND: Alice' },
  });

  assert.deepEqual(result, {
    statusCode: 200,
    body: { ok: true, ignored: true },
  });
  assert.equal(harness.calls.length, 0);
});

test('webhook returns structured matched, review, duplicate results', async () => {
  const matched = createService({
    result: {
      matched: true,
      review: false,
      player: {
        key: 'p1',
        name: 'Alice',
        status: 'paid',
        paidAmount: 300000,
      },
    },
  });
  const duplicate = createService({ result: { duplicate: true } });
  const review = createService({
    result: { matched: false, review: true, reviewEntry: { id: 'r1' } },
  });
  const payload = {
    text: 'bank transfer: +300,000 VND ND: Alice',
    eventId: 'evt-1',
    receivedAt: '2026-08-06T12:00:00Z',
  };

  const matchedResult = await matched.service.handleWebhook({
    headers: { authorization: `Bearer ${SECRET}` },
    payload,
  });
  assert.equal(matchedResult.body.matched, true);
  assert.equal(matchedResult.body.player.name, 'Alice');
  assert.equal(matched.calls[0].options.eventId, 'evt-1');

  assert.deepEqual(
    (
      await duplicate.service.handleWebhook({
        headers: { authorization: `Bearer ${SECRET}` },
        payload,
      })
    ).body,
    { ok: true, duplicate: true }
  );

  assert.equal(
    (
      await review.service.handleWebhook({
        headers: { authorization: `Bearer ${SECRET}` },
        payload,
      })
    ).body.review,
    true
  );
});

test('webhook rejects malformed payloads with 400', async () => {
  const harness = createService();

  const result = await harness.service.handleWebhook({
    headers: { authorization: `Bearer ${SECRET}` },
    payload: { text: 'no amount here' },
  });

  assert.equal(result.statusCode, 400);
  assert.equal(result.body.ok, false);
});

test('webhook returns ignored for non-chiateam transfers', async () => {
  const harness = createService({ result: { ignored: true } });

  const result = await harness.service.handleWebhook({
    headers: { authorization: `Bearer ${SECRET}` },
    payload: { text: 'PS: +50,000 VND ND: personal transfer' },
  });

  assert.deepEqual(result, {
    statusCode: 200,
    body: { ok: true, ignored: true },
  });
  assert.equal(harness.calls.length, 1);
});

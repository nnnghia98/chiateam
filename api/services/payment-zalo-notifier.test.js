const test = require('node:test');
const assert = require('node:assert/strict');

const { createPaymentZaloNotifier } = require('./payment-zalo-notifier');

function createSession(players) {
  return {
    matchDate: '2026-08-06',
    players,
  };
}

function createPlayer(overrides = {}) {
  return {
    name: 'Minh Tran',
    team: 'HOME',
    expectedAmount: 300000,
    paidAmount: 300000,
    status: 'paid',
    zaloUserId: 'zalo-001',
    zaloChatId: 'zalo-chat-001',
    ...overrides,
  };
}

function createHarness({
  env = { ZALO_BOT_TOKEN: 'token' },
  sendMessage = async () => ({ message_id: 'zalo-message-1' }),
  createClient,
} = {}) {
  const calls = [];
  const client = {
    async sendMessage(chatId, text, options) {
      calls.push({ chatId, text, options });
      return sendMessage(chatId, text, options);
    },
  };
  const factoryCalls = [];
  const notifier = createPaymentZaloNotifier({
    env,
    logger: { warn() {}, error() {} },
    createClient:
      createClient ||
      (options => {
        factoryCalls.push(options);
        return client;
      }),
  });

  return { calls, factoryCalls, notifier };
}

test('sends a full-payment confirmation to the linked Zalo chat', async () => {
  const player = createPlayer();
  const { calls, factoryCalls, notifier } = createHarness();

  const result = await notifier.notifyPayment({
    session: createSession([player]),
    player,
    amount: 300000,
  });

  assert.equal(result.sent, true);
  assert.equal(factoryCalls[0].token, 'token');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].chatId, 'zalo-chat-001');
  assert.match(calls[0].text, /Minh Tran đã đóng 300\.000 VND \(1\/1\)/);
  assert.doesNotMatch(calls[0].text, /Còn thiếu|Thừa/);
});

test('includes the remaining amount for a partial payment', async () => {
  const player = createPlayer({
    paidAmount: 100000,
    status: 'partial',
  });
  const { calls, notifier } = createHarness();

  const result = await notifier.notifyPayment({
    session: createSession([player]),
    player,
    amount: 100000,
  });

  assert.equal(result.sent, true);
  assert.match(calls[0].text, /đã đóng 100\.000 VND/);
  assert.match(calls[0].text, /Còn thiếu: 200\.000 VND/);
});

test('includes the excess amount for an overpayment', async () => {
  const player = createPlayer({ paidAmount: 320000 });
  const { calls, notifier } = createHarness();

  const result = await notifier.notifyPayment({
    session: createSession([player]),
    player,
    amount: 320000,
    excess: 20000,
  });

  assert.equal(result.sent, true);
  assert.match(calls[0].text, /Thừa: 20\.000 VND/);
});

test('does not send without a trusted Zalo chat link', async () => {
  for (const player of [
    createPlayer({ zaloChatId: null }),
    createPlayer({ zaloChatId: '   ' }),
    createPlayer({ zaloUserId: null }),
  ]) {
    const { calls, factoryCalls, notifier } = createHarness();
    const result = await notifier.notifyPayment({
      session: createSession([player]),
      player,
      amount: 300000,
    });

    assert.deepEqual(result, { sent: false, reason: 'NO_ZALO_CHAT' });
    assert.equal(calls.length, 0);
    assert.equal(factoryCalls.length, 0);
  }
});

test('does not create a client when ZALO_BOT_TOKEN is missing', async () => {
  const { calls, factoryCalls, notifier } = createHarness({
    env: {},
    createClient: () => {
      throw new Error('client should not be created');
    },
  });

  const result = await notifier.notifyPayment({
    session: createSession([createPlayer()]),
    player: createPlayer(),
    amount: 300000,
  });

  assert.deepEqual(result, { sent: false, reason: 'NO_TOKEN' });
  assert.equal(calls.length, 0);
  assert.equal(factoryCalls.length, 0);
});

test('isolates Zalo API errors from the payment webhook', async () => {
  const { notifier } = createHarness({
    sendMessage: async () => {
      throw new Error('Zalo is down');
    },
  });

  const result = await notifier.notifyPayment({
    session: createSession([createPlayer()]),
    player: createPlayer(),
    amount: 300000,
  });

  assert.deepEqual(result, { sent: false, reason: 'SEND_FAILED' });
});

test('times out a stalled Zalo send without throwing', async () => {
  const notifier = createPaymentZaloNotifier({
    env: { ZALO_BOT_TOKEN: 'token' },
    timeoutMs: 20,
    logger: { warn() {}, error() {} },
    createClient: () => ({
      sendMessage: () => new Promise(() => {}),
    }),
  });

  const result = await notifier.notifyPayment({
    session: createSession([createPlayer()]),
    player: createPlayer(),
    amount: 300000,
  });

  assert.deepEqual(result, { sent: false, reason: 'TIMEOUT' });
});

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  createPaymentTelegramNotifier,
} = require('./payment-telegram-notifier');

function createNotifier({ editFails = false } = {}) {
  const calls = [];
  const fetchImpl = async (url, options) => {
    const payload = JSON.parse(options.body);
    calls.push({ method: url.split('/').pop(), payload });
    if (editFails && url.endsWith('/editMessageText')) {
      return {
        ok: false,
        status: 400,
        async json() {
          return { ok: false, description: 'message to edit not found' };
        },
      };
    }
    return {
      ok: true,
      status: 200,
      async json() {
        return { ok: true, result: { message_id: 555 } };
      },
    };
  };
  return {
    calls,
    notifier: createPaymentTelegramNotifier({
      env: { TELEGRAM_BOT_TOKEN: 'token' },
      fetchImpl,
      logger: { warn() {}, error() {} },
    }),
  };
}

const session = {
  matchDate: '2026-08-06',
  chatId: '-100',
  threadId: '10',
  checklist: { chatId: '-100', threadId: '10', messageId: 77 },
  players: [
    {
      key: 'p1',
      name: 'Alice',
      team: 'HOME',
      expectedAmount: 300000,
      paidAmount: 300000,
      status: 'paid',
    },
    {
      key: 'p2',
      name: 'Bob',
      team: 'AWAY',
      expectedAmount: 200000,
      paidAmount: 0,
      status: 'unpaid',
    },
  ],
  review: [],
};

test('notifier edits the live checklist message when possible', async () => {
  const { calls, notifier } = createNotifier();
  const checklist = await notifier.syncChecklist(session);

  assert.deepEqual(checklist, {
    chatId: '-100',
    threadId: '10',
    messageId: 77,
  });
  assert.equal(calls[0].method, 'editMessageText');
  assert.equal(calls[0].payload.message_id, 77);
  assert.match(calls[0].payload.text, /Đã đóng: 1\/2/);
});

test('notifier falls back to a new message when editing fails', async () => {
  const { calls, notifier } = createNotifier({ editFails: true });
  const checklist = await notifier.syncChecklist(session);

  assert.equal(checklist.messageId, 555);
  assert.deepEqual(
    calls.map(call => call.method),
    ['editMessageText', 'sendMessage']
  );
  assert.equal(calls[1].payload.message_thread_id, '10');
});

test('notifier posts payment progress and review alerts', async () => {
  const { calls, notifier } = createNotifier();

  await notifier.notifyPayment({
    session,
    player: session.players[0],
    amount: 300000,
    excess: 0,
  });
  await notifier.notifyReview({
    session,
    review: { amount: 50000, memo: 'Unknown payer' },
  });

  assert.match(calls[0].payload.text, /Alice đã đóng 300\.000 VND \(1\/2\)/);
  assert.match(calls[1].payload.text, /Chuyển khoản chưa khớp/);
  assert.match(calls[1].payload.text, /50\.000 VND/);
});

test('notifier aborts a stalled Telegram fetch and body', async () => {
  const notifier = createPaymentTelegramNotifier({
    env: { TELEGRAM_BOT_TOKEN: 'token' },
    timeoutMs: 20,
    fetchImpl: (url, options) =>
      new Promise((resolve, reject) => {
        options.signal.addEventListener('abort', () => {
          const error = new Error('aborted');
          error.name = 'AbortError';
          reject(error);
        });
      }),
    logger: { warn() {}, error() {} },
  });

  await assert.rejects(
    notifier.syncChecklist(session),
    error => error.name === 'AbortError'
  );
});

test('notifier aborts a stalled response body read', async () => {
  const notifier = createPaymentTelegramNotifier({
    env: { TELEGRAM_BOT_TOKEN: 'token' },
    timeoutMs: 20,
    fetchImpl: (url, options) =>
      Promise.resolve({
        ok: true,
        status: 200,
        json: () =>
          new Promise((resolve, reject) => {
            options.signal.addEventListener('abort', () => {
              const error = new Error('aborted body');
              error.name = 'AbortError';
              reject(error);
            });
          }),
      }),
    logger: { warn() {}, error() {} },
  });

  await assert.rejects(
    notifier.syncChecklist(session),
    error => error.name === 'AbortError'
  );
});

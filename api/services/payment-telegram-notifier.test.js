const test = require('node:test');
const assert = require('node:assert/strict');

const {
  createPaymentTelegramNotifier,
} = require('./payment-telegram-notifier');

function createNotifier({
  editFails = false,
  sendError = null,
  env = { TELEGRAM_BOT_TOKEN: 'token' },
} = {}) {
  const calls = [];
  let failedSend = false;
  const fetchImpl = async (url, options) => {
    const payload = JSON.parse(options.body);
    const method = url.split('/').pop();
    calls.push({ method, payload });
    if (editFails && method === 'editMessageText') {
      return {
        ok: false,
        status: 400,
        async json() {
          return { ok: false, description: 'message to edit not found' };
        },
      };
    }
    if (sendError && method === 'sendMessage' && !failedSend) {
      failedSend = true;
      return {
        ok: false,
        status: 400,
        async json() {
          return { ok: false, description: sendError };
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
      env,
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

test('payment notices retry without message_thread_id when the topic is missing', async () => {
  for (const description of [
    'Bad Request: message thread not found',
    'Bad Request: TOPIC_CLOSED',
  ]) {
    const { calls, notifier } = createNotifier({ sendError: description });
    const result = await notifier.notifyPayment({
      session,
      player: session.players[0],
      amount: 300000,
      excess: 0,
    });

    assert.equal(result.message_id, 555);
    assert.equal(calls.length, 2);
    assert.equal(calls[0].payload.message_thread_id, '10');
    assert.equal(Object.hasOwn(calls[1].payload, 'message_thread_id'), false);
  }
});

test('review notices retry without message_thread_id when the topic is missing', async () => {
  for (const description of [
    'Bad Request: message thread not found',
    'Bad Request: TOPIC_CLOSED',
  ]) {
    const { calls, notifier } = createNotifier({ sendError: description });
    const result = await notifier.notifyReview({
      session,
      review: { amount: 50000, memo: 'Unknown payer' },
    });

    assert.equal(result.message_id, 555);
    assert.equal(calls.length, 2);
    assert.equal(calls[0].payload.message_thread_id, '10');
    assert.equal(Object.hasOwn(calls[1].payload, 'message_thread_id'), false);
  }
});

test('checklist sends retry without a thread and store a null thread id', async () => {
  for (const description of [
    'Bad Request: message thread not found',
    'Bad Request: TOPIC_CLOSED',
  ]) {
    const { calls, notifier } = createNotifier({ sendError: description });
    const checklist = await notifier.syncChecklist({
      ...session,
      checklist: null,
    });

    assert.deepEqual(checklist, {
      chatId: '-100',
      threadId: null,
      messageId: 555,
    });
    assert.equal(calls.length, 2);
    assert.equal(calls[0].payload.message_thread_id, '10');
    assert.equal(Object.hasOwn(calls[1].payload, 'message_thread_id'), false);
  }
});

test('explicit channel routing and unrelated errors do not retry without a thread', async () => {
  const routed = createNotifier({
    sendError: 'Bad Request: message thread not found',
    env: {
      TELEGRAM_BOT_TOKEN: 'token',
      TELEGRAM_CHANNEL_ROUTING: JSON.stringify({
        default: { chatId: '-100', threadId: '10' },
        channels: [],
        routes: {},
      }),
    },
  });
  await assert.rejects(
    routed.notifier.syncChecklist({ ...session, checklist: null }),
    /message thread not found/
  );
  assert.equal(routed.calls.length, 1);

  const unrelated = createNotifier({
    sendError: 'Bad Request: chat not found',
  });
  await assert.rejects(
    unrelated.notifier.notifyReview({
      session,
      review: { amount: 50000, memo: 'Unknown' },
    }),
    /chat not found/
  );
  assert.equal(unrelated.calls.length, 1);
});

test('checklist edits reuse the stored null-thread destination after a fallback', async () => {
  const { calls, notifier } = createNotifier({
    sendError: 'Bad Request: message thread not found',
  });

  const first = await notifier.syncChecklist({
    ...session,
    checklist: null,
  });
  const second = await notifier.syncChecklist({
    ...session,
    checklist: first,
  });

  assert.deepEqual(first, {
    chatId: '-100',
    threadId: null,
    messageId: 555,
  });
  assert.deepEqual(second, first);
  assert.deepEqual(
    calls.map(call => call.method),
    ['sendMessage', 'sendMessage', 'editMessageText']
  );
  assert.equal(calls[2].payload.chat_id, '-100');
  assert.equal(calls[2].payload.message_id, 555);
  assert.equal(Object.hasOwn(calls[2].payload, 'message_thread_id'), false);
});

test('completion notice edits the checklist with the saved-to-DB note', async () => {
  const { calls, notifier } = createNotifier();
  const paidSession = {
    ...session,
    players: session.players.map(player => ({
      ...player,
      paidAmount: player.expectedAmount,
      status: 'paid',
    })),
  };

  const checklist = await notifier.notifyCompleted({
    session: paidSession,
    archived: { id: 12 },
  });

  assert.deepEqual(checklist, {
    chatId: '-100',
    threadId: '10',
    messageId: 77,
  });
  assert.equal(calls[0].method, 'editMessageText');
  assert.match(
    calls[0].payload.text,
    /Đã hoàn tất và lưu danh sách thanh toán vào DB/
  );
});

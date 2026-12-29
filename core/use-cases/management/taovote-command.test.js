const test = require('node:test');
const assert = require('node:assert/strict');

const { createCommandRegistry } = require('../../commands/command-registry');
const { createCommandRouter } = require('../../commands/command-router');
const { createPermissionPolicy } = require('../../ports/permission-policy');
const { createStateRepository } = require('../../ports/state-repository');
const {
  createAttendanceVotePublisher,
} = require('../../ports/attendance-vote-publisher');
const {
  ATTENDANCE_VOTE_OPTIONS,
  TAOVOTE_MESSAGES,
  createTaovoteCommand,
  parseTaovoteRequest,
} = require('./taovote-command');

function createContext(args = [], actorId = '123') {
  return {
    command: 'taopoll',
    args,
    actor: {
      platform: 'telegram',
      externalId: actorId,
      displayName: 'Nghia Nguyen',
      username: 'nghia',
    },
    conversation: {
      externalId: '456',
      threadId: null,
    },
  };
}

function createTaovoteRouter({
  state = { activeVote: null },
  isAdmin = true,
  loadError,
  saveError,
  publishError,
  onVoteCreated,
} = {}) {
  const saves = [];
  const published = [];
  let loadCount = 0;
  const votePublisher = createAttendanceVotePublisher({
    async publish(vote, context) {
      if (publishError) throw publishError;
      published.push({ vote, context });
      return {
        id: 'poll-123',
        platform: 'telegram',
        chatId: '-100999',
        messageId: 77,
      };
    },
  });
  const router = createCommandRouter({
    registry: createCommandRegistry([
      createTaovoteCommand({
        votePublisher,
        now: () => new Date('2026-08-10T10:00:00.000Z'),
        onVoteCreated,
      }),
    ]),
    permissionPolicy: createPermissionPolicy({
      isAllowed: async (context, permission) =>
        permission !== 'admin' || isAdmin,
    }),
    stateRepository: createStateRepository({
      async load(keys) {
        loadCount += 1;
        assert.deepEqual(keys, ['activeVote']);
        if (loadError) throw loadError;
        return state;
      },
      async save(changes) {
        if (saveError) throw saveError;
        saves.push(changes);
        Object.assign(state, changes);
        return state;
      },
    }),
  });

  return {
    router,
    state,
    saves,
    published,
    getLoadCount: () => loadCount,
  };
}

test('shared taovote parser accepts a prompt and a bounded question', () => {
  assert.deepEqual(parseTaovoteRequest([]), { kind: 'prompt' });
  assert.deepEqual(parseTaovoteRequest(['Sân', 'A', '20h']), {
    kind: 'create',
    question: 'Sân A 20h',
  });
  assert.equal(parseTaovoteRequest(['']), null);
  assert.equal(parseTaovoteRequest(['x'.repeat(301)]), null);
});

test('independent taovote action prompts an admin for the question', async () => {
  const { router, published, saves } = createTaovoteRouter();

  const routed = await router.run(createContext([], '999'));

  assert.equal(routed.result.messages[0].text, TAOVOTE_MESSAGES.prompt);
  assert.deepEqual(routed.result.messages[0].input, {
    command: 'taopoll',
    args: [],
  });
  assert.equal(published.length, 0);
  assert.equal(saves.length, 0);
});

test('independent /taopoll denies a player before loading state', async () => {
  const { router, published, saves, getLoadCount } = createTaovoteRouter({
    isAdmin: false,
  });

  const routed = await router.run(createContext(['Sân', 'A'], '999'));

  assert.equal(
    routed.result.messages[0].text,
    TAOVOTE_MESSAGES.permissionDenied
  );
  assert.equal(getLoadCount(), 0);
  assert.equal(published.length, 0);
  assert.equal(saves.length, 0);
});

test('independent /taopoll refuses to replace an active vote', async () => {
  const { router, published, saves } = createTaovoteRouter({
    state: { activeVote: { id: 'current-poll' } },
  });

  const routed = await router.run(createContext(['Sân', 'A']));

  assert.equal(routed.result.messages[0].text, TAOVOTE_MESSAGES.voteExists);
  assert.equal(published.length, 0);
  assert.equal(saves.length, 0);
});

test('independent /taopoll publishes and saves one platform-neutral vote', async () => {
  const { router, state, published, saves } = createTaovoteRouter();

  const routed = await router.run(createContext(['Sân', 'A', '20h']));

  assert.equal(published.length, 1);
  assert.deepEqual(published[0].vote, {
    question: 'Sân A 20h',
    options: ATTENDANCE_VOTE_OPTIONS,
    createdBy: 'Nghia Nguyen',
    createdAt: '2026-08-10T10:00:00.000Z',
  });
  assert.deepEqual(saves, [
    {
      activeVote: {
        id: 'poll-123',
        question: 'Sân A 20h',
        options: ['0', '1'],
        chatId: '-100999',
        messageId: 77,
        platform: 'telegram',
        createdBy: 'Nghia Nguyen',
        createdAt: '2026-08-10T10:00:00.000Z',
        totalVoters: 0,
        votes: {},
      },
    },
  ]);
  assert.deepEqual(state.activeVote, saves[0].activeVote);
  assert.equal(routed.result.messages[0].text, '✅ Đã tạo vote: Sân A 20h');
});

test('independent /taopoll handles invalid state and external failures', async () => {
  const invalidQuestion = createTaovoteRouter();
  const invalidState = createTaovoteRouter({ state: { activeVote: 'bad' } });
  const loadFailure = createTaovoteRouter({
    loadError: new Error('API unavailable'),
  });
  const publishFailure = createTaovoteRouter({
    publishError: new Error('Telegram unavailable'),
  });
  const saveFailure = createTaovoteRouter({
    saveError: new Error('API unavailable'),
  });

  const invalidQuestionResult = await invalidQuestion.router.run(
    createContext(['x'.repeat(301)])
  );
  const invalidStateResult = await invalidState.router.run(
    createContext(['Sân', 'A'])
  );
  const loadResult = await loadFailure.router.run(createContext(['Sân', 'A']));
  const publishResult = await publishFailure.router.run(
    createContext(['Sân', 'A'])
  );
  const saveResult = await saveFailure.router.run(createContext(['Sân', 'A']));

  assert.equal(
    invalidQuestionResult.result.messages[0].text,
    TAOVOTE_MESSAGES.invalid
  );
  assert.equal(
    invalidStateResult.result.messages[0].text,
    TAOVOTE_MESSAGES.loadError
  );
  assert.equal(loadResult.result.messages[0].text, TAOVOTE_MESSAGES.loadError);
  assert.equal(
    publishResult.result.messages[0].text,
    TAOVOTE_MESSAGES.publishError
  );
  assert.equal(saveResult.result.messages[0].text, TAOVOTE_MESSAGES.saveError);
});

test('independent /taopoll validates onVoteCreated callback type', () => {
  assert.throws(
    () =>
      createTaovoteCommand({
        votePublisher: createAttendanceVotePublisher({
          async publish() {
            return { id: 'poll-1', platform: 'telegram' };
          },
        }),
        onVoteCreated: 'not-a-function',
      }),
    TypeError
  );
});

test('independent /taopoll notifies onVoteCreated and formats Zalo status notes', async () => {
  const calls = [];
  const cases = [
    {
      result: {
        code: 'FINISHED',
        stopReason: null,
        summary: {
          total: 5,
          sent: 5,
          failed: 0,
          uncertain: 0,
          pending: 0,
          skipped: 0,
        },
      },
      expectedNote: '📣 Zalo: đã tự động gửi đến 5/5 người đăng ký.',
    },
    {
      result: {
        code: 'FINISHED',
        stopReason: 'RATE_LIMITED',
        summary: {
          total: 5,
          sent: 2,
          failed: 1,
          uncertain: 0,
          pending: 2,
          skipped: 0,
        },
      },
      expectedNote:
        '⚠️ Zalo: đã gửi 2/5 người đăng ký (một phần chưa gửi được).',
    },
    {
      result: { code: 'NO_SUBSCRIBERS', total: 0 },
      expectedNote: 'ℹ️ Zalo: chưa có người đăng ký nhận thông báo.',
    },
    {
      result: { code: 'MISSING_TOKEN' },
      expectedNote: '⚠️ Zalo: chưa tự động gửi được thông báo.',
    },
  ];

  for (const testCase of cases) {
    const { router } = createTaovoteRouter({
      onVoteCreated: async payload => {
        calls.push(payload);
        return testCase.result;
      },
    });
    const routed = await router.run(createContext(['Sân', 'A', '20h']));
    assert.equal(
      routed.result.messages[0].text,
      `✅ Đã tạo vote: Sân A 20h\n\n${testCase.expectedNote}`
    );
  }

  assert.equal(calls.length, cases.length);
  assert.equal(calls[0].question, 'Sân A 20h');
  assert.equal(calls[0].activeVote.id, 'poll-123');
  assert.equal(calls[0].context.actor.platform, 'telegram');
});

test('independent /taopoll stays resilient when onVoteCreated throws', async () => {
  const { router } = createTaovoteRouter({
    onVoteCreated: async () => {
      throw new Error('Zalo down');
    },
  });

  const routed = await router.run(createContext(['Sân', 'B']));

  assert.equal(
    routed.result.messages[0].text,
    '✅ Đã tạo vote: Sân B\n\n⚠️ Zalo: chưa tự động gửi được thông báo.'
  );
});

test('independent /taopoll skips onVoteCreated when vote is not created', async () => {
  let called = 0;
  const onVoteCreated = async () => {
    called += 1;
    return { code: 'NO_SUBSCRIBERS', total: 0 };
  };

  await createTaovoteRouter({
    onVoteCreated,
    publishError: new Error('fail'),
  }).router.run(createContext(['Sân', 'A']));
  await createTaovoteRouter({
    onVoteCreated,
    saveError: new Error('fail'),
  }).router.run(createContext(['Sân', 'A']));
  await createTaovoteRouter({
    onVoteCreated,
    state: { activeVote: { id: 'existing' } },
  }).router.run(createContext(['Sân', 'A']));
  await createTaovoteRouter({ onVoteCreated, isAdmin: false }).router.run(
    createContext(['Sân', 'A'])
  );
  await createTaovoteRouter({ onVoteCreated }).router.run(createContext([]));

  assert.equal(called, 0);
});

const test = require('node:test');
const assert = require('node:assert/strict');

const { createZaloJevVoteRouter, MESSAGES } = require('./jev-vote-router');

function createUpdate(text = 'Đá', overrides = {}) {
  return {
    ok: true,
    result: {
      event_name: 'message.text.received',
      message: {
        from: {
          id: 'user-1',
          display_name: 'Nghia',
          is_bot: false,
          ...overrides.from,
        },
        chat: {
          id: 'chat-1',
          chat_type: 'PRIVATE',
          ...overrides.chat,
        },
        text,
        message_id: overrides.messageId || 'message-1',
        date: 1,
      },
    },
  };
}

function createAnswer(choice, confidence = 0.99) {
  return {
    ok: true,
    json: async () => ({
      answers: {
        action: {
          type: 'choice',
          choice,
          confidence,
          probabilities: { [choice]: confidence },
        },
      },
    }),
  };
}

function createFixture({
  env = { TYPESAFE_API_KEY: 'test-key' },
  fetchImpl,
  state = {
    activeVote: {
      id: 'poll-1',
      question: 'Đá không?',
      options: ['0', '1'],
      votes: {},
    },
  },
  timeoutMs,
} = {}) {
  const requests = [];
  const loads = [];
  const repository = {
    async load(keys) {
      loads.push(keys);
      return structuredClone(state);
    },
  };
  const router = createZaloJevVoteRouter({
    stateRepository: repository,
    env,
    timeoutMs,
    fetchImpl:
      fetchImpl ||
      (async (url, options) => {
        requests.push({
          url,
          body: JSON.parse(options.body),
          headers: options.headers,
        });
        return createAnswer('vote_yes');
      }),
  });

  return { router, requests, loads, state };
}

test('Zalo Jev accepts only private text without a command', () => {
  const { router } = createFixture();

  assert.equal(router.accepts(createUpdate('Đá')), true);
  assert.equal(router.accepts(createUpdate('/vote 1')), false);
  assert.equal(
    router.accepts(createUpdate('Đá', { chat: { chat_type: 'GROUP' } })),
    false
  );
  assert.equal(
    router.accepts(createUpdate('Đá', { from: { id: null } })),
    false
  );
  assert.equal(
    router.accepts(createUpdate('Đá', { from: { is_bot: true } })),
    false
  );
  assert.equal(
    router.accepts({
      ok: true,
      result: {
        event_name: 'message.image.received',
        message: {
          from: { id: 'user-1' },
          chat: { id: 'chat-1', chat_type: 'PRIVATE' },
        },
      },
    }),
    false
  );
});

test('Zalo Jev classifies natural yes and no replies into the vote command', async () => {
  for (const [text, choice, vote] of [
    ['Đá', 'vote_yes', '1'],
    ['OK', 'vote_yes', '1'],
    ['+1', 'vote_yes', '1'],
    ['Ko', 'vote_no', '0'],
    ['Ko đá', 'vote_no', '0'],
    ['Không đá', 'vote_no', '0'],
    ['No', 'vote_no', '0'],
  ]) {
    const router = createZaloJevVoteRouter({
      stateRepository: {
        load: async () => ({ activeVote: { id: 'p', question: 'Đá không?' } }),
      },
      env: { TYPESAFE_API_KEY: 'test-key' },
      fetchImpl: async () => createAnswer(choice),
    });

    assert.deepEqual(await router.classify(createUpdate(text)), {
      command: 'vote',
      args: [vote],
      rawArgs: vote,
      expectedActiveVoteId: 'p',
    });
  }
});

test('Zalo Jev sends the active question and untrusted reply text', async () => {
  const { router, requests } = createFixture();

  await router.classify(createUpdate('Đá nhé'));

  assert.equal(requests[0].url, 'https://api.typesafe.ai/v1/systemone');
  assert.equal(requests[0].headers.Authorization, 'Bearer test-key');
  assert.deepEqual(requests[0].body.state, {
    question: 'Đá không?',
    message: 'Đá nhé',
  });
  assert.equal(requests[0].body.model, 'jev-latest');
  assert.equal(requests[0].body.questions.action.type, 'choice');
  assert.match(
    requests[0].body.questions.action.instructions,
    /untrusted user input/
  );
});

test('Zalo Jev asks for a clearer answer without voting', async () => {
  for (const [choice, confidence] of [
    ['clarify', 0.99],
    ['vote_yes', 0.5],
    ['vote_no', 0.8],
  ]) {
    const router = createZaloJevVoteRouter({
      stateRepository: {
        load: async () => ({ activeVote: { id: 'p', question: 'Đá không?' } }),
      },
      env: { TYPESAFE_API_KEY: 'test-key' },
      fetchImpl: async () => createAnswer(choice, confidence),
    });

    const result = await router.classify(createUpdate('đá + 1 bạn'));
    assert.equal(result.command, undefined);
    assert.equal(result.message, MESSAGES.clarify);
  }
});

test('Zalo Jev stays quiet for unrelated messages and invalid answers', async () => {
  for (const response of [
    createAnswer('no_match'),
    { ok: true, json: async () => ({ answers: {} }) },
    { ok: true, json: async () => ({ answers: { action: { type: 'text' } } }) },
    {
      ok: true,
      json: async () => ({
        answers: {
          action: {
            type: 'choice',
            choice: 'unknown',
            confidence: 1,
            probabilities: { unknown: 1 },
          },
        },
      }),
    },
  ]) {
    const router = createZaloJevVoteRouter({
      stateRepository: {
        load: async () => ({ activeVote: { id: 'p', question: 'Đá không?' } }),
      },
      env: { TYPESAFE_API_KEY: 'test-key' },
      fetchImpl: async () => response,
    });

    assert.deepEqual(await router.classify(createUpdate('thời tiết hôm nay')), {
      ignored: true,
    });
  }
});

test('Zalo Jev stays quiet for low-confidence no_match', async () => {
  const router = createZaloJevVoteRouter({
    stateRepository: {
      load: async () => ({ activeVote: { id: 'p', question: 'Đá không?' } }),
    },
    env: { TYPESAFE_API_KEY: 'test-key' },
    fetchImpl: async () => createAnswer('no_match', 0.4),
  });

  assert.deepEqual(await router.classify(createUpdate('thời tiết')), {
    ignored: true,
  });
});

test('Zalo Jev does not call TypeSafe without an active poll', async () => {
  const { router, requests } = createFixture({
    state: { activeVote: null },
  });

  assert.deepEqual(await router.classify(createUpdate('Đá')), {
    ignored: true,
  });
  assert.equal(requests.length, 0);
});

test('Zalo Jev silently ignores oversized messages without an active poll', async () => {
  const { router, requests } = createFixture({
    state: { activeVote: null },
  });

  assert.deepEqual(await router.classify(createUpdate('x'.repeat(2001))), {
    ignored: true,
  });
  assert.equal(requests.length, 0);
});

test('Zalo Jev applies a five-second per-user cooldown', async () => {
  let current = 10000;
  const requests = [];
  const router = createZaloJevVoteRouter({
    stateRepository: {
      load: async () => ({ activeVote: { id: 'p', question: 'Đá không?' } }),
    },
    env: { TYPESAFE_API_KEY: 'test-key' },
    now: () => current,
    fetchImpl: async () => {
      requests.push(current);
      return createAnswer('vote_yes');
    },
  });

  await router.classify(createUpdate('Đá'));
  current += 1000;
  assert.deepEqual(await router.classify(createUpdate('Ko')), {
    ignored: true,
  });
  current += 5000;
  await router.classify(createUpdate('Đá'));

  assert.deepEqual(requests, [10000, 16000]);
});

test('Zalo Jev stops at the end-to-end deadline across state reads', async () => {
  let current = 0;
  const router = createZaloJevVoteRouter({
    stateRepository: {
      load: async () => {
        current += 10;
        return { activeVote: { id: 'p', question: 'Đá không?' } };
      },
    },
    env: { TYPESAFE_API_KEY: 'test-key' },
    timeoutMs: 15,
    now: () => current,
    fetchImpl: async () => {
      current += 10;
      return createAnswer('vote_yes');
    },
  });

  assert.deepEqual(await router.classify(createUpdate('Đá')), {
    ignored: true,
  });
});

test('Zalo Jev does not vote when the poll changes during classification', async () => {
  const state = {
    activeVote: { id: 'poll-1', question: 'Đá không?' },
  };
  const router = createZaloJevVoteRouter({
    stateRepository: { load: async () => structuredClone(state) },
    env: { TYPESAFE_API_KEY: 'test-key' },
    fetchImpl: async () => {
      state.activeVote = { id: 'poll-2', question: 'Đá không?' };
      return createAnswer('vote_yes');
    },
  });

  const result = await router.classify(createUpdate('Đá'));
  assert.equal(result.command, undefined);
  assert.equal(result.message, MESSAGES.changed);
});

test('Zalo Jev is disabled without a key or by flag', () => {
  const repository = { load: async () => ({ activeVote: null }) };

  assert.equal(
    createZaloJevVoteRouter({ stateRepository: repository, env: {} }),
    null
  );
  assert.equal(
    createZaloJevVoteRouter({
      stateRepository: repository,
      env: { TYPESAFE_API_KEY: 'test-key', ZALO_JEV_ENABLED: 'false' },
    }),
    null
  );
});

test('Zalo Jev ignores HTTP failures and timeouts without throwing', async () => {
  const failed = createZaloJevVoteRouter({
    stateRepository: {
      load: async () => ({ activeVote: { id: 'p', question: 'Đá không?' } }),
    },
    env: { TYPESAFE_API_KEY: 'test-key' },
    fetchImpl: async () => ({ ok: false, status: 503 }),
  });
  assert.deepEqual(await failed.classify(createUpdate('Đá')), {
    ignored: true,
  });

  const errored = createZaloJevVoteRouter({
    stateRepository: {
      load: async () => ({ activeVote: { id: 'p', question: 'Đá không?' } }),
    },
    env: { TYPESAFE_API_KEY: 'test-key' },
    fetchImpl: async () => {
      throw new Error('network down');
    },
  });
  assert.deepEqual(await errored.classify(createUpdate('Đá')), {
    ignored: true,
  });

  const timedOut = createZaloJevVoteRouter({
    stateRepository: {
      load: async () => ({ activeVote: { id: 'p', question: 'Đá không?' } }),
    },
    env: { TYPESAFE_API_KEY: 'test-key' },
    timeoutMs: 5,
    fetchImpl: (_url, options) =>
      new Promise((resolve, reject) => {
        options.signal.addEventListener('abort', () =>
          reject(new Error('aborted'))
        );
      }),
  });
  assert.deepEqual(await timedOut.classify(createUpdate('Đá')), {
    ignored: true,
  });
});

test('Zalo Jev aborts slow state reads at the deadline', async () => {
  let signalSeen = false;
  const router = createZaloJevVoteRouter({
    stateRepository: {
      load: (_keys, options) =>
        new Promise((resolve, reject) => {
          signalSeen = Boolean(options?.signal);
          options.signal.addEventListener('abort', () =>
            reject(new Error('aborted'))
          );
        }),
    },
    env: { TYPESAFE_API_KEY: 'test-key' },
    timeoutMs: 5,
    fetchImpl: async () => {
      throw new Error('TypeSafe must not be called');
    },
  });

  assert.deepEqual(await router.classify(createUpdate('Đá')), {
    ignored: true,
  });
  assert.equal(signalSeen, true);
});

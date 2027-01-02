const test = require('node:test');
const assert = require('node:assert/strict');

const { createCommandRegistry } = require('../../commands/command-registry');
const { createCommandRouter } = require('../../commands/command-router');
const { createStateRepository } = require('../../ports/state-repository');
const { ATTENDANCE_VOTE_OPTIONS } = require('./attendance-vote');
const {
  VOTE_MESSAGES,
  createVoteCommand,
  getVoteIdentityKey,
  parseVoteChoice,
} = require('./vote-command');

function createContext(args = [], overrides = {}) {
  return {
    command: 'vote',
    args,
    actor: {
      platform: 'zalo',
      externalId: 'zalo-user',
      displayName: 'Minh',
      ...overrides,
    },
    conversation: { externalId: 'zalo-chat', threadId: null },
  };
}

function createVote() {
  return {
    id: 'poll-1',
    platform: 'telegram',
    question: 'Sân A 20h',
    options: ATTENDANCE_VOTE_OPTIONS,
    totalVoters: 1,
    votes: {
      123: { id: 123, name: 'Lan', options: [1] },
    },
  };
}

function createVoteRouter({
  state = { activeVote: createVote() },
  loadError,
  saveError,
} = {}) {
  const saves = [];
  const router = createCommandRouter({
    registry: createCommandRegistry([createVoteCommand()]),
    stateRepository: createStateRepository({
      async load(keys) {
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

  return { router, saves, state };
}

test('text vote parser accepts the two current vote choices', () => {
  assert.deepEqual(parseVoteChoice(['0']), {
    choice: '0',
    choiceIndex: 0,
    partySize: 0,
  });
  assert.deepEqual(parseVoteChoice(['1']), {
    choice: '1',
    choiceIndex: 1,
    partySize: 1,
  });
  assert.equal(parseVoteChoice([]), null);
  assert.equal(parseVoteChoice(['2']), null);
  assert.equal(parseVoteChoice(['1', '2']), null);
});

test('Telegram vote identity keeps compatibility with native poll answers', () => {
  assert.equal(
    getVoteIdentityKey({ platform: 'telegram', externalId: '123' }),
    '123'
  );
  assert.equal(
    getVoteIdentityKey({ platform: 'zalo', externalId: '123' }),
    'zalo:123'
  );
});

test('independent /vote stores a platform-qualified voter', async () => {
  const { router, saves, state } = createVoteRouter();

  const routed = await router.run(createContext(['1']));

  assert.equal(saves.length, 1);
  assert.deepEqual(state.activeVote.votes['zalo:zalo-user'], {
    id: 'zalo-user',
    platform: 'zalo',
    name: 'Minh',
    choice: '1',
    optionIndex: 1,
    options: [1],
  });
  assert.equal(state.activeVote.totalVoters, 2);
  assert.match(routed.result.messages[0].text, /Minh: ⚽️ Đá/);
  assert.equal(routed.result.messages[0].channel, 'source');
});

test('independent /vote changes a choice and skips an unchanged save', async () => {
  const { router, saves, state } = createVoteRouter();

  await router.run(createContext(['1']));
  const unchanged = await router.run(createContext(['1']));
  const declined = await router.run(createContext(['0']));

  assert.equal(saves.length, 2);
  assert.match(unchanged.result.messages[0].text, /vẫn chọn ⚽️ Đá/);
  assert.match(declined.result.messages[0].text, /🫷 Thôi/);
  assert.equal(state.activeVote.totalVoters, 1);
  assert.equal(state.activeVote.votes['zalo:zalo-user'].choice, '0');
});

test('independent /vote handles invalid, empty, and repository failures', async () => {
  const valid = createVoteRouter();
  const empty = createVoteRouter({ state: { activeVote: null } });
  const invalid = createVoteRouter({
    state: { activeVote: { question: 'bad' } },
  });
  const loadFailure = createVoteRouter({
    loadError: new Error('API unavailable'),
  });
  const saveFailure = createVoteRouter({
    saveError: new Error('API unavailable'),
  });

  const invalidInput = await valid.router.run(createContext(['5']));
  const noVote = await empty.router.run(createContext(['1']));
  const invalidState = await invalid.router.run(createContext(['1']));
  const loadResult = await loadFailure.router.run(createContext(['1']));
  const saveResult = await saveFailure.router.run(createContext(['1']));

  assert.equal(invalidInput.result.messages[0].text, VOTE_MESSAGES.usage);
  assert.equal(noVote.result.messages[0].text, VOTE_MESSAGES.noVote);
  assert.equal(invalidState.result.messages[0].text, VOTE_MESSAGES.loadError);
  assert.equal(loadResult.result.messages[0].text, VOTE_MESSAGES.loadError);
  assert.equal(saveResult.result.messages[0].text, VOTE_MESSAGES.saveError);
});

test('direct /vote without Jev expectedActiveVoteId still uses per-voter guarded patch so concurrent votes survive', async () => {
  const sharedVote = createVote();
  const guards = [];
  let releaseFirst;
  const firstReadReady = new Promise(resolve => {
    releaseFirst = resolve;
  });
  let loadCount = 0;

  const router = createCommandRouter({
    registry: createCommandRegistry([createVoteCommand()]),
    stateRepository: createStateRepository({
      async load() {
        loadCount += 1;
        const snapshot = structuredClone({ activeVote: sharedVote });
        if (loadCount === 1) {
          await firstReadReady;
        } else {
          releaseFirst();
        }
        return snapshot;
      },
      async save(changes, options) {
        guards.push(options);
        assert.equal(options?.expectedActiveVoteId, 'poll-1');
        assert.ok(options?.vote?.key);
        sharedVote.votes[options.vote.key] = options.vote.value;
        sharedVote.totalVoters = Object.values(sharedVote.votes).filter(
          v => (v.options?.[0] ?? 0) > 0
        ).length;
        return { activeVote: structuredClone(sharedVote) };
      },
    }),
  });

  await Promise.all([
    router.run(
      createContext(['1'], {
        platform: 'zalo',
        externalId: 'z-1',
        displayName: 'Alice',
      })
    ),
    router.run(
      createContext(['1'], {
        platform: 'zalo',
        externalId: 'z-2',
        displayName: 'Bob',
      })
    ),
  ]);

  assert.equal(guards.length, 2);
  assert.equal(sharedVote.votes['zalo:z-1'].name, 'Alice');
  assert.equal(sharedVote.votes['zalo:z-2'].name, 'Bob');
  assert.equal(sharedVote.totalVoters, 3);
});

test('/vote shows a back button to the vote hub on Telegram only', async () => {
  const { router } = createVoteRouter();

  const telegram = await router.run(
    createContext([], { platform: 'telegram', externalId: '1' })
  );
  const messenger = await router.run(
    createContext([], { platform: 'messenger', externalId: '1' })
  );

  assert.equal(telegram.result.messages[0].actions.at(-1).command, '/hub vote');
  assert.equal(
    messenger.result.messages[0].actions.some(
      action => action.command === '/hub vote'
    ),
    false
  );
});

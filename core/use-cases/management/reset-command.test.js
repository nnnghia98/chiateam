const test = require('node:test');
const assert = require('node:assert/strict');

const { createCommandRegistry } = require('../../commands/command-registry');
const { createCommandRouter } = require('../../commands/command-router');
const {
  createAttendanceVoteController,
} = require('../../ports/attendance-vote-controller');
const { createPermissionPolicy } = require('../../ports/permission-policy');
const { createStateRepository } = require('../../ports/state-repository');
const {
  RESET_MESSAGES,
  RESET_STATE_KEYS,
  createResetCommand,
} = require('./reset-command');

function createContext(args = [], actorId = '123') {
  return {
    command: 'reset',
    args,
    actor: { platform: 'telegram', externalId: actorId },
    conversation: { externalId: '456', threadId: null },
  };
}

function createResetRouter({ isAdmin = true, loadError, saveError } = {}) {
  const state = {
    bench: [[1, { name: 'Alice' }]],
    teamA: [[1, { name: 'Alice' }]],
    teamB: [],
    team3A: [],
    team3B: [],
    team3C: [],
    manifest: [{ relation: 'same' }],
    san: 'Sân A',
    tiensan: 500000,
    tiennuoc: 80000,
    teamThua: 'AWAY',
    activeVote: { platform: 'telegram', chatId: '456', messageId: 77 },
    paymentSession: { id: 'pay-1', players: [] },
    completedPaymentMarker: {
      sessionId: 'abc123',
      rosterFingerprint: '1234abcd',
    },
    lastPaymentCodePrefix: '7K4',
  };
  const loads = [];
  const saves = [];
  const closes = [];
  const router = createCommandRouter({
    registry: createCommandRegistry([
      createResetCommand({
        voteController: createAttendanceVoteController({
          async close(reference) {
            closes.push(reference);
            return { closed: true };
          },
        }),
      }),
    ]),
    permissionPolicy: createPermissionPolicy({
      isAllowed: async (context, permission) =>
        permission !== 'admin' || isAdmin,
    }),
    stateRepository: createStateRepository({
      async load(keys) {
        loads.push(keys);
        if (loadError) throw loadError;
        return keys.reduce((selected, key) => {
          selected[key] = state[key];
          return selected;
        }, {});
      },
      async save(changes) {
        if (saveError) throw saveError;
        saves.push(changes);
        Object.assign(state, changes);
        return state;
      },
    }),
  });

  return { router, state, loads, saves, closes };
}

test('/reset shows a two-step confirmation before resetting', async () => {
  const { router, loads, saves, closes } = createResetRouter();

  const routed = await router.run(createContext());
  const message = routed.result.messages[0];

  assert.deepEqual(loads, []);
  assert.deepEqual(saves, []);
  assert.deepEqual(closes, []);
  assert.equal(message.text, RESET_MESSAGES.confirmation);
  assert.deepEqual(
    message.actions.map(action => action.command),
    ['/reset confirm', '/reset cancel', '/hub admin']
  );
  assert.equal(message.actions[0].row, message.actions[1].row);
});

test('/reset confirm closes vote and saves one full reset', async () => {
  const { router, state, loads, saves, closes } = createResetRouter();

  const routed = await router.run(createContext(['confirm']));

  assert.deepEqual(loads, [RESET_STATE_KEYS]);
  assert.equal(closes.length, 1);
  assert.equal(saves.length, 1);
  assert.deepEqual(state.bench, []);
  assert.deepEqual(state.teamA, []);
  assert.equal(state.san, null);
  assert.equal(state.tiensan, 0);
  assert.equal(state.activeVote, null);
  assert.deepEqual(state.paymentSession, { id: 'pay-1', players: [] });
  assert.equal(state.completedPaymentMarker, null);
  assert.equal(state.lastPaymentCodePrefix, '7K4');
  assert.equal(saves[0].paymentSession, undefined);
  assert.match(
    routed.result.messages[0].text,
    /Danh sách thanh toán đang hoạt động được giữ nguyên/
  );
  assert.equal(routed.result.messages[0].channel, 'announcement');
  assert.equal(routed.result.messages[0].text, RESET_MESSAGES.success);
});

test('/reset cancel changes nothing and returns to the admin hub', async () => {
  const { router, state, loads, saves, closes } = createResetRouter();

  const routed = await router.run(createContext(['cancel']));
  const message = routed.result.messages[0];

  assert.deepEqual(loads, []);
  assert.deepEqual(saves, []);
  assert.deepEqual(closes, []);
  assert.equal(state.san, 'Sân A');
  assert.equal(message.text, RESET_MESSAGES.cancelled);
  assert.deepEqual(message.actions, [
    { id: 'reset_back', label: '◀️ Quay lại', command: '/hub admin' },
  ]);
});

test('/reset stays admin-only and rejects unknown actions', async () => {
  const invalid = createResetRouter();
  const denied = createResetRouter({ isAdmin: false });

  const invalidResult = await invalid.router.run(createContext(['nope']));
  const deniedResult = await denied.router.run(createContext([], '999'));

  assert.equal(invalidResult.result.messages[0].text, RESET_MESSAGES.usage);
  assert.deepEqual(invalid.loads, []);
  assert.deepEqual(invalid.saves, []);
  assert.equal(
    deniedResult.result.messages[0].text,
    RESET_MESSAGES.permissionDenied
  );
  assert.deepEqual(denied.loads, []);
  assert.deepEqual(denied.saves, []);
});

test('/reset confirm handles storage errors', async () => {
  const loadFailure = createResetRouter({
    loadError: new Error('storage unavailable'),
  });
  const saveFailure = createResetRouter({
    saveError: new Error('storage unavailable'),
  });

  const loadResult = await loadFailure.router.run(createContext(['confirm']));
  const saveResult = await saveFailure.router.run(createContext(['confirm']));

  assert.equal(loadResult.result.messages[0].text, RESET_MESSAGES.loadError);
  assert.equal(saveResult.result.messages[0].text, RESET_MESSAGES.saveError);
});

function createConcurrentResetHarness({ onLoad = () => {}, onClose }) {
  const state = {
    bench: [[1, { name: 'Alice' }]],
    teamA: [],
    teamB: [],
    team3A: [],
    team3B: [],
    team3C: [],
    manifest: null,
    san: 'Sân A',
    tiensan: 0,
    tiennuoc: 0,
    teamThua: null,
    activeVote: {
      id: 'poll-old',
      platform: 'telegram',
      chatId: '456',
      messageId: 77,
    },
    completedPaymentMarker: null,
  };
  const closes = [];
  const router = createCommandRouter({
    registry: createCommandRegistry([
      createResetCommand({
        voteController: createAttendanceVoteController({
          async close(reference) {
            closes.push(reference);
            return onClose(state);
          },
        }),
      }),
    ]),
    permissionPolicy: createPermissionPolicy({ isAllowed: async () => true }),
    stateRepository: createStateRepository({
      async load(keys) {
        const loaded = structuredClone(
          Object.fromEntries(keys.map(key => [key, state[key]]))
        );
        onLoad(state);
        return loaded;
      },
      async save(changes, options) {
        assert.ok(options?.expectedState, 'reset must pass expectedState');
        for (const [key, expected] of Object.entries(options.expectedState)) {
          if (JSON.stringify(state[key]) !== JSON.stringify(expected)) {
            throw Object.assign(new Error('Bot storage changed.'), {
              code: 'STATE_CONFLICT',
            });
          }
        }
        Object.assign(state, changes);
        return state;
      },
    }),
  });

  return { router, state, closes };
}

test('/reset confirm saves before closing, so activity during the close cannot block it', async () => {
  const newPoll = { id: 'poll-new', platform: 'telegram', messageId: 99 };
  const { router, state, closes } = createConcurrentResetHarness({
    async onClose(current) {
      assert.deepEqual(current.bench, []);
      assert.equal(current.activeVote, null);
      current.activeVote = newPoll;
      return { closed: true };
    },
  });

  const routed = await router.run(createContext(['confirm']));

  assert.equal(routed.result.messages[0].text, RESET_MESSAGES.success);
  assert.equal(closes[0].id, 'poll-old');
  assert.equal(state.san, null);
  assert.deepEqual(state.activeVote, newPoll);
});

test('/reset confirm leaves the poll open when a concurrent change rejects the save', async () => {
  const { router, state, closes } = createConcurrentResetHarness({
    onLoad(current) {
      current.activeVote = { ...current.activeVote, votes: { 5: { id: 5 } } };
    },
    onClose: async () => ({ closed: true }),
  });

  const routed = await router.run(createContext(['confirm']));

  assert.equal(routed.result.messages[0].text, RESET_MESSAGES.saveError);
  assert.deepEqual(closes, []);
  assert.equal(state.activeVote.id, 'poll-old');
  assert.equal(state.san, 'Sân A');
});

test('/reset confirm reports a poll that could not be closed after the reset', async () => {
  const { router, state } = createConcurrentResetHarness({
    onClose: async () => {
      throw new Error('Telegram unavailable');
    },
  });

  const routed = await router.run(createContext(['confirm']));

  assert.equal(
    routed.result.messages[0].text,
    RESET_MESSAGES.successCloseFailed
  );
  assert.equal(state.activeVote, null);
});

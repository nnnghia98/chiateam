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
    ['/reset confirm', '/reset cancel']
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

test('/reset confirm refuses to wipe a new poll created concurrently while closing', async () => {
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
  const newPoll = {
    id: 'poll-new',
    platform: 'telegram',
    chatId: '456',
    messageId: 99,
  };

  const router = createCommandRouter({
    registry: createCommandRegistry([
      createResetCommand({
        voteController: createAttendanceVoteController({
          async close() {
            // Simulate a concurrent /taopoll replacing activeVote while close awaits.
            state.activeVote = newPoll;
            return { closed: true };
          },
        }),
      }),
    ]),
    permissionPolicy: createPermissionPolicy({
      isAllowed: async () => true,
    }),
    stateRepository: createStateRepository({
      async load(keys) {
        return keys.reduce((selected, key) => {
          selected[key] = state[key];
          return selected;
        }, {});
      },
      async save(changes, options) {
        assert.ok(options?.expectedState, 'reset must pass expectedState');
        assert.equal(options.expectedState.activeVote?.id, 'poll-old');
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

  const routed = await router.run(createContext(['confirm']));

  assert.equal(routed.result.messages[0].text, RESET_MESSAGES.saveError);
  assert.deepEqual(state.activeVote, newPoll);
});

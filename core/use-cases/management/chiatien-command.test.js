const test = require('node:test');
const assert = require('node:assert/strict');

const { createCommandRegistry } = require('../../commands/command-registry');
const { createCommandRouter } = require('../../commands/command-router');
const { createPermissionPolicy } = require('../../ports/permission-policy');
const { createStateRepository } = require('../../ports/state-repository');
const {
  CHIATIEN_MESSAGES,
  createChiatienCommand,
} = require('./chiatien-command');

const EMPTY_FEE_STATE = Object.freeze({
  tiensan: 0,
  tiennuoc: 0,
  teamThua: null,
  teamA: [],
  teamB: [],
  team3A: [],
  team3B: [],
  team3C: [],
});

function createContext(args = [], platform = 'telegram') {
  return {
    command: 'chiatien',
    args,
    actor: {
      platform,
      externalId: '123',
      displayName: 'Nghia',
      username: 'nghia',
    },
    conversation: {
      externalId: '456',
      threadId: null,
    },
  };
}

function createChiatienRouter(load, { onFeeCalculated, isAdmin = false } = {}) {
  return createCommandRouter({
    registry: createCommandRegistry([
      createChiatienCommand({ onFeeCalculated }),
    ]),
    permissionPolicy: createPermissionPolicy({
      isAllowed: async (_context, permission) =>
        permission !== 'admin' || isAdmin,
    }),
    stateRepository: createStateRepository({
      load,
      async save() {
        throw new Error('/chiatien must not save state');
      },
    }),
  });
}

test('independent /chiatien reports missing venue fee', async () => {
  const router = createChiatienRouter(async () => ({ ...EMPTY_FEE_STATE }));

  const routed = await router.run(createContext());

  assert.equal(routed.result.messages[0].text, CHIATIEN_MESSAGES.noFee);
  assert.equal(routed.result.messages[0].channel, 'default');
});

test('independent /chiatien distinguishes no teams from three teams', async () => {
  const states = [
    { ...EMPTY_FEE_STATE, tiensan: 300000 },
    {
      ...EMPTY_FEE_STATE,
      tiensan: 300000,
      team3A: [[1, { name: 'Extra player' }]],
    },
  ];
  const router = createChiatienRouter(async () => states.shift());

  const noTeams = await router.run(createContext());
  const threeTeams = await router.run(createContext());

  assert.equal(noTeams.result.messages[0].text, CHIATIEN_MESSAGES.noMembers);
  assert.equal(
    threeTeams.result.messages[0].text,
    CHIATIEN_MESSAGES.threeTeamUnsupported
  );
});

test('independent /chiatien returns an equal split without a result', async () => {
  const router = createChiatienRouter(async () => ({
    ...EMPTY_FEE_STATE,
    tiensan: 300000,
    teamA: [[1, { name: 'Alice' }]],
    teamB: [
      [2, { name: 'Bob' }],
      [3, { name: 'Carol' }],
    ],
  }));

  const routed = await router.run(createContext());

  assert.equal(
    routed.result.messages[0].text,
    '💸 Xem trước chia tiền\n' +
      'Tiền sân: 300.000 VND\n' +
      'Tiền nước: 0 VND (chưa tính vào phí)\n' +
      'Số người: 3\n\n' +
      '⚪ HOME (1 người):\n' +
      '• Alice: 100.000 VND\n\n' +
      '⚫ AWAY (2 người):\n' +
      '• Bob: 100.000 VND\n' +
      '• Carol: 100.000 VND'
  );
  assert.equal(routed.result.messages[0].channel, 'announcement');
});

test('independent /chiatien applies water to the selected losing team', async () => {
  const state = {
    ...EMPTY_FEE_STATE,
    tiensan: 300000,
    tiennuoc: 60000,
    teamThua: 'AWAY',
    teamA: [[1, { name: 'Alice_name' }]],
    teamB: [
      [2, { name: 'Bob' }],
      [3, { name: 'Carol' }],
    ],
  };
  const originalState = structuredClone(state);
  const router = createChiatienRouter(async () => state);

  const routed = await router.run(createContext());

  assert.equal(
    routed.result.messages[0].text,
    '💸 Xem trước chia tiền\n' +
      'Tiền sân: 300.000 VND\n' +
      'Tiền nước: 60.000 VND\n' +
      'Số người: 3\n\n' +
      '⚪ HOME (1 người):\n' +
      '• Alice_name: 100.000 VND\n\n' +
      '⚫ AWAY (2 người):\n' +
      '• Bob: 130.000 VND\n' +
      '• Carol: 130.000 VND'
  );
  assert.equal(routed.result.messages[0].channel, 'announcement');
  assert.deepEqual(state, originalState);
});

test('independent /chiatien handles invalid input and repository errors', async () => {
  const validRouter = createChiatienRouter(async () => ({
    ...EMPTY_FEE_STATE,
  }));
  const failingRouter = createChiatienRouter(async () => {
    throw new Error('API unavailable');
  });

  const invalidInput = await validRouter.run(createContext(['extra']));
  const loadError = await failingRouter.run(createContext());

  assert.equal(invalidInput.result.messages[0].text, CHIATIEN_MESSAGES.usage);
  assert.equal(loadError.result.messages[0].text, CHIATIEN_MESSAGES.loadError);
});

test('/chiatien links players to payment tracking', async () => {
  const router = createChiatienRouter(async () => ({
    ...EMPTY_FEE_STATE,
    tiensan: 300000,
    teamA: [[1, { name: 'Alice' }]],
    teamB: [[2, { name: 'Bob' }]],
  }));

  const routed = await router.run(createContext());

  assert.deepEqual(
    routed.result.messages[0].actions.map(action => action.command),
    ['/thanhtoan', '/thanhtoan qr']
  );
  assert.equal(
    routed.result.messages[0].actions[0].label,
    '💳 Ghi nhận thanh toán'
  );
});

test('/chiatien validates onFeeCalculated callback type', () => {
  assert.throws(
    () => createChiatienCommand({ onFeeCalculated: 'invalid' }),
    TypeError
  );
});

test('/chiatien zalo sends the split for a Telegram admin', async () => {
  const calls = [];
  const detailedState = {
    ...EMPTY_FEE_STATE,
    tiensan: 300000,
    tiennuoc: 60000,
    teamThua: 'AWAY',
    teamA: [[1, { name: 'Alice' }]],
    teamB: [[2, { name: 'Bob' }]],
  };
  const simpleState = {
    ...EMPTY_FEE_STATE,
    tiensan: 300000,
    teamA: [[1, { name: 'Alice' }]],
    teamB: [[2, { name: 'Bob' }]],
  };

  const detailedRouter = createChiatienRouter(async () => detailedState, {
    isAdmin: true,
    onFeeCalculated: async payload => {
      calls.push(payload);
      return {
        code: 'FINISHED',
        stopReason: null,
        summary: {
          total: 3,
          sent: 3,
          failed: 0,
          uncertain: 0,
          pending: 0,
          skipped: 0,
        },
      };
    },
  });
  const simpleRouter = createChiatienRouter(async () => simpleState, {
    isAdmin: true,
    onFeeCalculated: async payload => {
      calls.push(payload);
      return { code: 'NO_SUBSCRIBERS', total: 0 };
    },
  });

  const detailedResult = await detailedRouter.run(createContext(['zalo']));
  const simpleResult = await simpleRouter.run(createContext(['zalo']));

  assert.equal(calls.length, 2);
  assert.equal(calls[0].outcome.code, 'DETAILED_SPLIT');
  assert.equal(calls[1].outcome.code, 'SIMPLE_SPLIT');
  assert.match(calls[0].message, /Xem trước chia tiền/);
  assert.match(
    detailedResult.result.messages[0].text,
    /📣 Zalo: đã gửi đến 3\/3 người đăng ký\.$/
  );
  assert.match(
    simpleResult.result.messages[0].text,
    /ℹ️ Zalo: chưa có người đăng ký nhận thông báo\.$/
  );
});

test('/chiatien stays resilient when onFeeCalculated throws', async () => {
  const router = createChiatienRouter(
    async () => ({
      ...EMPTY_FEE_STATE,
      tiensan: 300000,
      teamA: [[1, { name: 'Alice' }]],
      teamB: [[2, { name: 'Bob' }]],
    }),
    {
      isAdmin: true,
      onFeeCalculated: async () => {
        throw new Error('Zalo unavailable');
      },
    }
  );

  const routed = await router.run(createContext(['zalo']));

  assert.match(routed.result.messages[0].text, /Xem trước chia tiền/);
  assert.match(
    routed.result.messages[0].text,
    /⚠️ Zalo: chưa gửi được thông báo\.$/
  );
});

test('/chiatien skips onFeeCalculated for non-admins, non-telegram, and errors', async () => {
  let called = 0;
  const onFeeCalculated = async () => {
    called += 1;
    return { code: 'NO_SUBSCRIBERS', total: 0 };
  };
  const validState = {
    ...EMPTY_FEE_STATE,
    tiensan: 300000,
    teamA: [[1, { name: 'Alice' }]],
    teamB: [[2, { name: 'Bob' }]],
  };

  await createChiatienRouter(async () => validState, {
    isAdmin: false,
    onFeeCalculated,
  }).run(createContext(['zalo']));
  await createChiatienRouter(async () => validState, {
    isAdmin: true,
    onFeeCalculated,
  }).run(createContext(['zalo'], 'zalo'));
  await createChiatienRouter(async () => ({ ...EMPTY_FEE_STATE }), {
    isAdmin: true,
    onFeeCalculated,
  }).run(createContext(['zalo']));
  await createChiatienRouter(
    async () => ({ ...EMPTY_FEE_STATE, tiensan: 300000 }),
    { isAdmin: true, onFeeCalculated }
  ).run(createContext(['zalo']));
  await createChiatienRouter(
    async () => ({
      ...EMPTY_FEE_STATE,
      tiensan: 300000,
      team3A: [[1, { name: 'Extra' }]],
    }),
    { isAdmin: true, onFeeCalculated }
  ).run(createContext(['zalo']));

  assert.equal(called, 0);
});

test('/chiatien only previews and offers the Zalo button to a Telegram admin', async () => {
  let called = 0;
  const load = async () => ({
    ...EMPTY_FEE_STATE,
    tiensan: 300000,
    teamA: [[1, { name: 'Alice' }]],
    teamB: [[2, { name: 'Bob' }]],
  });
  const onFeeCalculated = async () => {
    called += 1;
  };
  const commands = async isAdmin => {
    const routed = await createChiatienRouter(load, {
      isAdmin,
      onFeeCalculated,
    }).run(createContext());
    return routed.result.messages[0].actions.map(action => action.command);
  };

  assert.ok((await commands(true)).includes('/chiatien zalo'));
  assert.equal((await commands(false)).includes('/chiatien zalo'), false);
  const denied = await createChiatienRouter(load, { onFeeCalculated }).run(
    createContext(['zalo'])
  );
  assert.equal(
    denied.result.messages[0].text,
    CHIATIEN_MESSAGES.permissionDenied
  );
  assert.equal(called, 0);
});

test('/chiatien zalo sends once for a double tap and offers only a safe retry', async () => {
  let called = 0;
  let finish;
  const router = createChiatienRouter(
    async () => ({
      ...EMPTY_FEE_STATE,
      tiensan: 300000,
      teamA: [[1, { name: 'Alice' }]],
      teamB: [[2, { name: 'Bob' }]],
    }),
    {
      isAdmin: true,
      onFeeCalculated: () => {
        called += 1;
        return new Promise(resolve => {
          finish = resolve;
        });
      },
    }
  );
  const send = () => router.run(createContext(['zalo']));
  const canRetry = routed =>
    routed.result.messages[0].actions.some(
      action => action.command === '/chiatien zalo'
    );
  const settle = () => new Promise(resolve => setImmediate(resolve));

  const taps = [send(), send()];
  await settle();
  finish({ code: 'PROGRESS_UNAVAILABLE' });
  const results = await Promise.all(taps);
  assert.equal(called, 1);
  assert.equal(
    results[0].result.messages[0].text,
    results[1].result.messages[0].text
  );
  assert.equal(results.some(canRetry), false);

  const stopped = send();
  await settle();
  finish({ code: 'UNAUTHORIZED' });
  assert.equal(canRetry(await stopped), true);
});

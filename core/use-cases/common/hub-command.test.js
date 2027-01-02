const test = require('node:test');
const assert = require('node:assert/strict');

const { createCommandRegistry } = require('../../commands/command-registry');
const { createCommandRouter } = require('../../commands/command-router');
const { createPermissionPolicy } = require('../../ports/permission-policy');
const { createStateRepository } = require('../../ports/state-repository');
const { HUB_MESSAGES, createHubCommand } = require('./hub-command');

const STATE = Object.freeze({
  activeVote: {
    question: 'Sân A 20h',
    votes: { 1: { options: [1] }, 2: { options: [0] } },
    totalVoters: 1,
  },
  bench: [
    [1, { name: 'Alice' }],
    [2, { name: 'Bob' }],
  ],
  teamA: [[1, { name: 'Alice' }]],
  teamB: [[2, { name: 'Bob' }]],
  team3A: [],
  team3B: [],
  team3C: [],
  manifest: [{ relation: 'same' }],
  san: 'Sân A',
  tiensan: 500000,
  tiennuoc: 60000,
  teamThua: 'AWAY',
});

function context(args = [], actorId = '123') {
  return {
    command: 'hub',
    args,
    actor: { platform: 'telegram', externalId: actorId, displayName: 'Nghia' },
    conversation: { externalId: '456', threadId: null },
  };
}

function createHubRouter({ state = STATE, isAdmin = true, loadError } = {}) {
  const loads = [];
  const router = createCommandRouter({
    registry: createCommandRegistry([createHubCommand()]),
    permissionPolicy: createPermissionPolicy({
      isAllowed: async (context, permission) =>
        permission === 'admin' ? isAdmin : true,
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
      async save() {},
    }),
  });

  return { router, loads };
}

function assertCallbackLengths(actions) {
  for (const action of actions) {
    const callback = `core:cmd:${action.command.slice(1)}`;
    assert.ok(callback.length <= 64, callback);
  }
}

test('vote hub shows live summary and admin controls', async () => {
  const admin = createHubRouter();
  const player = createHubRouter({ isAdmin: false });

  const adminResult = await admin.router.run(context(['vote']));
  const playerResult = await player.router.run(context(['vote']));
  const adminActions = adminResult.result.messages[0].actions;
  const playerActions = playerResult.result.messages[0].actions;

  assert.match(adminResult.result.messages[0].text, /Sân A 20h/);
  assert.match(adminResult.result.messages[0].text, /Người tham gia: 2/);
  assert.deepEqual(
    adminActions.map(action => action.command),
    ['/vote', '/dempoll']
  );
  assert.equal(adminActions[0].row, adminActions[1].row);
  assert.deepEqual(
    playerActions.map(action => action.command),
    ['/vote', '/dempoll']
  );
  assertCallbackLengths(adminActions);
});

test('bench, team, and venue hubs summarize their live state', async () => {
  const { router } = createHubRouter();

  const bench = await router.run(context(['bench']));
  const team = await router.run(context(['team']));
  const venue = await router.run(context(['venue']));

  assert.match(bench.result.messages[0].text, /Số người trong bench: 2/);
  assert.match(team.result.messages[0].text, /^⚽ TEAM\n/);
  assert.match(team.result.messages[0].text, /HOME 1 • AWAY 1/);
  assert.match(team.result.messages[0].text, /Manifest chia team: 1/);
  assert.match(venue.result.messages[0].text, /Sân: Sân A/);
  assert.match(venue.result.messages[0].text, /Team thắng: HOME/);
  assertCallbackLengths(bench.result.messages[0].actions);
  assertCallbackLengths(team.result.messages[0].actions);
  assertCallbackLengths(venue.result.messages[0].actions);
});

test('admin hub is admin-only and keeps reset behind its confirmation', async () => {
  const admin = createHubRouter();
  const player = createHubRouter({ isAdmin: false });

  const adminResult = await admin.router.run(context(['admin']));
  const denied = await player.router.run(context(['admin'], '999'));
  const commands = adminResult.result.messages[0].actions.map(
    action => action.command
  );

  assert.deepEqual(commands, ['/editpoll', '/zalosay', '/reset']);
  assert.equal(denied.result.messages[0].text, HUB_MESSAGES.adminDenied);
  assert.deepEqual(player.loads, []);
});

test('hub rejects unknown categories without loading state', async () => {
  const { router, loads } = createHubRouter();

  const routed = await router.run(context(['nope']));

  assert.equal(routed.result.messages[0].text, HUB_MESSAGES.invalid);
  assert.deepEqual(loads, []);
});

test('hub renders a clean error when state loading fails', async () => {
  const { router } = createHubRouter({
    loadError: new Error('storage unavailable'),
  });

  const routed = await router.run(context(['vote']));

  assert.equal(routed.result.messages[0].text, HUB_MESSAGES.loadError);
});

test('hub rejects prototype-property categories without loading state', async () => {
  for (const category of ['constructor', '__proto__']) {
    const { router, loads } = createHubRouter();

    const routed = await router.run(context([category]));

    assert.equal(
      routed.result.messages[0].text,
      HUB_MESSAGES.invalid,
      category
    );
    assert.deepEqual(loads, [], category);
  }
});

test('hub shows a 3-team split as three separate counts', async () => {
  const team = Array.from({ length: 5 }, (_, index) => [
    index,
    { name: `P${index}` },
  ]);
  const { router } = createHubRouter({
    state: {
      ...STATE,
      teamA: [],
      teamB: [],
      team3A: team,
      team3B: team,
      team3C: team,
    },
  });

  const routed = await router.run(context(['team']));

  assert.match(routed.result.messages[0].text, /Team: 5 \/ 5 \/ 5 người/);
  assert.doesNotMatch(routed.result.messages[0].text, /0 \/ 0 \/ 15/);
});

test('venue hub shows payment progress and a payment button', async () => {
  const { router } = createHubRouter({
    state: {
      ...STATE,
      paymentSession: {
        players: [
          { key: 'p1', status: 'paid' },
          { key: 'p2', status: 'unpaid' },
        ],
      },
    },
  });

  const routed = await router.run(context(['venue']));
  const commands = routed.result.messages[0].actions.map(
    action => action.command
  );

  assert.match(routed.result.messages[0].text, /Thanh toán: 1\/2/);
  assert.ok(commands.includes('/thanhtoan'));
  assert.equal(
    routed.result.messages[0].actions.find(
      action => action.command === '/thanhtoan'
    ).label,
    '💳 Ghi nhận thanh toán'
  );
});

test('bench hub arranges actions in a 2x3 grid for admins and 2+1 for non-admins', async () => {
  const admin = createHubRouter({ isAdmin: true });
  const player = createHubRouter({ isAdmin: false });

  const adminResult = await admin.router.run(context(['bench']));
  const playerResult = await player.router.run(context(['bench']));
  const groupByRow = actions =>
    actions.reduce((rows, action) => {
      rows[action.row] = [...(rows[action.row] || []), action.command];
      return rows;
    }, {});

  assert.deepEqual(groupByRow(adminResult.result.messages[0].actions), {
    a: ['/bench', '/addme'],
    b: ['/add', '/sync'],
    c: ['/editbench', '/clearbench'],
  });
  assert.deepEqual(groupByRow(playerResult.result.messages[0].actions), {
    a: ['/bench', '/addme'],
    b: ['/add'],
  });
});

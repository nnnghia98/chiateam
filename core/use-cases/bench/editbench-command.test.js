const test = require('node:test');
const assert = require('node:assert/strict');

const { createCommandRegistry } = require('../../commands/command-registry');
const { createCommandRouter } = require('../../commands/command-router');
const { createPermissionPolicy } = require('../../ports/permission-policy');
const { createStateRepository } = require('../../ports/state-repository');
const {
  assignBenchEntries,
  getMemberIdentity,
} = require('../teams/team-assignment');
const { createBenchEntryToken } = require('./bench-member');
const {
  EDITBENCH_MESSAGES,
  createEditbenchCommand,
} = require('./editbench-command');

function createContext(args = []) {
  return {
    command: 'editbench',
    args,
    actor: {
      platform: 'telegram',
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

function createEditbenchRouter({
  bench = [],
  isAdmin = true,
  loadError,
  saveError,
} = {}) {
  const state = { bench };
  const saves = [];
  let loadCount = 0;
  const router = createCommandRouter({
    registry: createCommandRegistry([createEditbenchCommand()]),
    permissionPolicy: createPermissionPolicy({
      isAllowed: async (context, permission) =>
        permission !== 'admin' || isAdmin,
    }),
    stateRepository: createStateRepository({
      async load(keys) {
        loadCount += 1;
        assert.deepEqual(keys, ['bench']);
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
    saves,
    state,
    getLoadCount: () => loadCount,
  };
}

test('independent /editbench lists members with paginated actions', async () => {
  const bench = Array.from({ length: 12 }, (_, index) => [
    index + 1,
    { name: `Player ${index + 1}`, userId: index + 1 },
  ]);
  const { router, saves } = createEditbenchRouter({ bench });

  const firstPage = await router.run(createContext());
  const secondPage = await router.run(createContext(['page', '2']));

  assert.equal(
    firstPage.result.messages[0].text,
    '📋 Chọn member cần đổi tên:\nTrang 1/2'
  );
  assert.equal(firstPage.result.messages[0].actions.length, 12);
  assert.deepEqual(firstPage.result.messages[0].actions[0], {
    id: 'editbench_select_1',
    label: '1. Player 1',
    command: `/editbench ${createBenchEntryToken(1)}`,
  });
  assert.ok(
    `core:cmd:${firstPage.result.messages[0].actions[0].command.slice(1)}`
      .length <= 64
  );
  assert.deepEqual(firstPage.result.messages[0].actions.at(-2), {
    id: 'editbench_page_2',
    label: 'Tiếp >',
    command: '/editbench page 2',
    row: 'page',
  });
  assert.equal(
    firstPage.result.messages[0].actions.at(-1).command,
    '/hub bench'
  );
  assert.equal(secondPage.result.messages[0].actions[0].label, '11. Player 11');
  assert.equal(secondPage.result.messages[0].actions.at(-2).label, '< Trước');
  assert.equal(saves.length, 0);
});

test('independent /editbench requests a follow-up name after selection', async () => {
  const { router, saves } = createEditbenchRouter({
    bench: [
      [1, { name: 'Nghia', userId: 1 }],
      [2, { name: 'Minh', userId: 2 }],
    ],
  });

  const routed = await router.run(createContext(['2']));

  assert.match(routed.result.messages[0].text, /Nhập tên mới cho Minh/);
  assert.doesNotMatch(routed.result.messages[0].text, /\/editbench/);
  assert.deepEqual(routed.result.messages[0].input, {
    command: 'editbench',
    args: [createBenchEntryToken(2)],
  });
  assert.equal(saves.length, 0);
});

test('independent /editbench renames without mutating loaded state', async () => {
  const bench = [
    [1, { name: 'Nghia (@nghia)', userId: 11 }],
    ['guest:1', 'Guest'],
  ];
  const originalBench = structuredClone(bench);
  const { router, saves } = createEditbenchRouter({ bench });

  const memberResult = await router.run(
    createContext(['1', 'Nguyễn', 'Văn', 'A', '2'])
  );

  assert.deepEqual(saves, [
    {
      bench: [
        [1, { name: 'Nguyễn Văn A 2', userId: 11 }],
        ['guest:1', 'Guest'],
      ],
    },
  ]);
  assert.deepEqual(bench, originalBench);
  assert.equal(
    memberResult.result.messages[0].text,
    '✅ Đã đổi tên: Nghia (@nghia) → Nguyễn Văn A 2'
  );

  const guestResult = await router.run(createContext(['2', 'New', 'Guest']));

  assert.deepEqual(saves[1].bench[1], [
    'guest:1',
    { name: 'New Guest', memberId: 'bench:guest:1' },
  ]);
  assert.match(guestResult.result.messages[0].text, /Guest → New Guest/);
});

test('independent /editbench rejects invalid selections, names, and duplicates', async () => {
  const { router, saves } = createEditbenchRouter({
    bench: [
      [1, { name: 'Nghia', userId: 1 }],
      [2, { name: 'Minh (@minh)', userId: 2 }],
    ],
  });

  const invalidSelection = await router.run(createContext(['3', 'New']));
  const invalidName = await router.run(createContext(['1', 'Bad_name']));
  const duplicate = await router.run(createContext(['1', 'MINH']));

  assert.equal(
    invalidSelection.result.messages[0].text,
    EDITBENCH_MESSAGES.invalidSelection
  );
  assert.match(invalidName.result.messages[0].text, /Tên mới không hợp lệ/);
  assert.deepEqual(invalidName.result.messages[0].input.args, [
    createBenchEntryToken(1),
  ]);
  assert.match(duplicate.result.messages[0].text, /MINH đã tồn tại/);
  assert.deepEqual(duplicate.result.messages[0].input.args, [
    createBenchEntryToken(1),
  ]);
  assert.equal(saves.length, 0);
});

test('independent /editbench handles empty, invalid, and failed state', async () => {
  const empty = createEditbenchRouter();
  const invalid = createEditbenchRouter({ bench: [['broken']] });
  const loadFailure = createEditbenchRouter({
    loadError: new Error('API unavailable'),
  });
  const saveFailure = createEditbenchRouter({
    bench: [[1, { name: 'Nghia', userId: 1 }]],
    saveError: new Error('API unavailable'),
  });

  const emptyResult = await empty.router.run(createContext());
  const invalidResult = await invalid.router.run(createContext());
  const loadResult = await loadFailure.router.run(createContext());
  const saveResult = await saveFailure.router.run(
    createContext(['1', 'New Name'])
  );

  assert.equal(emptyResult.result.messages[0].text, EDITBENCH_MESSAGES.empty);
  assert.equal(
    invalidResult.result.messages[0].text,
    EDITBENCH_MESSAGES.loadError
  );
  assert.equal(
    loadResult.result.messages[0].text,
    EDITBENCH_MESSAGES.loadError
  );
  assert.equal(
    saveResult.result.messages[0].text,
    EDITBENCH_MESSAGES.saveError
  );
});

test('independent /editbench rejects non-admin actors before loading state', async () => {
  const { router, saves, getLoadCount } = createEditbenchRouter({
    isAdmin: false,
  });

  const routed = await router.run(createContext());

  assert.equal(
    routed.result.messages[0].text,
    EDITBENCH_MESSAGES.permissionDenied
  );
  assert.equal(getLoadCount(), 0);
  assert.equal(saves.length, 0);
});

test('independent /editbench pins selection and follow-up to stable member token', async () => {
  const { router, saves, state } = createEditbenchRouter({
    bench: [
      [1, { name: 'Alice', userId: 1 }],
      [2, { name: 'Bob', userId: 2 }],
      [3, { name: 'Carol', userId: 3 }],
    ],
  });

  const menu = await router.run(createContext());
  const aliceToken = menu.result.messages[0].actions[0].command.split(' ')[1];
  const bobToken = menu.result.messages[0].actions[1].command.split(' ')[1];

  // Start renaming Bob, then remove Alice and reorder bench before replying.
  const prompt = await router.run(createContext([bobToken]));
  const followUpToken = prompt.result.messages[0].input.args[0];
  assert.equal(followUpToken, bobToken);

  state.bench = [
    [3, { name: 'Carol', userId: 3 }],
    [2, { name: 'Bob', userId: 2 }],
  ];

  // Stale Alice button must fail instead of renaming Carol at index 0.
  const staleAlice = await router.run(createContext([aliceToken]));
  assert.equal(
    staleAlice.result.messages[0].text,
    EDITBENCH_MESSAGES.invalidSelection
  );

  // Follow-up reply renames Bob even after Bob shifted index.
  const renamed = await router.run(createContext([followUpToken, 'Bobby']));
  assert.equal(renamed.result.messages[0].text, '✅ Đã đổi tên: Bob → Bobby');
  assert.deepEqual(state.bench, [
    [3, { name: 'Carol', userId: 3 }],
    [2, { name: 'Bobby', userId: 2 }],
  ]);

  // Follow-up for a member who was deleted before reply must be rejected.
  state.bench = [[3, { name: 'Carol', userId: 3 }]];
  const staleFollowUp = await router.run(
    createContext([followUpToken, 'Wrong Target'])
  );
  assert.equal(
    staleFollowUp.result.messages[0].text,
    EDITBENCH_MESSAGES.invalidSelection
  );
  assert.equal(saves.length, 1);
});

test('independent /editbench preserves Zalo player identity for team deduplication', async () => {
  const zaloEntry = [
    'zalo:user-42',
    {
      name: 'Minh',
      identity: { platform: 'zalo', externalId: 'user-42' },
    },
  ];
  const originalIdentity = getMemberIdentity(zaloEntry[1]);
  assert.equal(originalIdentity, 'zalo:user-42');

  const { router, state } = createEditbenchRouter({
    bench: [zaloEntry],
  });

  const renamed = await router.run(createContext(['1', 'Minh Tran']));
  assert.equal(
    renamed.result.messages[0].text,
    '✅ Đã đổi tên: Minh → Minh Tran'
  );

  const renamedMember = state.bench[0][1];
  assert.equal(renamedMember.memberId, undefined);
  assert.deepEqual(renamedMember.identity, {
    platform: 'zalo',
    externalId: 'user-42',
  });
  assert.equal(getMemberIdentity(renamedMember), originalIdentity);

  // Existing team assignment with pre-rename Zalo entry must deduplicate.
  const assigned = assignBenchEntries({
    bench: state.bench,
    teams: [
      { key: 'teamA', entries: [['team:zalo:user-42', zaloEntry[1]]] },
      { key: 'teamB', entries: [] },
    ],
    manifests: [],
    random: () => 0,
  });
  assert.equal(assigned[0].entries.length, 1);
  assert.equal(assigned[1].entries.length, 0);
});

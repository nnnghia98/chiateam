const test = require('node:test');
const assert = require('node:assert/strict');

const { createCommandRegistry } = require('../../commands/command-registry');
const { createCommandRouter } = require('../../commands/command-router');
const { createPermissionPolicy } = require('../../ports/permission-policy');
const { createStateRepository } = require('../../ports/state-repository');
const {
  THANHTOAN_MESSAGES,
  createPageActions,
  createThanhtoanCommand,
  parseThanhtoanRequest,
} = require('./thanhtoan-command');
const {
  buildQrRosterFromState,
  buildRosterFingerprint,
} = require('./payment-session');

function makeSession(overrides = {}) {
  return {
    id: 'pay-1',
    sessionId: 'abc123',
    matchDate: '2026-08-06',
    active: true,
    players: [
      {
        key: 'p1',
        name: 'Alice',
        team: 'HOME',
        expectedAmount: 300000,
        paidAmount: 0,
        status: 'unpaid',
      },
      {
        key: 'p2',
        name: 'Bob',
        team: 'AWAY',
        expectedAmount: 200000,
        paidAmount: 200000,
        status: 'paid',
      },
    ],
    review: [
      {
        id: 'r1',
        amount: 50000,
        memo: 'Unknown payer',
        status: 'pending',
      },
    ],
    ...overrides,
  };
}

function createHarness({
  session = makeSession(),
  isAdmin = true,
  state = {},
  completeResult = { ok: true, archived: { id: 1 } },
  qrResult = {
    ok: true,
    qr: {
      caption: 'QR caption',
      qrImageBase64:
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      filename: 'vietqr.png',
      contentType: 'image/png',
    },
  },
} = {}) {
  const calls = [];
  let current = session;
  const paymentClient = {
    async getSession() {
      return current;
    },
    async start(payload) {
      calls.push(['start', payload]);
      current = makeSession();
      return { ok: true, session: current };
    },
    async mark(sessionId, playerKey, paid) {
      calls.push(['mark', sessionId, playerKey, paid]);
      return { ok: true, session: current };
    },
    async assign(sessionId, reviewId, playerKey) {
      calls.push(['assign', sessionId, reviewId, playerKey]);
      return { ok: true, session: current };
    },
    async dismiss(sessionId, reviewId) {
      calls.push(['dismiss', sessionId, reviewId]);
      return { ok: true, session: current };
    },
    async post(sessionId) {
      calls.push(['post', sessionId]);
      return { ok: true, session: current };
    },
    async complete(sessionId) {
      calls.push(['complete', sessionId]);
      return completeResult;
    },
    async qr(payload) {
      calls.push(['qr', payload]);
      return qrResult;
    },
  };
  const router = createCommandRouter({
    registry: createCommandRegistry([
      createThanhtoanCommand({ paymentClient }),
    ]),
    permissionPolicy: createPermissionPolicy({
      isAllowed: async (context, permission) =>
        permission === 'admin' ? isAdmin : true,
    }),
    stateRepository: createStateRepository({
      async load() {
        return state;
      },
      async save() {},
    }),
  });

  return { router, calls, getSession: () => current };
}

function context(args = [], actorId = '123') {
  return {
    command: 'thanhtoan',
    args,
    actor: { platform: 'telegram', externalId: actorId },
    conversation: { externalId: '-100', threadId: '10' },
  };
}

test('thanhtoan parser accepts read, page, and admin actions', () => {
  assert.deepEqual(parseThanhtoanRequest([]), { kind: 'view', page: 1 });
  assert.deepEqual(parseThanhtoanRequest(['--page', '2']), {
    kind: 'view',
    page: 2,
  });
  assert.deepEqual(parseThanhtoanRequest(['--mark', 'abc123', 'p1', 'paid']), {
    kind: 'mark',
    sessionId: 'abc123',
    playerKey: 'p1',
    paid: true,
  });
  assert.deepEqual(parseThanhtoanRequest(['--assign', 'abc123', 'r1', 'p1']), {
    kind: 'assign',
    sessionId: 'abc123',
    reviewId: 'r1',
    playerKey: 'p1',
  });
  assert.equal(
    parseThanhtoanRequest(['--mark', 'abc123', 'p1', 'maybe']),
    null
  );
  assert.deepEqual(parseThanhtoanRequest(['qr']), {
    kind: 'qr-picker',
    page: 1,
  });
  assert.deepEqual(parseThanhtoanRequest(['qr', 'deadbeef', '2']), {
    kind: 'qr-picker',
    fingerprint: 'deadbeef',
    page: 2,
  });
  assert.deepEqual(
    parseThanhtoanRequest(['qr', 'pick', 'deadbeef', 'p1a2b3']),
    {
      kind: 'qr-player',
      fingerprint: 'deadbeef',
      playerKey: 'p1a2b3',
    }
  );
});

test('players see the checklist without admin controls', async () => {
  const { router } = createHarness({ isAdmin: false });

  const routed = await router.run(context([], '999'));
  const message = routed.result.messages[0];

  assert.match(message.text, /THANH TOÁN/);
  assert.match(message.text, /Alice/);
  assert.deepEqual(
    message.actions.map(action => action.command),
    ['/thanhtoan qr', '/hub venue']
  );
});

test('admins see mark, review, reload, refresh, and post actions', async () => {
  const { router } = createHarness({ state: QR_STATE });
  const routed = await router.run(context());
  const commands = routed.result.messages[0].actions.map(
    action => action.command
  );

  assert.ok(commands.includes('/thanhtoan --mark abc123 p1 paid'));
  assert.ok(commands.includes('/thanhtoan --mark abc123 p2 unpaid'));
  assert.ok(commands.includes('/thanhtoan --review abc123 r1'));
  assert.ok(commands.includes('/thanhtoan --dismiss abc123 r1'));
  assert.ok(commands.includes('/thanhtoan --page 1'));
  assert.ok(commands.includes('/thanhtoan --start abc123'));
  assert.equal(commands.includes('/thanhtoan --post abc123'), false);
  const reload = routed.result.messages[0].actions.find(
    action => action.id === 'thanhtoan_reload'
  );
  const recalc = routed.result.messages[0].actions.find(
    action => action.id === 'thanhtoan_start'
  );
  assert.equal(reload.label, '🔄 Làm mới');
  assert.equal(recalc.label, '💰 Cập nhật tiền mới');
  assert.notEqual(reload.row, recalc.row);
  for (const action of routed.result.messages[0].actions) {
    assert.ok(
      `core:cmd:${action.command.slice(1)}`.length <= 64,
      action.command
    );
  }
});

test('admin actions call the payment client with prompt context', async () => {
  const start = createHarness();
  const mark = createHarness();
  const assign = createHarness();
  const dismiss = createHarness();

  await start.router.run(context(['--start']));
  await mark.router.run(context(['--mark', 'abc123', 'p1', 'paid']));
  await assign.router.run(context(['--assign', 'abc123', 'r1', 'p1']));
  await dismiss.router.run(context(['--dismiss', 'abc123', 'r1']));

  assert.deepEqual(start.calls[0], ['start', { sessionId: null }]);
  assert.deepEqual(mark.calls[0], ['mark', 'abc123', 'p1', true]);
  assert.deepEqual(assign.calls[0], ['assign', 'abc123', 'r1', 'p1']);
  assert.deepEqual(dismiss.calls[0], ['dismiss', 'abc123', 'r1']);
});

test('review view lists players for one-tap assignment', async () => {
  const { router } = createHarness();

  const routed = await router.run(context(['--review', 'abc123', 'r1']));
  const commands = routed.result.messages[0].actions.map(
    action => action.command
  );

  assert.match(routed.result.messages[0].text, /Unknown payer/);
  assert.deepEqual(commands, [
    '/thanhtoan --assign abc123 r1 p1',
    '/thanhtoan --dismiss abc123 r1',
    '/thanhtoan',
  ]);
});

test('no session shows a start action to admins and a plain notice to players', async () => {
  const admin = createHarness({ session: null });
  const player = createHarness({ session: null, isAdmin: false });

  const adminResult = await admin.router.run(context());
  const playerResult = await player.router.run(context([], '999'));

  assert.equal(
    adminResult.result.messages[0].text,
    THANHTOAN_MESSAGES.noSession
  );
  assert.deepEqual(
    adminResult.result.messages[0].actions.map(action => action.command),
    ['/thanhtoan qr', '/thanhtoan --start', '/hub venue']
  );
  assert.equal(
    playerResult.result.messages[0].text,
    THANHTOAN_MESSAGES.noSession
  );
  assert.deepEqual(
    playerResult.result.messages[0].actions.map(action => action.command),
    ['/thanhtoan qr', '/hub venue']
  );
});

test('write actions stay admin-only', async () => {
  const { router, calls } = createHarness({ isAdmin: false });

  const routed = await router.run(
    context(['--mark', 'abc123', 'p1', 'paid'], '999')
  );

  assert.equal(
    routed.result.messages[0].text,
    THANHTOAN_MESSAGES.permissionDenied
  );
  assert.deepEqual(calls, []);
});

test('long checklists paginate with two-column page controls', async () => {
  const players = Array.from({ length: 10 }, (_, index) => ({
    key: `p${index + 1}`,
    name: `Player ${index + 1}`,
    team: index < 5 ? 'HOME' : 'AWAY',
    expectedAmount: 100000,
    paidAmount: 0,
    status: 'unpaid',
  }));
  const { router } = createHarness({
    session: makeSession({ players, review: [] }),
  });

  const first = await router.run(context());
  const second = await router.run(context(['--page', '2']));

  assert.ok(
    first.result.messages[0].actions.some(
      action => action.command === '/thanhtoan --page 2'
    )
  );
  assert.ok(
    second.result.messages[0].actions.some(
      action => action.command === '/thanhtoan --page 1'
    )
  );
});

test('missing fee data returns a clear start error', async () => {
  const router = createCommandRouter({
    registry: createCommandRegistry([
      createThanhtoanCommand({
        paymentClient: {
          async getSession() {
            return null;
          },
          async start() {
            return { ok: false, error: 'NO_FEE_ROWS' };
          },
        },
      }),
    ]),
    permissionPolicy: createPermissionPolicy({
      isAllowed: async () => true,
    }),
    stateRepository: createStateRepository({
      async load() {
        return {};
      },
      async save() {},
    }),
  });

  const routed = await router.run(context(['--start']));

  assert.equal(routed.result.messages[0].text, THANHTOAN_MESSAGES.noFees);
});

test('large review queues cap inline buttons and paginate', async () => {
  const review = Array.from({ length: 6 }, (_, index) => ({
    id: `r${index + 1}`,
    amount: 50000,
    memo: `payer ${index + 1}`,
    status: 'pending',
  }));
  const { router } = createHarness({
    session: makeSession({ review }),
  });

  const first = await router.run(context());
  const reviewButtons = first.result.messages[0].actions.filter(action =>
    action.command.includes('--review ')
  );
  const all = await router.run(context(['--reviews', 'abc123', '2']));

  assert.equal(reviewButtons.length, 5);
  assert.ok(
    first.result.messages[0].actions.some(
      action => action.command === '/thanhtoan --reviews abc123 1'
    )
  );
  assert.ok(
    all.result.messages[0].actions.some(
      action => action.command === '/thanhtoan --reviews abc123 1'
    )
  );
});

test('stale session callbacks show a friendly refresh message', async () => {
  const router = createCommandRouter({
    registry: createCommandRegistry([
      createThanhtoanCommand({
        paymentClient: {
          async getSession() {
            return makeSession();
          },
          async mark() {
            return { ok: false, error: 'STALE_SESSION' };
          },
        },
      }),
    ]),
    permissionPolicy: createPermissionPolicy({
      isAllowed: async () => true,
    }),
    stateRepository: createStateRepository({
      async load() {
        return {};
      },
      async save() {},
    }),
  });

  const routed = await router.run(context(['--mark', 'abc123', 'p1', 'paid']));

  assert.equal(routed.result.messages[0].text, THANHTOAN_MESSAGES.staleSession);
});

const QR_STATE = {
  tiensan: 300000,
  tiennuoc: 0,
  teamThua: null,
  teamA: [
    ['1', { name: 'Alice' }],
    ['2', { name: 'Bob' }],
  ],
  teamB: [['3', { name: 'Carol' }]],
  team3A: [],
  team3B: [],
  team3C: [],
  paymentSession: null,
};

test('QR flow is blocked before team split, fee, and on three teams', async () => {
  const noTeam = createHarness({
    state: { ...QR_STATE, teamA: [], teamB: [] },
    isAdmin: false,
  });
  const noFee = createHarness({
    state: { ...QR_STATE, tiensan: 0 },
    isAdmin: false,
  });
  const threeTeams = createHarness({
    state: { ...QR_STATE, team3A: [['4', { name: 'Dan' }]] },
    isAdmin: false,
  });

  assert.equal(
    (await noTeam.router.run(context(['qr'], '999'))).result.messages[0].text,
    THANHTOAN_MESSAGES.qrNoTeam
  );
  assert.equal(
    (await noFee.router.run(context(['qr'], '999'))).result.messages[0].text,
    THANHTOAN_MESSAGES.qrNoFee
  );
  assert.equal(
    (await threeTeams.router.run(context(['qr'], '999'))).result.messages[0]
      .text,
    THANHTOAN_MESSAGES.qrThreeTeam
  );
});

test('players get a paginated team-only identity picker', async () => {
  const players = Array.from({ length: 10 }, (_, index) => ({
    name: `Player ${index + 1}`,
  }));
  const state = {
    ...QR_STATE,
    teamA: players.slice(0, 5).map((player, index) => [index, player]),
    teamB: players.slice(5).map((player, index) => [index + 5, player]),
  };
  const { router } = createHarness({ state, isAdmin: false });
  const roster = buildQrRosterFromState(state);

  const first = await router.run(context(['qr'], '999'));
  const second = await router.run(
    context(['qr', roster.fingerprint, '2'], '999')
  );
  const message = first.result.messages[0];

  assert.match(message.text, /Chọn đúng tên của bạn/);
  assert.ok(
    message.actions.some(
      action => action.command === `/thanhtoan qr ${roster.fingerprint} 2`
    )
  );
  assert.ok(
    second.result.messages[0].actions.some(
      action => action.command === `/thanhtoan qr ${roster.fingerprint} 1`
    )
  );
  for (const action of message.actions) {
    if (action.command) {
      assert.ok(
        `core:cmd:${action.command.slice(1)}`.length <= 64,
        action.command
      );
    }
  }
});

test('stale QR picker fingerprints are rejected cleanly', async () => {
  const { router, calls } = createHarness({ state: QR_STATE, isAdmin: false });

  const routed = await router.run(context(['qr', 'deadbeef', '1'], '999'));

  assert.equal(routed.result.messages[0].text, THANHTOAN_MESSAGES.qrStale);
  assert.deepEqual(calls, []);
});

test('QR pick delivers a photo result for the selected team player', async () => {
  const { router, calls } = createHarness({ state: QR_STATE, isAdmin: false });
  const roster = buildQrRosterFromState(QR_STATE);

  const routed = await router.run(
    context(['qr', 'pick', roster.fingerprint, 'q1'], '999')
  );
  const message = routed.result.messages[0];

  assert.deepEqual(calls, [
    [
      'qr',
      {
        rosterFingerprint: roster.fingerprint,
        playerKey: 'q1',
        sessionId: null,
      },
    ],
  ]);
  assert.equal(message.photoUrl, undefined);
  assert.equal(message.photoBuffer.subarray(0, 4).toString('hex'), '89504e47');
  assert.equal(message.photoFilename, 'vietqr.png');
  assert.equal(message.photoContentType, 'image/png');
  assert.equal(message.text, 'QR caption');
  assert.deepEqual(
    message.actions.map(action => action.command),
    ['/thanhtoan qr', '/thanhtoan']
  );
});

test('already paid QR selection returns the paid notice', async () => {
  const { router } = createHarness({
    state: QR_STATE,
    isAdmin: false,
    qrResult: {
      ok: true,
      alreadyPaid: true,
      player: { name: 'Alice', expectedAmount: 150000 },
    },
  });
  const roster = buildQrRosterFromState(QR_STATE);

  const routed = await router.run(
    context(['qr', 'pick', roster.fingerprint, 'q1'], '999')
  );

  assert.match(routed.result.messages[0].text, /Alice đã đóng đủ 150\.000đ/);
});

test('drifted payment sessions block the QR picker', async () => {
  const state = {
    ...QR_STATE,
    teamA: [['1', { name: 'Carol' }]],
    paymentSession: {
      sessionId: 'abc123',
      active: true,
      players: [
        {
          key: 'p1a2b3c',
          name: 'Alice',
          team: 'HOME',
          expectedAmount: 150000,
          paidAmount: 0,
          status: 'unpaid',
        },
      ],
    },
  };
  const { router, calls } = createHarness({ state, isAdmin: false });

  const routed = await router.run(context(['qr'], '999'));

  assert.equal(
    routed.result.messages[0].text,
    THANHTOAN_MESSAGES.qrSessionOutdated
  );
  assert.deepEqual(calls, []);
});

test('thanhtoan parser accepts done and --done session actions', () => {
  assert.deepEqual(parseThanhtoanRequest(['done']), {
    kind: 'done',
    sessionId: null,
  });
  assert.deepEqual(parseThanhtoanRequest(['--done', 'abc123']), {
    kind: 'done',
    sessionId: 'abc123',
  });
  assert.equal(parseThanhtoanRequest(['done', 'not-a-session']), null);
});

test('completion button is admin-only and appears only when everyone paid', () => {
  const allPaid = makeSession({
    players: makeSession().players.map(player => ({
      ...player,
      paidAmount: player.expectedAmount,
      status: 'paid',
    })),
  });

  const adminActions = createPageActions(allPaid, 1, true);
  assert.ok(
    adminActions.some(
      action =>
        action.id === 'thanhtoan_done' &&
        action.label === '✅ Hoàn tất (Lưu DB)' &&
        `core:cmd:${action.command.slice(1)}` ===
          'core:cmd:thanhtoan --done abc123'
    )
  );
  assert.equal(
    createPageActions(allPaid, 1, false).some(
      action => action.id === 'thanhtoan_done'
    ),
    false
  );
  assert.equal(
    createPageActions(makeSession(), 1, true).some(
      action => action.id === 'thanhtoan_done'
    ),
    false
  );
});

test('admin /thanhtoan done completes and archives the session', async () => {
  const harness = createHarness();

  const routed = await harness.router.run(context(['done']));

  assert.deepEqual(harness.calls, [['complete', null]]);
  assert.equal(routed.result.messages[0].text, THANHTOAN_MESSAGES.completed);
});

test('/thanhtoan done reports how many players still owe', async () => {
  const harness = createHarness({
    completeResult: {
      ok: false,
      error: 'UNPAID_PLAYERS_REMAINING',
      data: { unpaidCount: 2 },
    },
  });

  const routed = await harness.router.run(context(['done']));

  assert.match(routed.result.messages[0].text, /Còn 2 người chưa đóng đủ/);
  assert.deepEqual(harness.calls, [['complete', null]]);
});

test('QR picker remains available after reset keeps an active payment session', async () => {
  const session = makeSession();
  const harness = createHarness({
    state: {
      ...QR_STATE,
      teamA: [],
      teamB: [],
      tiensan: 0,
      paymentSession: session,
    },
    isAdmin: false,
  });

  const routed = await harness.router.run(context(['qr'], '999'));

  assert.match(routed.result.messages[0].text, /Chọn đúng tên/);
  assert.ok(
    routed.result.messages[0].actions.some(action =>
      action.command.startsWith('/thanhtoan qr pick ')
    )
  );
});

test('QR picker refuses a completed roster without starting a new session', async () => {
  const state = {
    ...QR_STATE,
    completedPaymentMarker: {
      sessionId: 'abc123',
      rosterFingerprint: buildRosterFingerprint(QR_STATE),
      completedAt: '2026-08-06T12:00:00.000Z',
    },
  };
  const harness = createHarness({ state, isAdmin: false });

  const routed = await harness.router.run(context(['qr'], '999'));

  assert.equal(routed.result.messages[0].text, THANHTOAN_MESSAGES.qrCompleted);
  assert.deepEqual(harness.calls, []);
});

test('post-reset active session shows reload but hides fee refresh', async () => {
  const harness = createHarness({
    state: {
      ...QR_STATE,
      teamA: [],
      teamB: [],
      tiensan: 0,
      paymentSession: makeSession(),
    },
  });

  const routed = await harness.router.run(context());
  const commands = routed.result.messages[0].actions.map(
    action => action.command
  );

  assert.ok(commands.includes('/thanhtoan --page 1'));
  assert.equal(commands.includes('/thanhtoan --start abc123'), false);
});

test('/thanhtoan qr loads completedPaymentMarker under field-filtering repository', async () => {
  const fullState = {
    ...QR_STATE,
    completedPaymentMarker: {
      sessionId: 'abc123',
      rosterFingerprint: buildRosterFingerprint(QR_STATE),
      completedAt: '2026-08-06T12:00:00.000Z',
    },
  };
  const router = createCommandRouter({
    registry: createCommandRegistry([
      createThanhtoanCommand({
        paymentClient: {
          async getSession() {
            return null;
          },
          async qr() {
            throw new Error('qr should not be called');
          },
        },
      }),
    ]),
    permissionPolicy: createPermissionPolicy({
      isAllowed: async () => true,
    }),
    stateRepository: createStateRepository({
      async load(keys = []) {
        const filtered = {};
        for (const key of keys) {
          filtered[key] = fullState[key];
        }
        return filtered;
      },
      async save() {},
    }),
  });

  const routed = await router.run(context(['qr'], '999'));

  assert.equal(routed.result.messages[0].text, THANHTOAN_MESSAGES.qrCompleted);
});

const REVIEW_ONLY_SESSION = Object.freeze({
  sessionId: 'review1',
  active: false,
  players: [],
  review: [{ id: 'r1', amount: 1000, memo: 'early', status: 'pending' }],
});

test('/thanhtoan qr works when an early payment left a review-only session', async () => {
  const state = { ...QR_STATE, paymentSession: REVIEW_ONLY_SESSION };
  const roster = buildQrRosterFromState(state);
  const { router, calls } = createHarness({ state, isAdmin: false });

  const picker = await router.run(context(['qr'], '999'));
  assert.match(
    picker.result.messages[0].text,
    new RegExp(THANHTOAN_MESSAGES.qrPicker)
  );

  const pick = picker.result.messages[0].actions.find(action =>
    action.command.startsWith(`/thanhtoan qr pick ${roster.fingerprint}`)
  );
  const card = await router.run(
    context(pick.command.split(' ').slice(1), '999')
  );

  assert.equal(calls.filter(([name]) => name === 'qr').length, 1);
  assert.equal(card.result.messages[0].text, 'QR caption');
});

test('/thanhtoan qr still reports a completed roster beside a review-only session', async () => {
  const { router, calls } = createHarness({
    isAdmin: false,
    state: {
      ...QR_STATE,
      paymentSession: REVIEW_ONLY_SESSION,
      completedPaymentMarker: {
        sessionId: 'abc123',
        rosterFingerprint: buildRosterFingerprint(QR_STATE),
        completedAt: '2026-08-06T12:00:00.000Z',
      },
    },
  });

  const routed = await router.run(context(['qr'], '999'));

  assert.equal(routed.result.messages[0].text, THANHTOAN_MESSAGES.qrCompleted);
  assert.deepEqual(calls, []);
});

const test = require('node:test');
const assert = require('node:assert/strict');

const { createPaymentSessionService } = require('./payment-session-service');
const {
  buildPaymentChecklistText,
  createPaymentCodePrefix,
  createPaymentSession,
  isPaymentSessionCurrent,
  matchPaymentToPlayer,
} = require('../../core/use-cases/management/payment-session');

function createHarness({
  feeState,
  players = [],
  zaloUsers = [],
  activeVote = null,
  notifier: customNotifier,
  zaloNotifier: customZaloNotifier,
  paymentRepository = null,
  now: customNow = null,
} = {}) {
  let session = null;
  const pings = [];
  const reviews = [];
  const completed = [];
  const zaloPings = [];
  let checklistId = 100;

  const txClient = { query: async () => ({ rows: [] }) };
  const storage = {
    completedPaymentMarker: null,
    lastPaymentCodePrefix: null,
    ...(feeState || {
      tiensan: 500000,
      tiennuoc: 60000,
      teamThua: 'HOME',
      teamA: [['1', { name: 'Alice' }]],
      teamB: [['2', { name: 'Bob' }]],
      team3A: [],
      team3B: [],
      team3C: [],
    }),
    paymentSession: null,
    activeVote,
  };
  const notifier = customNotifier || {
    async notifyPayment(payload) {
      pings.push(payload);
    },
    async notifyReview(payload) {
      reviews.push(payload);
    },
    async notifyCompleted(payload) {
      completed.push(payload);
    },
    async syncChecklist() {
      return {
        chatId: '-100',
        threadId: '10',
        messageId: checklistId++,
      };
    },
  };
  const zaloNotifier = customZaloNotifier || {
    async notifyPayment(payload) {
      zaloPings.push(payload);
    },
  };
  const service = createPaymentSessionService({
    async readBotStorage() {
      return { ...storage, paymentSession: session };
    },
    async updatePaymentSession(mutator) {
      const outcome = await mutator(session, storage, {
        client: txClient,
      });
      session =
        outcome && Object.hasOwn(outcome, 'session')
          ? outcome.session
          : outcome;
      if (
        outcome &&
        Object.hasOwn(outcome, 'completedPaymentMarker') &&
        outcome.completedPaymentMarker !== undefined
      ) {
        storage.completedPaymentMarker = outcome.completedPaymentMarker;
      }
      if (
        outcome &&
        Object.hasOwn(outcome, 'lastPaymentCodePrefix') &&
        outcome.lastPaymentCodePrefix !== undefined
      ) {
        storage.lastPaymentCodePrefix = outcome.lastPaymentCodePrefix;
      }
      return {
        session,
        lastPaymentCodePrefix: storage.lastPaymentCodePrefix,
        result: outcome?.result ?? null,
      };
    },
    async getAllPlayers() {
      return players;
    },
    async getZaloUsers() {
      return zaloUsers;
    },
    notifier,
    zaloNotifier,
    paymentRepository,
    now: customNow || (() => new Date('2026-08-06T12:00:00.000Z')),
  });

  return {
    service,
    pings,
    reviews,
    completed,
    storage,
    txClient,
    zaloPings,
    getSession: () => session,
    getPlayers: () => players,
    getZaloUsers: () => zaloUsers,
    setSession: value => {
      session = value;
    },
  };
}

test('startSession builds expected fees and jersey numbers', async () => {
  const harness = createHarness({
    players: [
      { name: 'Alice', number: 10 },
      { name: 'Bob', number: 7 },
    ],
  });

  const started = await harness.service.startSession({
    chatId: '-100',
    threadId: '10',
  });

  assert.equal(started.ok, true);
  assert.equal(started.session.players.length, 2);
  assert.deepEqual(
    started.session.players.map(player => ({
      name: player.name,
      team: player.team,
      expectedAmount: player.expectedAmount,
      number: player.number,
      status: player.status,
    })),
    [
      {
        name: 'Bob',
        team: 'AWAY',
        expectedAmount: 250000,
        number: 7,
        status: 'unpaid',
      },
      {
        name: 'Alice',
        team: 'HOME',
        expectedAmount: 310000,
        number: 10,
        status: 'unpaid',
      },
    ]
  );
  assert.ok(started.session.checklist.messageId);
});

test('recordTransfer matches by name, cumulative partial and paid', async () => {
  const harness = createHarness();
  await harness.service.startSession();

  const partial = await harness.service.recordTransfer({
    memo: 'CHIATEAM Alice chuyen tien',
    amount: 100000,
    rawText: 'Alice 100000',
  });
  assert.equal(partial.matched, true);
  assert.equal(partial.player.status, 'partial');
  assert.equal(partial.player.paidAmount, 100000);
  assert.equal(harness.pings.length, 1);

  const paid = await harness.service.recordTransfer({
    memo: 'CHIATEAM Alice phan con lai',
    amount: 210000,
    rawText: 'Alice 210000',
  });
  assert.equal(paid.player.status, 'paid');
  assert.equal(paid.player.paidAmount, 310000);
  assert.equal(harness.pings.length, 2);
});

test('recordTransfer matches accent-insensitive names and jersey numbers', async () => {
  const harness = createHarness({
    feeState: {
      tiensan: 200000,
      tiennuoc: 0,
      teamThua: null,
      teamA: [['1', { name: 'Nguyễn Văn An' }]],
      teamB: [['2', { name: 'Trần Bình' }]],
      team3A: [],
      team3B: [],
      team3C: [],
    },
    players: [
      { name: 'Nguyễn Văn An', number: 9 },
      { name: 'Trần Bình', number: 8 },
    ],
  });
  await harness.service.startSession();

  const byName = await harness.service.recordTransfer({
    memo: 'CHIATEAM NGUYEN VAN AN dong tien',
    amount: 50000,
    rawText: 'name',
  });
  assert.equal(byName.player.name, 'Nguyễn Văn An');

  const byNumber = await harness.service.recordTransfer({
    memo: 'CHIATEAM so ao 8 chuyen khoan',
    amount: 50000,
    rawText: 'number',
  });
  assert.equal(byNumber.player.name, 'Trần Bình');
});

test('ambiguous and unmatched transfers go to review without marking paid', async () => {
  const harness = createHarness({
    feeState: {
      tiensan: 200000,
      tiennuoc: 0,
      teamThua: null,
      teamA: [
        ['1', { name: 'Nguyen Van A' }],
        ['2', { name: 'Nguyen Van B' }],
      ],
      teamB: [],
      team3A: [],
      team3B: [],
      team3C: [],
    },
  });
  await harness.service.startSession();

  const ambiguous = await harness.service.recordTransfer({
    memo: 'CHIATEAM Nguyen Van',
    amount: 50000,
    rawText: 'ambiguous',
  });
  const unmatched = await harness.service.recordTransfer({
    memo: 'CHIATEAM Someone Else',
    amount: 70000,
    rawText: 'unmatched',
  });

  assert.equal(ambiguous.review, true);
  assert.equal(unmatched.review, true);
  assert.equal(
    harness.getSession().players.every(player => player.status === 'unpaid'),
    true
  );
  assert.equal(harness.getSession().review.length, 2);
});

test('duplicate event IDs do not double-record or re-notify', async () => {
  const harness = createHarness();
  await harness.service.startSession();
  const transfer = {
    memo: 'CHIATEAM Alice dong tien',
    amount: 310000,
    rawText: 'dup',
  };

  const first = await harness.service.recordTransfer(transfer, {
    eventId: 'event-1',
  });
  const second = await harness.service.recordTransfer(transfer, {
    eventId: 'event-1',
  });

  assert.equal(first.matched, true);
  assert.equal(second.duplicate, true);
  assert.equal(harness.pings.length, 1);
  assert.equal(
    harness.getSession().players.find(player => player.name === 'Alice')
      .paidAmount,
    310000
  );
});

test('transfers without an active session are preserved for review', async () => {
  const harness = createHarness();

  const result = await harness.service.recordTransfer({
    memo: 'CHIATEAM Unknown payer',
    amount: 50000,
    rawText: 'no-session',
  });

  assert.equal(result.review, true);
  assert.equal(harness.getSession().active, false);
  assert.equal(harness.getSession().review.length, 1);
  assert.equal(harness.reviews.length, 1);
});

test('manual mark, assign, and dismiss update the session', async () => {
  const harness = createHarness();
  await harness.service.startSession();

  const startSession = harness.getSession();
  const playerKey = startSession.players[0].key;
  const sessionId = startSession.sessionId;
  const paid = await harness.service.markPlayerPaid(sessionId, playerKey, true);
  assert.equal(paid.session.players[0].status, 'paid');
  const unpaid = await harness.service.markPlayerPaid(
    sessionId,
    playerKey,
    false
  );
  assert.equal(unpaid.session.players[0].status, 'unpaid');

  const review = await harness.service.recordTransfer({
    memo: 'CHIATEAM Unknown payer',
    amount: 50000,
    rawText: 'review',
  });
  const reviewId = review.reviewEntry.id;
  const assigned = await harness.service.assignReviewToPlayer(
    sessionId,
    reviewId,
    playerKey
  );
  assert.equal(assigned.ok, true);
  assert.equal(assigned.session.players[0].status, 'partial');

  await harness.service.recordTransfer({
    memo: 'CHIATEAM Another unknown',
    amount: 60000,
    rawText: 'review2',
  });
  const pending = harness
    .getSession()
    .review.find(entry => entry.status === 'pending');
  const dismissed = await harness.service.dismissReviewTransfer(
    startSession.sessionId,
    pending.id
  );
  assert.equal(dismissed.ok, true);
  assert.equal(
    harness.getSession().review.find(entry => entry.id === pending.id).status,
    'dismissed'
  );
});

test('Telegram failures never roll back a recorded payment', async () => {
  let session = null;
  const service = createPaymentSessionService({
    async readBotStorage() {
      return {
        tiensan: 100000,
        tiennuoc: 0,
        teamThua: null,
        teamA: [['1', { name: 'Alice' }]],
        teamB: [],
        team3A: [],
        team3B: [],
        team3C: [],
        paymentSession: session,
      };
    },
    async updatePaymentSession(mutator) {
      const outcome = await mutator(session);
      session =
        outcome && Object.hasOwn(outcome, 'session')
          ? outcome.session
          : outcome;
      return { session, result: outcome?.result ?? null };
    },
    async getAllPlayers() {
      return [];
    },
    notifier: {
      async syncChecklist() {
        throw new Error('telegram down');
      },
      async notifyPayment() {
        throw new Error('telegram down');
      },
      async notifyReview() {
        throw new Error('telegram down');
      },
    },
    logger: { warn() {}, error() {} },
  });

  await service.startSession();
  const result = await service.recordTransfer({
    memo: 'CHIATEAM Alice',
    amount: 100000,
    rawText: 'Alice 100000',
  });

  assert.equal(result.matched, true);
  assert.equal(session.players[0].status, 'paid');
});

test('dates and bare numbers never override an explicit payer name', async () => {
  const harness = createHarness({
    players: [
      { name: 'Alice', number: 10 },
      { name: 'Bob', number: 8 },
    ],
  });
  await harness.service.startSession();

  const result = await harness.service.recordTransfer({
    memo: 'CHIATEAM Bob tien san ngay 10/12/2026',
    amount: 50000,
    rawText: 'Bob date',
  });

  assert.equal(result.player.name, 'Bob');
});

test('explicit conflicting jersey and name go to review', async () => {
  const harness = createHarness({
    players: [
      { name: 'Alice', number: 10 },
      { name: 'Bob', number: 8 },
    ],
  });
  await harness.service.startSession();

  const result = await harness.service.recordTransfer({
    memo: 'CHIATEAM Bob thanh toan so ao 10',
    amount: 50000,
    rawText: 'conflict',
  });

  assert.equal(result.review, true);
  assert.equal(result.reviewEntry.reason, 'CONFLICTING_MATCH');
});

test('refreshing preserves paid amounts and invalidates old callbacks', async () => {
  const harness = createHarness();
  const first = await harness.service.startSession();
  const alice = first.session.players.find(player => player.name === 'Alice');

  await harness.service.recordTransfer({
    memo: 'CHIATEAM Alice dong truoc',
    amount: 100000,
    rawText: 'partial',
  });

  const refreshed = await harness.service.startSession({
    sessionId: first.session.sessionId,
  });
  const refreshedAlice = refreshed.session.players.find(
    player => player.name === 'Alice'
  );

  assert.notEqual(refreshed.session.sessionId, first.session.sessionId);
  assert.equal(refreshedAlice.key, alice.key);
  assert.equal(refreshedAlice.paidAmount, 100000);
  assert.equal(refreshedAlice.status, 'partial');

  const stale = await harness.service.startSession({
    sessionId: first.session.sessionId,
  });
  assert.deepEqual(stale, { ok: false, code: 'STALE_SESSION' });

  const staleMark = await harness.service.markPlayerPaid(
    first.session.sessionId,
    alice.key,
    true
  );
  assert.equal(staleMark.code, 'STALE_SESSION');
});

test('content dedup still applies when the caller sends different event IDs', async () => {
  const harness = createHarness();
  await harness.service.startSession();
  const transfer = {
    memo: 'CHIATEAM Alice dong tien',
    amount: 310000,
    rawText: 'same content',
  };

  const first = await harness.service.recordTransfer(transfer, {
    eventId: 'event-a',
  });
  const second = await harness.service.recordTransfer(transfer, {
    eventId: 'event-b',
  });

  assert.equal(first.matched, true);
  assert.equal(second.duplicate, true);
  assert.equal(harness.pings.length, 1);
});

test('a delayed checklist write cannot resurrect a reset session', async () => {
  let releaseChecklist;
  let syncCalls = 0;
  const harness = createHarness({
    notifier: {
      async notifyPayment() {},
      async notifyReview() {},
      syncChecklist() {
        syncCalls += 1;
        if (syncCalls === 1) {
          return Promise.resolve({
            chatId: '-100',
            threadId: '10',
            messageId: 100,
          });
        }
        return new Promise(resolve => {
          releaseChecklist = resolve;
        });
      },
    },
  });
  await harness.service.startSession();

  const pending = harness.service.recordTransfer({
    memo: 'CHIATEAM Alice dong tien',
    amount: 310000,
    rawText: 'delayed',
  });
  await new Promise(resolve => setImmediate(resolve));
  harness.setSession(null);
  releaseChecklist({
    chatId: '-100',
    threadId: '10',
    messageId: 101,
  });
  await pending;

  assert.equal(harness.getSession(), null);
});

test('a paid longer name is not bypassed for a shorter overlapping player', async () => {
  const harness = createHarness({
    feeState: {
      tiensan: 200000,
      tiennuoc: 0,
      teamThua: null,
      teamA: [
        ['1', { name: 'An' }],
        ['2', { name: 'Tran An' }],
      ],
      teamB: [],
      team3A: [],
      team3B: [],
      team3C: [],
    },
  });
  const started = await harness.service.startSession();
  const tranAn = started.session.players.find(
    player => player.name === 'Tran An'
  );
  const an = started.session.players.find(player => player.name === 'An');

  await harness.service.markPlayerPaid(
    started.session.sessionId,
    tranAn.key,
    true
  );
  const result = await harness.service.recordTransfer({
    memo: 'CHIATEAM Tran An dong tien',
    amount: 25000,
    rawText: 'overlap',
  });
  const current = harness.getSession();

  assert.equal(result.review, true);
  assert.equal(result.reviewEntry.reason, 'ALREADY_PAID');
  assert.equal(
    current.players.find(player => player.key === an.key).paidAmount,
    0
  );
  assert.equal(
    current.players.find(player => player.key === tranAn.key).paidAmount,
    100000
  );
});

test('two disjoint named players in one memo stay ambiguous', async () => {
  const harness = createHarness({
    feeState: {
      tiensan: 200000,
      tiennuoc: 0,
      teamThua: null,
      teamA: [
        ['1', { name: 'Alice' }],
        ['2', { name: 'Bob' }],
      ],
      teamB: [],
      team3A: [],
      team3B: [],
      team3C: [],
    },
    players: [
      { name: 'Alice', number: 5 },
      { name: 'Bob', number: 8 },
    ],
  });
  await harness.service.startSession();

  const result = await harness.service.recordTransfer({
    memo: 'CHIATEAM Alice va Bob dong tien',
    amount: 100000,
    rawText: 'disjoint',
  });
  const current = harness.getSession();

  assert.equal(result.review, true);
  assert.equal(result.reviewEntry.reason, 'AMBIGUOUS_NAME');
  assert.equal(
    current.players.every(player => player.paidAmount === 0),
    true
  );
});

test('links fee rows to real DB player ids and leaves guests unlinked', async () => {
  const harness = createHarness({
    feeState: {
      tiensan: 200000,
      tiennuoc: 0,
      teamThua: null,
      teamA: [['1', { name: 'Minh Tran (@minhtran)' }]],
      teamB: [['2', { name: 'Guest Player' }]],
      team3A: [],
      team3B: [],
      team3C: [],
    },
    players: [
      {
        id: 42,
        user_id: 'tg-42',
        name: 'Minh Tran',
        username: 'minhtran',
        number: 9,
      },
    ],
  });

  const started = await harness.service.startSession();
  const linked = started.session.players.find(
    player => player.name === 'Minh Tran (@minhtran)'
  );
  const guest = started.session.players.find(
    player => player.name === 'Guest Player'
  );

  assert.equal(linked.playerId, 42);
  assert.equal(linked.userId, 'tg-42');
  assert.equal(linked.username, 'minhtran');
  assert.equal(linked.dbName, 'Minh Tran');
  assert.equal(linked.number, 9);
  assert.equal(guest.playerId, null);
  assert.equal(guest.userId, null);
  assert.equal(guest.username, null);
  assert.equal(guest.dbName, null);
  assert.equal(guest.number, null);
});

test('ignores transfers without the chiateam keyword', async () => {
  const harness = createHarness();
  await harness.service.startSession();

  const result = await harness.service.recordTransfer({
    memo: 'Alice chuyen tien',
    amount: 100000,
    rawText: 'personal transfer',
  });

  assert.deepEqual(result, { ok: true, ignored: true });
  assert.equal(harness.reviews.length, 0);
  assert.equal(harness.pings.length, 0);
  assert.equal(
    harness.getSession().players.find(player => player.name === 'Alice')
      .paidAmount,
    0
  );
});

test('chiateam matching uses player id, username and word-order names', async () => {
  const harness = createHarness({
    feeState: {
      tiensan: 300000,
      tiennuoc: 0,
      teamThua: null,
      teamA: [['1', { name: 'Minh Tran (@minhtran)' }]],
      teamB: [['2', { name: 'Tien' }]],
      team3A: [],
      team3B: [],
      team3C: [],
    },
    players: [
      {
        id: 42,
        user_id: 'tg-42',
        name: 'Minh Tran',
        username: 'minhtran',
        number: 9,
      },
    ],
  });
  await harness.service.startSession();

  const byId = await harness.service.recordTransfer({
    memo: 'CHIATEAM 42',
    amount: 50000,
    rawText: 'by id',
  });
  const byUsername = await harness.service.recordTransfer({
    memo: 'CHIATEAM @minhtran FT240123456',
    amount: 50000,
    rawText: 'by username',
  });
  const byWordOrder = await harness.service.recordTransfer({
    memo: 'CHIATEAM MINH TRAN',
    amount: 50000,
    rawText: 'by word order',
  });
  const fillerOnly = await harness.service.recordTransfer({
    memo: 'CHIATEAM chuyen tien',
    amount: 50000,
    rawText: 'filler',
  });

  assert.equal(byId.player.playerId, 42);
  assert.equal(byUsername.player.playerId, 42);
  assert.equal(byWordOrder.player.playerId, 42);
  assert.equal(fillerOnly.review, true);
  assert.equal(
    harness.getSession().players.find(player => player.name === 'Tien')
      .paidAmount,
    0
  );
});

test('transactionId from the parser deduplicates transfers without eventId', async () => {
  const harness = createHarness();
  await harness.service.startSession();

  const first = await harness.service.recordTransfer(
    {
      memo: 'CHIATEAM Alice',
      amount: 100000,
      rawText: 'first raw',
      transactionId: '215ITC1263451897',
    },
    {}
  );
  const second = await harness.service.recordTransfer(
    {
      memo: 'CHIATEAM Alice changed memo',
      amount: 100000,
      rawText: 'second raw',
      transactionId: '215ITC1263451897',
    },
    {}
  );

  assert.equal(first.matched, true);
  assert.equal(second.duplicate, true);
});

test('an established playerId is never overwritten by a new matching name', async () => {
  const harness = createHarness({
    players: [
      {
        id: 42,
        user_id: 'tg-42',
        name: 'Alice',
        username: 'alice',
        number: 10,
      },
    ],
  });
  await harness.service.startSession();

  harness.getPlayers().splice(0, 1, {
    id: 43,
    user_id: 'tg-43',
    name: 'Alice',
    username: 'alice',
    number: 11,
  });
  const result = await harness.service.recordTransfer({
    memo: 'CHIATEAM 42 Alice',
    amount: 50000,
    rawText: 'replacement row',
  });

  assert.equal(result.player.playerId, 42);
  assert.equal(
    harness.getSession().players.find(player => player.name === 'Alice')
      .playerId,
    42
  );
});

test('explicit CHIATEAM ids must resolve exactly one roster player', () => {
  const base = {
    key: 'p1',
    name: 'Alice',
    team: 'HOME',
    expectedAmount: 100000,
    paidAmount: 0,
    status: 'unpaid',
  };
  const conflictingIds = matchPaymentToPlayer(
    { players: [{ ...base, playerId: 42 }] },
    { memo: 'CHIATEAM 42 CHIATEAM 43' }
  );
  const duplicateRoster = matchPaymentToPlayer(
    {
      players: [
        { ...base, key: 'p1', playerId: 42 },
        { ...base, key: 'p2', playerId: 42 },
      ],
    },
    { memo: 'CHIATEAM 42' }
  );

  assert.equal(conflictingIds.status, 'review');
  assert.equal(conflictingIds.reason, 'CONFLICTING_MATCH');
  assert.equal(duplicateRoster.status, 'review');
  assert.equal(duplicateRoster.reason, 'CONFLICTING_MATCH');
});

test('links Zalo voters and subscribers without fabricating IDs', async () => {
  const harness = createHarness({
    feeState: {
      tiensan: 200000,
      tiennuoc: 0,
      teamThua: null,
      teamA: [['1', { name: 'Minh Tran' }]],
      teamB: [['2', { name: 'An Nguyen' }]],
      team3A: [],
      team3B: [],
      team3C: [],
    },
    zaloUsers: [
      {
        userId: 'zalo-001',
        chatId: 'zalo-chat-001',
        displayName: 'Minh Tran',
      },
    ],
    activeVote: {
      question: 'Đá không?',
      options: ['0', '1'],
      votes: {
        'zalo-001': {
          name: 'Minh Tran',
          platform: 'zalo',
          choice: '1',
        },
        'zalo-002': {
          name: 'An Nguyen',
          platform: 'zalo',
          choice: '1',
        },
      },
    },
  });

  const started = await harness.service.startSession();
  const minh = started.session.players.find(
    player => player.name === 'Minh Tran'
  );
  const an = started.session.players.find(
    player => player.name === 'An Nguyen'
  );

  assert.equal(minh.zaloUserId, 'zalo-001');
  assert.equal(minh.zaloChatId, 'zalo-chat-001');
  assert.equal(minh.zaloDisplayName, 'Minh Tran');
  assert.equal(an.zaloUserId, 'zalo-002');
  assert.equal(an.zaloChatId, null);
  assert.equal(an.zaloDisplayName, 'An Nguyen');
});

test('sends a Zalo direct confirmation for a matched linked player', async () => {
  const harness = createHarness({
    feeState: {
      tiensan: 200000,
      tiennuoc: 0,
      teamThua: null,
      teamA: [['1', { name: 'Minh Tran' }]],
      teamB: [],
      team3A: [],
      team3B: [],
      team3C: [],
    },
    zaloUsers: [
      {
        userId: 'zalo-001',
        chatId: 'zalo-chat-001',
        displayName: 'Minh Tran',
      },
    ],
    activeVote: {
      question: 'Đá không?',
      options: ['0', '1'],
      votes: {
        'zalo-001': {
          name: 'Minh Tran',
          platform: 'zalo',
          choice: '1',
        },
      },
    },
  });

  await harness.service.startSession();
  const result = await harness.service.recordTransfer({
    memo: 'CHIATEAM Minh Tran dong tien',
    amount: 200000,
    rawText: 'zalo payment',
  });

  assert.equal(result.matched, true);
  assert.equal(harness.pings.length, 1);
  assert.equal(harness.zaloPings.length, 1);
  assert.equal(harness.zaloPings[0].player.zaloUserId, 'zalo-001');
  assert.equal(harness.zaloPings[0].player.zaloChatId, 'zalo-chat-001');
  assert.equal(harness.zaloPings[0].amount, 200000);
});

test('a Zalo notification failure never blocks the payment or Telegram notice', async () => {
  const harness = createHarness({
    zaloNotifier: {
      async notifyPayment() {
        throw new Error('zalo down');
      },
    },
  });

  await harness.service.startSession();
  const result = await harness.service.recordTransfer({
    memo: 'CHIATEAM Alice dong tien',
    amount: 100000,
    rawText: 'zalo failure',
  });

  assert.equal(result.matched, true);
  assert.equal(result.player.paidAmount, 100000);
  assert.equal(harness.pings.length, 1);
});

test('an established zaloUserId is never overwritten by a later subscriber row', async () => {
  const harness = createHarness({
    feeState: {
      tiensan: 100000,
      tiennuoc: 0,
      teamThua: null,
      teamA: [['1', { name: 'Minh Tran' }]],
      teamB: [],
      team3A: [],
      team3B: [],
      team3C: [],
    },
    zaloUsers: [
      {
        userId: 'zalo-001',
        chatId: 'zalo-chat-001',
        displayName: 'Minh Tran',
      },
    ],
    activeVote: {
      question: 'Đá không?',
      options: ['0', '1'],
      votes: {
        'zalo-001': {
          name: 'Minh Tran',
          platform: 'zalo',
          choice: '1',
        },
      },
    },
  });
  await harness.service.startSession();

  harness.getZaloUsers().splice(0, 1, {
    userId: 'zalo-999',
    chatId: 'zalo-chat-999',
    displayName: 'Minh Tran',
  });
  const result = await harness.service.recordTransfer({
    memo: 'CHIATEAM Minh Tran',
    amount: 100000,
    rawText: 'zalo replacement',
  });

  assert.equal(result.player.zaloUserId, 'zalo-001');
});

test('a subscriber display name alone cannot link an unlinked roster row', async () => {
  const harness = createHarness({
    feeState: {
      tiensan: 100000,
      tiennuoc: 0,
      teamThua: null,
      teamA: [['1', { name: 'Bob' }]],
      teamB: [],
      team3A: [],
      team3B: [],
      team3C: [],
    },
    zaloUsers: [
      {
        userId: 'zalo-attacker',
        chatId: 'zalo-attacker-chat',
        displayName: 'Bob',
      },
    ],
  });

  const started = await harness.service.startSession();

  assert.equal(started.session.players[0].zaloUserId, null);
  assert.equal(started.session.players[0].zaloChatId, null);
});

test('completeSession archives a fully paid snapshot before clearing storage', async () => {
  const archives = [];
  const archiveClients = [];
  const paymentRepository = {
    async ensureTables() {},
    async archiveCompletedSession(archive, options) {
      archives.push(archive);
      archiveClients.push(options?.client);
      return { id: 1, ...archive };
    },
  };
  const harness = createHarness({
    feeState: {
      san: 'San A',
      tiensan: 500000,
      tiennuoc: 60000,
      teamThua: 'HOME',
      teamA: [['1', { name: 'Alice' }]],
      teamB: [['2', { name: 'Bob' }]],
      team3A: [],
      team3B: [],
      team3C: [],
    },
    paymentRepository,
  });
  const started = await harness.service.startSession({
    chatId: '-100',
    threadId: '10',
  });

  for (const player of started.session.players) {
    await harness.service.markPlayerPaid(
      started.session.sessionId,
      player.key,
      true
    );
  }

  const result = await harness.service.completeSession({
    sessionId: started.session.sessionId,
    completedBy: 'admin-1',
  });

  assert.equal(result.ok, true);
  assert.equal(harness.getSession(), null);
  assert.equal(archives.length, 1);
  assert.equal(archives[0].sessionId, started.session.sessionId);
  assert.equal(archives[0].san, 'San A');
  assert.equal(archives[0].tiensan, 500000);
  assert.equal(archives[0].tiennuoc, 60000);
  assert.equal(archives[0].teamThua, 'HOME');
  assert.equal(archives[0].playerCount, 2);
  assert.ok(
    archives[0].entries.every(player =>
      /^P[A-Z0-9]{3}\d{2,3}$/.test(player.paymentCode)
    )
  );
  assert.equal(
    archives[0].totalExpected,
    archives[0].entries.reduce(
      (total, player) => total + player.expectedAmount,
      0
    )
  );
  assert.equal(archives[0].totalPaid, archives[0].totalExpected);
  assert.equal(archives[0].completedBy, 'admin-1');
  assert.equal(archives[0].completedAt, '2026-08-06T12:00:00.000Z');
  assert.equal(archiveClients[0], harness.txClient);
  assert.equal(
    harness.storage.completedPaymentMarker.sessionId,
    started.session.sessionId
  );
  assert.equal(
    harness.storage.completedPaymentMarker.paymentCodePrefix,
    started.session.paymentCodePrefix
  );
  assert.equal(
    harness.storage.lastPaymentCodePrefix,
    started.session.paymentCodePrefix
  );
  assert.match(
    harness.storage.completedPaymentMarker.rosterFingerprint,
    /^[0-9a-f]{8}$/
  );
  assert.equal(harness.completed.length, 1);
  assert.equal(harness.completed[0].archived.id, 1);
});

test('completeSession rejects unpaid players without archiving or clearing', async () => {
  let archiveCalls = 0;
  const harness = createHarness({
    paymentRepository: {
      async archiveCompletedSession() {
        archiveCalls += 1;
        return { id: 1 };
      },
    },
  });
  const started = await harness.service.startSession();

  const result = await harness.service.completeSession({
    sessionId: started.session.sessionId,
  });

  assert.equal(result.ok, false);
  assert.equal(result.code, 'UNPAID_PLAYERS_REMAINING');
  assert.deepEqual(result.data, { unpaidCount: 2 });
  assert.equal(archiveCalls, 0);
  assert.notEqual(harness.getSession(), null);
  assert.equal(harness.completed.length, 0);
});

test('completeSession keeps the active session when the archive insert fails', async () => {
  const harness = createHarness({
    paymentRepository: {
      async archiveCompletedSession() {
        throw new Error('database unavailable');
      },
    },
  });
  const started = await harness.service.startSession();
  for (const player of started.session.players) {
    await harness.service.markPlayerPaid(
      started.session.sessionId,
      player.key,
      true
    );
  }

  await assert.rejects(
    harness.service.completeSession({
      sessionId: started.session.sessionId,
    }),
    /database unavailable/
  );
  assert.notEqual(harness.getSession(), null);
  assert.equal(harness.completed.length, 0);
});

test('webhook transfers still match the active session after reset clears fees', async () => {
  const harness = createHarness();
  const started = await harness.service.startSession();
  const player = started.session.players.find(entry => entry.name === 'Alice');

  Object.assign(harness.storage, {
    teamA: [],
    teamB: [],
    team3A: [],
    team3B: [],
    team3C: [],
    tiensan: 0,
    tiennuoc: 0,
    teamThua: null,
  });

  const result = await harness.service.recordTransfer({
    memo: `CHIATEAM ${player.name} dong tien`,
    amount: player.expectedAmount,
    rawText: 'reset-preserved-session',
  });

  assert.equal(result.matched, true);
  assert.equal(result.player.name, 'Alice');
  assert.equal(result.player.status, 'paid');
});

test('listCompletedSessions delegates pagination to the archive repository', async () => {
  const calls = [];
  const harness = createHarness({
    paymentRepository: {
      async listCompletedSessions(options) {
        calls.push(options);
        return {
          sessions: [{ id: 1, sessionId: 'abc123' }],
          total: 1,
          limit: options.limit,
          offset: options.offset,
        };
      },
    },
  });

  const result = await harness.service.listCompletedSessions({
    limit: 5,
    offset: 10,
  });

  assert.deepEqual(calls, [{ limit: 5, offset: 10 }]);
  assert.equal(result.ok, true);
  assert.equal(result.total, 1);
  assert.deepEqual(result.sessions, [{ id: 1, sessionId: 'abc123' }]);
});

test('QR auto-init does not rebill a just-completed roster', async () => {
  const harness = createHarness({
    paymentRepository: {
      async ensureTables() {},
      async archiveCompletedSession(archive) {
        return { id: 1, ...archive };
      },
    },
  });
  const started = await harness.service.startSession();
  for (const player of started.session.players) {
    await harness.service.markPlayerPaid(
      started.session.sessionId,
      player.key,
      true
    );
  }
  await harness.service.completeSession({
    sessionId: started.session.sessionId,
  });

  const completedPrefix = started.session.paymentCodePrefix;
  const blocked = await harness.service.ensureSessionForQr();
  assert.equal(blocked.ok, false);
  assert.equal(blocked.code, 'SESSION_COMPLETED');
  assert.equal(harness.getSession(), null);

  const explicit = await harness.service.startSession();
  assert.equal(explicit.ok, true);
  assert.notEqual(harness.getSession(), null);
  assert.equal(harness.storage.completedPaymentMarker, null);

  harness.setSession(null);
  harness.storage.completedPaymentMarker = null;
  const afterReset = await harness.service.ensureSessionForQr();
  assert.equal(afterReset.ok, true);
  assert.equal(afterReset.created, undefined);
  assert.equal(afterReset.session.players.length, 2);
  assert.notEqual(afterReset.session.paymentCodePrefix, completedPrefix);
});

test('a changed roster can initialize a new session after completion', async () => {
  const harness = createHarness({
    paymentRepository: {
      async ensureTables() {},
      async archiveCompletedSession(archive) {
        return { id: 1, ...archive };
      },
    },
  });
  const started = await harness.service.startSession();
  for (const player of started.session.players) {
    await harness.service.markPlayerPaid(
      started.session.sessionId,
      player.key,
      true
    );
  }
  await harness.service.completeSession({
    sessionId: started.session.sessionId,
  });

  harness.storage.teamA = [['3', { name: 'Carol' }]];
  harness.storage.teamB = [['4', { name: 'Dan' }]];

  const fresh = await harness.service.ensureSessionForQr();
  assert.equal(fresh.ok, true);
  assert.deepEqual(fresh.session.players.map(player => player.name).sort(), [
    'Carol',
    'Dan',
  ]);
  assert.equal(harness.storage.completedPaymentMarker, null);
});

test('completing an old session does not mark a newly entered roster complete', async () => {
  const harness = createHarness({
    paymentRepository: {
      async ensureTables() {},
      async archiveCompletedSession(archive) {
        return { id: 1, ...archive };
      },
    },
  });
  const started = await harness.service.startSession();
  for (const player of started.session.players) {
    await harness.service.markPlayerPaid(
      started.session.sessionId,
      player.key,
      true
    );
  }

  harness.storage.teamA = [['3', { name: 'Carol' }]];
  harness.storage.teamB = [['4', { name: 'Dan' }]];
  harness.storage.tiensan = 400000;
  harness.storage.tiennuoc = 0;

  const completed = await harness.service.completeSession({
    sessionId: started.session.sessionId,
  });

  assert.equal(completed.ok, true);
  assert.equal(harness.getSession(), null);
  assert.equal(harness.storage.completedPaymentMarker, null);
  assert.equal(
    harness.storage.lastPaymentCodePrefix,
    started.session.paymentCodePrefix
  );

  const fresh = await harness.service.ensureSessionForQr();
  assert.equal(fresh.ok, true);
  assert.deepEqual(fresh.session.players.map(player => player.name).sort(), [
    'Carol',
    'Dan',
  ]);
  assert.notEqual(
    fresh.session.paymentCodePrefix,
    started.session.paymentCodePrefix
  );
});

test('slot codes match bank-wrapped memos and reject old or conflicting codes', () => {
  const players = [
    {
      key: 'p1',
      name: 'Truong D',
      team: 'HOME',
      expectedAmount: 100000,
      paidAmount: 0,
      status: 'unpaid',
      paymentCode: 'P7K401',
    },
    {
      key: 'p2',
      name: 'Alice',
      team: 'AWAY',
      expectedAmount: 100000,
      paidAmount: 0,
      status: 'unpaid',
      paymentCode: 'P7K402',
    },
  ];

  for (const memo of [
    'MBVCB.12345.CHIATEAM P7K401 TRUONG D.CT tu ...',
    'FT26348CHIATEAM P7K401',
    'IBFTCHIATEAMP7K401',
    'CHIATEAMP7K401TRUONGD',
    'CHIATEAM P7K401',
  ]) {
    const result = matchPaymentToPlayer({ players }, { memo });
    assert.equal(result.status, 'matched', memo);
    assert.equal(result.player.key, 'p1', memo);
  }

  assert.deepEqual(
    matchPaymentToPlayer({ players }, { memo: 'CHIATEAM P9Z999 OLD QR' }),
    { status: 'review', reason: 'PLAYER_ID_NOT_FOUND' }
  );
  assert.deepEqual(
    matchPaymentToPlayer(
      { players },
      { memo: 'CHIATEAM P7K401 CHIATEAM P7K402' }
    ),
    { status: 'review', reason: 'CONFLICTING_MATCH' }
  );
  assert.deepEqual(
    matchPaymentToPlayer(
      { players },
      {
        memo: 'CHIATEAM P7K401 XXXXXXXXXXXXXXXXXXXX P7K402',
      }
    ),
    { status: 'review', reason: 'CONFLICTING_MATCH' }
  );
  assert.deepEqual(
    matchPaymentToPlayer({ players }, { memo: 'NOTCHIATEAMXYZP7K401' }),
    { status: 'ignored', reason: 'NOT_CHIATEAM' }
  );
  assert.deepEqual(
    matchPaymentToPlayer({ players }, { memo: 'CHIATEAMXYZP7K401' }),
    { status: 'review', reason: 'PLAYER_ID_NOT_FOUND' }
  );
  assert.deepEqual(
    matchPaymentToPlayer({ players }, { memo: 'OTHER BANK P7K401' }),
    { status: 'ignored', reason: 'NOT_CHIATEAM' }
  );
  assert.equal(
    matchPaymentToPlayer({ players }, { memo: 'CHIATEAM Alice' }).player.key,
    'p2'
  );
});

test('new sessions assign unique slot codes and preserve them on refresh', async () => {
  const harness = createHarness({
    feeState: {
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
    },
  });
  const first = await harness.service.startSession();
  const firstCodes = new Map(
    first.session.players.map(player => [player.name, player.paymentCode])
  );
  assert.equal(new Set(firstCodes.values()).size, 3);
  assert.ok(
    [...firstCodes.values()].every(code => /^P[A-Z0-9]{3}\d{2,3}$/.test(code))
  );
  assert.ok(
    [...firstCodes.values()].every(code =>
      code.startsWith(`P${first.session.paymentCodePrefix}`)
    )
  );

  harness.storage.teamA.push(['4', { name: 'Dan' }]);
  const refreshed = await harness.service.startSession({
    sessionId: first.session.sessionId,
  });
  const refreshedCodes = new Map(
    refreshed.session.players.map(player => [player.name, player.paymentCode])
  );
  for (const [name, code] of firstCodes) {
    assert.equal(refreshedCodes.get(name), code);
  }
  assert.match(refreshedCodes.get('Dan'), /^P[A-Z0-9]{3}\d{2,3}$/);
  assert.ok(
    refreshedCodes.get('Dan').startsWith(`P${first.session.paymentCodePrefix}`),
    JSON.stringify({
      firstPrefix: first.session.paymentCodePrefix,
      refreshedPrefix: refreshed.session.paymentCodePrefix,
      firstCodes: [...firstCodes],
      refreshedCodes: [...refreshedCodes],
    })
  );
});

test('slot numbers switch to three digits above 99', () => {
  const feeRows = Array.from({ length: 101 }, (value, index) => ({
    name: `Player ${index + 1}`,
    team: index % 2 === 0 ? 'HOME' : 'AWAY',
    expectedAmount: 100000,
  }));
  const session = createPaymentSession({
    feeRows,
    matchDate: '2026-08-06',
  });

  assert.match(session.players[0].paymentCode, /^P[A-Z0-9]{3}01$/);
  assert.match(session.players[98].paymentCode, /^P[A-Z0-9]{3}99$/);
  assert.match(session.players[99].paymentCode, /^P[A-Z0-9]{3}100$/);
  assert.match(session.players[100].paymentCode, /^P[A-Z0-9]{3}101$/);
});

test('ensureSessionForQr backfills missing codes on an existing session', async () => {
  const harness = createHarness();
  harness.setSession({
    sessionId: 'abc123',
    matchDate: '2026-08-06',
    active: true,
    createdAt: '2026-08-01T00:00:00.000Z',
    updatedAt: '2026-08-01T00:00:00.000Z',
    players: [
      {
        key: 'p1',
        name: 'Alice',
        team: 'HOME',
        expectedAmount: 280000,
        paidAmount: 0,
        status: 'unpaid',
      },
    ],
    review: [],
    processed: [],
  });

  const ensured = await harness.service.ensureSessionForQr();

  assert.equal(ensured.ok, true);
  assert.match(ensured.session.players[0].paymentCode, /^P[A-Z0-9]{3}01$/);
  assert.equal(
    harness.getSession().players[0].paymentCode,
    ensured.session.players[0].paymentCode
  );
});

test('refresh never reuses a removed player slot', async () => {
  const harness = createHarness();
  const first = await harness.service.startSession();
  const bobCode = first.session.players.find(
    player => player.name === 'Bob'
  ).paymentCode;
  assert.equal(first.session.nextPaymentSlot, 3);

  harness.storage.teamA = [['1', { name: 'Alice' }]];
  harness.storage.teamB = [];
  const afterRemoval = await harness.service.startSession({
    sessionId: first.session.sessionId,
  });
  assert.equal(afterRemoval.session.nextPaymentSlot, 3);

  harness.storage.teamB = [['3', { name: 'Carol' }]];
  const afterAdd = await harness.service.startSession({
    sessionId: afterRemoval.session.sessionId,
  });
  const carolCode = afterAdd.session.players.find(
    player => player.name === 'Carol'
  ).paymentCode;
  assert.notEqual(carolCode, bobCode);
  assert.ok(carolCode.endsWith('03'));
  assert.equal(afterAdd.session.nextPaymentSlot, 4);
});

test('new session prefixes exclude the previous session prefix', () => {
  for (let index = 0; index < 30; index += 1) {
    assert.notEqual(createPaymentCodePrefix(['7K4']), '7K4');
  }
});

function createInMemoryTransferLedger() {
  const eventsById = new Map();
  const rows = [];
  let ensureCalls = 0;

  return {
    get ensureCalls() {
      return ensureCalls;
    },
    async ensureTables() {
      ensureCalls += 1;
    },
    async archiveCompletedSession(archive) {
      return { id: 1, ...archive };
    },
    async claimTransferEvent({
      eventId = null,
      contentFingerprint,
      receivedAtMs,
      duplicateWindowMs,
      amount,
      memo,
    }) {
      if (eventId != null && eventsById.has(eventId)) {
        return { claimed: false, duplicate: true };
      }
      const inWindow = rows.some(
        row =>
          row.contentFingerprint === contentFingerprint &&
          Math.abs(row.receivedAtMs - receivedAtMs) < duplicateWindowMs
      );
      if (inWindow) {
        return { claimed: false, duplicate: true };
      }
      const entry = { eventId, contentFingerprint, receivedAtMs, amount, memo };
      if (eventId != null) eventsById.set(eventId, entry);
      rows.push(entry);
      return { claimed: true, duplicate: false, id: rows.length };
    },
  };
}

test('durable transfer ledger deduplicates across completion, reset, and MAX_PROCESSED', async () => {
  const ledger = createInMemoryTransferLedger();
  const harness = createHarness({ paymentRepository: ledger });
  const started = await harness.service.startSession();
  const alice = started.session.players.find(player => player.name === 'Alice');
  const bob = started.session.players.find(player => player.name === 'Bob');

  const first = await harness.service.recordTransfer(
    { memo: 'CHIATEAM Alice 1', amount: 310000, rawText: 'first-alice' },
    { eventId: 'evt-durable-1', receivedAt: '2026-08-06T12:00:00.000Z' }
  );
  assert.equal(first.matched, true);
  assert.equal(ledger.ensureCalls, 1);

  await harness.service.markPlayerPaid(
    started.session.sessionId,
    bob.key,
    true
  );
  const completed = await harness.service.completeSession({
    sessionId: started.session.sessionId,
  });
  assert.equal(completed.ok, true);

  // Replay after session completion.
  await harness.service.startSession();
  const afterComplete = await harness.service.recordTransfer(
    { memo: 'CHIATEAM Alice 1', amount: 310000, rawText: 'first-alice' },
    { eventId: 'evt-durable-1', receivedAt: '2026-08-06T12:00:00.000Z' }
  );
  assert.equal(afterComplete.duplicate, true);
  assert.equal(
    harness.getSession().players.find(player => player.name === 'Alice')
      .paidAmount,
    0
  );

  // Replay after reset (session cleared).
  harness.setSession(null);
  await harness.service.startSession();
  const afterReset = await harness.service.recordTransfer(
    { memo: 'CHIATEAM Alice 1', amount: 310000, rawText: 'first-alice' },
    { eventId: 'evt-durable-1', receivedAt: '2026-08-06T13:00:00.000Z' }
  );
  assert.equal(afterReset.duplicate, true);

  // Replay after > MAX_PROCESSED (200) unrelated events.
  for (let i = 0; i < 205; i += 1) {
    await harness.service.recordTransfer(
      { memo: `CHIATEAM other ${i}`, amount: 1000, rawText: `other-${i}` },
      { eventId: `evt-other-${i}`, receivedAt: '2026-08-06T14:00:00.000Z' }
    );
  }
  const afterOverflow = await harness.service.recordTransfer(
    { memo: 'CHIATEAM Alice 1', amount: 310000, rawText: 'first-alice' },
    { eventId: 'evt-durable-1', receivedAt: '2026-08-06T15:00:00.000Z' }
  );
  assert.equal(afterOverflow.duplicate, true);
  assert.equal(
    harness.getSession().players.find(player => player.name === 'Alice')
      .paidAmount,
    0
  );
  assert.ok(alice.key);
});

test('refresh keeps duplicate-name players distinct with separate keys and balances', async () => {
  const harness = createHarness({
    feeState: {
      tiensan: 200000,
      tiennuoc: 0,
      teamThua: null,
      teamA: [['1', { name: 'Minh' }]],
      teamB: [['2', { name: 'Minh' }]],
      team3A: [],
      team3B: [],
      team3C: [],
    },
  });

  const first = await harness.service.startSession();
  const [homeMinh, awayMinh] = first.session.players;
  assert.notEqual(homeMinh.key, awayMinh.key);
  assert.notEqual(homeMinh.paymentCode, awayMinh.paymentCode);

  await harness.service.markPlayerPaid(
    first.session.sessionId,
    homeMinh.key,
    true
  );

  const refreshed = await harness.service.startSession({
    sessionId: first.session.sessionId,
  });
  assert.equal(refreshed.ok, true);
  assert.equal(refreshed.session.players.length, 2);

  const [rFirst, rSecond] = refreshed.session.players;
  assert.notEqual(rFirst.key, rSecond.key);
  assert.notEqual(rFirst.paymentCode, rSecond.paymentCode);

  const paidEntries = refreshed.session.players.filter(
    player => player.status === 'paid'
  );
  const unpaidEntries = refreshed.session.players.filter(
    player => player.status === 'unpaid'
  );
  assert.equal(paidEntries.length, 1);
  assert.equal(unpaidEntries.length, 1);
  assert.equal(paidEntries[0].key, homeMinh.key);
  assert.equal(paidEntries[0].paidAmount, paidEntries[0].expectedAmount);
  assert.equal(unpaidEntries[0].key, awayMinh.key);
  assert.equal(unpaidEntries[0].paidAmount, 0);
});

test('ensureSessionForQr activates inactive review-only session and preserves review queue', async () => {
  const harness = createHarness();
  const early = await harness.service.recordTransfer(
    { memo: 'CHIATEAM early payer', amount: 50000, rawText: 'early' },
    { eventId: 'evt-early' }
  );
  assert.equal(early.review, true);
  assert.equal(harness.getSession().active, false);

  const ensured = await harness.service.ensureSessionForQr();
  assert.equal(ensured.ok, true);
  assert.equal(ensured.session.active, true);
  assert.equal(ensured.session.players.length, 2);
  assert.equal(ensured.session.review.length, 1);
  assert.equal(ensured.session.processed.length, 1);
});

test('ensureSessionForQr blocks completed roster even when an inactive review session exists', async () => {
  const harness = createHarness();
  const rosterFingerprint =
    require('../../core/use-cases/management/payment-session').buildRosterFingerprint(
      harness.storage
    );
  harness.storage.completedPaymentMarker = {
    sessionId: 'done123',
    rosterFingerprint,
    completedAt: '2026-08-06T12:00:00.000Z',
  };
  await harness.service.recordTransfer(
    { memo: 'CHIATEAM late payer', amount: 50000, rawText: 'late' },
    { eventId: 'evt-late' }
  );
  harness.storage.paymentSession = harness.getSession();
  assert.equal(harness.getSession().active, false);

  const ensured = await harness.service.ensureSessionForQr();
  assert.deepEqual(ensured, { ok: false, code: 'SESSION_COMPLETED' });
  assert.equal(harness.getSession().active, false);
});

test('refresh reserves stable identity matches globally before name fallback so new duplicate names cannot steal balances', async () => {
  const harness = createHarness({
    feeState: {
      tiensan: 200000,
      tiennuoc: 0,
      teamThua: null,
      teamA: [['member-b', { name: 'Minh', memberId: 'member-b' }]],
      teamB: [['member-c', { name: 'An', memberId: 'member-c' }]],
      team3A: [],
      team3B: [],
      team3C: [],
    },
  });

  const first = await harness.service.startSession();
  const originalMinhB = first.session.players.find(
    player => player.memberId === 'member-b'
  );
  await harness.service.markPlayerPaid(
    first.session.sessionId,
    originalMinhB.key,
    true
  );

  // Add a brand-new Minh A BEFORE original Minh B on the same team.
  harness.storage.teamA = [
    ['member-a', { name: 'Minh', memberId: 'member-a' }],
    ['member-b', { name: 'Minh', memberId: 'member-b' }],
  ];

  const refreshed = await harness.service.startSession({
    sessionId: first.session.sessionId,
  });
  assert.equal(refreshed.ok, true);

  const minhA = refreshed.session.players.find(
    player => player.memberId === 'member-a'
  );
  const minhB = refreshed.session.players.find(
    player => player.memberId === 'member-b'
  );
  assert.ok(minhA);
  assert.ok(minhB);
  assert.equal(minhB.key, originalMinhB.key);
  assert.equal(minhB.paymentCode, originalMinhB.paymentCode);
  assert.equal(minhB.paidAmount, originalMinhB.expectedAmount);
  assert.equal(minhA.paidAmount, 0);
  assert.equal(minhA.status, 'unpaid');
  assert.notEqual(minhA.key, minhB.key);
  assert.notEqual(minhA.paymentCode, minhB.paymentCode);

  // If Minh B later leaves and only Minh A remains, Minh A must not inherit Minh B's balance.
  harness.storage.teamA = [
    ['member-a', { name: 'Minh', memberId: 'member-a' }],
  ];
  const afterLeave = await harness.service.startSession({
    sessionId: refreshed.session.sessionId,
  });
  assert.equal(afterLeave.ok, true);
  const remainingMinhA = afterLeave.session.players.find(
    player => player.memberId === 'member-a'
  );
  assert.equal(remainingMinhA.paidAmount, 0);
  assert.equal(remainingMinhA.status, 'unpaid');
});

test('content-suppressed duplicate event ID is persisted transactionally and stays blocked across session rollover and window expiry', async () => {
  const claimedEventIds = new Set();
  const claimedRows = [];
  let currentTimeMs = Date.parse('2026-08-06T10:00:00.000Z');
  const paymentRepository = {
    async ensureTables() {},
    async findActiveAccount() {
      return null;
    },
    async archiveCompletedSession(archive) {
      return { id: 1, ...archive };
    },
    async claimTransferEvent({
      eventId,
      contentFingerprint,
      receivedAtMs,
      duplicateWindowMs,
    }) {
      const hit = claimedRows.find(
        row =>
          row.contentFingerprint === contentFingerprint &&
          Math.abs(row.receivedAtMs - receivedAtMs) < duplicateWindowMs
      );
      if (hit) {
        if (eventId != null && !claimedEventIds.has(eventId)) {
          claimedEventIds.add(eventId);
          claimedRows.push({
            eventId,
            contentFingerprint,
            receivedAtMs: hit.receivedAtMs,
          });
        }
        return { claimed: false, duplicate: true };
      }
      if (eventId != null && claimedEventIds.has(eventId)) {
        return { claimed: false, duplicate: true };
      }
      if (eventId != null) claimedEventIds.add(eventId);
      claimedRows.push({ eventId, contentFingerprint, receivedAtMs });
      return { claimed: true, duplicate: false };
    },
  };

  const harness = createHarness({
    paymentRepository,
    now: () => new Date(currentTimeMs),
  });
  await harness.service.startSession();

  const first = await harness.service.recordTransfer(
    { memo: 'CHIATEAM Alice 1', amount: 310000, rawText: 'same-transfer' },
    { eventId: 'evt-A', receivedAt: '2026-08-06T10:00:00.000Z' }
  );
  assert.equal(first.matched, true);

  // New event ID B with identical content within the dedup window.
  const suppressedB = await harness.service.recordTransfer(
    { memo: 'CHIATEAM Alice 1', amount: 310000, rawText: 'same-transfer' },
    { eventId: 'evt-B', receivedAt: '2026-08-06T10:00:30.000Z' }
  );
  assert.equal(suppressedB.duplicate, true);
  assert.equal(claimedEventIds.has('evt-B'), true);

  // Roll over to a brand-new session and advance clock well past the dedup window.
  harness.setSession(null);
  await harness.service.startSession();
  currentTimeMs = Date.parse('2026-08-06T14:00:00.000Z');

  // Replay event ID B with no receivedAt (uses fresh now outside window).
  const replayedB = await harness.service.recordTransfer(
    { memo: 'CHIATEAM Alice 1', amount: 310000, rawText: 'same-transfer' },
    { eventId: 'evt-B' }
  );
  assert.equal(replayedB.duplicate, true);
  assert.equal(
    harness.getSession().players.find(player => player.name === 'Alice')
      .paidAmount,
    0
  );
});

function createTwoTeamState(teamA, teamB) {
  return {
    tiensan: 200000,
    tiennuoc: 0,
    teamThua: null,
    teamA,
    teamB,
    team3A: [],
    team3B: [],
    team3C: [],
  };
}

const REGISTERED_AN = Object.freeze({
  id: 7,
  name: 'An',
  number: 7,
  user_id: 1,
});

for (const [label, nextEntry] of [
  ['a new guest entry', ['guest:new', { name: 'An', memberId: 'guest:new' }]],
  ['their own Telegram entry', [1, { name: 'An', userId: 1 }]],
]) {
  test(`refresh keeps a registered player's payment when re-added as ${label}`, async () => {
    const harness = createHarness({
      players: [REGISTERED_AN],
      feeState: createTwoTeamState(
        [['guest:old', { name: 'An', memberId: 'guest:old' }]],
        [['guest:b', { name: 'Binh', memberId: 'guest:b' }]]
      ),
    });
    const first = await harness.service.startSession();
    const paid = first.session.players[0];
    await harness.service.markPlayerPaid(
      first.session.sessionId,
      paid.key,
      true
    );

    harness.storage.teamA = [nextEntry];
    const refreshed = await harness.service.startSession();
    const [an, binh] = refreshed.session.players;

    assert.equal(an.playerId, 7);
    assert.equal(an.paidAmount, paid.expectedAmount);
    assert.equal(an.status, 'paid');
    assert.equal(an.key, paid.key);
    assert.equal(an.paymentCode, paid.paymentCode);
    assert.equal(binh.paidAmount, 0);
  });
}

test('refresh does not use a player ID shared by same-name entries to move a payment', async () => {
  const harness = createHarness({
    players: [REGISTERED_AN],
    feeState: createTwoTeamState(
      [['guest:a', { name: 'An', memberId: 'guest:a' }]],
      [['guest:b', { name: 'An', memberId: 'guest:b' }]]
    ),
  });
  const first = await harness.service.startSession();
  const paid = first.session.players.find(p => p.memberId === 'guest:b');
  await harness.service.markPlayerPaid(first.session.sessionId, paid.key, true);

  harness.storage.teamA = [
    ['guest:c', { name: 'An', memberId: 'guest:c' }],
    ['guest:b', { name: 'An', memberId: 'guest:b' }],
  ];
  harness.storage.teamB = [];
  const refreshed = await harness.service.startSession();
  const byMember = id => refreshed.session.players.find(p => p.memberId === id);

  assert.equal(byMember('guest:b').key, paid.key);
  assert.equal(byMember('guest:b').status, 'paid');
  assert.equal(byMember('guest:c').paidAmount, 0);
});

test('a custom fee reaches the payment list after a refresh and keeps payments', async () => {
  const harness = createHarness({
    players: [],
    feeState: createTwoTeamState(
      [['guest:a', { name: 'An' }]],
      [['guest:b', { name: 'An' }]]
    ),
  });
  const first = await harness.service.startSession();
  const paid = first.session.players[0];
  await harness.service.markPlayerPaid(first.session.sessionId, paid.key, true);
  harness.storage.customFees = {
    draft: null,
    items: [
      {
        id: 'abc123',
        title: 'Áo',
        groups: [
          {
            members: [{ key: 'guest:a', name: 'An' }],
            split: false,
            amount: 50000,
          },
        ],
      },
    ],
  };

  const { session } = await harness.service.startSession();

  assert.deepEqual(
    session.players.map(player => [player.expectedAmount, player.status]),
    [
      [150000, 'partial'],
      [100000, 'unpaid'],
    ]
  );
  assert.match(buildPaymentChecklistText(session), /➕ Áo: 50\.000 VND\/người/);
});

test('same-name teammates with different fees are compared one to one', () => {
  const team = [
    ['guest:a', { name: 'An' }],
    ['guest:b', { name: 'An' }],
  ];
  const player = expectedAmount => ({
    name: 'An',
    team: 'HOME',
    expectedAmount,
  });

  assert.equal(
    isPaymentSessionCurrent(
      { active: true, players: [player(100000), player(150000)] },
      createTwoTeamState(team, [])
    ),
    false
  );
});

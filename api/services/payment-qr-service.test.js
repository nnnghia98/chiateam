const test = require('node:test');
const assert = require('node:assert/strict');

const {
  buildFeeRowsFromState,
  buildQrRosterFromState,
  buildRosterFingerprint,
  createPaymentSession,
  matchPaymentToPlayer,
} = require('../../core/use-cases/management/payment-session');
const { createPaymentQrService } = require('./payment-qr-service');
const { createPaymentSessionService } = require('./payment-session-service');

const BASE_STATE = {
  tiensan: 300000,
  tiennuoc: 0,
  teamThua: null,
  teamA: [['1', { name: 'Alice' }]],
  teamB: [['2', { name: 'Bob' }]],
  team3A: [],
  team3B: [],
  team3C: [],
  paymentSession: null,
};

function createService({
  state = { ...BASE_STATE },
  account = null,
  env = {},
  getAllPlayers = async () => [],
  getZaloUsers = async () => [],
  zaloImageStorageService = null,
  logger = { warn() {}, error() {} },
} = {}) {
  return createPaymentQrService({
    readBotStorage: async () => state,
    getAllPlayers,
    getZaloUsers,
    zaloImageStorageService,
    paymentSessions: {
      async ensureSessionForQr() {
        const session = createPaymentSession({
          feeRows: buildFeeRowsFromState(state),
          matchDate: '2026-08-06',
        });
        state.paymentSession = session;
        return { ok: true, session };
      },
    },
    findActiveAccount: async () => account,
    env,
    logger,
  });
}

test('active payment account is preferred over env', async () => {
  const service = createService({
    account: {
      bankBin: '970406',
      bankName: 'TPBank',
      accountNumber: '0123456789',
      accountName: 'CHIATEAM',
    },
    env: {
      PAYMENT_BANK_BIN: '111111',
      PAYMENT_ACCOUNT_NUMBER: '999',
      PAYMENT_ACCOUNT_NAME: 'ENV',
    },
  });
  const roster = buildQrRosterFromState(BASE_STATE);

  const result = await service.resolveQrTarget({
    rosterFingerprint: roster.fingerprint,
    playerKey: roster.players[0].key,
  });

  assert.equal(result.ok, true);
  assert.equal(result.bank.bankBin, '970406');
  assert.match(result.qrPayload, /^000201/);
  assert.match(result.qrImageDataUrl, /^data:image\/png;base64,/);
  assert.equal(
    Buffer.from(result.qrImageBase64, 'base64').subarray(0, 4).toString('hex'),
    '89504e47'
  );
  assert.equal(result.photoUrl, undefined);
  assert.ok(result.transferNote.length <= 25);
  assert.match(result.transferNote, /^[A-Z0-9 ]+$/);
});

test('env bank fallback works and transfer note matches the exact player', async () => {
  const state = {
    ...BASE_STATE,
    teamA: [['1', { name: 'Nguyễn Văn An' }]],
    paymentSession: {
      sessionId: 'abc123',
      active: true,
      players: [
        {
          key: 'p1a2b3c',
          name: 'Nguyễn Văn An',
          team: 'HOME',
          number: 9,
          expectedAmount: 150000,
          paidAmount: 50000,
          status: 'partial',
        },
        {
          key: 'p2d4e5f',
          name: 'Bob',
          team: 'AWAY',
          number: 8,
          expectedAmount: 150000,
          paidAmount: 0,
          status: 'unpaid',
        },
      ],
    },
  };
  const service = createService({
    state,
    env: {
      PAYMENT_BANK_BIN: '970422',
      PAYMENT_ACCOUNT_NUMBER: '123456',
      PAYMENT_ACCOUNT_NAME: 'NGUYEN VAN A',
    },
  });
  const roster = buildQrRosterFromState(state);
  const player = roster.players[0];

  const result = await service.resolveQrTarget({
    rosterFingerprint: roster.fingerprint,
    playerKey: player.key,
    sessionId: 'abc123',
  });
  const matched = matchPaymentToPlayer(roster, { memo: result.transferNote });

  assert.equal(result.ok, true);
  assert.equal(result.amount, 100000);
  assert.equal(result.partial, true);
  assert.equal(matched.player.key, player.key);
  assert.ok(result.qrImageBase64);
  assert.equal(result.amount, 100000);
});

test('missing or invalid bank config returns clear error codes', async () => {
  const missing = createService();
  const invalid = createService({
    account: {
      bankBin: '123',
      accountNumber: '123',
      accountName: '',
    },
  });
  const roster = buildQrRosterFromState(BASE_STATE);

  const missingResult = await missing.resolveQrTarget({
    rosterFingerprint: roster.fingerprint,
    playerKey: roster.players[0].key,
  });
  const invalidResult = await invalid.resolveQrTarget({
    rosterFingerprint: roster.fingerprint,
    playerKey: roster.players[0].key,
  });

  assert.equal(missingResult.code, 'BANK_CONFIG_MISSING');
  assert.equal(invalidResult.code, 'BANK_CONFIG_INVALID');
});

test('paid player returns ALREADY_PAID and stale roster is rejected', async () => {
  const state = {
    ...BASE_STATE,
    paymentSession: {
      sessionId: 'abc123',
      active: true,
      players: [
        {
          key: 'p1a2b3c',
          name: 'Alice',
          team: 'HOME',
          expectedAmount: 150000,
          paidAmount: 150000,
          status: 'paid',
        },
      ],
    },
  };
  const service = createService({ state });
  const roster = buildQrRosterFromState(state);

  const paid = await service.resolveQrTarget({
    rosterFingerprint: roster.fingerprint,
    playerKey: 'p1a2b3c',
  });
  const stale = await service.resolveQrTarget({
    rosterFingerprint: 'deadbeef',
    playerKey: 'p1a2b3c',
  });

  assert.equal(paid.code, 'ALREADY_PAID');
  assert.equal(stale.code, 'STALE_ROSTER');
});

function createInMemorySessions(state, dbPlayers = [], zaloUsers = []) {
  const updatePaymentSession = async mutator => {
    const outcome = await mutator(state.paymentSession, state);
    state.paymentSession =
      outcome && Object.hasOwn(outcome, 'session') ? outcome.session : outcome;
    return {
      session: state.paymentSession,
      result: outcome?.result ?? null,
    };
  };
  const paymentSessions = createPaymentSessionService({
    readBotStorage: async () => state,
    updatePaymentSession,
    getAllPlayers: async () => dbPlayers,
    getZaloUsers: async () => zaloUsers,
    notifier: null,
    now: () => new Date('2026-08-06T12:00:00.000Z'),
  });
  return { paymentSessions, updatePaymentSession };
}

test('QR before a session initializes it and the note credits that player', async () => {
  const state = { ...BASE_STATE, paymentSession: null };
  const { paymentSessions } = createInMemorySessions(state);
  const service = createPaymentQrService({
    readBotStorage: async () => state,
    paymentSessions,
    findActiveAccount: async () => ({
      bankBin: '970406',
      bankName: 'Bank',
      accountNumber: '0123456789',
      accountName: 'CHIATEAM',
    }),
  });
  const roster = buildQrRosterFromState(state);

  const result = await service.resolveQrTarget({
    rosterFingerprint: roster.fingerprint,
    playerKey: 'q1',
  });
  const transferred = await paymentSessions.recordTransfer({
    memo: result.transferNote,
    amount: result.amount,
    rawText: 'qr transfer',
  });

  assert.equal(result.ok, true);
  assert.ok(state.paymentSession);
  assert.equal(transferred.matched, true);
  assert.equal(transferred.player.name, 'Alice');
});

test('drifted session blocks QR generation', async () => {
  const state = {
    ...BASE_STATE,
    teamA: [['1', { name: 'Carol' }]],
    tiensan: 400000,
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
        {
          key: 'p2d4e5f',
          name: 'Bob',
          team: 'AWAY',
          expectedAmount: 150000,
          paidAmount: 0,
          status: 'unpaid',
        },
      ],
    },
  };
  const { paymentSessions } = createInMemorySessions(state);
  const service = createPaymentQrService({
    readBotStorage: async () => state,
    paymentSessions,
    findActiveAccount: async () => ({
      bankBin: '970406',
      accountNumber: '0123456789',
      accountName: 'CHIATEAM',
    }),
  });
  const roster = buildQrRosterFromState(state);

  const result = await service.resolveQrTarget({
    rosterFingerprint: roster.fingerprint,
    playerKey: 'p1a2b3c',
  });

  assert.equal(result.code, 'SESSION_OUTDATED');
});

test('payment during account lookup returns ALREADY_PAID', async () => {
  const state = { ...BASE_STATE, paymentSession: null };
  const { paymentSessions } = createInMemorySessions(state);
  const first = await paymentSessions.startSession();
  const key = first.session.players[0].key;
  let releaseBank;
  const bankGate = new Promise(resolve => {
    releaseBank = resolve;
  });
  const service = createPaymentQrService({
    readBotStorage: async () => state,
    paymentSessions,
    findActiveAccount: async () => {
      await bankGate;
      return {
        bankBin: '970406',
        accountNumber: '0123456789',
        accountName: 'CHIATEAM',
      };
    },
  });
  const roster = buildQrRosterFromState(state);
  const pending = service.resolveQrTarget({
    rosterFingerprint: roster.fingerprint,
    playerKey: key,
    sessionId: first.session.sessionId,
  });

  await paymentSessions.markPlayerPaid(first.session.sessionId, key, true);
  releaseBank();
  const result = await pending;

  assert.equal(result.code, 'ALREADY_PAID');
});

test('three-team entries appearing during account lookup block session creation', async () => {
  const state = { ...BASE_STATE, paymentSession: null };
  const { paymentSessions } = createInMemorySessions(state);
  let releaseBank;
  const bankGate = new Promise(resolve => {
    releaseBank = resolve;
  });
  const service = createPaymentQrService({
    readBotStorage: async () => state,
    paymentSessions,
    findActiveAccount: async () => {
      await bankGate;
      return {
        bankBin: '970406',
        accountNumber: '0123456789',
        accountName: 'CHIATEAM',
      };
    },
  });
  const roster = buildQrRosterFromState(state);
  const pending = service.resolveQrTarget({
    rosterFingerprint: roster.fingerprint,
    playerKey: 'q1',
  });

  state.team3A = [['9', { name: 'Extra' }]];
  releaseBank();
  const result = await pending;

  assert.equal(result.code, 'THREE_TEAM_UNSUPPORTED');
  assert.equal(state.paymentSession, null);
});

test('locked QR initializer rejects three-team state without creating a session', async () => {
  const state = {
    ...BASE_STATE,
    team3A: [['9', { name: 'Extra' }]],
    paymentSession: null,
  };
  const { paymentSessions } = createInMemorySessions(state);

  const result = await paymentSessions.ensureSessionForQr();

  assert.deepEqual(result, {
    ok: false,
    code: 'THREE_TEAM_UNSUPPORTED',
  });
  assert.equal(state.paymentSession, null);
});

test('uses real player ids in CHIATEAM notes and leaves guests id-free', async () => {
  const state = {
    ...BASE_STATE,
    teamA: [['1', { name: 'Minh Tran (@minhtran)' }]],
    teamB: [['2', { name: 'Guest Player' }]],
    paymentSession: {
      sessionId: 'abc123',
      active: true,
      players: [
        {
          key: 'p1a2b3c',
          name: 'Minh Tran (@minhtran)',
          team: 'HOME',
          expectedAmount: 150000,
          paidAmount: 0,
          status: 'unpaid',
        },
        {
          key: 'p2d4e5f',
          name: 'Guest Player',
          team: 'AWAY',
          expectedAmount: 150000,
          paidAmount: 0,
          status: 'unpaid',
        },
      ],
    },
  };
  const service = createService({
    state,
    env: {
      PAYMENT_BANK_BIN: '970406',
      PAYMENT_ACCOUNT_NUMBER: '0123456789',
      PAYMENT_ACCOUNT_NAME: 'CHIATEAM',
    },
    getAllPlayers: async () => [
      {
        id: 42,
        user_id: 'tg-42',
        name: 'Minh Tran',
        username: 'minhtran',
        number: 9,
      },
    ],
  });
  const roster = buildQrRosterFromState(state);
  const registered = await service.resolveQrTarget({
    rosterFingerprint: roster.fingerprint,
    playerKey: 'p1a2b3c',
    sessionId: 'abc123',
  });
  const guest = await service.resolveQrTarget({
    rosterFingerprint: roster.fingerprint,
    playerKey: 'p2d4e5f',
    sessionId: 'abc123',
  });

  assert.match(registered.transferNote, /^CHIATEAM 42 /);
  assert.match(guest.transferNote, /^CHIATEAM GUEST/);
  assert.equal(guest.transferNote.includes('42'), false);
  assert.ok(registered.transferNote.length <= 25);
  assert.equal(
    matchPaymentToPlayer(
      { players: [registered.player] },
      { memo: registered.transferNote }
    ).player.playerId,
    42
  );
});

test('a QR created before a session uses the new slot code after initialization', async () => {
  const state = { ...BASE_STATE, paymentSession: null };
  const { paymentSessions } = createInMemorySessions(state, [
    {
      id: 42,
      user_id: 'tg-42',
      name: 'Alice',
      username: 'alice',
      number: 9,
    },
  ]);
  const service = createPaymentQrService({
    readBotStorage: async () => state,
    paymentSessions,
    getAllPlayers: async () => [
      {
        id: 42,
        user_id: 'tg-42',
        name: 'Alice',
        username: 'alice',
        number: 9,
      },
    ],
    findActiveAccount: async () => ({
      bankBin: '970406',
      accountNumber: '0123456789',
      accountName: 'CHIATEAM',
    }),
  });
  const roster = buildQrRosterFromState(state);

  const result = await service.resolveQrTarget({
    rosterFingerprint: roster.fingerprint,
    playerKey: 'q1',
  });

  assert.equal(result.ok, true);
  assert.match(result.transferNote, /^CHIATEAM P[A-Z0-9]{3}\d{2} /);
  assert.equal(
    matchPaymentToPlayer(state.paymentSession, {
      memo: result.transferNote,
    }).player.playerId,
    42
  );
  assert.ok(result.transferNote.length <= 25);
});

test('a long registered name never cuts the CHIATEAM player id', async () => {
  const state = {
    ...BASE_STATE,
    teamA: [[1, { name: 'Tran Minh With A Very Long Name' }]],
    teamB: [],
    paymentSession: {
      sessionId: 'abc123',
      active: true,
      players: [
        {
          key: 'p1a2b3c',
          name: 'Tran Minh With A Very Long Name',
          team: 'HOME',
          expectedAmount: 300000,
          paidAmount: 0,
          status: 'unpaid',
        },
      ],
    },
  };
  const service = createService({
    state,
    env: {
      PAYMENT_BANK_BIN: '970406',
      PAYMENT_ACCOUNT_NUMBER: '0123456789',
      PAYMENT_ACCOUNT_NAME: 'CHIATEAM',
    },
    getAllPlayers: async () => [
      {
        id: 42,
        name: 'Tran Minh With A Very Long Name',
        username: 'minhtran',
      },
    ],
  });
  const roster = buildQrRosterFromState(state);
  const result = await service.resolveQrTarget({
    rosterFingerprint: roster.fingerprint,
    playerKey: 'p1a2b3c',
    sessionId: 'abc123',
  });

  assert.equal(result.ok, true);
  assert.match(result.transferNote, /^CHIATEAM 42 /);
  assert.equal(result.transferNote.length, 25);
});

test('Zalo QR notes use a deterministic token and only resolve the linked user', async () => {
  const state = {
    ...BASE_STATE,
    teamA: [['1', { name: 'Minh Tran' }]],
    teamB: [['2', { name: 'An Nguyen' }]],
    paymentSession: {
      sessionId: 'abc123',
      active: true,
      players: [
        {
          key: 'p1a2b3c',
          name: 'Minh Tran',
          team: 'HOME',
          zaloUserId: 'zalo-abc123',
          zaloChatId: 'zalo-chat-1',
          zaloDisplayName: 'Minh Tran',
          expectedAmount: 150000,
          paidAmount: 0,
          status: 'unpaid',
        },
        {
          key: 'p2d4e5f',
          name: 'An Nguyen',
          team: 'AWAY',
          zaloUserId: 'zalo-xyz999',
          zaloChatId: 'zalo-chat-2',
          zaloDisplayName: 'An Nguyen',
          expectedAmount: 150000,
          paidAmount: 0,
          status: 'unpaid',
        },
      ],
    },
  };
  const uploads = [];
  const service = createService({
    state,
    env: {
      PAYMENT_BANK_BIN: '970406',
      PAYMENT_ACCOUNT_NUMBER: '0123456789',
      PAYMENT_ACCOUNT_NAME: 'CHIATEAM',
    },
    zaloImageStorageService: {
      async uploadPrivateImage(payload, options) {
        uploads.push({ payload, options });
        return { photoUrl: 'https://cdn.example/qr.png?signed=1' };
      },
    },
  });
  const roster = buildQrRosterFromState(state);
  const minh = await service.resolveQrTarget({
    rosterFingerprint: roster.fingerprint,
    playerKey: 'p1a2b3c',
    sessionId: 'abc123',
  });
  const zalo = await service.resolveZaloQr({
    zaloUserId: 'zalo-abc123',
    zaloDisplayName: 'Minh Tran',
    uploadPhoto: true,
  });
  const other = await service.resolveZaloQr({
    zaloUserId: 'zalo-other',
    zaloDisplayName: 'Minh Tran',
  });

  assert.match(minh.transferNote, /^CHIATEAM ZABC123 /);
  assert.match(zalo.transferNote, /^CHIATEAM ZABC123 /);
  assert.equal(zalo.photoUrl, 'https://cdn.example/qr.png?signed=1');
  assert.equal(uploads.length, 1);
  assert.equal(uploads[0].options.prefix, 'qr/p1a2b3c');
  assert.equal(uploads[0].options.expiresIn, 300);
  assert.equal(other.code, 'PLAYER_NOT_FOUND');
  assert.match(zalo.caption, /Số tiền:/);
  assert.match(zalo.caption, /Nội dung CK:/);
});

test('Zalo QR returns metadata with null photoUrl when upload fails', async () => {
  const state = {
    ...BASE_STATE,
    tiensan: 150000,
    teamA: [['1', { name: 'Minh Tran' }]],
    teamB: [],
    paymentSession: {
      sessionId: 'abc123',
      active: true,
      players: [
        {
          key: 'p1a2b3c',
          name: 'Minh Tran',
          team: 'HOME',
          zaloUserId: 'zalo-abc123',
          zaloDisplayName: 'Minh Tran',
          expectedAmount: 150000,
          paidAmount: 0,
          status: 'unpaid',
        },
      ],
    },
  };
  const warnings = [];
  const service = createService({
    state,
    env: {
      PAYMENT_BANK_BIN: '970406',
      PAYMENT_ACCOUNT_NUMBER: '0123456789',
      PAYMENT_ACCOUNT_NAME: 'CHIATEAM',
    },
    zaloImageStorageService: {
      async uploadPrivateImage() {
        throw Object.assign(new Error('upload failed'), {
          code: 'STORAGE_BUCKET_UNAVAILABLE',
        });
      },
    },
    logger: {
      warn(...args) {
        warnings.push(args);
      },
      error() {},
    },
  });

  const result = await service.resolveZaloQr({
    zaloUserId: 'zalo-abc123',
    uploadPhoto: true,
  });

  assert.equal(result.ok, true);
  assert.equal(result.photoUrl, null);
  assert.match(result.caption, /Nội dung CK:/);
  assert.deepEqual(warnings[0], [
    '[payments] Could not upload Zalo QR image:',
    'STORAGE_BUCKET_UNAVAILABLE',
  ]);
});

test('Zalo QR before a session initializes with a slot code and real identity', async () => {
  const state = {
    ...BASE_STATE,
    teamA: [['1', { name: 'Minh Tran' }]],
    paymentSession: null,
    activeVote: {
      question: 'Đá không?',
      options: ['0', '1'],
      votes: {
        'zalo-abc123': {
          name: 'Minh Tran',
          platform: 'zalo',
          choice: '1',
        },
      },
    },
  };
  const zaloUsers = [
    {
      userId: 'zalo-abc123',
      chatId: 'zalo-chat-1',
      displayName: 'Minh Tran',
    },
  ];
  const { paymentSessions } = createInMemorySessions(state, [], zaloUsers);
  const service = createPaymentQrService({
    readBotStorage: async () => state,
    paymentSessions,
    getZaloUsers: async () => zaloUsers,
    findActiveAccount: async () => ({
      bankBin: '970406',
      accountNumber: '0123456789',
      accountName: 'CHIATEAM',
    }),
  });

  const result = await service.resolveZaloQr({
    zaloUserId: 'zalo-abc123',
    zaloDisplayName: 'Minh Tran',
  });

  assert.equal(result.ok, true);
  assert.match(result.transferNote, /^CHIATEAM P[A-Z0-9]{3}\d{2} /);
  assert.equal(
    matchPaymentToPlayer(state.paymentSession, {
      memo: result.transferNote,
    }).player.zaloUserId,
    'zalo-abc123'
  );
  assert.equal(state.paymentSession.players[0].zaloUserId, 'zalo-abc123');
});

test('Zalo display-name spoofing cannot fetch an unlinked player QR', async () => {
  const state = {
    ...BASE_STATE,
    teamA: [['1', { name: 'Bob' }]],
    teamB: [],
    paymentSession: {
      sessionId: 'abc123',
      active: true,
      players: [
        {
          key: 'p1a2b3c',
          name: 'Bob',
          team: 'HOME',
          expectedAmount: 300000,
          paidAmount: 0,
          status: 'unpaid',
        },
      ],
    },
  };
  const service = createService({
    state,
    env: {
      PAYMENT_BANK_BIN: '970406',
      PAYMENT_ACCOUNT_NUMBER: '0123456789',
      PAYMENT_ACCOUNT_NAME: 'CHIATEAM',
    },
    getZaloUsers: async () => [
      {
        userId: 'zalo-attacker',
        chatId: 'zalo-attacker-chat',
        displayName: 'Bob',
      },
    ],
  });

  const result = await service.resolveZaloQr({
    zaloUserId: 'zalo-attacker',
    zaloDisplayName: 'Bob',
  });

  assert.equal(result.code, 'PLAYER_NOT_FOUND');
});

test('Zalo QR rechecks paid status after the bank lookup', async () => {
  const state = {
    ...BASE_STATE,
    tiensan: 300000,
    teamA: [['1', { name: 'Minh Tran' }]],
    teamB: [],
    paymentSession: {
      sessionId: 'abc123',
      active: true,
      players: [
        {
          key: 'p1a2b3c',
          name: 'Minh Tran',
          team: 'HOME',
          zaloUserId: 'zalo-abc123',
          zaloDisplayName: 'Minh Tran',
          expectedAmount: 300000,
          paidAmount: 0,
          status: 'unpaid',
        },
      ],
    },
  };
  const { paymentSessions } = createInMemorySessions(state);
  let releaseBank;
  const bankGate = new Promise(resolve => {
    releaseBank = resolve;
  });
  const service = createPaymentQrService({
    readBotStorage: async () => state,
    paymentSessions,
    findActiveAccount: async () => {
      await bankGate;
      return {
        bankBin: '970406',
        accountNumber: '0123456789',
        accountName: 'CHIATEAM',
      };
    },
  });
  const pending = service.resolveZaloQr({
    zaloUserId: 'zalo-abc123',
  });

  await paymentSessions.markPlayerPaid('abc123', 'p1a2b3c', true);
  releaseBank();
  const result = await pending;

  assert.equal(result.code, 'ALREADY_PAID');
});

test('Zalo QR rechecks three-team state after the bank lookup', async () => {
  const state = {
    ...BASE_STATE,
    tiensan: 300000,
    teamA: [['1', { name: 'Minh Tran' }]],
    teamB: [],
    paymentSession: {
      sessionId: 'abc123',
      active: true,
      players: [
        {
          key: 'p1a2b3c',
          name: 'Minh Tran',
          team: 'HOME',
          zaloUserId: 'zalo-abc123',
          zaloDisplayName: 'Minh Tran',
          expectedAmount: 300000,
          paidAmount: 0,
          status: 'unpaid',
        },
      ],
    },
  };
  const { paymentSessions } = createInMemorySessions(state);
  let releaseBank;
  const bankGate = new Promise(resolve => {
    releaseBank = resolve;
  });
  const service = createPaymentQrService({
    readBotStorage: async () => state,
    paymentSessions,
    findActiveAccount: async () => {
      await bankGate;
      return {
        bankBin: '970406',
        accountNumber: '0123456789',
        accountName: 'CHIATEAM',
      };
    },
  });
  const pending = service.resolveZaloQr({
    zaloUserId: 'zalo-abc123',
  });

  state.team3A = [['9', { name: 'Extra' }]];
  releaseBank();
  const result = await pending;

  assert.equal(result.code, 'THREE_TEAM_UNSUPPORTED');
});

test('QR stays payable for an active session after /reset clears next-match state', async () => {
  const beforeReset = {
    ...BASE_STATE,
    san: 'San A',
    tiensan: 300000,
    tiennuoc: 0,
    teamA: [['1', { name: 'Alice' }]],
    teamB: [['2', { name: 'Bob' }]],
  };
  const session = createPaymentSession({
    feeRows: buildFeeRowsFromState(beforeReset),
    matchDate: '2026-08-06',
    san: beforeReset.san,
    tiensan: beforeReset.tiensan,
    tiennuoc: beforeReset.tiennuoc,
  });
  session.players = session.players.map((player, index) => ({
    ...player,
    zaloUserId: index === 0 ? 'zalo-alice' : null,
  }));
  const state = {
    ...BASE_STATE,
    tiensan: 0,
    tiennuoc: 0,
    teamA: [],
    teamB: [],
    paymentSession: session,
  };
  const service = createService({
    state,
    account: {
      bankBin: '970406',
      bankName: 'TPBank',
      accountNumber: '0123456789',
      accountName: 'CHIATEAM',
    },
  });
  const roster = buildQrRosterFromState(state);

  const telegram = await service.resolveQrTarget({
    rosterFingerprint: roster.fingerprint,
    playerKey: roster.players[0].key,
    sessionId: session.sessionId,
  });
  assert.equal(telegram.ok, true);
  assert.equal(telegram.player.name, 'Alice');

  const zalo = await service.resolveZaloQr({
    zaloUserId: 'zalo-alice',
    uploadPhoto: false,
  });
  assert.equal(zalo.ok, true);
  assert.equal(zalo.player.name, 'Alice');
  assert.equal(zalo.photoUrl, null);
});

test('QR does not auto-initialize a roster that was just completed', async () => {
  const state = {
    ...BASE_STATE,
    completedPaymentMarker: {
      sessionId: 'abc123',
      rosterFingerprint: buildRosterFingerprint(BASE_STATE),
      completedAt: '2026-08-06T12:00:00.000Z',
    },
  };
  const service = createService({
    state,
    account: {
      bankBin: '970406',
      accountNumber: '0123456789',
      accountName: 'CHIATEAM',
    },
  });
  const roster = buildQrRosterFromState(state);

  const telegram = await service.resolveQrTarget({
    rosterFingerprint: roster.fingerprint,
    playerKey: roster.players[0].key,
  });
  assert.equal(telegram.ok, false);
  assert.equal(telegram.code, 'SESSION_COMPLETED');
  assert.equal(state.paymentSession, null);

  const zalo = await service.resolveZaloQr({
    zaloUserId: 'zalo-user',
    uploadPhoto: false,
  });
  assert.equal(zalo.ok, false);
  assert.equal(zalo.code, 'SESSION_COMPLETED');
  assert.equal(state.paymentSession, null);
});

test('QR upload warning never logs an unknown code or raw error message', async () => {
  const warnings = [];
  const state = {
    ...BASE_STATE,
    tiensan: 150000,
    teamA: [['1', { name: 'Minh Tran' }]],
    teamB: [],
    paymentSession: {
      sessionId: 'abc123',
      active: true,
      players: [
        {
          key: 'p1a2b3c',
          name: 'Minh Tran',
          team: 'HOME',
          zaloUserId: 'zalo-abc123',
          zaloDisplayName: 'Minh Tran',
          expectedAmount: 150000,
          paidAmount: 0,
          status: 'unpaid',
        },
      ],
    },
  };
  const service = createService({
    state,
    env: {
      PAYMENT_BANK_BIN: '970406',
      PAYMENT_ACCOUNT_NUMBER: '0123456789',
      PAYMENT_ACCOUNT_NAME: 'CHIATEAM',
    },
    zaloImageStorageService: {
      async uploadPrivateImage() {
        throw Object.assign(
          new Error(
            'upload failed https://storage.example/sign?token=secret-token'
          ),
          { code: 'UNEXPECTED_CODE' }
        );
      },
    },
    logger: {
      warn(...args) {
        warnings.push(args);
      },
      error() {},
    },
  });

  const result = await service.resolveZaloQr({
    zaloUserId: 'zalo-abc123',
    uploadPhoto: true,
  });

  assert.equal(result.ok, true);
  assert.equal(result.photoUrl, null);
  assert.deepEqual(warnings[0], [
    '[payments] Could not upload Zalo QR image:',
    'QR_UPLOAD_FAILED',
  ]);
  const serialized = JSON.stringify(warnings);
  assert.doesNotMatch(serialized, /secret-token/);
  assert.doesNotMatch(serialized, /storage\.example/);
});

test('registered, Zalo-only, and guest rows use their slot codes in memos', async () => {
  const state = {
    ...BASE_STATE,
    teamA: [],
    teamB: [],
    paymentSession: {
      sessionId: 'abc123',
      active: true,
      paymentCodePrefix: '7K4',
      players: [
        {
          key: 'p1',
          paymentCode: 'P7K401',
          name: 'Registered',
          dbName: 'Minh Tran',
          playerId: 42,
          team: 'HOME',
          expectedAmount: 150000,
          paidAmount: 0,
          status: 'unpaid',
        },
        {
          key: 'p2',
          paymentCode: 'P7K402',
          name: 'Guest Player',
          team: 'AWAY',
          expectedAmount: 150000,
          paidAmount: 0,
          status: 'unpaid',
        },
        {
          key: 'p3',
          paymentCode: 'P7K403',
          name: 'Zalo Player',
          zaloUserId: 'zalo-abc123',
          zaloDisplayName: 'Zalo Player',
          team: 'HOME',
          expectedAmount: 150000,
          paidAmount: 0,
          status: 'unpaid',
        },
      ],
    },
  };
  const service = createService({
    state,
    env: {
      PAYMENT_BANK_BIN: '970406',
      PAYMENT_ACCOUNT_NUMBER: '0123456789',
      PAYMENT_ACCOUNT_NAME: 'CHIATEAM',
    },
  });
  const roster = buildQrRosterFromState(state);

  for (const [key, code] of [
    ['p1', 'P7K401'],
    ['p2', 'P7K402'],
  ]) {
    const result = await service.resolveQrTarget({
      rosterFingerprint: roster.fingerprint,
      playerKey: key,
      sessionId: 'abc123',
    });
    assert.equal(result.ok, true);
    assert.match(result.transferNote, new RegExp(`^CHIATEAM ${code} `));
  }

  const zalo = await service.resolveZaloQr({
    zaloUserId: 'zalo-abc123',
    zaloDisplayName: 'Zalo Player',
  });
  assert.equal(zalo.ok, true);
  assert.match(zalo.transferNote, /^CHIATEAM P7K403 /);
});

test('Zalo QR resolves cross-bot players via players.zalo_user_id and supports /qr <slot|name> fallback', async () => {
  const linkedCalls = [];
  const state = {
    ...BASE_STATE,
    tiensan: 90000,
    tiennuoc: 40000,
    teamThua: 'HOME',
    teamA: [
      ['1', { name: 'Trung Nguyen' }],
      ['2', { name: 'Viet Tien' }],
    ],
    teamB: [['3', { name: 'Tien' }]],
    paymentSession: {
      sessionId: 'abc123',
      active: true,
      players: [
        {
          key: 'p1',
          paymentCode: 'PTEQ01',
          playerId: 9,
          name: 'Trung Nguyen',
          team: 'HOME',
          expectedAmount: 50000,
          paidAmount: 0,
          status: 'unpaid',
        },
        {
          key: 'p2',
          paymentCode: 'PTEQ02',
          name: 'Viet Tien',
          team: 'HOME',
          expectedAmount: 50000,
          paidAmount: 0,
          status: 'unpaid',
        },
        {
          key: 'p3',
          paymentCode: 'PTEQ03',
          name: 'Tien',
          team: 'AWAY',
          expectedAmount: 30000,
          paidAmount: 0,
          status: 'unpaid',
        },
      ],
    },
  };
  const service = createPaymentQrService({
    readBotStorage: async () => state,
    findActiveAccount: async () => null,
    getAllPlayers: async () => [
      {
        id: 9,
        user_id: '1523495377',
        name: 'Trung Nguyen',
        zalo_user_id: 'zalo-trung',
      },
    ],
    linkPlayerZaloUserId: async (playerId, zaloUserId) => {
      linkedCalls.push({ playerId, zaloUserId });
      return true;
    },
    env: {
      PAYMENT_BANK_BIN: '970406',
      PAYMENT_ACCOUNT_NUMBER: '0123456789',
      PAYMENT_ACCOUNT_NAME: 'CHIATEAM',
    },
  });

  // 1. Linked via players.zalo_user_id works on plain /qr even without session zaloUserId
  const linked = await service.resolveZaloQr({
    zaloUserId: 'zalo-trung',
    zaloDisplayName: 'Nguyễn Tây Trung',
  });
  assert.equal(linked.ok, true);
  assert.match(linked.transferNote, /^CHIATEAM PTEQ01 /);

  // 2. Unlinked plain /qr returns unpaid slots without exposing or spoofing another player
  const unmatched = await service.resolveZaloQr({
    zaloUserId: 'zalo-viet-tien',
    zaloDisplayName: 'Nguyễn Việt Tiến',
  });
  assert.equal(unmatched.ok, false);
  assert.equal(unmatched.code, 'PLAYER_NOT_FOUND');
  assert.equal(unmatched.data.unpaid.length, 3);
  assert.equal(unmatched.data.unpaid[1].slot, 2);
  assert.equal(unmatched.data.unpaid[1].name, 'Viet Tien');

  // 3. Explicit /qr <slot> resolves that slot and does NOT mutate players.zalo_user_id
  const bySlot = await service.resolveZaloQr({
    zaloUserId: 'zalo-viet-tien',
    target: '2',
  });
  assert.equal(bySlot.ok, true);
  assert.match(bySlot.transferNote, /^CHIATEAM PTEQ02 /);

  // 4. Explicit /qr <name> resolves unique name and flags ambiguous partial matches
  const byExactName = await service.resolveZaloQr({
    zaloUserId: 'zalo-viet-tien',
    target: 'Viet Tien',
  });
  assert.equal(byExactName.ok, true);
  assert.match(byExactName.transferNote, /^CHIATEAM PTEQ02 /);

  const ambiguous = await service.resolveZaloQr({
    zaloUserId: 'zalo-someone',
    target: 'ien',
  });
  assert.equal(ambiguous.ok, false);
  assert.equal(ambiguous.code, 'ZALO_AMBIGUOUS');
  assert.equal(ambiguous.data.matches.length, 2);
  assert.deepEqual(linkedCalls, []);
});

test('early transfer review session initializes cleanly for Telegram and Zalo QR', async () => {
  const zaloUsers = [
    {
      userId: 'zalo-alice',
      chatId: 'zalo-chat-alice',
      displayName: 'Alice',
    },
  ];
  const makeState = () => ({
    ...BASE_STATE,
    paymentSession: null,
    activeVote: {
      question: 'Đá không?',
      options: ['0', '1'],
      votes: {
        'zalo-alice': {
          name: 'Alice',
          platform: 'zalo',
          choice: '1',
        },
      },
    },
  });
  const bank = {
    bankBin: '970406',
    bankName: 'TPBank',
    accountNumber: '0123456789',
    accountName: 'CHIATEAM',
  };

  // Telegram QR path (resolveQrTarget)
  const tgState = makeState();
  const tgSessions = createInMemorySessions(
    tgState,
    [],
    zaloUsers
  ).paymentSessions;
  await tgSessions.recordTransfer(
    { memo: 'CHIATEAM early tg', amount: 50000, rawText: 'early-tg' },
    { eventId: 'evt-early-tg' }
  );
  assert.equal(tgState.paymentSession.active, false);

  const tgService = createPaymentQrService({
    readBotStorage: async () => tgState,
    paymentSessions: tgSessions,
    getZaloUsers: async () => zaloUsers,
    findActiveAccount: async () => bank,
  });
  const tgRoster = buildQrRosterFromState(tgState);
  const tgResult = await tgService.resolveQrTarget({
    rosterFingerprint: tgRoster.fingerprint,
    playerKey: 'q1',
  });
  assert.equal(tgResult.ok, true);
  assert.equal(tgState.paymentSession.active, true);
  assert.equal(tgState.paymentSession.review.length, 1);

  // Zalo QR path (resolveZaloQr)
  const zaloState = makeState();
  const zaloSessions = createInMemorySessions(
    zaloState,
    [],
    zaloUsers
  ).paymentSessions;
  await zaloSessions.recordTransfer(
    { memo: 'CHIATEAM early zalo', amount: 50000, rawText: 'early-zalo' },
    { eventId: 'evt-early-zalo' }
  );
  assert.equal(zaloState.paymentSession.active, false);

  const zaloService = createPaymentQrService({
    readBotStorage: async () => zaloState,
    paymentSessions: zaloSessions,
    getZaloUsers: async () => zaloUsers,
    findActiveAccount: async () => bank,
  });
  const zaloResult = await zaloService.resolveZaloQr({
    zaloUserId: 'zalo-alice',
    zaloDisplayName: 'Alice',
  });
  assert.equal(zaloResult.ok, true);
  assert.equal(zaloState.paymentSession.active, true);
  assert.equal(zaloState.paymentSession.review.length, 1);
});

test('completed roster blocks Telegram and Zalo QR even with an inactive review session', async () => {
  const state = {
    ...BASE_STATE,
    completedPaymentMarker: {
      sessionId: 'done123',
      rosterFingerprint: buildRosterFingerprint(BASE_STATE),
      completedAt: '2026-08-06T12:00:00.000Z',
    },
    paymentSession: null,
  };
  const { paymentSessions } = createInMemorySessions(state);
  await paymentSessions.recordTransfer(
    { memo: 'CHIATEAM after complete', amount: 50000, rawText: 'late' },
    { eventId: 'evt-late-qr' }
  );
  assert.equal(state.paymentSession.active, false);

  const service = createPaymentQrService({
    readBotStorage: async () => state,
    paymentSessions,
    findActiveAccount: async () => ({
      bankBin: '970406',
      bankName: 'TPBank',
      accountNumber: '0123456789',
      accountName: 'CHIATEAM',
    }),
  });
  const roster = buildQrRosterFromState(state);

  const tgResult = await service.resolveQrTarget({
    rosterFingerprint: roster.fingerprint,
    playerKey: 'q1',
  });
  const zaloResult = await service.resolveZaloQr({
    zaloUserId: 'zalo-alice',
    zaloDisplayName: 'Alice',
  });

  assert.equal(tgResult.code, 'SESSION_COMPLETED');
  assert.equal(zaloResult.code, 'SESSION_COMPLETED');
});

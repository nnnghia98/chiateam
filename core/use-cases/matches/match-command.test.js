const test = require('node:test');
const assert = require('node:assert/strict');

const { createCommandRegistry } = require('../../commands/command-registry');
const { createCommandRouter } = require('../../commands/command-router');
const { createMatchRepository } = require('../../ports/match-repository');
const {
  createMatchSummaryGenerator,
} = require('../../ports/match-summary-generator');
const { createPermissionPolicy } = require('../../ports/permission-policy');
const { createPlayerRepository } = require('../../ports/player-repository');
const { createStateRepository } = require('../../ports/state-repository');
const {
  MATCH_MESSAGES,
  MATCH_SAVE_STATE_KEYS,
  createMatchCommand,
  parseMatchRequest,
} = require('./match-command');

const NOW = () => new Date(2026, 7, 6, 12);

function createContext(args = [], actorId = '123') {
  return {
    command: 'match',
    args,
    actor: {
      platform: 'telegram',
      externalId: actorId,
      displayName: 'Nghia',
    },
    conversation: { externalId: '456', threadId: null },
  };
}

function createMatches(overrides = {}) {
  return createMatchRepository({
    async findByDate() {
      return null;
    },
    async findWithPlayers() {
      return null;
    },
    async save() {
      return null;
    },
    async updateScore() {
      return null;
    },
    async applyResult() {
      return { unchanged: false, winners: 0, losers: 0 };
    },
    async syncPlayerLinks() {
      return null;
    },
    async deleteByDate() {
      return false;
    },
    async list() {
      return [];
    },
    async containsPlayer() {
      return false;
    },
    async addPlayerStat() {},
    async setMvp() {},
    ...overrides,
  });
}

function createPlayers(overrides = {}) {
  return createPlayerRepository({
    async registerActor() {},
    async registerGuest() {},
    async deleteByNumber() {},
    async findByActor() {
      return null;
    },
    async findByNumber() {
      return null;
    },
    async list() {
      return [];
    },
    ...overrides,
  });
}

function createMatchRouter({
  matches = createMatches(),
  players = createPlayers(),
  generateSummary = async () => null,
  state = {},
  isAdmin = true,
  loadError,
  now = NOW,
} = {}) {
  const loads = [];
  let saveCount = 0;
  const router = createCommandRouter({
    registry: createCommandRegistry([
      createMatchCommand({
        matchRepository: matches,
        playerRepository: players,
        summaryGenerator: createMatchSummaryGenerator({
          generate: generateSummary,
        }),
        now,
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
      async save() {
        saveCount += 1;
        throw new Error('/match must not save next-match state');
      },
    }),
  });

  return { router, loads, getSaveCount: () => saveCount };
}

function createDetailedMatch(overrides = {}) {
  return {
    id: 1,
    match_date: '2026-08-06',
    san: 'Sân A',
    tiensan: 500000,
    home_score: 3,
    away_score: 1,
    homePlayers: [{ label: 'Alice - 10', goals: 2, isMvp: true }],
    awayPlayers: [{ label: 'Bob - 11', assists: 1 }],
    extraPlayers: [],
    ...overrides,
  };
}

test('shared /match parser defaults to the current match view', () => {
  assert.deepEqual(parseMatchRequest([], NOW), {
    kind: 'view',
    date: '2026-08-06',
  });
  assert.deepEqual(parseMatchRequest(['--prompt-score'], NOW), {
    kind: 'score-prompt',
    date: '2026-08-06',
  });
  assert.deepEqual(parseMatchRequest(['--winner-menu'], NOW), {
    kind: 'winner-menu',
    date: '2026-08-06',
  });
  assert.deepEqual(parseMatchRequest(['--prompt-score', '03/12/2026'], NOW), {
    kind: 'score-prompt',
    date: '2026-12-03',
  });
  assert.deepEqual(parseMatchRequest(['--score', '03/12/2026', '2-0'], NOW), {
    kind: 'score',
    date: '2026-12-03',
    score: { home: 2, away: 0 },
  });
  assert.deepEqual(parseMatchRequest(['--score', '2-0'], NOW), {
    kind: 'score',
    date: '2026-08-06',
    score: { home: 2, away: 0 },
  });
  assert.deepEqual(parseMatchRequest(['view'], NOW), {
    kind: 'view',
    date: '2026-08-06',
  });
  assert.deepEqual(parseMatchRequest(['save', '13/08/2026'], NOW), {
    kind: 'save',
    date: '2026-08-13',
  });
  assert.deepEqual(parseMatchRequest(['sync'], NOW), {
    kind: 'sync',
    date: '2026-08-06',
  });
  assert.deepEqual(parseMatchRequest(['score', '3-1'], NOW), {
    kind: 'score',
    date: '2026-08-06',
    score: { home: 3, away: 1 },
  });
  assert.deepEqual(parseMatchRequest(['winner', 'home'], NOW), {
    kind: 'result',
    action: 'winner',
    date: '2026-08-06',
    winner: 'HOME',
    loser: 'AWAY',
  });
  assert.deepEqual(parseMatchRequest(['loser', 'HOME', '13/08/2026'], NOW), {
    kind: 'result',
    action: 'loser',
    date: '2026-08-13',
    winner: 'AWAY',
    loser: 'HOME',
  });
  assert.deepEqual(parseMatchRequest(['goal', '10', '2'], NOW), {
    kind: 'goal',
    date: '2026-08-06',
    number: 10,
    count: 2,
  });
  assert.deepEqual(parseMatchRequest(['delete', '13/08/2026'], NOW), {
    kind: 'delete',
    date: '2026-08-13',
  });
  assert.deepEqual(parseMatchRequest(['view', '31/04/2026'], NOW), {
    error: 'INVALID_DATE',
  });
  assert.deepEqual(parseMatchRequest(['score', 'bad'], NOW), {
    error: 'INVALID_SCORE',
  });
  assert.deepEqual(parseMatchRequest(['winner', 'EXTRA'], NOW), {
    error: 'INVALID_SIDE',
  });
});

test('independent /match view reads only match data and includes optional summary', async () => {
  const calls = [];
  const detail = createDetailedMatch({ winner_side: 'HOME' });
  const { router, loads } = createMatchRouter({
    matches: createMatches({
      async findWithPlayers(date) {
        calls.push(date);
        return detail;
      },
    }),
    async generateSummary(match) {
      assert.equal(match, detail);
      return 'HOME chơi rất hay.';
    },
  });

  const routed = await router.run(createContext(['view']));

  assert.deepEqual(calls, ['2026-08-06']);
  assert.deepEqual(loads, []);
  assert.match(routed.result.messages[0].text, /Trận đấu 06\/08\/2026/);
  assert.match(routed.result.messages[0].text, /Alice - 10 \(⭐ 2⚽\)/);
  assert.match(routed.result.messages[0].text, /Team thắng: HOME/);
  assert.match(routed.result.messages[0].text, /HOME chơi rất hay/);
});

test('independent /match save loads only current lineup state', async () => {
  const drafts = [];
  const detail = createDetailedMatch({ home_score: null, away_score: null });
  const { router, loads, getSaveCount } = createMatchRouter({
    state: {
      san: 'Sân A',
      tiensan: 500000,
      teamA: [[1, { name: 'Alice', userId: 1 }]],
      teamB: [['guest:1', { name: 'Bob', memberId: 'guest:1' }]],
      team3A: [],
      team3B: [],
      team3C: [],
    },
    players: createPlayers({
      async findByActor(actor) {
        if (actor.externalId === '1') {
          return { id: 101, name: 'Alice', number: 10, user_id: 1 };
        }

        return null;
      },
      async list() {
        return [{ id: 102, name: 'Bob', number: 11, user_id: 2 }];
      },
    }),
    matches: createMatches({
      async save(draft) {
        drafts.push(draft);
        return detail;
      },
    }),
  });

  const routed = await router.run(createContext(['save']));

  assert.deepEqual(loads, [MATCH_SAVE_STATE_KEYS]);
  assert.deepEqual(drafts, [
    {
      matchDate: '2026-08-06',
      san: 'Sân A',
      tiensan: 500000,
      homePlayers: [{ playerId: 101, userId: 1, displayName: 'Alice' }],
      awayPlayers: [{ playerId: 102, userId: 2, displayName: 'Bob' }],
      extraPlayers: [],
    },
  ]);
  assert.equal(getSaveCount(), 0);
  assert.equal(routed.result.messages[0].channel, 'announcement');
  assert.match(routed.result.messages[0].text, /Đã lưu trận đấu/);
});

test('independent /match save persists 3-team lineups from team3A/B/C even with stale teamA/B', async () => {
  const drafts = [];
  const detail = createDetailedMatch({ home_score: null, away_score: null });
  const { router } = createMatchRouter({
    state: {
      san: 'Sân B',
      tiensan: 600000,
      teamA: [[99, { name: 'Stale Home', userId: 99 }]],
      teamB: [[98, { name: 'Stale Away', userId: 98 }]],
      team3A: [[1, { name: 'Alice', userId: 1 }]],
      team3B: [[2, { name: 'Bob', userId: 2 }]],
      team3C: [[3, { name: 'Carol', userId: 3 }]],
    },
    players: createPlayers({
      async findByActor(actor) {
        const map = {
          1: { id: 101, name: 'Alice', number: 10, user_id: 1 },
          2: { id: 102, name: 'Bob', number: 11, user_id: 2 },
        };
        return map[actor.externalId] || null;
      },
      async list() {
        return [];
      },
    }),
    matches: createMatches({
      async save(draft) {
        drafts.push(draft);
        return detail;
      },
    }),
  });

  const routed = await router.run(createContext(['save']));

  assert.deepEqual(drafts, [
    {
      matchDate: '2026-08-06',
      san: 'Sân B',
      tiensan: 600000,
      homePlayers: [{ playerId: 101, userId: 1, displayName: 'Alice' }],
      awayPlayers: [{ playerId: 102, userId: 2, displayName: 'Bob' }],
      extraPlayers: [{ playerId: null, userId: 3, displayName: 'Carol' }],
    },
  ]);
  assert.match(routed.result.messages[0].text, /Đã lưu trận đấu/);
});

test('independent /match protects every write before loading state', async () => {
  const { router, loads } = createMatchRouter({ isAdmin: false });

  const saveResult = await router.run(createContext(['save'], '999'));
  const winnerResult = await router.run(
    createContext(['winner', 'HOME'], '999')
  );
  const syncResult = await router.run(createContext(['sync'], '999'));

  assert.equal(
    saveResult.result.messages[0].text,
    MATCH_MESSAGES.permissionDenied
  );
  assert.equal(
    winnerResult.result.messages[0].text,
    MATCH_MESSAGES.permissionDenied
  );
  assert.equal(
    syncResult.result.messages[0].text,
    MATCH_MESSAGES.permissionDenied
  );
  assert.deepEqual(loads, []);
});

test('independent /match sync links later players and reapplies saved result', async () => {
  const calls = [];
  const { router } = createMatchRouter({
    matches: createMatches({
      async syncPlayerLinks(date) {
        calls.push(['sync', date]);
        return {
          linked: 1,
          alreadyLinked: 1,
          unmatched: 1,
          ambiguous: 0,
          total: 3,
          winnerSide: 'HOME',
        };
      },
      async applyResult(date, winnerSide) {
        calls.push(['result', date, winnerSide]);
        return { unchanged: false, winners: 2, losers: 1 };
      },
    }),
  });

  const routed = await router.run(createContext(['sync', '13/08/2026']));

  assert.deepEqual(calls, [
    ['sync', '2026-08-13'],
    ['result', '2026-08-13', 'HOME'],
  ]);
  assert.equal(routed.result.messages[0].channel, 'statistics');
  assert.match(routed.result.messages[0].text, /Đã đồng bộ 1 cầu thủ/);
  assert.match(routed.result.messages[0].text, /user_id.*chưa đăng ký: 1/);
  assert.match(routed.result.messages[0].text, /kết quả trận đấu/);
});

test('independent /match sync reports unchanged and unresolved players', async () => {
  const unchanged = createMatchRouter({
    matches: createMatches({
      async syncPlayerLinks() {
        return {
          linked: 0,
          alreadyLinked: 2,
          unmatched: 0,
          ambiguous: 0,
          total: 2,
          winnerSide: null,
        };
      },
    }),
  });
  const unresolved = createMatchRouter({
    matches: createMatches({
      async syncPlayerLinks() {
        return {
          linked: 0,
          alreadyLinked: 1,
          unmatched: 1,
          ambiguous: 1,
          total: 3,
          winnerSide: null,
        };
      },
    }),
  });

  const unchangedResult = await unchanged.router.run(createContext(['sync']));
  const unresolvedResult = await unresolved.router.run(createContext(['sync']));

  assert.equal(
    unchangedResult.result.messages[0].text,
    MATCH_MESSAGES.syncUnchanged
  );
  assert.match(unresolvedResult.result.messages[0].text, /Chưa tìm thấy/);
  assert.match(
    unresolvedResult.result.messages[0].text,
    /user_id.*chưa đăng ký: 1/
  );
  assert.match(unresolvedResult.result.messages[0].text, /Trùng user_id.*: 1/);
});

test('independent /match updates score and generates a summary', async () => {
  const calls = [];
  const detail = createDetailedMatch();
  const { router } = createMatchRouter({
    matches: createMatches({
      async findByDate(date) {
        return { id: 1, match_date: date };
      },
      async updateScore(date, home, away) {
        calls.push({ date, home, away });
        return detail;
      },
    }),
    async generateSummary() {
      return 'Một trận đấu vui.';
    },
  });

  const routed = await router.run(createContext(['score', '3-1']));

  assert.deepEqual(calls, [{ date: '2026-08-06', home: 3, away: 1 }]);
  assert.match(routed.result.messages[0].text, /Đã cập nhật tỷ số/);
  assert.match(routed.result.messages[0].text, /Một trận đấu vui/);
});

test('independent /match records winner or loser results once per match', async () => {
  const calls = [];
  let unchanged = false;
  const detail = createDetailedMatch({
    homePlayers: [
      { playerId: 100, number: 10, label: 'Alice - 10' },
      { playerId: null, number: null, label: 'Guest' },
    ],
    awayPlayers: [{ playerId: 200, number: 11, label: 'Bob - 11' }],
  });
  const { router } = createMatchRouter({
    matches: createMatches({
      async findWithPlayers() {
        return detail;
      },
      async applyResult(date, winner) {
        calls.push({ date, winner });
        return { unchanged, winners: 1, losers: 1 };
      },
    }),
  });

  const updated = await router.run(createContext(['winner', 'HOME']));
  unchanged = true;
  const repeated = await router.run(createContext(['loser', 'AWAY']));

  assert.deepEqual(calls, [
    { date: '2026-08-06', winner: 'HOME' },
    { date: '2026-08-06', winner: 'HOME' },
  ]);
  assert.equal(updated.result.messages[0].channel, 'statistics');
  assert.match(updated.result.messages[0].text, /HOME thắng, AWAY thua/);
  assert.match(updated.result.messages[0].text, /1 cầu thủ thắng/);
  assert.match(repeated.result.messages[0].text, /Không có thay đổi/);
});

test('independent /match rejects a result that conflicts with the saved score', async () => {
  let applyCount = 0;
  const createResultRouter = detail =>
    createMatchRouter({
      matches: createMatches({
        async findWithPlayers() {
          return detail;
        },
        async applyResult() {
          applyCount += 1;
          const hasRegisteredPlayers = [
            ...(detail.homePlayers || []),
            ...(detail.awayPlayers || []),
          ].some(player => player.playerId && player.number);
          return hasRegisteredPlayers
            ? { unchanged: false, winners: 1, losers: 1 }
            : {
                unchanged: true,
                winners: 0,
                losers: 0,
                noRegisteredPlayers: true,
              };
        },
      }),
    }).router;

  const conflict = await createResultRouter(
    createDetailedMatch({
      homePlayers: [{ playerId: 1, number: 10 }],
      awayPlayers: [{ playerId: 2, number: 11 }],
    })
  ).run(createContext(['winner', 'AWAY']));
  const draw = await createResultRouter(
    createDetailedMatch({
      home_score: 2,
      away_score: 2,
      homePlayers: [{ playerId: 1, number: 10 }],
      awayPlayers: [{ playerId: 2, number: 11 }],
    })
  ).run(createContext(['winner', 'HOME']));
  const noPlayers = await createResultRouter(
    createDetailedMatch({ home_score: null, away_score: null })
  ).run(createContext(['winner', 'HOME']));

  assert.equal(
    conflict.result.messages[0].text,
    MATCH_MESSAGES.resultScoreConflict
  );
  assert.equal(draw.result.messages[0].text, MATCH_MESSAGES.resultScoreDraw);
  assert.equal(
    noPlayers.result.messages[0].text,
    MATCH_MESSAGES.noRegisteredPlayers
  );
  assert.equal(applyCount, 1);
});

test('independent /match updates goal, assist, and MVP with membership checks', async () => {
  const matchCalls = [];
  const matches = createMatches({
    async findByDate() {
      return { id: 50 };
    },
    async containsPlayer(matchId, playerId) {
      assert.deepEqual([matchId, playerId], [50, 100]);
      return true;
    },
    async addPlayerStat(...args) {
      matchCalls.push(args);
    },
    async setMvp(...args) {
      matchCalls.push(['mvp', ...args]);
    },
  });
  const { router } = createMatchRouter({
    matches,
    players: createPlayers({
      async findByNumber(number) {
        return { id: 100, number };
      },
    }),
  });

  const goal = await router.run(createContext(['goal', '10', '2']));
  const assist = await router.run(createContext(['assist', '10', '1']));
  const mvp = await router.run(createContext(['mvp', '10']));

  assert.deepEqual(matchCalls, [
    [50, 100, 'goals', 2],
    [50, 100, 'assists', 1],
    ['mvp', 50, 100],
  ]);
  assert.equal(goal.result.messages[0].text, MATCH_MESSAGES.goalUpdated);
  assert.equal(assist.result.messages[0].text, MATCH_MESSAGES.assistUpdated);
  assert.equal(mvp.result.messages[0].text, MATCH_MESSAGES.mvpUpdated);
});

test('independent /match reports missing conditions for match stat updates', async () => {
  const missingMatch = createMatchRouter();
  const missingPlayer = createMatchRouter({
    matches: createMatches({
      async findByDate() {
        return { id: 1 };
      },
    }),
  });
  const outside = createMatchRouter({
    matches: createMatches({
      async findByDate() {
        return { id: 1 };
      },
      async containsPlayer() {
        return false;
      },
    }),
    players: createPlayers({
      async findByNumber(number) {
        return { id: 2, number };
      },
    }),
  });

  const missingMatchResult = await missingMatch.router.run(
    createContext(['view'])
  );
  const missingPlayerResult = await missingPlayer.router.run(
    createContext(['goal', '10', '1'])
  );
  const outsideResult = await outside.router.run(
    createContext(['goal', '10', '1'])
  );

  assert.equal(
    missingMatchResult.result.messages[0].text,
    MATCH_MESSAGES.noMatch
  );
  assert.equal(
    missingPlayerResult.result.messages[0].text,
    MATCH_MESSAGES.invalidPlayer
  );
  assert.match(outsideResult.result.messages[0].text, /số 10/);
});

test('independent /match deletes by explicit date and handles invalid requests', async () => {
  const dates = [];
  const { router } = createMatchRouter({
    matches: createMatches({
      async deleteByDate(date) {
        dates.push(date);
        return true;
      },
    }),
  });

  const deleted = await router.run(createContext(['delete', '13/08/2026']));
  const invalidDate = await router.run(createContext(['view', '31/04/2026']));
  const invalidSyntax = await router.run(createContext(['unknown']));

  assert.deepEqual(dates, ['2026-08-13']);
  assert.equal(deleted.result.messages[0].text, MATCH_MESSAGES.deleteSuccess);
  assert.equal(invalidDate.result.messages[0].text, MATCH_MESSAGES.invalidDate);
  assert.equal(invalidSyntax.result.messages[0].text, MATCH_MESSAGES.usage);
});

test('independent /match validates save data and reports state/API failures', async () => {
  const noData = createMatchRouter({
    state: {
      san: null,
      tiensan: 0,
      teamA: [],
      teamB: [],
      team3A: [],
      team3B: [],
      team3C: [],
    },
  });
  const loadFailure = createMatchRouter({
    loadError: new Error('storage unavailable'),
  });
  const actionFailure = createMatchRouter({
    matches: createMatches({
      async findWithPlayers() {
        throw new Error('database unavailable');
      },
    }),
  });

  const noDataResult = await noData.router.run(createContext(['save']));
  const loadResult = await loadFailure.router.run(createContext(['save']));
  const actionResult = await actionFailure.router.run(createContext(['view']));

  assert.equal(
    noDataResult.result.messages[0].text,
    MATCH_MESSAGES.noDataToSave
  );
  assert.equal(
    loadResult.result.messages[0].text,
    MATCH_MESSAGES.loadStateError
  );
  assert.equal(actionResult.result.messages[0].text, MATCH_MESSAGES.error);
});

test('admin /match shows the current view with compact management actions', async () => {
  const matches = createMatches({
    async findWithPlayers() {
      return createDetailedMatch();
    },
  });
  const admin = createMatchRouter({ matches });
  const player = createMatchRouter({ matches, isAdmin: false });

  const adminResult = await admin.router.run(createContext());
  const playerResult = await player.router.run(createContext());
  const expectedActions = [
    {
      id: 'match_save',
      label: '💾 Lưu trận',
      command: '/match save 06/08/2026',
      row: 'a',
    },
    {
      id: 'match_score',
      label: '⚽ Cập nhật tỷ số',
      command: '/match --prompt-score 06/08/2026',
      row: 'a',
    },
    {
      id: 'match_winner',
      label: '🏆 Team thắng',
      command: '/match --winner-menu 06/08/2026',
      row: 'b',
    },
    {
      id: 'match_sync',
      label: '🔄 Đồng bộ cầu thủ',
      command: '/match sync 06/08/2026',
      row: 'b',
    },
    {
      id: 'match_history',
      label: '🗂️ Các trận gần đây',
      command: '/matches',
      row: 'c',
    },
  ];

  assert.match(adminResult.result.messages[0].text, /Trận đấu 06\/08\/2026/);
  assert.deepEqual(adminResult.result.messages[0].actions, expectedActions);
  assert.deepEqual(
    playerResult.result.messages[0].actions.map(action => action.command),
    ['/matches']
  );
  assert.equal(admin.loads.length, 0);
});

test('admin /match keeps management actions when the match is missing', async () => {
  const admin = createMatchRouter();
  const player = createMatchRouter({ isAdmin: false });

  const adminResult = await admin.router.run(createContext());
  const playerResult = await player.router.run(createContext());

  assert.equal(adminResult.result.messages[0].text, MATCH_MESSAGES.noMatch);
  assert.equal(adminResult.result.messages[0].actions.length, 5);
  assert.equal(playerResult.result.messages[0].text, MATCH_MESSAGES.noMatch);
  assert.deepEqual(
    playerResult.result.messages[0].actions.map(action => action.command),
    ['/matches']
  );
});

test('admin /match prompt and winner menu use inline flow', async () => {
  const { router } = createMatchRouter();

  const score = await router.run(createContext(['--prompt-score']));
  const winner = await router.run(createContext(['--winner-menu']));

  assert.deepEqual(score.result.messages[0].input, {
    command: 'match',
    args: ['--score', '06/08/2026'],
  });
  assert.match(score.result.messages[0].text, /Nhập tỷ số/);
  assert.deepEqual(winner.result.messages[0].actions, [
    {
      id: 'match_home',
      label: '⚪ HOME',
      command: '/match winner HOME 06/08/2026',
      row: 'side',
    },
    {
      id: 'match_away',
      label: '⚫ AWAY',
      command: '/match winner AWAY 06/08/2026',
      row: 'side',
    },
    {
      id: 'match_winner_back',
      label: '◀️ Quay lại',
      command: '/match view 06/08/2026',
    },
  ]);
});

test('admin /match --score updates the current match from prompt input', async () => {
  const calls = [];
  const matches = createMatches({
    async findByDate() {
      return { id: 1 };
    },
    async updateScore(date, home, away) {
      calls.push([date, home, away]);
      return createDetailedMatch({ home_score: home, away_score: away });
    },
  });
  const { router } = createMatchRouter({ matches });

  const routed = await router.run(createContext(['--score', '2-0']));

  assert.deepEqual(calls, [['2026-08-06', 2, 0]]);
  assert.match(routed.result.messages[0].text, /Đã cập nhật tỷ số/);
});

test('admin-only /match prompt actions are denied to players', async () => {
  const { router } = createMatchRouter({ isAdmin: false });

  const score = await router.run(createContext(['--prompt-score'], '999'));
  const winner = await router.run(createContext(['--winner-menu'], '999'));

  assert.equal(score.result.messages[0].text, MATCH_MESSAGES.permissionDenied);
  assert.equal(winner.result.messages[0].text, MATCH_MESSAGES.permissionDenied);
});

test('historical /match cards pin the displayed date into admin actions', async () => {
  const now = () => new Date(2026, 11, 10, 12);
  const matches = createMatches({
    async findWithPlayers(date) {
      return createDetailedMatch({ match_date: date });
    },
  });
  const { router } = createMatchRouter({ matches, now });

  const viewed = await router.run(createContext(['view', '03/12/2026']));
  const actions = viewed.result.messages[0].actions;
  const commands = actions.map(action => action.command);

  assert.deepEqual(commands, [
    '/match save 03/12/2026',
    '/match --prompt-score 03/12/2026',
    '/match --winner-menu 03/12/2026',
    '/match sync 03/12/2026',
    '/matches',
  ]);

  const prompt = await router.run(
    createContext(['--prompt-score', '03/12/2026'])
  );
  const winnerMenu = await router.run(
    createContext(['--winner-menu', '03/12/2026'])
  );

  assert.deepEqual(prompt.result.messages[0].input, {
    command: 'match',
    args: ['--score', '03/12/2026'],
  });
  assert.deepEqual(
    winnerMenu.result.messages[0].actions.map(action => action.command),
    [
      '/match winner HOME 03/12/2026',
      '/match winner AWAY 03/12/2026',
      '/match view 03/12/2026',
    ]
  );

  for (const command of [
    ...commands,
    ...winnerMenu.result.messages[0].actions.map(action => action.command),
  ]) {
    const callback = `core:cmd:${command.slice(1)}`;
    assert.ok(callback.length <= 64, callback);
  }
});

test('historical /match writes target the pinned date, not the current Thursday', async () => {
  const now = () => new Date(2026, 11, 10, 12);
  const writes = [];
  const matches = createMatches({
    async findByDate(date) {
      writes.push(['findByDate', date]);
      return { id: 1 };
    },
    async findWithPlayers(date) {
      writes.push(['findWithPlayers', date]);
      return createDetailedMatch({ match_date: date });
    },
    async updateScore(date, home, away) {
      writes.push(['updateScore', date, home, away]);
      return createDetailedMatch({
        match_date: date,
        home_score: home,
        away_score: away,
      });
    },
    async applyResult(date, side) {
      writes.push(['applyResult', date, side]);
      return { unchanged: false, winners: 1, losers: 1 };
    },
    async syncPlayerLinks(date) {
      writes.push(['sync', date]);
      return { linked: 0, unmatched: 0, ambiguous: 0 };
    },
    async save(payload) {
      writes.push(['save', payload.matchDate]);
      return createDetailedMatch({ match_date: payload.matchDate });
    },
  });
  const { router } = createMatchRouter({
    matches,
    now,
    state: {
      san: 'Sân A',
      tiensan: 500000,
      teamA: [['1', { name: 'Alice' }]],
      teamB: [['2', { name: 'Bob' }]],
      team3A: [],
      team3B: [],
      team3C: [],
    },
  });

  await router.run(createContext(['--score', '03/12/2026', '2-0']));
  await router.run(createContext(['winner', 'HOME', '03/12/2026']));
  await router.run(createContext(['sync', '03/12/2026']));
  await router.run(createContext(['save', '03/12/2026']));

  assert.deepEqual(writes, [
    ['findByDate', '2026-12-03'],
    ['updateScore', '2026-12-03', 2, 0],
    ['findWithPlayers', '2026-12-03'],
    ['applyResult', '2026-12-03', 'HOME'],
    ['sync', '2026-12-03'],
    ['save', '2026-12-03'],
  ]);
});

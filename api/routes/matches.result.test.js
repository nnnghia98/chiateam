const test = require('node:test');
const assert = require('node:assert/strict');

const { db } = require('../db/config');
const {
  buildMatchOutcomePlan,
  buildMatchPlayerLinkPlan,
  createOrUpdateMatch,
} = require('./matches');

test('match player link plan uses user_id after a registered name changes', () => {
  const plan = buildMatchPlayerLinkPlan(
    [
      { id: 1, player_id: 10, user_id: '100', display_name: 'Alice' },
      { id: 2, player_id: null, user_id: '200', display_name: 'Old Bob' },
      { id: 3, player_id: null, user_id: null, display_name: 'Unknown' },
    ],
    [
      { id: 10, user_id: '100', name: 'New Alice' },
      { id: 20, user_id: '200', name: 'New Bob' },
      { id: 30, user_id: '300', name: 'Unknown' },
    ]
  );

  assert.deepEqual(plan, {
    links: [{ matchPlayerId: 2, playerId: 20 }],
    alreadyLinked: 1,
    unmatched: 1,
    ambiguous: 0,
    total: 3,
  });
});

test('match player link plan skips duplicate identities and reused players', () => {
  const plan = buildMatchPlayerLinkPlan(
    [
      { id: 1, player_id: 10, user_id: '100' },
      { id: 2, player_id: null, user_id: '100' },
      { id: 3, player_id: null, user_id: '200' },
      { id: 4, player_id: null, user_id: '300' },
      { id: 5, player_id: null, user_id: '300' },
    ],
    [
      { id: 10, user_id: '100' },
      { id: 20, user_id: '200' },
      { id: 21, user_id: '200' },
      { id: 30, user_id: '300' },
    ]
  );

  assert.deepEqual(plan.links, []);
  assert.equal(plan.alreadyLinked, 1);
  assert.equal(plan.unmatched, 0);
  assert.equal(plan.ambiguous, 4);
});

test('match outcome plan creates winner and loser changes for registered players', () => {
  const plan = buildMatchOutcomePlan(
    [],
    [
      { player_id: 1, number: 10, side: 'HOME' },
      { player_id: 2, number: 11, side: 'AWAY' },
      { player_id: null, number: null, side: 'HOME' },
      { player_id: 3, number: 12, side: 'EXTRA' },
    ],
    'HOME'
  );

  assert.deepEqual(plan.desiredResults, [
    {
      playerId: 1,
      playerNumber: 10,
      side: 'HOME',
      result: 'WIN',
    },
    {
      playerId: 2,
      playerNumber: 11,
      side: 'AWAY',
      result: 'LOSE',
    },
  ]);
  assert.deepEqual(plan.changes, [
    {
      playerId: 1,
      previousPlayerNumber: null,
      nextPlayerNumber: 10,
      previousResult: null,
      nextResult: 'WIN',
    },
    {
      playerId: 2,
      previousPlayerNumber: null,
      nextPlayerNumber: 11,
      previousResult: null,
      nextResult: 'LOSE',
    },
  ]);
  assert.equal(plan.winners, 1);
  assert.equal(plan.losers, 1);
  assert.equal(plan.unchanged, false);
});

test('match outcome plan is unchanged for the same saved result', () => {
  const plan = buildMatchOutcomePlan(
    [
      { player_id: 1, number: 10, result: 'WIN' },
      { player_id: 2, number: 11, result: 'LOSE' },
    ],
    [
      { player_id: 1, number: 10, side: 'HOME' },
      { player_id: 2, number: 11, side: 'AWAY' },
    ],
    'HOME'
  );

  assert.deepEqual(plan.changes, []);
  assert.equal(plan.unchanged, true);
});

test('match outcome plan reverses old totals when the winning side changes', () => {
  const plan = buildMatchOutcomePlan(
    [
      { player_id: 1, number: 10, result: 'WIN' },
      { player_id: 2, number: 11, result: 'LOSE' },
    ],
    [
      { player_id: 1, number: 10, side: 'HOME' },
      { player_id: 2, number: 11, side: 'AWAY' },
    ],
    'AWAY'
  );

  assert.deepEqual(plan.changes, [
    {
      playerId: 1,
      previousPlayerNumber: 10,
      nextPlayerNumber: 10,
      previousResult: 'WIN',
      nextResult: 'LOSE',
    },
    {
      playerId: 2,
      previousPlayerNumber: 11,
      nextPlayerNumber: 11,
      previousResult: 'LOSE',
      nextResult: 'WIN',
    },
  ]);
  assert.equal(plan.winners, 1);
  assert.equal(plan.losers, 1);
});

test('match outcome plan removes an old result after a registered player leaves', () => {
  const plan = buildMatchOutcomePlan(
    [{ player_id: 1, number: 10, result: 'WIN' }],
    [],
    'HOME'
  );

  assert.deepEqual(plan.changes, [
    {
      playerId: 1,
      previousPlayerNumber: 10,
      nextPlayerNumber: null,
      previousResult: 'WIN',
      nextResult: null,
    },
  ]);
  assert.deepEqual(plan.desiredResults, []);
});

test('match outcome plan rejects one registered player on both sides', () => {
  assert.throws(
    () =>
      buildMatchOutcomePlan(
        [],
        [
          { player_id: 1, number: 10, side: 'HOME' },
          { player_id: 1, number: 10, side: 'AWAY' },
        ],
        'HOME'
      ),
    /both match sides/
  );
});

function createTransactionalMatchDb({
  initialMatch = null,
  initialPlayers = [],
  failOnInsertName = null,
  delayOnInsertName = null,
} = {}) {
  const committed = {
    matches: initialMatch ? [structuredClone(initialMatch)] : [],
    players: structuredClone(initialPlayers),
    nextMatchId: initialMatch ? initialMatch.id + 1 : 1,
    nextPlayerRowId: initialPlayers.length + 1,
  };
  let lockChain = Promise.resolve();

  async function connect() {
    let working = null;
    let releaseLock = null;

    return {
      async query(statement, values = []) {
        const sql = String(statement);

        if (sql === 'BEGIN') {
          let unlock;
          const prev = lockChain;
          lockChain = new Promise(resolve => {
            unlock = resolve;
          });
          await prev;
          releaseLock = unlock;
          working = structuredClone(committed);
          return { rows: [] };
        }

        if (sql === 'COMMIT') {
          committed.matches = working.matches;
          committed.players = working.players;
          committed.nextMatchId = working.nextMatchId;
          committed.nextPlayerRowId = working.nextPlayerRowId;
          working = null;
          releaseLock?.();
          releaseLock = null;
          return { rows: [] };
        }

        if (sql === 'ROLLBACK') {
          working = null;
          releaseLock?.();
          releaseLock = null;
          return { rows: [] };
        }

        if (sql.includes('INSERT INTO matches')) {
          const [matchDate, san, tiensan] = values;
          let existing = working.matches.find(
            row => row.match_date === matchDate
          );
          if (existing) {
            existing.san = san;
            existing.tiensan = tiensan;
          } else {
            existing = {
              id: working.nextMatchId++,
              match_date: matchDate,
              san,
              tiensan,
            };
            working.matches.push(existing);
          }
          return { rows: [{ id: existing.id }] };
        }

        if (sql.includes('DELETE FROM match_players')) {
          const [matchId] = values;
          working.players = working.players.filter(
            row => row.match_id !== matchId
          );
          return { rows: [] };
        }

        if (sql.includes('INSERT INTO match_players')) {
          const [matchId, playerId, userId, side, displayName] = values;
          if (delayOnInsertName && displayName === delayOnInsertName) {
            await new Promise(resolve => setTimeout(resolve, 15));
          }
          if (failOnInsertName && displayName === failOnInsertName) {
            throw new Error(`insert failed for ${displayName}`);
          }
          working.players.push({
            id: working.nextPlayerRowId++,
            match_id: matchId,
            player_id: playerId,
            user_id: userId,
            side,
            display_name: displayName,
            name: null,
            number: null,
          });
          return { rows: [] };
        }

        if (sql.includes('SELECT * FROM matches WHERE match_date = $1')) {
          const row = (working ?? committed).matches.find(
            m => m.match_date === values[0]
          );
          return { rows: row ? [structuredClone(row)] : [] };
        }

        if (sql.includes('FROM match_players mp')) {
          const rows = (working ?? committed).players.filter(
            p => p.match_id === values[0]
          );
          return { rows: structuredClone(rows) };
        }

        if (sql.includes('FROM match_player_stats')) {
          return { rows: [] };
        }

        return { rows: [] };
      },
      release() {
        releaseLock?.();
        releaseLock = null;
      },
    };
  }

  return { committed, connect };
}

test('createOrUpdateMatch rolls back and preserves the old lineup when a player insert fails', async t => {
  const originalQuery = db.query;
  const originalConnect = db.connect;
  const harness = createTransactionalMatchDb({
    initialMatch: {
      id: 7,
      match_date: '2026-12-31',
      san: 'Sân Cũ',
      tiensan: 400000,
    },
    initialPlayers: [
      {
        id: 1,
        match_id: 7,
        player_id: null,
        user_id: null,
        side: 'HOME',
        display_name: 'Old Home',
        name: null,
        number: null,
      },
      {
        id: 2,
        match_id: 7,
        player_id: null,
        user_id: null,
        side: 'AWAY',
        display_name: 'Old Away',
        name: null,
        number: null,
      },
    ],
    failOnInsertName: 'Broken Away',
  });
  db.query = async () => ({ rows: [] });
  db.connect = harness.connect;
  t.after(() => {
    db.query = originalQuery;
    db.connect = originalConnect;
  });

  await assert.rejects(
    createOrUpdateMatch({
      matchDate: '2026-12-31',
      san: 'Sân Mới',
      tiensan: 500000,
      homePlayers: [{ displayName: 'New Home' }],
      awayPlayers: [{ displayName: 'Broken Away' }],
    }),
    /insert failed for Broken Away/
  );

  assert.equal(harness.committed.matches[0].san, 'Sân Cũ');
  assert.equal(harness.committed.matches[0].tiensan, 400000);
  assert.deepEqual(
    harness.committed.players.map(row => [row.side, row.display_name]),
    [
      ['HOME', 'Old Home'],
      ['AWAY', 'Old Away'],
    ]
  );
});

test('concurrent createOrUpdateMatch calls keep one complete lineup instead of interleaving', async t => {
  const originalQuery = db.query;
  const originalConnect = db.connect;
  const harness = createTransactionalMatchDb({
    delayOnInsertName: 'A-Home-1',
  });
  db.query = async () => ({ rows: [] });
  db.connect = harness.connect;
  t.after(() => {
    db.query = originalQuery;
    db.connect = originalConnect;
  });

  const saveA = createOrUpdateMatch({
    matchDate: '2026-12-31',
    san: 'Sân A',
    tiensan: 400000,
    homePlayers: [{ displayName: 'A-Home-1' }, { displayName: 'A-Home-2' }],
    awayPlayers: [{ displayName: 'A-Away-1' }],
  });
  const saveB = createOrUpdateMatch({
    matchDate: '2026-12-31',
    san: 'Sân B',
    tiensan: 500000,
    homePlayers: [{ displayName: 'B-Home-1' }],
    awayPlayers: [{ displayName: 'B-Away-1' }, { displayName: 'B-Away-2' }],
  });

  await Promise.all([saveA, saveB]);

  const savedNames = harness.committed.players.map(row => row.display_name);
  const allFromA =
    savedNames.length === 3 && savedNames.every(name => name.startsWith('A-'));
  const allFromB =
    savedNames.length === 3 && savedNames.every(name => name.startsWith('B-'));
  assert.ok(
    allFromA || allFromB,
    `Expected one complete lineup, got: ${JSON.stringify(savedNames)}`
  );
});

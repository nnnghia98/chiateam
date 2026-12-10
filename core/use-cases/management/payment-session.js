const crypto = require('node:crypto');
const { formatMoney, normalizeFeeState } = require('./fee-view');
const { calculateTwoTeamFee, roundUpFee } = require('./two-team-fee');

const PAYMENT_STATUSES = Object.freeze(['unpaid', 'partial', 'paid']);

function normalizeText(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/gi, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function createShortId(prefix) {
  return `${prefix}${crypto.randomBytes(3).toString('hex')}`;
}

function buildFeeRowsFromState(state) {
  const feeState = normalizeFeeState(state);

  if (!feeState || feeState.tiensan === 0) {
    return null;
  }

  const totalMembers = feeState.teamA.length + feeState.teamB.length;

  if (totalMembers === 0) {
    return null;
  }

  const breakdown = calculateTwoTeamFee({
    tiensan: feeState.tiensan,
    tiennuoc: feeState.tiennuoc,
    teamThua: feeState.teamThua,
    teamA: feeState.teamA,
    teamB: feeState.teamB,
  });

  if (breakdown) {
    return [
      ...breakdown.winnerMembers.map(name => ({
        name,
        team: breakdown.winnerName,
        expectedAmount: breakdown.winnerTotal,
      })),
      ...breakdown.loserMembers.map(name => ({
        name,
        team: breakdown.loserName,
        expectedAmount: breakdown.loserTotal,
      })),
    ];
  }

  const perMember = roundUpFee(feeState.tiensan / totalMembers);

  return [
    ...feeState.teamA.map(name => ({
      name,
      team: 'HOME',
      expectedAmount: perMember,
    })),
    ...feeState.teamB.map(name => ({
      name,
      team: 'AWAY',
      expectedAmount: perMember,
    })),
  ];
}

function createPaymentSession({
  feeRows,
  matchDate,
  chatId = null,
  threadId = null,
  now = () => new Date(),
}) {
  if (!Array.isArray(feeRows) || feeRows.length === 0) {
    throw new TypeError('Payment session requires at least one fee row.');
  }

  const createdAt = now().toISOString();
  const sessionId = createShortId('');

  return {
    id: `pay-${matchDate}-${sessionId}`,
    sessionId,
    matchDate,
    active: true,
    createdAt,
    updatedAt: createdAt,
    chatId: chatId == null ? null : String(chatId),
    threadId: threadId == null ? null : String(threadId),
    checklist: null,
    players: feeRows.map(row => ({
      key: createShortId('p'),
      name: String(row.name).trim(),
      team: row.team,
      number: Number.isSafeInteger(row.number) ? row.number : null,
      expectedAmount: Number(row.expectedAmount) || 0,
      paidAmount: 0,
      status: 'unpaid',
      paidAt: null,
      note: null,
    })),
    review: [],
    processed: [],
  };
}

function countPaidPlayers(session) {
  const players = Array.isArray(session?.players) ? session.players : [];
  return players.filter(player => player.status === 'paid').length;
}

function hasThreeTeamEntries(state) {
  return ['team3A', 'team3B', 'team3C'].some(
    key => Array.isArray(state?.[key]) && state[key].length > 0
  );
}

function isPaymentSessionCurrent(session, state) {
  if (
    !session ||
    session.active === false ||
    !Array.isArray(session.players) ||
    session.players.length === 0
  ) {
    return false;
  }

  const feeRows = buildFeeRowsFromState(state);

  if (!feeRows || feeRows.length !== session.players.length) {
    return false;
  }

  return feeRows.every(row =>
    session.players.some(
      player =>
        normalizeText(player.name) === normalizeText(row.name) &&
        player.team === row.team &&
        Number(player.expectedAmount) === Number(row.expectedAmount)
    )
  );
}

function buildQrRosterFromState(state) {
  const feeRows = buildFeeRowsFromState(state) || [];
  const session = state?.paymentSession;
  const useSession =
    session &&
    session.active !== false &&
    Array.isArray(session.players) &&
    session.players.length > 0;
  const players = useSession
    ? session.players.map(player => ({
        key: player.key,
        name: player.name,
        team: player.team,
        number: Number.isSafeInteger(player.number) ? player.number : null,
        expectedAmount: Number(player.expectedAmount) || 0,
        paidAmount: Number(player.paidAmount) || 0,
        status: player.status || 'unpaid',
        remaining: Math.max(
          (Number(player.expectedAmount) || 0) -
            (Number(player.paidAmount) || 0),
          0
        ),
      }))
    : feeRows.map((row, index) => ({
        key: `q${index + 1}`,
        name: row.name,
        team: row.team,
        expectedAmount: Number(row.expectedAmount) || 0,
        paidAmount: 0,
        status: 'unpaid',
        remaining: Number(row.expectedAmount) || 0,
      }));
  const fingerprint = crypto
    .createHash('sha256')
    .update(
      JSON.stringify({
        sessionId: useSession ? session.sessionId : null,
        feeRows: feeRows.map(row => [
          normalizeText(row.name),
          row.team,
          row.expectedAmount,
        ]),
        players: players.map(player => [
          player.key,
          normalizeText(player.name),
          player.team,
          player.expectedAmount,
        ]),
      })
    )
    .digest('hex')
    .slice(0, 8);

  return {
    players,
    fingerprint,
    sessionId: useSession ? session.sessionId : null,
  };
}

function paymentProgress(session) {
  const players = Array.isArray(session?.players) ? session.players : [];
  return { paid: countPaidPlayers(session), total: players.length };
}

function extractExplicitJerseyNumbers(memo) {
  const text = String(memo ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/gi, 'd')
    .toLowerCase()
    .trim();
  const numbers = new Set();

  if (/^\d{1,3}$/.test(text)) {
    numbers.add(Number(text));
  }

  for (const match of text.matchAll(/#\s*(\d{1,3})\b/g)) {
    numbers.add(Number(match[1]));
  }

  for (const match of text.matchAll(
    /\b(?:ct|ma|so|ao)\s*[:.]?\s*(\d{1,3})\b/g
  )) {
    numbers.add(Number(match[1]));
  }

  return [...numbers];
}

function matchPaymentToPlayer(session, { memo }) {
  const normalizedMemo = normalizeText(memo);
  const candidates = Array.isArray(session?.players) ? session.players : [];

  if (candidates.length === 0) {
    return { status: 'review', reason: 'NO_ACTIVE_PLAYERS' };
  }

  const resolve = player =>
    player.status === 'paid'
      ? { status: 'review', reason: 'ALREADY_PAID' }
      : { status: 'matched', player };
  const longestContained = (list, lengthOf, contains) => {
    if (list.length === 0) return null;
    if (list.length === 1) return list[0];

    const longest = Math.max(...list.map(lengthOf));
    const best = list.filter(player => lengthOf(player) === longest);
    if (best.length !== 1) return null;

    return list.every(
      player => player.key === best[0].key || contains(player, best[0])
    )
      ? best[0]
      : null;
  };
  const nameLength = player => normalizeText(player.name).length;
  const nameContains = (short, long) =>
    ` ${normalizeText(long.name)} `.includes(` ${normalizeText(short.name)} `);
  const tokensOf = player =>
    normalizeText(player.name)
      .split(' ')
      .filter(token => token.length >= 3);

  const jerseyNumbers = extractExplicitJerseyNumbers(memo);
  const jerseyCandidates = candidates.filter(
    player =>
      Number.isSafeInteger(player.number) &&
      jerseyNumbers.includes(player.number)
  );
  const nameCandidates = candidates.filter(player => {
    const name = normalizeText(player.name);
    return name && ` ${normalizedMemo} `.includes(` ${name} `);
  });
  const tokenCandidates = candidates.filter(player => {
    const tokens = normalizeText(player.name)
      .split(' ')
      .filter(token => token.length >= 3);
    return (
      tokens.length > 0 &&
      tokens.every(token => ` ${normalizedMemo} `.includes(` ${token} `))
    );
  });

  if (jerseyNumbers.length > 0) {
    if (jerseyNumbers.length > 1 || jerseyCandidates.length > 1) {
      return { status: 'review', reason: 'AMBIGUOUS_NUMBER' };
    }

    if (jerseyCandidates.length === 0) {
      return { status: 'review', reason: 'NUMBER_NOT_FOUND' };
    }

    const jerseyPlayer = jerseyCandidates[0];
    if (
      [...nameCandidates, ...tokenCandidates].some(
        player => player.key !== jerseyPlayer.key
      )
    ) {
      return { status: 'review', reason: 'CONFLICTING_MATCH' };
    }

    return resolve(jerseyPlayer);
  }

  if (nameCandidates.length > 0) {
    const best = longestContained(nameCandidates, nameLength, nameContains);
    if (
      best &&
      tokenCandidates.some(
        player => player.key !== best.key && !nameContains(player, best)
      )
    ) {
      return { status: 'review', reason: 'AMBIGUOUS_NAME' };
    }
    return best
      ? resolve(best)
      : { status: 'review', reason: 'AMBIGUOUS_NAME' };
  }

  if (tokenCandidates.length > 0) {
    const best = longestContained(
      tokenCandidates,
      player => tokensOf(player).length,
      (short, long) => {
        const longTokens = tokensOf(long);
        return tokensOf(short).every(token => longTokens.includes(token));
      }
    );
    return best
      ? resolve(best)
      : { status: 'review', reason: 'AMBIGUOUS_NAME' };
  }

  return { status: 'review', reason: 'NO_MATCH' };
}

function applyPayment(session, playerKey, amount, memo, receivedAt) {
  const player = (session.players || []).find(entry => entry.key === playerKey);
  if (!player) {
    return null;
  }

  player.paidAmount = (Number(player.paidAmount) || 0) + amount;
  player.status =
    player.paidAmount >= player.expectedAmount ? 'paid' : 'partial';
  player.paidAt = receivedAt || new Date().toISOString();
  player.note = memo || null;

  if (player.paidAmount > player.expectedAmount) {
    player.note = `${memo || ''} (thừa ${formatMoney(
      player.paidAmount - player.expectedAmount
    )} VND)`.trim();
  }

  return player;
}

function addReview(session, transfer) {
  const review = {
    id: createShortId('r'),
    amount: transfer.amount,
    memo: transfer.memo || '',
    receivedAt: transfer.receivedAt || new Date().toISOString(),
    reason: transfer.reason || 'NO_MATCH',
    status: 'pending',
  };
  session.review = [...(session.review || []), review];
  return review;
}

function assignReview(session, reviewId, playerKey, now = new Date()) {
  const review = (session.review || []).find(entry => entry.id === reviewId);
  if (!review || review.status !== 'pending') {
    return null;
  }

  const player = applyPayment(
    session,
    playerKey,
    review.amount,
    review.memo,
    now.toISOString()
  );
  if (!player) {
    return null;
  }

  review.status = 'assigned';
  review.playerKey = playerKey;
  return player;
}

function dismissReview(session, reviewId) {
  const review = (session.review || []).find(entry => entry.id === reviewId);
  if (!review || review.status !== 'pending') {
    return null;
  }

  review.status = 'dismissed';
  return review;
}

function markPlayer(session, playerKey, paid, now = new Date()) {
  const player = (session.players || []).find(entry => entry.key === playerKey);
  if (!player) {
    return null;
  }

  if (paid) {
    player.paidAmount = player.expectedAmount;
    player.status = 'paid';
    player.paidAt = now.toISOString();
    player.note = 'Admin đánh dấu đã đóng';
  } else {
    player.paidAmount = 0;
    player.status = 'unpaid';
    player.paidAt = null;
    player.note = null;
  }

  return player;
}

function buildPaymentChecklistText(session) {
  if (!session || !Array.isArray(session.players)) {
    return '💳 Chưa có phiên thanh toán.';
  }

  const { paid, total } = paymentProgress(session);
  const lines = [
    `💳 THANH TOÁN • ${session.matchDate || ''}`.trim(),
    `Đã đóng: ${paid}/${total}`,
    '',
  ];

  for (const player of session.players) {
    const icon =
      player.status === 'paid'
        ? '✅'
        : player.status === 'partial'
          ? '🟡'
          : '⬜';
    const suffix =
      player.status === 'paid'
        ? ''
        : ` (${formatMoney(player.paidAmount)}/${formatMoney(
            player.expectedAmount
          )})`;
    lines.push(
      `${icon} ${player.name} • ${player.team} • ${formatMoney(
        player.expectedAmount
      )} VND${suffix}`
    );
  }

  const pending = (session.review || []).filter(
    entry => entry.status === 'pending'
  );
  if (pending.length > 0) {
    lines.push('', `⚠️ Chờ xử lý: ${pending.length} khoản`);
    for (const entry of pending.slice(0, 5)) {
      lines.push(`• ${formatMoney(entry.amount)} VND — ${entry.memo || '—'}`);
    }
    if (pending.length > 5) {
      lines.push(`… và ${pending.length - 5} khoản khác trong /thanhtoan`);
    }
  }

  return lines.join('\n');
}

module.exports = {
  PAYMENT_STATUSES,
  addReview,
  applyPayment,
  createShortId,
  assignReview,
  buildFeeRowsFromState,
  buildPaymentChecklistText,
  buildQrRosterFromState,
  countPaidPlayers,
  hasThreeTeamEntries,
  isPaymentSessionCurrent,
  createPaymentSession,
  dismissReview,
  markPlayer,
  matchPaymentToPlayer,
  normalizeText,
  paymentProgress,
};

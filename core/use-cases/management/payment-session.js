const crypto = require('node:crypto');
const { formatMoney, normalizeFeeState } = require('./fee-view');
const { buildTwoTeamFeeRows } = require('./two-team-fee');
const { normalizeAttendanceVote } = require('./attendance-vote');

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

function parseRosterIdentity(value) {
  const raw = String(value ?? '').trim();
  const handleMatch =
    raw.match(/\(\s*@([a-z0-9_.-]+)\s*\)/i) ||
    raw.match(/(?:^|\s)@([a-z0-9_.-]+)\b/i);
  const username = handleMatch ? handleMatch[1].toLowerCase() : null;
  const name = raw
    .replace(/\s*\(\s*@[a-z0-9_.-]+\s*\)\s*$/i, '')
    .replace(/\s*@[a-z0-9_.-]+\s*$/i, '')
    .trim();

  return { name: name || raw, username };
}

function normalizeUsername(value) {
  const username = String(value ?? '')
    .trim()
    .replace(/^@/, '')
    .toLowerCase();
  return username || null;
}

function createPlayerDirectory(players) {
  const byUsername = new Map();
  const byName = new Map();
  const add = (map, key, player) => {
    if (!key) return;
    const current = map.get(key) || [];
    current.push(player);
    map.set(key, current);
  };

  for (const player of Array.isArray(players) ? players : []) {
    if (!player || typeof player !== 'object') continue;
    const parsed = parseRosterIdentity(player.name);
    add(
      byUsername,
      normalizeUsername(player.username) || parsed.username,
      player
    );
    add(byName, normalizeText(parsed.name), player);
  }

  return function lookup(value) {
    const parsed = parseRosterIdentity(value);
    const username = normalizeUsername(parsed.username);
    const usernameMatches = username ? byUsername.get(username) || [] : [];
    if (usernameMatches.length === 1) return usernameMatches[0];
    if (usernameMatches.length > 1) return null;

    const nameMatches = byName.get(normalizeText(parsed.name)) || [];
    return nameMatches.length === 1 ? nameMatches[0] : null;
  };
}

function enrichPlayerRows(
  rows,
  dbPlayers,
  { zaloUsers = [], activeVote = null } = {}
) {
  const lookup = createPlayerDirectory(dbPlayers);
  const byId = new Map(
    (Array.isArray(dbPlayers) ? dbPlayers : [])
      .map(player => [Number(player?.id), player])
      .filter(([id]) => Number.isSafeInteger(id))
  );
  const zaloById = new Map();
  const addZalo = (map, key, user) => {
    if (!key) return;
    const current = map.get(key) || [];
    current.push(user);
    map.set(key, current);
  };
  for (const user of Array.isArray(zaloUsers) ? zaloUsers : []) {
    if (!user || user.userId == null) continue;
    const normalized = {
      userId: String(user.userId),
      chatId: user.chatId == null ? null : String(user.chatId),
      displayName: user.displayName == null ? null : String(user.displayName),
    };
    zaloById.set(normalized.userId, normalized);
  }
  const vote = normalizeAttendanceVote(activeVote);
  const zaloVoterByName = new Map();
  for (const voter of vote?.voters || []) {
    if (voter.platform !== 'zalo') continue;
    addZalo(
      zaloVoterByName,
      normalizeText(parseRosterIdentity(voter.name).name),
      { userId: String(voter.id), displayName: voter.name }
    );
  }

  return (Array.isArray(rows) ? rows : []).map(row => {
    const existingPlayerId = row.playerId == null ? null : Number(row.playerId);
    const establishedId = Number.isSafeInteger(existingPlayerId)
      ? existingPlayerId
      : null;
    const dbPlayer = establishedId
      ? byId.get(establishedId) || null
      : lookup(row.name);
    const dbNumber = dbPlayer?.number == null ? NaN : Number(dbPlayer.number);
    const existingNumber = row.number == null ? NaN : Number(row.number);
    const dbId = dbPlayer?.id == null ? NaN : Number(dbPlayer.id);
    const dbUserId =
      dbPlayer?.user_id == null ? null : String(dbPlayer.user_id);
    const dbUsername = dbPlayer?.username
      ? String(dbPlayer.username).trim().replace(/^@/, '') || null
      : null;
    const rowName = normalizeText(parseRosterIdentity(row.name).name);
    const existingZaloId =
      row.zaloUserId == null ? null : String(row.zaloUserId);
    const linkedZalo = existingZaloId
      ? zaloById.get(existingZaloId) || null
      : null;
    const voterMatches = existingZaloId
      ? []
      : zaloVoterByName.get(rowName) || [];
    const voter = voterMatches.length === 1 ? voterMatches[0] : null;
    const voterUser = voter ? zaloById.get(voter.userId) || null : null;
    const zaloUser = linkedZalo || voterUser || voter;
    const zaloUserId =
      existingZaloId || (voterMatches.length === 1 ? voter.userId : null);

    return {
      ...row,
      number: Number.isSafeInteger(existingNumber)
        ? existingNumber
        : Number.isSafeInteger(dbNumber)
          ? dbNumber
          : null,
      playerId: establishedId ?? (Number.isSafeInteger(dbId) ? dbId : null),
      userId: dbPlayer
        ? dbUserId
        : row.userId == null
          ? null
          : String(row.userId),
      username: dbPlayer
        ? dbUsername
        : row.username == null
          ? null
          : String(row.username),
      dbName: dbPlayer
        ? dbPlayer.name == null
          ? null
          : String(dbPlayer.name)
        : row.dbName == null
          ? null
          : String(row.dbName),
      zaloUserId: zaloUserId || null,
      zaloChatId:
        zaloUser?.chatId ??
        (row.zaloChatId == null ? null : String(row.zaloChatId)),
      zaloDisplayName:
        zaloUser?.displayName ??
        (row.zaloDisplayName == null ? null : String(row.zaloDisplayName)),
    };
  });
}

function hasChiateamKeyword(memo) {
  return normalizeText(memo)
    .split(' ')
    .some(token => token === 'chiateam');
}

const TRANSFER_FILLER_PHRASES = Object.freeze([
  ['chuyen', 'tien'],
  ['dong', 'tien'],
  ['tien', 'san'],
  ['tra', 'tien'],
  ['gui', 'tien'],
  ['chuyen', 'khoan'],
]);

function cleanPaymentMemo(memo) {
  const tokens = normalizeText(memo)
    .split(' ')
    .filter(token => token && token !== 'chiateam');

  for (const phrase of TRANSFER_FILLER_PHRASES) {
    let changed = true;
    while (changed) {
      changed = false;
      for (let index = 0; index <= tokens.length - phrase.length; index += 1) {
        if (phrase.every((token, offset) => tokens[index + offset] === token)) {
          tokens.splice(index, phrase.length);
          changed = true;
          break;
        }
      }
    }
  }

  return tokens
    .filter(token => !/^ft[a-z0-9]+$/.test(token))
    .join(' ')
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

  const feeRows = buildTwoTeamFeeRows(feeState, {
    amountKey: 'expectedAmount',
  });

  return feeRows.length > 0 ? feeRows : null;
}

function createPaymentSession({
  feeRows,
  matchDate,
  chatId = null,
  threadId = null,
  san = null,
  tiensan = 0,
  tiennuoc = 0,
  teamThua = null,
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
    san: san == null || String(san).trim() === '' ? null : String(san).trim(),
    tiensan: Number(tiensan) || 0,
    tiennuoc: Number(tiennuoc) || 0,
    teamThua: ['HOME', 'AWAY'].includes(teamThua) ? teamThua : null,
    checklist: null,
    players: feeRows.map(row => ({
      key: createShortId('p'),
      name: String(row.name).trim(),
      team: row.team,
      number: Number.isSafeInteger(row.number) ? row.number : null,
      playerId: Number.isSafeInteger(row.playerId) ? row.playerId : null,
      userId: row.userId == null ? null : String(row.userId),
      username: row.username == null ? null : String(row.username),
      dbName: row.dbName == null ? null : String(row.dbName),
      zaloUserId: row.zaloUserId == null ? null : String(row.zaloUserId),
      zaloChatId: row.zaloChatId == null ? null : String(row.zaloChatId),
      zaloDisplayName:
        row.zaloDisplayName == null ? null : String(row.zaloDisplayName),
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

function hasAnyTeamEntries(state) {
  return ['teamA', 'teamB', 'team3A', 'team3B', 'team3C'].some(
    key => Array.isArray(state?.[key]) && state[key].length > 0
  );
}

function isPaymentSessionCurrent(session, state) {
  if (
    !session ||
    session.active === false ||
    !Array.isArray(session.players) ||
    session.players.length === 0 ||
    !state ||
    typeof state !== 'object'
  ) {
    return false;
  }

  // A reset clears the next-match roster and fees. Keep the active payment
  // session usable until a new fee roster is actually created.
  if (!hasAnyTeamEntries(state)) {
    return true;
  }

  if (hasThreeTeamEntries(state)) {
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
        playerId: Number.isSafeInteger(player.playerId)
          ? player.playerId
          : null,
        userId: player.userId == null ? null : String(player.userId),
        username: player.username == null ? null : String(player.username),
        dbName: player.dbName == null ? null : String(player.dbName),
        zaloUserId:
          player.zaloUserId == null ? null : String(player.zaloUserId),
        zaloChatId:
          player.zaloChatId == null ? null : String(player.zaloChatId),
        zaloDisplayName:
          player.zaloDisplayName == null
            ? null
            : String(player.zaloDisplayName),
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
        number: null,
        playerId: null,
        userId: null,
        username: null,
        dbName: null,
        zaloUserId: null,
        zaloChatId: null,
        zaloDisplayName: null,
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

function buildRosterFingerprint(state) {
  return buildQrRosterFromState({
    ...(state && typeof state === 'object' ? state : {}),
    paymentSession: null,
  }).fingerprint;
}

function getCompletedPaymentMarker(state) {
  const marker = state?.completedPaymentMarker;
  if (
    !marker ||
    state?.paymentSession ||
    typeof marker.rosterFingerprint !== 'string' ||
    !marker.rosterFingerprint
  ) {
    return null;
  }

  return buildRosterFingerprint(state) === marker.rosterFingerprint
    ? marker
    : null;
}

function isCompletedPaymentRoster(state) {
  return getCompletedPaymentMarker(state) !== null;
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

function sanitizeZaloId(value) {
  return String(value ?? '')
    .replace(/[^a-z0-9]/gi, '')
    .toLowerCase();
}

function zaloTokenForPlayer(player, roster) {
  const raw = sanitizeZaloId(player.zaloUserId);
  if (!raw) return null;
  const others = (Array.isArray(roster?.players) ? roster.players : [])
    .filter(entry => entry.key !== player.key)
    .map(entry => sanitizeZaloId(entry.zaloUserId))
    .filter(Boolean);
  const lengths = raw.length <= 8 ? [raw.length] : [6, 7, 8, 9, 10, 11, 12];
  for (const length of lengths) {
    const slug = raw.slice(-length);
    const token = `Z${slug}`;
    if (!others.some(other => other === slug || other.endsWith(slug))) {
      return token;
    }
  }
  return null;
}

function matchPaymentToPlayer(session, { memo }) {
  if (!hasChiateamKeyword(memo)) {
    return { status: 'ignored', reason: 'NOT_CHIATEAM' };
  }

  const candidates = Array.isArray(session?.players) ? session.players : [];

  if (candidates.length === 0) {
    return { status: 'review', reason: 'NO_ACTIVE_PLAYERS' };
  }

  const resolve = player =>
    player.status === 'paid'
      ? { status: 'review', reason: 'ALREADY_PAID' }
      : { status: 'matched', player };
  const playerName = player => parseRosterIdentity(player.name).name;
  const playerUsername = player =>
    normalizeUsername(player.username) ||
    parseRosterIdentity(player.name).username;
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
  const nameLength = player => normalizeText(playerName(player)).length;
  const nameContains = (short, long) =>
    ` ${normalizeText(playerName(long))} `.includes(
      ` ${normalizeText(playerName(short))} `
    );
  const tokensOf = player =>
    normalizeText(playerName(player))
      .split(' ')
      .filter(token => token.length >= 3);

  const rawNormalized = normalizeText(memo);
  const numericIds = [
    ...new Set(
      [...rawNormalized.matchAll(/\bchiateam\s+(\d+)\b/g)].map(match =>
        Number(match[1])
      )
    ),
  ];
  const zaloTokens = [
    ...new Set(
      [...rawNormalized.matchAll(/\bchiateam\s+(z[a-z0-9]{1,12})\b/g)].map(
        match => match[1]
      )
    ),
  ];
  const explicitIds = [
    ...numericIds.map(id => `n:${id}`),
    ...zaloTokens.map(token => `z:${token}`),
  ];
  if (new Set(explicitIds).size > 1) {
    return { status: 'review', reason: 'CONFLICTING_MATCH' };
  }
  if (numericIds.length === 1) {
    const playerId = numericIds[0];
    const matches = candidates.filter(entry => {
      const entryId = Number(entry.playerId);
      return Number.isSafeInteger(entryId) && entryId === playerId;
    });
    if (matches.length > 1) {
      return { status: 'review', reason: 'CONFLICTING_MATCH' };
    }
    return matches.length === 1
      ? resolve(matches[0])
      : { status: 'review', reason: 'PLAYER_ID_NOT_FOUND' };
  }
  if (zaloTokens.length === 1) {
    const slug = zaloTokens[0].slice(1);
    const matches = candidates.filter(entry => {
      const raw = sanitizeZaloId(entry.zaloUserId);
      return raw && (raw === slug || (slug.length >= 6 && raw.endsWith(slug)));
    });
    if (matches.length > 1) {
      return { status: 'review', reason: 'CONFLICTING_MATCH' };
    }
    return matches.length === 1
      ? resolve(matches[0])
      : { status: 'review', reason: 'PLAYER_ID_NOT_FOUND' };
  }

  const cleanedMemo = cleanPaymentMemo(memo);
  const normalizedMemo = ` ${cleanedMemo} `;
  const memoTokens = cleanedMemo.split(' ').filter(Boolean);

  const jerseyNumbers = extractExplicitJerseyNumbers(cleanedMemo);
  const jerseyCandidates = candidates.filter(
    player =>
      Number.isSafeInteger(player.number) &&
      jerseyNumbers.includes(player.number)
  );
  const usernameCandidates = candidates.filter(player => {
    const username = playerUsername(player);
    return username && memoTokens.includes(username);
  });
  const nameCandidates = candidates.filter(player => {
    const name = normalizeText(playerName(player));
    return name && ` ${normalizedMemo} `.includes(` ${name} `);
  });
  const tokenCandidates = candidates.filter(player => {
    const tokens = tokensOf(player);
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
      [...usernameCandidates, ...nameCandidates, ...tokenCandidates].some(
        player => player.key !== jerseyPlayer.key
      )
    ) {
      return { status: 'review', reason: 'CONFLICTING_MATCH' };
    }

    return resolve(jerseyPlayer);
  }

  if (usernameCandidates.length === 1) {
    return resolve(usernameCandidates[0]);
  }
  if (usernameCandidates.length > 1) {
    return { status: 'review', reason: 'AMBIGUOUS_NAME' };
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
  buildRosterFingerprint,
  cleanPaymentMemo,
  countPaidPlayers,
  enrichPlayerRows,
  getCompletedPaymentMarker,
  hasChiateamKeyword,
  hasThreeTeamEntries,
  isCompletedPaymentRoster,
  isPaymentSessionCurrent,
  createPaymentSession,
  dismissReview,
  markPlayer,
  matchPaymentToPlayer,
  normalizeText,
  normalizeUsername,
  parseRosterIdentity,
  sanitizeZaloId,
  zaloTokenForPlayer,
  paymentProgress,
};

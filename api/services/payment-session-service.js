const crypto = require('node:crypto');
const {
  describeCustomFees,
  normalizeCustomFees,
} = require('../../core/use-cases/management/custom-fees');
const {
  addReview,
  assignPaymentCodes,
  assignReview,
  buildFeeRowsFromState,
  buildRosterFingerprint,
  createPaymentSession,
  createShortId,
  dismissReview,
  ensurePaymentCodes,
  enrichPlayerRows,
  getExistingPaymentCodePrefix,
  hasChiateamKeyword,
  hasThreeTeamEntries,
  isCompletedPaymentRoster,
  isPaymentSessionCurrent,
  markPlayer,
  matchPaymentToPlayer,
  normalizeText,
  paymentProgress,
} = require('../../core/use-cases/management/payment-session');
const { getThursdayDate } = require('../../core/use-cases/matches/match-date');

const DUPLICATE_WINDOW_MS = 10 * 60 * 1000;
const MAX_PROCESSED = 200;

function sha256(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

function safeEqual(left, right) {
  const leftHash = crypto.createHash('sha256').update(String(left)).digest();
  const rightHash = crypto.createHash('sha256').update(String(right)).digest();
  return crypto.timingSafeEqual(leftHash, rightHash);
}

function readWebhookSecret(headers, env) {
  const secret = String(env.PAYMENT_WEBHOOK_SECRET || '').trim();
  if (!secret) {
    return { status: 503, secret: null };
  }

  const authorization = String(headers.authorization || '');
  const bearer = authorization.match(/^Bearer\s+(.+)$/i)?.[1];
  const provided =
    bearer || headers['x-webhook-secret'] || headers['X-Webhook-Secret'];

  if (!provided || !safeEqual(provided, secret)) {
    return { status: 401, secret };
  }

  return { status: 200, secret };
}

function getCustomFeeLines(storage) {
  return describeCustomFees(
    normalizeCustomFees(storage.customFees)?.items || [],
    storage
  );
}

function createReviewSession(now) {
  const matchDate = getThursdayDate(now());
  const timestamp = now().toISOString();

  const sessionId = createShortId('');

  return {
    id: `pay-review-${matchDate}-${sessionId}`,
    sessionId,
    matchDate,
    active: false,
    createdAt: timestamp,
    updatedAt: timestamp,
    chatId: null,
    threadId: null,
    checklist: null,
    san: null,
    tiensan: 0,
    tiennuoc: 0,
    teamThua: null,
    players: [],
    review: [],
    processed: [],
  };
}

function sameIdentityValue(left, right) {
  return left != null && right != null && String(left) === String(right);
}

const STABLE_IDENTITY_FIELDS = Object.freeze([
  'playerId',
  'userId',
  'zaloUserId',
  'memberId',
]);

function hasConflictingStableIdentity(previous, next) {
  if (!previous || !next) return false;
  return STABLE_IDENTITY_FIELDS.some(
    field =>
      previous[field] != null &&
      next[field] != null &&
      String(previous[field]) !== String(next[field])
  );
}

function hasStablePlayerIdentityMatch(previous, next) {
  if (!previous || !next || hasConflictingStableIdentity(previous, next)) {
    return false;
  }
  return (
    sameIdentityValue(previous.key, next.key) ||
    STABLE_IDENTITY_FIELDS.some(field =>
      sameIdentityValue(previous[field], next[field])
    )
  );
}

function allocateUniquePlayerKey(preferredKey, usedKeys) {
  let key = preferredKey;
  while (!key || usedKeys.has(key)) {
    key = createShortId('p');
  }
  usedKeys.add(key);
  return key;
}

// Players who share a name resolve to the same registered player, so a player
// ID identifies someone only when a single entry in the list has it.
function getUniquePlayerIds(players) {
  const counts = new Map();
  for (const { playerId } of players) {
    if (playerId == null) continue;
    const id = String(playerId);
    counts.set(id, (counts.get(id) || 0) + 1);
  }
  return new Set(
    [...counts].filter(([, count]) => count === 1).map(([id]) => id)
  );
}

function matchPreviousPlayers(freshPlayers, oldPlayers) {
  const matchedOldIndices = new Array(freshPlayers.length).fill(-1);
  const usedOldIndices = new Set();
  const freshPlayerIds = getUniquePlayerIds(freshPlayers);
  const oldPlayerIds = getUniquePlayerIds(oldPlayers);
  const passes = [
    (entry, player) => hasStablePlayerIdentityMatch(entry, player),
    // Re-adding someone to the bench changes their bench ID, not who they are.
    (entry, player) =>
      sameIdentityValue(entry.playerId, player.playerId) &&
      oldPlayerIds.has(String(entry.playerId)) &&
      freshPlayerIds.has(String(player.playerId)),
    (entry, player) =>
      !hasConflictingStableIdentity(entry, player) &&
      normalizeText(entry.name) === normalizeText(player.name) &&
      entry.team === player.team,
    (entry, player) =>
      !hasConflictingStableIdentity(entry, player) &&
      normalizeText(entry.name) === normalizeText(player.name),
  ];

  for (const matches of passes) {
    for (let i = 0; i < freshPlayers.length; i += 1) {
      if (matchedOldIndices[i] !== -1) continue;
      const player = freshPlayers[i];
      const oldIndex = oldPlayers.findIndex(
        (entry, entryIndex) =>
          !usedOldIndices.has(entryIndex) && matches(entry, player)
      );
      if (oldIndex !== -1) {
        matchedOldIndices[i] = oldIndex;
        usedOldIndices.add(oldIndex);
      }
    }
  }

  return matchedOldIndices;
}

function isCompletedForStorage(storage) {
  return isCompletedPaymentRoster(
    storage?.paymentSession?.active === false
      ? { ...storage, paymentSession: null }
      : storage
  );
}

function previousPaymentPrefix(storage) {
  return (
    getExistingPaymentCodePrefix(
      storage?.paymentSession?.players,
      storage?.paymentSession?.paymentCodePrefix
    ) ||
    storage?.completedPaymentMarker?.paymentCodePrefix ||
    storage?.lastPaymentCodePrefix ||
    null
  );
}

function buildCompletedSessionArchive(
  session,
  storage,
  completedBy,
  completedAt
) {
  const players = Array.isArray(session.players) ? session.players : [];
  const reviews = Array.isArray(session.review) ? session.review : [];
  const totalExpected = players.reduce(
    (total, player) => total + (Number(player.expectedAmount) || 0),
    0
  );
  const totalPaid = players.reduce(
    (total, player) => total + (Number(player.paidAmount) || 0),
    0
  );

  return {
    sessionId: session.sessionId,
    matchDate: session.matchDate || null,
    san: session.san ?? storage?.san ?? null,
    tiensan: Number(session.tiensan ?? storage?.tiensan) || 0,
    tiennuoc: Number(session.tiennuoc ?? storage?.tiennuoc) || 0,
    teamThua: session.teamThua ?? storage?.teamThua ?? null,
    totalExpected,
    totalPaid,
    playerCount: players.length,
    entries: players,
    reviewItems: reviews,
    completedBy: completedBy == null ? null : String(completedBy),
    sessionCreatedAt: session.createdAt || null,
    completedAt,
  };
}

function createPaymentSessionService({
  readBotStorage,
  updatePaymentSession,
  getAllPlayers = async () => [],
  getZaloUsers = async () => [],
  notifier = null,
  zaloNotifier = null,
  paymentRepository = null,
  now = () => new Date(),
  logger = console,
} = {}) {
  if (typeof readBotStorage !== 'function') {
    throw new TypeError('Payment service requires readBotStorage.');
  }
  if (typeof updatePaymentSession !== 'function') {
    throw new TypeError('Payment service requires updatePaymentSession.');
  }

  async function getSession() {
    const storage = await readBotStorage();
    return storage.paymentSession ?? null;
  }

  async function loadPlayers() {
    try {
      const players = await getAllPlayers();
      return Array.isArray(players) ? players : [];
    } catch (error) {
      logger.warn('[payments] Could not load players:', error.message);
      return [];
    }
  }

  async function loadZaloUsers() {
    try {
      const users = await getZaloUsers();
      return Array.isArray(users) ? users : [];
    } catch (error) {
      logger.warn('[payments] Could not load Zalo users:', error.message);
      return [];
    }
  }

  async function persistChecklist(session) {
    if (!notifier || !session?.sessionId) return session;

    try {
      const checklist = await notifier.syncChecklist(session);
      if (!checklist) return session;

      const saved = await updatePaymentSession(current => {
        if (!current || current.sessionId !== session.sessionId) {
          return { session: current, result: false };
        }
        return {
          session: { ...current, checklist },
          result: true,
        };
      });
      return saved.session;
    } catch (error) {
      logger.error('[payments] Checklist sync failed:', error.message);
      return session;
    }
  }

  async function completeSession({
    sessionId = null,
    completedBy = null,
  } = {}) {
    if (
      !paymentRepository ||
      typeof paymentRepository.archiveCompletedSession !== 'function'
    ) {
      return { ok: false, code: 'PAYMENT_ARCHIVE_UNAVAILABLE' };
    }

    if (typeof paymentRepository.ensureTables === 'function') {
      await paymentRepository.ensureTables();
    }

    const completedAt = now().toISOString();
    const saved = await updatePaymentSession(
      async (current, storage, transaction) => {
        if (!current || current.active === false) {
          return {
            session: current,
            result: { ok: false, code: 'NO_SESSION' },
          };
        }
        if (sessionId && current.sessionId !== sessionId) {
          return {
            session: current,
            result: { ok: false, code: 'STALE_SESSION' },
          };
        }

        const players = Array.isArray(current.players) ? current.players : [];
        if (players.length === 0) {
          return {
            session: current,
            result: { ok: false, code: 'NO_PLAYERS' },
          };
        }

        const unpaidCount = players.filter(
          player => player.status !== 'paid'
        ).length;
        if (unpaidCount > 0) {
          return {
            session: current,
            result: {
              ok: false,
              code: 'UNPAID_PLAYERS_REMAINING',
              data: { unpaidCount },
            },
          };
        }

        const archive = buildCompletedSessionArchive(
          current,
          storage,
          completedBy,
          completedAt
        );
        const archived = await paymentRepository.archiveCompletedSession(
          archive,
          { client: transaction?.client }
        );
        if (!archived) {
          throw Object.assign(new Error('Payment session archive failed.'), {
            code: 'PAYMENT_ARCHIVE_FAILED',
          });
        }

        const storageMatchesSession = isPaymentSessionCurrent(current, storage);

        return {
          session: null,
          lastPaymentCodePrefix:
            current.paymentCodePrefix ||
            getExistingPaymentCodePrefix(current.players) ||
            storage.lastPaymentCodePrefix ||
            null,
          completedPaymentMarker: storageMatchesSession
            ? {
                sessionId: current.sessionId,
                paymentCodePrefix:
                  current.paymentCodePrefix ||
                  getExistingPaymentCodePrefix(current.players) ||
                  null,
                rosterFingerprint: buildRosterFingerprint(storage),
                completedAt,
              }
            : null,
          result: {
            ok: true,
            archived,
            completedSession: current,
          },
        };
      }
    );

    if (!saved.result?.ok) {
      return {
        ok: false,
        code: saved.result?.code || 'PAYMENT_ARCHIVE_FAILED',
        data: saved.result?.data,
      };
    }

    try {
      await notifier?.notifyCompleted?.({
        session: saved.result.completedSession,
        archived: saved.result.archived,
      });
    } catch (error) {
      logger.error(
        '[payments] Telegram completion notice failed:',
        error.message
      );
    }

    return { ok: true, session: null, archived: saved.result.archived };
  }

  async function listCompletedSessions({ limit = 20, offset = 0 } = {}) {
    if (
      !paymentRepository ||
      typeof paymentRepository.listCompletedSessions !== 'function'
    ) {
      return { ok: false, code: 'PAYMENT_ARCHIVE_UNAVAILABLE' };
    }

    const result = await paymentRepository.listCompletedSessions({
      limit,
      offset,
    });
    return { ok: true, ...result };
  }

  async function startSession({
    chatId = null,
    threadId = null,
    sessionId: requestedSessionId = null,
  } = {}) {
    const storage = await readBotStorage();
    const current = storage.paymentSession ?? null;

    if (requestedSessionId && current?.sessionId !== requestedSessionId) {
      return { ok: false, code: 'STALE_SESSION' };
    }

    const feeRows = buildFeeRowsFromState(storage);

    if (!feeRows) {
      return {
        ok: false,
        code: 'NO_FEE_ROWS',
      };
    }

    const dbPlayers = await loadPlayers();
    const zaloUsers = await loadZaloUsers();
    const matchDate = getThursdayDate(now());
    const rows = enrichPlayerRows(feeRows, dbPlayers, {
      zaloUsers,
      activeVote: storage.activeVote,
    });
    const fresh = createPaymentSession({
      feeRows: rows,
      matchDate,
      chatId,
      threadId,
      san: storage.san,
      tiensan: storage.tiensan,
      tiennuoc: storage.tiennuoc,
      teamThua: storage.teamThua,
      customFeeLines: getCustomFeeLines(storage),
      excludedPaymentPrefix: previousPaymentPrefix(storage),
      now,
    });
    const saved = await updatePaymentSession(latest => {
      if (requestedSessionId && latest?.sessionId !== requestedSessionId) {
        return { session: latest, result: { stale: true } };
      }

      if (!latest) {
        return {
          session: fresh,
          completedPaymentMarker: null,
          result: { stale: false },
        };
      }

      if (latest.active === false) {
        return {
          session: {
            ...fresh,
            review: latest.review || [],
            processed: latest.processed || [],
            chatId: chatId ?? latest.chatId ?? null,
            threadId: threadId ?? latest.threadId ?? null,
          },
          completedPaymentMarker: null,
          result: { stale: false },
        };
      }

      const oldPlayers = Array.isArray(latest.players) ? latest.players : [];
      const matchedOldIndices = matchPreviousPlayers(fresh.players, oldPlayers);
      const usedKeys = new Set();
      const players = fresh.players.map((player, index) => {
        const matchIndex = matchedOldIndices[index];
        if (matchIndex === -1) {
          return {
            ...player,
            key: allocateUniquePlayerKey(player.key, usedKeys),
          };
        }

        const previous = oldPlayers[matchIndex];
        const key = allocateUniquePlayerKey(
          previous.key && !usedKeys.has(previous.key)
            ? previous.key
            : player.key,
          usedKeys
        );
        const paidAmount = Number(previous.paidAmount) || 0;
        return {
          ...player,
          key,
          number:
            player.number == null ? (previous.number ?? null) : player.number,
          paidAmount,
          status:
            paidAmount >= player.expectedAmount
              ? 'paid'
              : paidAmount > 0
                ? 'partial'
                : 'unpaid',
          paidAt: previous.paidAt ?? null,
          note: previous.note ?? null,
        };
      });

      const coded = assignPaymentCodes(
        players,
        oldPlayers.map(entry => ({
          key: entry.key,
          paymentCode: entry.paymentCode,
        })),
        fresh.paymentCodePrefix,
        latest.nextPaymentSlot
      );
      return {
        session: {
          ...fresh,
          createdAt: latest.createdAt || fresh.createdAt,
          chatId: chatId ?? latest.chatId ?? null,
          threadId: threadId ?? latest.threadId ?? null,
          checklist: latest.checklist || null,
          paymentCodePrefix: coded.paymentCodePrefix,
          nextPaymentSlot: coded.nextPaymentSlot,
          players: coded.players,
          review: latest.review || [],
          processed: latest.processed || [],
        },
        completedPaymentMarker: null,
        result: { stale: false },
      };
    });

    if (saved.result?.stale) {
      return { ok: false, code: 'STALE_SESSION' };
    }

    const session = await persistChecklist(saved.session);
    return { ok: true, session };
  }

  async function ensureSessionForQr({ chatId = null, threadId = null } = {}) {
    const dbPlayers = await loadPlayers();
    const zaloUsers = await loadZaloUsers();
    const matchDate = getThursdayDate(now());
    const saved = await updatePaymentSession((current, storage) => {
      if (hasThreeTeamEntries(storage)) {
        return {
          session: current,
          result: { ok: false, code: 'THREE_TEAM_UNSUPPORTED' },
        };
      }

      if (
        (!current || current.active === false) &&
        isCompletedForStorage({ ...storage, paymentSession: current })
      ) {
        return {
          session: current,
          result: { ok: false, code: 'SESSION_COMPLETED' },
        };
      }

      if (
        current &&
        current.active !== false &&
        Array.isArray(current.players) &&
        current.players.length > 0
      ) {
        const ensured = ensurePaymentCodes(current);
        return {
          session: ensured,
          result: {
            ok: true,
            created: false,
            updated: ensured !== current,
          },
        };
      }

      const feeRows = buildFeeRowsFromState(storage);

      if (!feeRows) {
        return {
          session: current,
          result: { ok: false, code: 'NO_FEE_ROWS' },
        };
      }

      const rows = enrichPlayerRows(feeRows, dbPlayers, {
        zaloUsers,
        activeVote: storage.activeVote,
      });
      const fresh = createPaymentSession({
        feeRows: rows,
        matchDate,
        chatId,
        threadId,
        san: storage.san,
        tiensan: storage.tiensan,
        tiennuoc: storage.tiennuoc,
        teamThua: storage.teamThua,
        customFeeLines: getCustomFeeLines(storage),
        excludedPaymentPrefix: previousPaymentPrefix(storage),
        now,
      });

      return {
        session: {
          ...fresh,
          review: current?.review || [],
          processed: current?.processed || [],
        },
        completedPaymentMarker: null,
        result: { ok: true, created: true },
      };
    });

    if (!saved.result?.ok) {
      return { ok: false, code: saved.result?.code || 'NO_FEE_ROWS' };
    }

    return { ok: true, session: saved.session };
  }

  async function recordTransfer(
    parsed,
    { eventId = null, receivedAt = null } = {}
  ) {
    if (!hasChiateamKeyword(parsed.memo)) {
      return { ok: true, ignored: true };
    }

    const resolvedEventId = eventId || parsed.transactionId || null;
    const contentFingerprint = `hash:${sha256(
      `${parsed.memo}|${parsed.amount}|${parsed.rawText || ''}`
    )}`;
    const eventFingerprint = resolvedEventId
      ? `event:${resolvedEventId}`
      : null;
    const dbPlayers = await loadPlayers();
    const zaloUsers = await loadZaloUsers();
    const receivedAtMs = Date.parse(receivedAt || '') || now().getTime();

    if (typeof paymentRepository?.ensureTables === 'function') {
      await paymentRepository.ensureTables();
    }

    const saved = await updatePaymentSession(
      async (current, storage, transaction) => {
        const session = current || createReviewSession(now);
        if (Array.isArray(session.players) && session.players.length > 0) {
          session.players = enrichPlayerRows(session.players, dbPlayers, {
            zaloUsers,
            activeVote: storage?.activeVote,
          });
        }
        const processed = Array.isArray(session.processed)
          ? session.processed
          : [];
        const matchedProcessedEntry = processed.find(entry => {
          const entryEvent =
            entry.eventId ??
            (entry.fingerprint?.startsWith('event:')
              ? entry.fingerprint.slice('event:'.length)
              : null);
          const entryContent =
            entry.contentFingerprint ??
            (entry.fingerprint?.startsWith('hash:')
              ? entry.fingerprint.slice('hash:'.length)
              : null);
          const sameEvent =
            resolvedEventId != null &&
            entryEvent != null &&
            entryEvent === resolvedEventId;
          const sameContent =
            entryContent === contentFingerprint &&
            Math.abs(Number(entry.receivedAtMs) - receivedAtMs) <
              DUPLICATE_WINDOW_MS;
          return sameEvent || sameContent;
        });

        if (typeof paymentRepository?.claimTransferEvent === 'function') {
          const claim = await paymentRepository.claimTransferEvent(
            {
              eventId: resolvedEventId,
              contentFingerprint,
              receivedAtMs,
              duplicateWindowMs: DUPLICATE_WINDOW_MS,
              amount: parsed.amount,
              memo: parsed.memo,
            },
            { client: transaction?.client }
          );
          if (claim?.duplicate) {
            return { session, result: { duplicate: true } };
          }
        }

        if (matchedProcessedEntry) {
          const matchedEventId =
            matchedProcessedEntry.eventId ??
            (matchedProcessedEntry.fingerprint?.startsWith('event:')
              ? matchedProcessedEntry.fingerprint.slice('event:'.length)
              : null);
          if (
            resolvedEventId != null &&
            resolvedEventId !== matchedEventId &&
            typeof paymentRepository?.claimTransferEvent !== 'function'
          ) {
            const nextProcessed = [
              ...processed,
              {
                fingerprint: eventFingerprint || contentFingerprint,
                eventId: resolvedEventId,
                contentFingerprint,
                receivedAtMs:
                  Number(matchedProcessedEntry.receivedAtMs) || receivedAtMs,
                amount: parsed.amount,
                memo: parsed.memo,
              },
            ].slice(-MAX_PROCESSED);
            return {
              session: { ...session, processed: nextProcessed },
              result: { duplicate: true },
            };
          }
          return { session, result: { duplicate: true } };
        }

        const hasPlayers =
          session.active !== false &&
          Array.isArray(session.players) &&
          session.players.length > 0;
        const matching = hasPlayers
          ? matchPaymentToPlayer(session, parsed)
          : { status: 'review', reason: 'NO_ACTIVE_SESSION' };
        let player = null;
        let review = null;

        if (matching.status === 'matched') {
          player = {
            ...matching.player,
          };
          const before = player.paidAmount;
          const updated = {
            ...player,
            paidAmount: before + parsed.amount,
            status:
              before + parsed.amount >= player.expectedAmount
                ? 'paid'
                : 'partial',
            paidAt: receivedAt || now().toISOString(),
            note: parsed.memo || null,
          };
          if (updated.paidAmount > updated.expectedAmount) {
            updated.note = `${parsed.memo} (thừa ${(
              updated.paidAmount - updated.expectedAmount
            ).toLocaleString('vi-VN')} VND)`;
          }
          session.players = session.players.map(entry =>
            entry.key === player.key ? updated : entry
          );
          player = updated;
        } else {
          review = addReview(session, {
            amount: parsed.amount,
            memo: parsed.memo,
            receivedAt,
            reason: matching.reason,
          });
        }

        session.processed = [
          ...processed.slice(-(MAX_PROCESSED - 1)),
          {
            fingerprint: eventFingerprint || contentFingerprint,
            contentFingerprint,
            eventId: resolvedEventId || null,
            amount: parsed.amount,
            memo: parsed.memo,
            receivedAtMs,
            at: now().toISOString(),
          },
        ];
        session.updatedAt = now().toISOString();

        return {
          session,
          result: {
            duplicate: false,
            matched: Boolean(player),
            review: Boolean(review),
            player,
            reviewEntry: review,
            session,
          },
        };
      }
    );

    const result = saved.result || {};
    if (result.duplicate) {
      return { ok: true, duplicate: true };
    }

    const session = await persistChecklist(saved.session);

    if (result.matched) {
      try {
        await notifier?.notifyPayment({
          session,
          player: result.player,
          amount: parsed.amount,
          excess: Math.max(
            result.player.paidAmount - result.player.expectedAmount,
            0
          ),
        });
      } catch (error) {
        logger.error(
          '[payments] Telegram payment notice failed:',
          error.message
        );
      }

      try {
        await zaloNotifier?.notifyPayment({
          session,
          player: result.player,
          amount: parsed.amount,
          excess: Math.max(
            result.player.paidAmount - result.player.expectedAmount,
            0
          ),
        });
      } catch (error) {
        logger.error('[payments] Zalo payment notice failed:', error.message);
      }
    } else if (result.review) {
      try {
        await notifier?.notifyReview({
          session,
          review: result.reviewEntry,
        });
      } catch (error) {
        logger.error(
          '[payments] Telegram review notice failed:',
          error.message
        );
      }
    }

    return {
      ok: true,
      ignored: false,
      matched: result.matched,
      review: result.review,
      player: result.player || null,
      reviewEntry: result.reviewEntry || null,
      session,
    };
  }

  async function markPlayerPaid(sessionId, playerKey, paid) {
    const saved = await updatePaymentSession(current => {
      if (!current || current.sessionId !== sessionId) {
        return { session: current, result: { stale: true } };
      }
      return {
        session: {
          ...current,
          updatedAt: now().toISOString(),
        },
        result: markPlayer(current, playerKey, paid, now()),
      };
    });

    if (saved.result?.stale) {
      return { ok: false, code: 'STALE_SESSION' };
    }
    if (!saved.result) return { ok: false, code: 'PLAYER_NOT_FOUND' };
    const session = await persistChecklist(saved.session);
    return { ok: true, session };
  }

  async function assignReviewToPlayer(sessionId, reviewId, playerKey) {
    const saved = await updatePaymentSession(current => {
      if (!current || current.sessionId !== sessionId) {
        return { session: current, result: { stale: true } };
      }
      const copy = {
        ...current,
        players: current.players.map(player => ({ ...player })),
        review: current.review.map(entry => ({ ...entry })),
      };
      return {
        session: copy,
        result: assignReview(copy, reviewId, playerKey, now()),
      };
    });

    if (saved.result?.stale) {
      return { ok: false, code: 'STALE_SESSION' };
    }
    if (!saved.result) return { ok: false, code: 'REVIEW_NOT_FOUND' };
    const session = await persistChecklist(saved.session);
    return { ok: true, session };
  }

  async function dismissReviewTransfer(sessionId, reviewId) {
    const saved = await updatePaymentSession(current => {
      if (!current || current.sessionId !== sessionId) {
        return { session: current, result: { stale: true } };
      }
      const copy = {
        ...current,
        review: current.review.map(entry => ({ ...entry })),
      };
      return {
        session: copy,
        result: dismissReview(copy, reviewId),
      };
    });

    if (saved.result?.stale) {
      return { ok: false, code: 'STALE_SESSION' };
    }
    if (!saved.result) return { ok: false, code: 'REVIEW_NOT_FOUND' };
    const session = await persistChecklist(saved.session);
    return { ok: true, session };
  }

  async function postChecklist(sessionId) {
    const session = await getSession();
    if (!session) return { ok: false, code: 'NO_SESSION' };
    if (sessionId && session.sessionId !== sessionId) {
      return { ok: false, code: 'STALE_SESSION' };
    }
    const saved = await persistChecklist(session);
    return { ok: true, session: saved };
  }

  return {
    assignReviewToPlayer,
    completeSession,
    dismissReviewTransfer,
    ensureSessionForQr,
    getSession,
    listCompletedSessions,
    markPlayerPaid,
    postChecklist,
    progress: session => paymentProgress(session),
    recordTransfer,
    startSession,
  };
}

module.exports = {
  createPaymentSessionService,
  createReviewSession,
  readWebhookSecret,
  safeEqual,
  sha256,
};

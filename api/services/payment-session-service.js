const crypto = require('node:crypto');
const {
  addReview,
  assignReview,
  buildFeeRowsFromState,
  createPaymentSession,
  createShortId,
  dismissReview,
  enrichPlayerRows,
  hasChiateamKeyword,
  hasThreeTeamEntries,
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
    players: [],
    review: [],
    processed: [],
  };
}

function createPaymentSessionService({
  readBotStorage,
  updatePaymentSession,
  getAllPlayers = async () => [],
  getZaloUsers = async () => [],
  notifier = null,
  zaloNotifier = null,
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
      now,
    });
    const saved = await updatePaymentSession(latest => {
      if (requestedSessionId && latest?.sessionId !== requestedSessionId) {
        return { session: latest, result: { stale: true } };
      }

      if (!latest) {
        return { session: fresh, result: { stale: false } };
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
          result: { stale: false },
        };
      }

      const oldPlayers = Array.isArray(latest.players) ? latest.players : [];
      const players = fresh.players.map(player => {
        const previous = oldPlayers.find(
          entry => normalizeText(entry.name) === normalizeText(player.name)
        );
        if (!previous) return player;

        const paidAmount = Number(previous.paidAmount) || 0;
        return {
          ...player,
          key: previous.key,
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

      return {
        session: {
          ...fresh,
          createdAt: latest.createdAt || fresh.createdAt,
          chatId: chatId ?? latest.chatId ?? null,
          threadId: threadId ?? latest.threadId ?? null,
          checklist: latest.checklist || null,
          players,
          review: latest.review || [],
          processed: latest.processed || [],
        },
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
        current &&
        current.active !== false &&
        Array.isArray(current.players) &&
        current.players.length > 0
      ) {
        return { session: current, result: { ok: true, created: false } };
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
        now,
      });

      return {
        session: {
          ...fresh,
          review: current?.review || [],
          processed: current?.processed || [],
        },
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

    const saved = await updatePaymentSession((current, storage) => {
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
      const duplicate = processed.some(entry => {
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

      if (duplicate) {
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
    });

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
    dismissReviewTransfer,
    ensureSessionForQr,
    getSession,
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

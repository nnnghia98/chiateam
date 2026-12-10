const {
  createCommandDefinition,
} = require('../../contracts/command-definition');
const { createTextResult } = require('../../contracts/command-result');
const { buildPaymentChecklistText } = require('./payment-session');

const PAGE_SIZE = 8;
const THANHTOAN_MESSAGES = Object.freeze({
  usage:
    '⚠️ Dùng /thanhtoan, /thanhtoan --page N hoặc thao tác admin trên menu.',
  permissionDenied: '⛔ Chỉ admin mới có quyền cập nhật thanh toán.',
  staleSession: '⚠️ Phiên thanh toán đã thay đổi. Dùng /thanhtoan để tải lại.',
  unavailable: '❌ Không thể đọc phiên thanh toán. Vui lòng thử lại.',
  noSession: '💳 Chưa có phiên thanh toán cho trận này.',
  noFees: '⚠️ Chưa đủ dữ liệu chia tiền. Dùng /chiatien kiểm tra trước.',
  noPlayers: '⚠️ Không tìm thấy cầu thủ trong phiên thanh toán.',
  playerNotFound: '⚠️ Không tìm thấy cầu thủ trong phiên thanh toán.',
  reviewNotFound: '⚠️ Khoản chờ xử lý không tồn tại hoặc đã xử lý.',
  started: '✅ Đã tạo phiên thanh toán từ phí hiện tại.',
  posted: '📣 Đã đăng lại checklist thanh toán.',
  markedPaid: '✅ Đã đánh dấu đã đóng.',
  markedUnpaid: '↩️ Đã đánh dấu chưa đóng.',
  assigned: '✅ Đã gán khoản chuyển khoản cho cầu thủ.',
  dismissed: '🗑️ Đã bỏ qua khoản chuyển khoản.',
});

function isSessionId(value) {
  return /^[0-9a-f]{6,8}$/.test(String(value || ''));
}

function isPlayerKey(value) {
  return /^p[a-z0-9]{1,12}$/.test(String(value || ''));
}

function isReviewId(value) {
  return /^r[a-z0-9]{1,12}$/.test(String(value || ''));
}

function parseThanhtoanRequest(args) {
  if (!Array.isArray(args) || args.length === 0) {
    return { kind: 'view', page: 1 };
  }

  const action = String(args[0]).toLowerCase();

  if (action === '--page') {
    const page = Number(args[1]);
    return args.length === 2 && Number.isInteger(page) && page > 0
      ? { kind: 'view', page }
      : null;
  }

  if (action === '--start') {
    if (args.length === 1) return { kind: 'start', sessionId: null };
    return args.length === 2 && isSessionId(args[1])
      ? { kind: 'start', sessionId: args[1] }
      : null;
  }

  if (action === '--post') {
    return args.length === 2 && isSessionId(args[1])
      ? { kind: 'post', sessionId: args[1] }
      : null;
  }

  if (action === '--reviews') {
    const page = Number(args[2]);
    return args.length === 3 &&
      isSessionId(args[1]) &&
      Number.isInteger(page) &&
      page > 0
      ? { kind: 'reviews', sessionId: args[1], page }
      : null;
  }

  if (action === '--mark') {
    const paid = String(args[3] || '').toLowerCase();
    return args.length === 4 &&
      isSessionId(args[1]) &&
      isPlayerKey(args[2]) &&
      ['paid', 'unpaid'].includes(paid)
      ? {
          kind: 'mark',
          sessionId: args[1],
          playerKey: args[2],
          paid: paid === 'paid',
        }
      : null;
  }

  if (action === '--review') {
    return args.length === 3 && isSessionId(args[1]) && isReviewId(args[2])
      ? { kind: 'review', sessionId: args[1], reviewId: args[2] }
      : null;
  }

  if (action === '--assign') {
    return args.length === 4 &&
      isSessionId(args[1]) &&
      isReviewId(args[2]) &&
      isPlayerKey(args[3])
      ? {
          kind: 'assign',
          sessionId: args[1],
          reviewId: args[2],
          playerKey: args[3],
        }
      : null;
  }

  if (action === '--dismiss') {
    return args.length === 3 && isSessionId(args[1]) && isReviewId(args[2])
      ? { kind: 'dismiss', sessionId: args[1], reviewId: args[2] }
      : null;
  }

  return null;
}

function shortName(name, limit = 12) {
  const value = String(name ?? '').trim();
  return value.length > limit ? `${value.slice(0, limit - 1)}…` : value;
}

function createPageActions(session, page, isAdmin) {
  const actions = [];
  const players = Array.isArray(session.players) ? session.players : [];
  const totalPages = Math.max(1, Math.ceil(players.length / PAGE_SIZE));
  const currentPage = Math.min(page, totalPages);
  const pagePlayers = players.slice(
    (currentPage - 1) * PAGE_SIZE,
    currentPage * PAGE_SIZE
  );

  pagePlayers.forEach((player, index) => {
    if (!isAdmin) return;
    const paid = player.status === 'paid';
    actions.push({
      id: `thanhtoan_mark_${player.key}`,
      label: `${paid ? '↩️' : '✅'} ${shortName(player.name)}`,
      command: `/thanhtoan --mark ${session.sessionId} ${player.key} ${
        paid ? 'unpaid' : 'paid'
      }`,
      row: `player-${Math.floor(index / 2)}`,
    });
  });

  if (currentPage > 1) {
    actions.push({
      id: 'thanhtoan_prev',
      label: '⬅️ Trước',
      command: `/thanhtoan --page ${currentPage - 1}`,
      row: 'page',
    });
  }

  if (currentPage < totalPages) {
    actions.push({
      id: 'thanhtoan_next',
      label: 'Tiếp ➡️',
      command: `/thanhtoan --page ${currentPage + 1}`,
      row: 'page',
    });
  }

  const pending = (session.review || []).filter(
    entry => entry.status === 'pending'
  );

  if (isAdmin) {
    pending.slice(0, 5).forEach((entry, index) => {
      actions.push({
        id: `thanhtoan_review_${entry.id}`,
        label: `🔗 Gán ${entry.id}`,
        command: `/thanhtoan --review ${session.sessionId} ${entry.id}`,
        row: `review-${Math.floor(index / 2)}`,
      });
      actions.push({
        id: `thanhtoan_dismiss_${entry.id}`,
        label: `❌ Bỏ ${entry.id}`,
        command: `/thanhtoan --dismiss ${session.sessionId} ${entry.id}`,
        row: `review-${Math.floor(index / 2)}`,
      });
    });

    if (pending.length > 5) {
      actions.push({
        id: 'thanhtoan_reviews',
        label: `📋 Khoản khác (${pending.length})`,
        command: `/thanhtoan --reviews ${session.sessionId} 1`,
        row: 'manage',
      });
    }

    actions.push(
      {
        id: 'thanhtoan_start',
        label: '🔄 Bắt đầu / làm mới',
        command: session.active
          ? `/thanhtoan --start ${session.sessionId}`
          : '/thanhtoan --start',
        row: 'manage',
      },
      {
        id: 'thanhtoan_post',
        label: '📣 Đăng checklist',
        command: `/thanhtoan --post ${session.sessionId}`,
        row: 'manage',
      }
    );
  }

  return actions;
}

function createReviewReply(session, reviewId, isAdmin) {
  const review = (session.review || []).find(
    entry => entry.id === reviewId && entry.status === 'pending'
  );

  if (!review) {
    return createTextResult(THANHTOAN_MESSAGES.reviewNotFound);
  }

  const actions = (session.players || [])
    .filter(player => player.status !== 'paid')
    .map((player, index) => ({
      id: `thanhtoan_assign_${review.id}_${player.key}`,
      label: `${player.team === 'HOME' ? '⚪' : '⚫'} ${shortName(player.name)}`,
      command: `/thanhtoan --assign ${session.sessionId} ${review.id} ${player.key}`,
      row: `assign-${Math.floor(index / 2)}`,
    }));
  actions.push({
    id: `thanhtoan_dismiss_${review.id}`,
    label: '❌ Bỏ qua khoản này',
    command: `/thanhtoan --dismiss ${session.sessionId} ${review.id}`,
  });

  return createTextResult(
    [
      `⚠️ Chuyển khoản ${Number(review.amount).toLocaleString('vi-VN')} VND`,
      `Nội dung: ${review.memo || '—'}`,
      '',
      'Chọn cầu thủ để gán:',
    ].join('\n'),
    isAdmin ? actions : []
  );
}

function createReviewListReply(session, page) {
  const pending = (session.review || []).filter(
    entry => entry.status === 'pending'
  );
  const totalPages = Math.max(1, Math.ceil(pending.length / 5));
  const currentPage = Math.min(page, totalPages);
  const actions = [];

  pending
    .slice((currentPage - 1) * 5, currentPage * 5)
    .forEach((entry, index) => {
      actions.push({
        id: `thanhtoan_review_${entry.id}`,
        label: `🔗 Gán ${entry.id}`,
        command: `/thanhtoan --review ${session.sessionId} ${entry.id}`,
        row: `review-${Math.floor(index / 2)}`,
      });
      actions.push({
        id: `thanhtoan_dismiss_${entry.id}`,
        label: `❌ Bỏ ${entry.id}`,
        command: `/thanhtoan --dismiss ${session.sessionId} ${entry.id}`,
        row: `review-${Math.floor(index / 2)}`,
      });
    });

  if (currentPage > 1) {
    actions.push({
      id: 'thanhtoan_reviews_prev',
      label: '⬅️ Trước',
      command: `/thanhtoan --reviews ${session.sessionId} ${currentPage - 1}`,
      row: 'page',
    });
  }
  if (currentPage < totalPages) {
    actions.push({
      id: 'thanhtoan_reviews_next',
      label: 'Tiếp ➡️',
      command: `/thanhtoan --reviews ${session.sessionId} ${currentPage + 1}`,
      row: 'page',
    });
  }
  actions.push({
    id: 'thanhtoan_back',
    label: '◀️ Quay lại',
    command: '/thanhtoan',
  });

  return createTextResult(
    [
      `⚠️ Khoản chờ xử lý (${currentPage}/${totalPages})`,
      '',
      ...pending
        .slice((currentPage - 1) * 5, currentPage * 5)
        .map(
          entry =>
            `• ${entry.id}: ${Number(entry.amount).toLocaleString(
              'vi-VN'
            )} VND — ${entry.memo || '—'}`
        ),
    ].join('\n'),
    actions
  );
}

function createThanhtoanReply(outcome, authorization = {}) {
  const isAdmin = authorization.isAdmin === true;

  if (outcome.code === 'PERMISSION_DENIED') {
    return createTextResult(THANHTOAN_MESSAGES.permissionDenied);
  }

  if (outcome.code === 'INVALID_REQUEST') {
    return createTextResult(THANHTOAN_MESSAGES.usage);
  }

  if (outcome.code === 'STALE_SESSION') {
    return createTextResult(THANHTOAN_MESSAGES.staleSession);
  }

  if (outcome.code === 'PAYMENT_UNAVAILABLE') {
    return createTextResult(THANHTOAN_MESSAGES.unavailable);
  }

  if (outcome.code === 'NO_FEE_ROWS') {
    return createTextResult(THANHTOAN_MESSAGES.noFees);
  }

  if (outcome.code === 'PLAYER_NOT_FOUND') {
    return createTextResult(THANHTOAN_MESSAGES.playerNotFound);
  }

  if (outcome.code === 'REVIEW_NOT_FOUND') {
    return createTextResult(THANHTOAN_MESSAGES.reviewNotFound);
  }

  if (outcome.request?.kind === 'reviews') {
    return createReviewListReply(outcome.session, outcome.request.page || 1);
  }

  if (outcome.request?.kind === 'review') {
    return createReviewReply(
      outcome.session,
      outcome.request.reviewId,
      isAdmin
    );
  }

  if (!outcome.session || !Array.isArray(outcome.session.players)) {
    return createTextResult(
      THANHTOAN_MESSAGES.noSession,
      isAdmin
        ? [
            {
              id: 'thanhtoan_start',
              label: '▶️ Bắt đầu phiên',
              command: '/thanhtoan --start',
            },
          ]
        : []
    );
  }

  const page = outcome.request?.page || 1;
  const prefix = outcome.message ? `${outcome.message}\n\n` : '';

  return createTextResult(
    `${prefix}${buildPaymentChecklistText(outcome.session)}`,
    createPageActions(outcome.session, page, isAdmin)
  );
}

function createThanhtoanCommand({ paymentClient } = {}) {
  async function fetchSession() {
    if (!paymentClient || typeof paymentClient.getSession !== 'function') {
      throw new Error('Payment client is not configured.');
    }
    return paymentClient.getSession();
  }

  return createCommandDefinition({
    name: 'thanhtoan',
    aliases: [],
    instruction: {
      usage: '/thanhtoan',
      description: 'Track player payments for the current match',
      permission: 'player',
    },
    needsAdminFlag: true,
    resolvePermission: context =>
      context.args.length === 0 ||
      String(context.args[0]).toLowerCase() === '--page'
        ? 'player'
        : 'admin',
    stateKeys: [],
    condition: async context => {
      const request = parseThanhtoanRequest(context.args);
      return request
        ? { ok: true, request }
        : { ok: false, code: 'INVALID_REQUEST' };
    },
    action: async (context, state, condition) => {
      const request = condition.request;

      try {
        if (request.kind === 'start') {
          const result = await paymentClient.start({
            sessionId: request.sessionId,
          });
          if (!result?.ok) {
            return {
              changed: false,
              code: result?.error || 'PAYMENT_UNAVAILABLE',
            };
          }
          return {
            changed: false,
            code: 'PAYMENT_STARTED',
            request,
            session: result.session,
            message: THANHTOAN_MESSAGES.started,
          };
        }

        if (request.kind === 'reviews') {
          const session = await fetchSession();
          if (!session) {
            return { changed: false, code: 'NO_SESSION', request };
          }
          if (session.sessionId !== request.sessionId) {
            return { changed: false, code: 'STALE_SESSION', request };
          }
          return {
            changed: false,
            code: 'PAYMENT_REVIEWS',
            request,
            session,
          };
        }

        if (request.kind === 'mark') {
          const result = await paymentClient.mark(
            request.sessionId,
            request.playerKey,
            request.paid
          );
          if (!result?.ok) {
            return {
              changed: false,
              code: result?.error || 'PLAYER_NOT_FOUND',
            };
          }
          return {
            changed: false,
            code: 'PAYMENT_MARKED',
            request,
            session: result.session,
            message: request.paid
              ? THANHTOAN_MESSAGES.markedPaid
              : THANHTOAN_MESSAGES.markedUnpaid,
          };
        }

        if (request.kind === 'assign') {
          const result = await paymentClient.assign(
            request.sessionId,
            request.reviewId,
            request.playerKey
          );
          if (!result?.ok) {
            return {
              changed: false,
              code: result?.error || 'REVIEW_NOT_FOUND',
            };
          }
          return {
            changed: false,
            code: 'PAYMENT_ASSIGNED',
            request: { kind: 'view', page: 1 },
            session: result.session,
            message: THANHTOAN_MESSAGES.assigned,
          };
        }

        if (request.kind === 'dismiss') {
          const result = await paymentClient.dismiss(
            request.sessionId,
            request.reviewId
          );
          if (!result?.ok) {
            return {
              changed: false,
              code: result?.error || 'REVIEW_NOT_FOUND',
            };
          }
          return {
            changed: false,
            code: 'PAYMENT_DISMISSED',
            request: { kind: 'view', page: 1 },
            session: result.session,
            message: THANHTOAN_MESSAGES.dismissed,
          };
        }

        if (request.kind === 'post') {
          const result = await paymentClient.post(request.sessionId);
          if (!result?.ok) {
            return {
              changed: false,
              code: result?.error || 'PAYMENT_UNAVAILABLE',
            };
          }
          return {
            changed: false,
            code: 'PAYMENT_POSTED',
            request: { kind: 'view', page: 1 },
            session: result.session,
            message: THANHTOAN_MESSAGES.posted,
          };
        }

        const session = await fetchSession();
        if (
          request.kind === 'review' &&
          session &&
          session.sessionId !== request.sessionId
        ) {
          return { changed: false, code: 'STALE_SESSION', request };
        }
        return {
          changed: false,
          code: session ? 'PAYMENT_VIEW' : 'NO_SESSION',
          request,
          session,
        };
      } catch (error) {
        return { changed: false, code: 'PAYMENT_UNAVAILABLE', error };
      }
    },
    reply: async (outcome, context, state, authorization = {}) =>
      createThanhtoanReply(outcome, authorization),
  });
}

module.exports = {
  PAGE_SIZE,
  THANHTOAN_MESSAGES,
  createPageActions,
  createThanhtoanCommand,
  createThanhtoanReply,
  parseThanhtoanRequest,
  shortName,
};

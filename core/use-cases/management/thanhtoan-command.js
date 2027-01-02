const {
  createCommandDefinition,
} = require('../../contracts/command-definition');
const {
  createPhotoResult,
  createTextResult,
} = require('../../contracts/command-result');
const {
  buildFeeRowsFromState,
  buildPaymentChecklistText,
  buildQrRosterFromState,
  isCompletedPaymentRoster,
  isPaymentSessionCurrent,
} = require('./payment-session');

const PAGE_SIZE = 8;
const FEE_STATE_KEYS = Object.freeze([
  'customFees',
  'tiensan',
  'tiennuoc',
  'teamThua',
  'teamA',
  'teamB',
  'team3A',
  'team3B',
  'team3C',
]);
const QR_STATE_KEYS = Object.freeze([
  ...FEE_STATE_KEYS,
  'paymentSession',
  'completedPaymentMarker',
]);
const THANHTOAN_MESSAGES = Object.freeze({
  usage:
    '⚠️ Dùng /thanhtoan, /thanhtoan done, /thanhtoan --page N hoặc thao tác admin trên menu.',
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
  qrPicker: '📲 Chọn đúng tên của bạn để lấy mã QR đóng tiền:',
  qrNoTeam: '⚠️ Chưa chia team. Dùng /chiateam để chia team trước.',
  qrNoFee: '⚠️ Chưa có tiền sân. Dùng /tiensan để nhập tiền sân trước.',
  qrThreeTeam:
    '⚠️ Chưa hỗ trợ QR cho 3 team. Dùng /chiateam 2 hoặc /chiatien để kiểm tra.',
  qrNoPlayers: '⚠️ Không tìm thấy cầu thủ trong team hiện tại.',
  qrStale: '⚠️ Danh sách team đã thay đổi. Dùng /thanhtoan qr để tải lại.',
  qrSessionOutdated:
    '⚠️ Phiên thanh toán đã lệch với team/phí hiện tại. Nhờ admin bấm 💰 Cập nhật tiền mới trong /thanhtoan rồi thử lại.',
  qrCompleted:
    '✅ Danh sách thanh toán của đội này đã hoàn tất và lưu DB. Admin chỉ cần bắt đầu phiên mới khi có trận mới.',
  qrPlayerMissing: '⚠️ Không tìm thấy cầu thủ đã chọn. Hãy chọn lại.',
  qrUnavailable: '❌ Không thể tạo mã QR lúc này. Vui lòng thử lại.',
  qrBankMissing:
    '⚠️ Chưa cấu hình tài khoản nhận tiền. Nhờ admin kiểm tra payment_accounts hoặc .env.',
  qrBankInvalid:
    '⚠️ Cấu hình tài khoản nhận tiền không hợp lệ. Nhờ admin kiểm tra lại.',
  qrNoteUnresolved:
    '⚠️ Chưa tạo được nội dung chuyển khoản duy nhất cho cầu thủ này.',
  qrPaid: '✅ {name} đã đóng đủ {amount}đ rồi!',
  completed:
    '✅ Đã hoàn tất danh sách thanh toán và lưu vào DB. Danh sách đang hoạt động đã được đóng.',
  unpaidRemaining:
    '⚠️ Còn {count} người chưa đóng đủ. Chỉ có thể hoàn tất khi tất cả đã thanh toán.',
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

  if (action === 'qr') {
    if (args.length === 1) {
      return { kind: 'qr-picker', page: 1 };
    }

    if (
      args.length === 3 &&
      /^[0-9a-f]{8}$/.test(String(args[1])) &&
      Number(args[2]) > 0 &&
      Number.isInteger(Number(args[2]))
    ) {
      return {
        kind: 'qr-picker',
        fingerprint: args[1],
        page: Number(args[2]),
      };
    }

    if (
      args.length === 4 &&
      args[1] === 'pick' &&
      /^[0-9a-f]{8}$/.test(String(args[2])) &&
      /^[pq][a-z0-9]{1,12}$/.test(String(args[3]))
    ) {
      return {
        kind: 'qr-player',
        fingerprint: args[2],
        playerKey: args[3],
      };
    }

    return null;
  }

  if (action === 'done' || action === '--done') {
    if (args.length === 1) return { kind: 'done', sessionId: null };
    return args.length === 2 && isSessionId(args[1])
      ? { kind: 'done', sessionId: args[1] }
      : null;
  }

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

function createPageActions(
  session,
  page,
  isAdmin,
  { hasFeeRows = false } = {}
) {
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

  const allPaid =
    players.length > 0 && players.every(player => player.status === 'paid');
  if (isAdmin && session.active !== false && allPaid) {
    actions.push({
      id: 'thanhtoan_done',
      label: '✅ Hoàn tất (Lưu DB)',
      command: `/thanhtoan --done ${session.sessionId}`,
      row: 'done',
    });
  }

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

  actions.push({
    id: 'thanhtoan_qr',
    label: '📲 Lấy QR đóng tiền',
    command: '/thanhtoan qr',
    row: 'qr',
  });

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
        row: 'reviews-more',
      });
    }

    if (session.active !== false) {
      actions.push({
        id: 'thanhtoan_reload',
        label: '🔄 Làm mới',
        command: `/thanhtoan --page ${currentPage}`,
        row: 'manage',
      });
      if (hasFeeRows) {
        actions.push({
          id: 'thanhtoan_start',
          label: '💰 Cập nhật tiền mới',
          command: `/thanhtoan --start ${session.sessionId}`,
          row: 'recalc',
        });
      }
    } else {
      actions.push({
        id: 'thanhtoan_start',
        label: '▶️ Bắt đầu phiên',
        command: '/thanhtoan --start',
        row: 'manage',
      });
    }
  }

  actions.push({
    id: 'thanhtoan_hub_back',
    label: '◀️ Quay lại',
    command: '/hub venue',
  });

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
  actions.push(
    {
      id: `thanhtoan_dismiss_${review.id}`,
      label: '❌ Bỏ qua khoản này',
      command: `/thanhtoan --dismiss ${session.sessionId} ${review.id}`,
    },
    {
      id: 'thanhtoan_back',
      label: '◀️ Quay lại',
      command: '/thanhtoan',
    }
  );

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

function compactAmount(value) {
  const amount = Number(value) || 0;
  if (amount >= 1000) return `${Math.round(amount / 1000)}k`;
  return String(amount);
}

function getQrGate(state) {
  const twoTeams =
    (Array.isArray(state.teamA) ? state.teamA.length : 0) +
    (Array.isArray(state.teamB) ? state.teamB.length : 0);
  const threeTeams = ['team3A', 'team3B', 'team3C'].reduce(
    (total, key) => total + (Array.isArray(state[key]) ? state[key].length : 0),
    0
  );

  const activeSession =
    state.paymentSession &&
    state.paymentSession.active !== false &&
    Array.isArray(state.paymentSession.players) &&
    state.paymentSession.players.length > 0;

  if (activeSession) {
    if (threeTeams > 0) return { code: 'QR_THREE_TEAM' };
    if (twoTeams === 0) return null;
    if (!(Number(state.tiensan) > 0)) return { code: 'QR_NO_FEE' };
    return null;
  }

  if (twoTeams + threeTeams === 0) {
    return { code: 'QR_NO_TEAM' };
  }
  if (!(Number(state.tiensan) > 0)) {
    return { code: 'QR_NO_FEE' };
  }
  if (threeTeams > 0) {
    return { code: 'QR_THREE_TEAM' };
  }
  return null;
}

function createQrPickerReply(roster, page = 1) {
  const totalPages = Math.max(1, Math.ceil(roster.players.length / PAGE_SIZE));
  const currentPage = Math.min(page, totalPages);
  const players = roster.players.slice(
    (currentPage - 1) * PAGE_SIZE,
    currentPage * PAGE_SIZE
  );
  const actions = players.map((player, index) => {
    const paid = player.remaining <= 0;
    const icon = paid ? '✅' : player.team === 'HOME' ? '⚪' : '⚫';
    const amount = paid ? '' : ` ${compactAmount(player.remaining)}`;
    return {
      id: `qr_pick_${player.key}`,
      label: `${icon} ${shortName(player.name)}${amount}`,
      command: `/thanhtoan qr pick ${roster.fingerprint} ${player.key}`,
      row: `qr-${Math.floor(index / 2)}`,
    };
  });

  if (currentPage > 1) {
    actions.push({
      id: 'qr_prev',
      label: '⬅️ Trước',
      command: `/thanhtoan qr ${roster.fingerprint} ${currentPage - 1}`,
      row: 'page',
    });
  }
  if (currentPage < totalPages) {
    actions.push({
      id: 'qr_next',
      label: 'Tiếp ➡️',
      command: `/thanhtoan qr ${roster.fingerprint} ${currentPage + 1}`,
      row: 'page',
    });
  }
  actions.push({
    id: 'qr_back',
    label: '◀️ Quay lại',
    command: '/thanhtoan',
  });

  return createTextResult(
    [
      THANHTOAN_MESSAGES.qrPicker,
      `Trang ${currentPage}/${totalPages}`,
      '✅ đã đóng đủ • ⚪ HOME • ⚫ AWAY',
    ].join('\n'),
    actions
  );
}

function createThanhtoanReply(outcome, authorization = {}, state = {}) {
  const isAdmin = authorization.isAdmin === true;

  if (outcome.code === 'PERMISSION_DENIED') {
    return createTextResult(THANHTOAN_MESSAGES.permissionDenied);
  }

  if (outcome.code === 'QR_NO_TEAM') {
    return createTextResult(THANHTOAN_MESSAGES.qrNoTeam);
  }

  if (outcome.code === 'QR_NO_FEE') {
    return createTextResult(THANHTOAN_MESSAGES.qrNoFee);
  }

  if (outcome.code === 'QR_THREE_TEAM') {
    return createTextResult(THANHTOAN_MESSAGES.qrThreeTeam);
  }

  if (outcome.code === 'QR_NO_PLAYERS') {
    return createTextResult(THANHTOAN_MESSAGES.qrNoPlayers);
  }

  if (outcome.code === 'QR_SESSION_OUTDATED') {
    return createTextResult(THANHTOAN_MESSAGES.qrSessionOutdated);
  }

  if (outcome.code === 'QR_COMPLETED') {
    return createTextResult(THANHTOAN_MESSAGES.qrCompleted);
  }

  if (outcome.code === 'QR_STALE') {
    return createTextResult(THANHTOAN_MESSAGES.qrStale, [
      {
        id: 'qr_refresh',
        label: '📲 Chọn lại',
        command: '/thanhtoan qr',
      },
    ]);
  }

  if (outcome.code === 'QR_PLAYER_MISSING') {
    return createTextResult(THANHTOAN_MESSAGES.qrPlayerMissing, [
      {
        id: 'qr_refresh',
        label: '📲 Chọn lại',
        command: '/thanhtoan qr',
      },
    ]);
  }

  if (outcome.code === 'QR_BANK_MISSING') {
    return createTextResult(THANHTOAN_MESSAGES.qrBankMissing);
  }

  if (outcome.code === 'QR_BANK_INVALID') {
    return createTextResult(THANHTOAN_MESSAGES.qrBankInvalid);
  }

  if (outcome.code === 'QR_NOTE_UNRESOLVED') {
    return createTextResult(THANHTOAN_MESSAGES.qrNoteUnresolved);
  }

  if (outcome.code === 'QR_UNAVAILABLE') {
    return createTextResult(THANHTOAN_MESSAGES.qrUnavailable);
  }

  if (outcome.code === 'QR_ALREADY_PAID') {
    return createTextResult(
      THANHTOAN_MESSAGES.qrPaid
        .replace('{name}', outcome.player.name)
        .replace(
          '{amount}',
          Number(outcome.player.expectedAmount).toLocaleString('vi-VN')
        ),
      [
        {
          id: 'qr_other',
          label: '◀️ Chọn người khác',
          command: '/thanhtoan qr',
        },
        {
          id: 'qr_list',
          label: '💳 Xem danh sách',
          command: '/thanhtoan',
        },
      ]
    );
  }

  if (outcome.code === 'QR_PICKER') {
    return createQrPickerReply(outcome.roster, outcome.request?.page || 1);
  }

  if (outcome.code === 'QR_CARD') {
    const photoBuffer = outcome.qr.qrImageBase64
      ? Buffer.from(outcome.qr.qrImageBase64, 'base64')
      : null;
    return createPhotoResult(
      outcome.qr.caption,
      null,
      [
        {
          id: 'qr_other',
          label: '◀️ Chọn người khác',
          command: '/thanhtoan qr',
          row: 'qr',
        },
        {
          id: 'qr_list',
          label: '💳 Xem danh sách',
          command: '/thanhtoan',
          row: 'qr',
        },
      ],
      {
        photoFallback: true,
        photoBuffer,
        photoFilename: outcome.qr.filename || 'vietqr.png',
        photoContentType: outcome.qr.contentType || 'image/png',
      }
    );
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

  if (outcome.code === 'PAYMENT_COMPLETED') {
    return createTextResult(THANHTOAN_MESSAGES.completed, [
      {
        id: 'thanhtoan_back',
        label: '💳 Xem thanh toán',
        command: '/thanhtoan',
      },
    ]);
  }

  if (outcome.code === 'PAYMENT_UNPAID') {
    return createTextResult(
      THANHTOAN_MESSAGES.unpaidRemaining.replace(
        '{count}',
        String(outcome.unpaidCount || 0)
      )
    );
  }

  if (outcome.code === 'NO_FEE_ROWS') {
    return createTextResult(THANHTOAN_MESSAGES.noFees);
  }

  if (outcome.code === 'NO_PLAYERS') {
    return createTextResult(THANHTOAN_MESSAGES.noPlayers);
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
    return createTextResult(THANHTOAN_MESSAGES.noSession, [
      {
        id: 'thanhtoan_qr',
        label: '📲 Lấy QR đóng tiền',
        command: '/thanhtoan qr',
      },
      ...(isAdmin
        ? [
            {
              id: 'thanhtoan_start',
              label: '▶️ Bắt đầu phiên',
              command: '/thanhtoan --start',
            },
          ]
        : []),
      {
        id: 'thanhtoan_hub_back',
        label: '◀️ Quay lại',
        command: '/hub venue',
      },
    ]);
  }

  const page = outcome.request?.page || 1;
  const prefix = outcome.message ? `${outcome.message}\n\n` : '';
  const feeRows = buildFeeRowsFromState(state);
  const hasFeeRows = Array.isArray(feeRows) && feeRows.length > 0;

  return createTextResult(
    `${prefix}${buildPaymentChecklistText(outcome.session)}`,
    createPageActions(outcome.session, page, isAdmin, { hasFeeRows })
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
    resolvePermission: context => {
      const action = String(context.args[0] || '').toLowerCase();
      return context.args.length === 0 || action === '--page' || action === 'qr'
        ? 'player'
        : 'admin';
    },
    stateKeys: [],
    resolveStateKeys: context => {
      const action = String(context.args[0] || '').toLowerCase();
      if (action === 'qr') return QR_STATE_KEYS;
      if (action === '' || action === '--page') return FEE_STATE_KEYS;
      return [];
    },
    condition: async context => {
      const request = parseThanhtoanRequest(context.args);
      return request
        ? { ok: true, request }
        : { ok: false, code: 'INVALID_REQUEST' };
    },
    action: async (context, state, condition) => {
      const request = condition.request;

      try {
        if (request.kind === 'qr-picker' || request.kind === 'qr-player') {
          // An early payment leaves an inactive, review-only session. It must
          // not count as an outdated payment list.
          const hasActiveSession =
            state?.paymentSession != null &&
            state.paymentSession.active !== false;

          if (
            !hasActiveSession &&
            isCompletedPaymentRoster({ ...state, paymentSession: null })
          ) {
            return {
              changed: false,
              code: 'QR_COMPLETED',
              request,
            };
          }

          const gate = getQrGate(state || {});
          if (gate) return { changed: false, code: gate.code, request };

          if (
            hasActiveSession &&
            !isPaymentSessionCurrent(state.paymentSession, state)
          ) {
            return {
              changed: false,
              code: 'QR_SESSION_OUTDATED',
              request,
            };
          }

          const roster = buildQrRosterFromState(state || {});
          if (roster.players.length === 0) {
            return { changed: false, code: 'QR_NO_PLAYERS', request };
          }
          if (
            request.fingerprint &&
            request.fingerprint !== roster.fingerprint
          ) {
            return { changed: false, code: 'QR_STALE', request };
          }

          if (request.kind === 'qr-picker') {
            return {
              changed: false,
              code: 'QR_PICKER',
              request,
              roster,
            };
          }

          const player = roster.players.find(
            entry => entry.key === request.playerKey
          );
          if (!player) {
            return {
              changed: false,
              code: 'QR_PLAYER_MISSING',
              request,
            };
          }

          if (!paymentClient || typeof paymentClient.qr !== 'function') {
            return { changed: false, code: 'QR_UNAVAILABLE', request };
          }

          const result = await paymentClient.qr({
            rosterFingerprint: roster.fingerprint,
            playerKey: player.key,
            sessionId: roster.sessionId,
          });

          if (result?.alreadyPaid) {
            return {
              changed: false,
              code: 'QR_ALREADY_PAID',
              player: result.player || player,
            };
          }
          if (!result?.ok || !result.qr) {
            const codeMap = {
              STALE_ROSTER: 'QR_STALE',
              PLAYER_NOT_FOUND: 'QR_PLAYER_MISSING',
              BANK_CONFIG_MISSING: 'QR_BANK_MISSING',
              BANK_CONFIG_INVALID: 'QR_BANK_INVALID',
              TRANSFER_NOTE_UNRESOLVED: 'QR_NOTE_UNRESOLVED',
              SESSION_OUTDATED: 'QR_SESSION_OUTDATED',
              SESSION_COMPLETED: 'QR_COMPLETED',
              THREE_TEAM_UNSUPPORTED: 'QR_THREE_TEAM',
              QR_IMAGE_FAILED: 'QR_UNAVAILABLE',
            };
            return {
              changed: false,
              code: codeMap[result?.error] || 'QR_UNAVAILABLE',
              request,
            };
          }
          return {
            changed: false,
            code: 'QR_CARD',
            request,
            qr: result.qr,
          };
        }

        if (request.kind === 'done') {
          if (!paymentClient || typeof paymentClient.complete !== 'function') {
            return { changed: false, code: 'PAYMENT_UNAVAILABLE', request };
          }
          const result = await paymentClient.complete(request.sessionId);
          if (!result?.ok) {
            if (result?.error === 'UNPAID_PLAYERS_REMAINING') {
              return {
                changed: false,
                code: 'PAYMENT_UNPAID',
                request,
                unpaidCount: Number(result.data?.unpaidCount) || 0,
              };
            }
            return {
              changed: false,
              code: result?.error || 'PAYMENT_UNAVAILABLE',
            };
          }
          return {
            changed: false,
            code: 'PAYMENT_COMPLETED',
            request,
            session: null,
            archived: result.archived,
          };
        }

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
      createThanhtoanReply(outcome, authorization, state),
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

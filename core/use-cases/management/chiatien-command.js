const {
  createCommandDefinition,
} = require('../../contracts/command-definition');
const { createTextResult } = require('../../contracts/command-result');
const {
  buildDetailedSplitSegments,
  buildSimpleSplitMessage,
  formatMoney,
  normalizeFeeState,
} = require('./fee-view');
const {
  buildSimpleFeeRows,
  buildTwoTeamFeeRows,
  calculateTwoTeamFee,
  feeRowsFromBreakdown,
  roundUpFee,
} = require('./two-team-fee');

const CHIATIEN_MESSAGES = Object.freeze({
  usage: '⚠️ Dùng /chiatien không kèm tham số.',
  noFee: '💸 Bạn chưa thêm tiền sân. Dùng /tiensan [số tiền] trước.',
  noMembers: '⚠️ Không có thành viên nào trong team để chia tiền.',
  threeTeamUnsupported:
    '⚠️ Chưa hỗ trợ chia tiền cho 3 team. Tính năng này sẽ được bổ sung sau.',
  loadError: '❌ Không thể tải dữ liệu chia tiền hiện tại từ API.',
  permissionDenied: '⛔ Chỉ admin mới có quyền dùng thao tác này.',
});

const createDefaultResult = text =>
  createTextResult(text, [], { channel: 'default' });
const paymentActions = Object.freeze([
  Object.freeze({
    id: 'chiatien_payment',
    label: '💳 Ghi nhận thanh toán',
    command: '/thanhtoan',
    row: 'pay',
  }),
  Object.freeze({
    id: 'chiatien_qr',
    label: '📲 Lấy QR đóng tiền',
    command: '/thanhtoan qr',
    row: 'pay',
  }),
]);
const zaloAction = Object.freeze({
  id: 'chiatien_zalo',
  label: '📣 Gửi Zalo',
  command: '/chiatien zalo',
  row: 'zalo',
});
const createAnnouncementResult = (text, extraActions = []) =>
  createTextResult(text, [...paymentActions, ...extraActions], {
    channel: 'announcement',
    replaceSource: true,
  });
function createDetailedFeeRows(breakdown) {
  return feeRowsFromBreakdown(breakdown, 'amount');
}

function createSimpleFeeRows(feeState, amount) {
  return buildSimpleFeeRows(feeState, amount, 'amount');
}

function normalizePlayerName(name) {
  return String(name ?? '')
    .replace(/\s+/g, ' ')
    .trim();
}

function formatTeamFeeRows(rows, team) {
  const members = rows.filter(row => row.team === team);
  return [
    `${team === 'HOME' ? '⚪' : '⚫'} ${team} (${members.length} người):`,
    ...members.map(
      row =>
        `• ${normalizePlayerName(row.name)}: ${formatMoney(row.amount)} VND`
    ),
  ].join('\n');
}

function buildFeePreview(outcome) {
  const { breakdown, feeRows, tiensan, tiennuoc } = outcome;
  const totalMembers = breakdown?.totalMembers ?? outcome.totalMembers;
  const lines = [
    '💸 Xem trước chia tiền',
    `Tiền sân: ${formatMoney(tiensan)} VND`,
    `Tiền nước: ${formatMoney(tiennuoc)} VND${breakdown ? '' : ' (chưa tính vào phí)'}`,
    ...(outcome.customFeeLines || []).map(line => `➕ ${line}`),
    `Số người: ${totalMembers}`,
    '',
  ];
  lines.push(
    formatTeamFeeRows(feeRows, 'HOME'),
    '',
    formatTeamFeeRows(feeRows, 'AWAY')
  );
  return lines.join('\n');
}

const ZALO_SEND_ERROR_NOTE = '⚠️ Zalo: chưa gửi được thông báo.';

function formatZaloStatusNote(result) {
  if (!result) {
    return null;
  }

  if (result.code === 'NO_SUBSCRIBERS') {
    return 'ℹ️ Zalo: chưa có người đăng ký nhận thông báo.';
  }

  if (result.code === 'FINISHED' && result.summary) {
    const { sent, total, failed, uncertain } = result.summary;

    if (failed === 0 && uncertain === 0 && !result.stopReason) {
      return `📣 Zalo: đã gửi đến ${sent}/${total} người đăng ký.`;
    }

    return `⚠️ Zalo: đã gửi ${sent}/${total} người đăng ký (một phần chưa gửi được).`;
  }

  return ZALO_SEND_ERROR_NOTE;
}

// Trying again is safe only when Zalo stopped before sending anything.
function canRetryZalo(result) {
  return (
    result != null &&
    !['FINISHED', 'PROGRESS_UNAVAILABLE'].includes(result.code)
  );
}

function createChiatienCommand({ onFeeCalculated } = {}) {
  if (onFeeCalculated !== undefined && typeof onFeeCalculated !== 'function') {
    throw new TypeError('Chiatien fee handler must be a function.');
  }

  let activeSend = null;

  async function send(message, outcome, context) {
    try {
      const result = await onFeeCalculated({ message, outcome, context });
      return {
        message,
        note: formatZaloStatusNote(result),
        retry: canRetryZalo(result),
      };
    } catch {
      return { message, note: ZALO_SEND_ERROR_NOTE, retry: false };
    }
  }

  // Taps made while a send is running share it, so nobody gets it twice.
  function sendOnce(message, outcome, context) {
    activeSend ??= send(message, outcome, context).finally(() => {
      activeSend = null;
    });
    return activeSend;
  }

  return createCommandDefinition({
    name: 'chiatien',
    aliases: [],
    needsAdminFlag: true,
    instruction: {
      usage: '/chiatien',
      description: 'Preview each player’s fee',
      permission: 'player',
    },
    resolvePermission: context =>
      context.args[0] === 'zalo' ? 'admin' : 'player',
    stateKeys: [
      'customFees',
      'tiensan',
      'tiennuoc',
      'teamThua',
      'teamA',
      'teamB',
      'team3A',
      'team3B',
      'team3C',
    ],
    condition: async (context, state) => {
      const isZaloSend =
        context.args.length === 1 && context.args[0] === 'zalo';
      if (context.args.length > 0 && !isZaloSend) {
        return { ok: false, code: 'INVALID_ARGUMENTS' };
      }

      const feeState = normalizeFeeState(state);

      return feeState
        ? { ok: true, feeState }
        : { ok: false, code: 'INVALID_FEE_STATE' };
    },
    action: async (context, state, condition) => {
      const feeState = condition.feeState;

      if (feeState.tiensan === 0) {
        return { changed: false, code: 'MISSING_VENUE_FEE' };
      }

      const totalMembers = feeState.teamA.length + feeState.teamB.length;

      if (totalMembers === 0) {
        const hasThreeTeams =
          feeState.team3A.length +
            feeState.team3B.length +
            feeState.team3C.length >
          0;

        return {
          changed: false,
          code: hasThreeTeams ? 'THREE_TEAM_UNSUPPORTED' : 'NO_MEMBERS',
        };
      }

      const breakdown = calculateTwoTeamFee({
        tiensan: feeState.tiensan,
        tiennuoc: feeState.tiennuoc,
        teamThua: feeState.teamThua,
        teamA: feeState.teamA,
        teamB: feeState.teamB,
      });

      if (breakdown) {
        return {
          changed: false,
          code: 'DETAILED_SPLIT',
          tiensan: feeState.tiensan,
          tiennuoc: feeState.tiennuoc,
          customFeeLines: feeState.customFeeLines,
          breakdown,
          feeRows: buildTwoTeamFeeRows(feeState, {
            breakdown,
            amountKey: 'amount',
          }),
        };
      }

      const perMember = roundUpFee(feeState.tiensan / totalMembers);
      return {
        changed: false,
        code: 'SIMPLE_SPLIT',
        tiensan: feeState.tiensan,
        tiennuoc: feeState.tiennuoc,
        totalMembers,
        perMember,
        customFeeLines: feeState.customFeeLines,
        feeRows: buildTwoTeamFeeRows(feeState, {
          breakdown: null,
          amountKey: 'amount',
        }),
      };
    },
    reply: async (outcome, context, state, authorization = {}) => {
      if (outcome.code === 'PERMISSION_DENIED') {
        return createTextResult(CHIATIEN_MESSAGES.permissionDenied);
      }

      if (outcome.code === 'INVALID_ARGUMENTS') {
        return createDefaultResult(CHIATIEN_MESSAGES.usage);
      }

      if (
        outcome.code === 'STATE_LOAD_FAILED' ||
        outcome.code === 'INVALID_FEE_STATE'
      ) {
        return createDefaultResult(CHIATIEN_MESSAGES.loadError);
      }

      if (outcome.code === 'MISSING_VENUE_FEE') {
        return createDefaultResult(CHIATIEN_MESSAGES.noFee);
      }

      if (outcome.code === 'THREE_TEAM_UNSUPPORTED') {
        return createDefaultResult(CHIATIEN_MESSAGES.threeTeamUnsupported);
      }

      if (outcome.code === 'NO_MEMBERS') {
        return createDefaultResult(CHIATIEN_MESSAGES.noMembers);
      }

      if (
        outcome.code === 'DETAILED_SPLIT' ||
        outcome.code === 'SIMPLE_SPLIT'
      ) {
        const preview = buildFeePreview(outcome);

        const canSend =
          authorization?.isAdmin === true &&
          context?.actor?.platform === 'telegram' &&
          typeof onFeeCalculated === 'function';

        if (canSend && context.args?.[0] === 'zalo') {
          const sent = await sendOnce(preview, outcome, context);
          return createAnnouncementResult(
            sent.note ? `${sent.message}\n\n${sent.note}` : sent.message,
            sent.retry ? [zaloAction] : []
          );
        }

        if (canSend) return createAnnouncementResult(preview, [zaloAction]);

        return createAnnouncementResult(preview);
      }

      return createAnnouncementResult(buildSimpleSplitMessage(outcome));
    },
  });
}

module.exports = {
  CHIATIEN_MESSAGES,
  buildDetailedSplitSegments,
  buildSimpleSplitMessage,
  createDetailedFeeRows,
  createSimpleFeeRows,
  createChiatienCommand,
  formatMoney,
  normalizeFeeState,
};

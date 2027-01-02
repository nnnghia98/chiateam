const {
  createCommandDefinition,
} = require('../../contracts/command-definition');
const { createTextResult } = require('../../contracts/command-result');
const {
  assertAttendanceVoteController,
} = require('../../ports/attendance-vote-controller');

const RESET_STATE_KEYS = Object.freeze([
  'bench',
  'teamA',
  'teamB',
  'team3A',
  'team3B',
  'team3C',
  'manifest',
  'san',
  'tiensan',
  'tiennuoc',
  'teamThua',
  'customFees',
  'activeVote',
  'completedPaymentMarker',
]);

const RESET_CHANGES = Object.freeze({
  bench: Object.freeze([]),
  teamA: Object.freeze([]),
  teamB: Object.freeze([]),
  team3A: Object.freeze([]),
  team3B: Object.freeze([]),
  team3C: Object.freeze([]),
  manifest: null,
  san: null,
  tiensan: 0,
  tiennuoc: 0,
  teamThua: null,
  customFees: null,
  activeVote: null,
  completedPaymentMarker: null,
});

const RESET_MESSAGES = Object.freeze({
  usage: '⚠️ Dùng /reset, /reset confirm hoặc /reset cancel.',
  confirmation: '⚠️ Xác nhận reset toàn bộ dữ liệu trận vừa rồi?',
  cancelled: '✅ Đã hủy reset.',
  permissionDenied: '⛔ Chỉ admin mới có quyền reset dữ liệu.',
  success:
    '🔄 ĐÃ RESET DỮ LIỆU TRẬN VỪA RỒI\n\n' +
    'Đã xóa bench, team, manifest, sân, phí, kết quả và vote.\n' +
    'Danh sách thanh toán đang hoạt động được giữ nguyên; hoàn tất bằng /thanhtoan.',
  successCloseFailed:
    '🔄 Đã reset dữ liệu và giữ danh sách thanh toán, nhưng không thể đóng poll. Hãy đóng poll thủ công.',
  loadError: '❌ Không thể tải dữ liệu hiện tại từ API.',
  saveError: '❌ Không thể reset dữ liệu. Vui lòng thử lại.',
});

function cloneResetChanges() {
  return {
    ...RESET_CHANGES,
    bench: [],
    teamA: [],
    teamB: [],
    team3A: [],
    team3B: [],
    team3C: [],
  };
}

function createResetCommand({ voteController } = {}) {
  const controller = assertAttendanceVoteController(voteController);

  return createCommandDefinition({
    name: 'reset',
    aliases: [],
    instruction: {
      usage: '/reset',
      description: 'Reset all next-match state after a confirmation',
      permission: 'admin',
    },
    stateKeys: [],
    resolveStateKeys: context =>
      String(context.args[0] ?? '').toLowerCase() === 'confirm'
        ? RESET_STATE_KEYS
        : [],
    condition: async (context, state) => {
      if (context.args.length === 0) {
        return { ok: true, request: { kind: 'confirm-card' } };
      }

      if (context.args.length !== 1) {
        return { ok: false, code: 'INVALID_REQUEST' };
      }

      const action = String(context.args[0]).toLowerCase();

      if (action === 'cancel') {
        return { ok: true, request: { kind: 'cancel' } };
      }

      if (action !== 'confirm') {
        return { ok: false, code: 'INVALID_REQUEST' };
      }

      return {
        ok: true,
        request: { kind: 'confirm' },
        activeVote: state.activeVote ?? null,
      };
    },
    action: async (context, state, condition) => {
      if (condition.request.kind === 'confirm-card') {
        return { changed: false, code: 'RESET_CONFIRM' };
      }

      if (condition.request.kind === 'cancel') {
        return { changed: false, code: 'RESET_CANCELLED' };
      }

      return {
        changed: true,
        code: 'RESET_DONE',
        changes: cloneResetChanges(),
        afterSave: async () => {
          if (!condition.activeVote) return {};

          try {
            await controller.close(condition.activeVote, context);
            return {};
          } catch {
            return { code: 'RESET_DONE_CLOSE_FAILED' };
          }
        },
      };
    },
    reply: async outcome => {
      if (outcome.code === 'PERMISSION_DENIED') {
        return createTextResult(RESET_MESSAGES.permissionDenied);
      }

      if (outcome.code === 'INVALID_REQUEST') {
        return createTextResult(RESET_MESSAGES.usage);
      }

      if (outcome.code === 'RESET_CONFIRM') {
        return createTextResult(RESET_MESSAGES.confirmation, [
          {
            id: 'reset_confirm',
            label: '✅ Xác nhận Reset',
            command: '/reset confirm',
            row: 'reset',
          },
          {
            id: 'reset_cancel',
            label: '❌ Hủy',
            command: '/reset cancel',
            row: 'reset',
          },
          {
            id: 'reset_back',
            label: '◀️ Quay lại',
            command: '/hub admin',
          },
        ]);
      }

      if (outcome.code === 'RESET_CANCELLED') {
        return createTextResult(RESET_MESSAGES.cancelled, [
          {
            id: 'reset_back',
            label: '◀️ Quay lại',
            command: '/hub admin',
          },
        ]);
      }

      if (outcome.code === 'STATE_LOAD_FAILED') {
        return createTextResult(RESET_MESSAGES.loadError);
      }

      if (outcome.code === 'STATE_SAVE_FAILED') {
        return createTextResult(RESET_MESSAGES.saveError);
      }

      return createTextResult(
        outcome.code === 'RESET_DONE_CLOSE_FAILED'
          ? RESET_MESSAGES.successCloseFailed
          : RESET_MESSAGES.success,
        [],
        { channel: 'announcement', replaceSource: true, dismissSource: true }
      );
    },
  });
}

module.exports = {
  RESET_CHANGES,
  RESET_MESSAGES,
  RESET_STATE_KEYS,
  cloneResetChanges,
  createResetCommand,
};

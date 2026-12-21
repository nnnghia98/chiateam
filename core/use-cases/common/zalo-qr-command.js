const {
  createCommandDefinition,
} = require('../../contracts/command-definition');
const {
  createPhotoResult,
  createTextResult,
} = require('../../contracts/command-result');

const ZALO_QR_MESSAGES = Object.freeze({
  privateOnly:
    'Mở chat riêng với bot và nhắn "lấy mã QR" để lấy mã QR đóng tiền.',
  zaloOnly: 'Tính năng lấy mã QR chỉ dùng trong chat Zalo.',
  usage: 'Nhắn "lấy mã QR" hoặc kèm số thứ tự/tên (tối đa 64 ký tự).',
  unavailable: '❌ Chưa tạo được mã QR. Vui lòng thử lại sau ít phút.',
  notLinked:
    '⚠️ Không tìm thấy bạn trong đội hiện tại. Nhờ admin kiểm tra tên Zalo của bạn.',
  unpaidHeader:
    '⚠️ Không tìm thấy tên Zalo của bạn trong danh sách.\nTrả lời số thứ tự hoặc tên của bạn trong danh sách:',
  targetNotFoundHeader:
    '⚠️ Không tìm thấy người tương ứng.\nTrả lời số thứ tự hoặc tên trong danh sách chưa đóng:',
  allPaid: '✅ Tất cả mọi người trong phiên hiện tại đã đóng đủ rồi!',
  ambiguous:
    '⚠️ Tên Zalo của bạn trùng với nhiều người trong đội. Nhờ admin kiểm tra lại.',
  ambiguousHeader:
    '⚠️ Có nhiều người trùng tên. Trả lời số thứ tự hoặc tên của bạn trong danh sách:',
  sessionOutdated:
    '⚠️ Phiên thanh toán đã thay đổi. Nhờ admin cập nhật danh sách thanh toán rồi thử lại.',
  completed:
    '✅ Danh sách thanh toán của đội này đã hoàn tất và lưu DB. Không cần đóng lại.',
  noFees: '⚠️ Chưa có tiền sân. Nhờ admin nhập tiền sân trước.',
  threeTeams: '⚠️ Chưa hỗ trợ QR cho 3 team.',
  bankMissing: '⚠️ Chưa cấu hình tài khoản nhận tiền. Nhờ admin kiểm tra lại.',
  bankInvalid:
    '⚠️ Cấu hình tài khoản nhận tiền không hợp lệ. Nhờ admin kiểm tra lại.',
  imageFailed: '❌ Chưa tạo được ảnh QR. Vui lòng thử lại sau ít phút.',
  paid: '✅ Bạn đã đóng đủ {amount}đ rồi!',
});

function amountText(value) {
  return Number(value || 0).toLocaleString('vi-VN');
}

function formatSlotLines(entries) {
  return entries
    .map(entry => {
      const team = entry.team ? ` (${entry.team})` : '';
      const amount =
        entry.remaining > 0
          ? ` — ${amountText(entry.remaining)}đ`
          : ' — Đã đóng';
      return `${entry.slot}. ${entry.name}${team}${amount}`;
    })
    .join('\n');
}

function createZaloQrCommand({ paymentClient } = {}) {
  return createCommandDefinition({
    name: 'qr',
    aliases: [],
    instruction: {
      usage: '/qr [số hoặc tên]',
      description: 'Lấy mã QR đóng tiền của bạn',
      permission: 'player',
    },
    stateKeys: [],
    condition: async context => {
      if (context.actor.platform !== 'zalo') {
        return { ok: false, code: 'ZALO_ONLY' };
      }
      if (context.conversation.type !== 'private') {
        return { ok: false, code: 'PRIVATE_CHAT_REQUIRED' };
      }
      const target = context.args.join(' ').trim();
      if (target.length > 64) {
        return { ok: false, code: 'INVALID_ARGUMENTS' };
      }
      return { ok: true, target: target || null };
    },
    action: async (context, state, condition) => {
      if (!paymentClient || typeof paymentClient.zaloQr !== 'function') {
        return { changed: false, code: 'QR_UNAVAILABLE' };
      }

      const target = condition?.target ?? null;
      const result = await paymentClient.zaloQr({
        zaloUserId: String(context.actor.externalId),
        zaloDisplayName: context.actor.displayName,
        ...(target ? { target } : {}),
        uploadPhoto: true,
      });

      if (result?.alreadyPaid) {
        return {
          changed: false,
          code: 'ALREADY_PAID',
          player: result.player,
        };
      }
      if (!result?.ok || !result.qr) {
        return {
          changed: false,
          code: result?.error || 'QR_UNAVAILABLE',
          data: result?.data || null,
          target,
        };
      }
      return {
        changed: false,
        code: 'QR_READY',
        qr: result.qr,
      };
    },
    reply: outcome => {
      if (outcome.code === 'PRIVATE_CHAT_REQUIRED') {
        return createTextResult(ZALO_QR_MESSAGES.privateOnly);
      }
      if (outcome.code === 'ZALO_ONLY') {
        return createTextResult(ZALO_QR_MESSAGES.zaloOnly);
      }
      if (outcome.code === 'INVALID_ARGUMENTS') {
        return createTextResult(ZALO_QR_MESSAGES.usage);
      }
      if (outcome.code === 'ALREADY_PAID') {
        return createTextResult(
          ZALO_QR_MESSAGES.paid.replace(
            '{amount}',
            amountText(outcome.player?.expectedAmount)
          )
        );
      }
      if (
        outcome.code === 'ZALO_NOT_LINKED' ||
        outcome.code === 'PLAYER_NOT_FOUND'
      ) {
        const unpaid = Array.isArray(outcome.data?.unpaid)
          ? outcome.data.unpaid
          : null;
        if (unpaid) {
          if (unpaid.length === 0) {
            return createTextResult(ZALO_QR_MESSAGES.allPaid);
          }
          const header = outcome.target
            ? ZALO_QR_MESSAGES.targetNotFoundHeader
            : ZALO_QR_MESSAGES.unpaidHeader;
          return createTextResult(
            `${header}\n\n${formatSlotLines(unpaid)}`,
            [],
            {
              input: { command: 'qr', args: [] },
            }
          );
        }
        return createTextResult(ZALO_QR_MESSAGES.notLinked);
      }
      if (outcome.code === 'ZALO_AMBIGUOUS') {
        const matches = Array.isArray(outcome.data?.matches)
          ? outcome.data.matches
          : null;
        if (matches && matches.length > 0) {
          return createTextResult(
            `${ZALO_QR_MESSAGES.ambiguousHeader}\n\n${formatSlotLines(matches)}`,
            [],
            { input: { command: 'qr', args: [] } }
          );
        }
        return createTextResult(ZALO_QR_MESSAGES.ambiguous);
      }
      if (outcome.code === 'SESSION_OUTDATED') {
        return createTextResult(ZALO_QR_MESSAGES.sessionOutdated);
      }
      if (outcome.code === 'SESSION_COMPLETED') {
        return createTextResult(ZALO_QR_MESSAGES.completed);
      }
      if (outcome.code === 'NO_FEE_ROWS' || outcome.code === 'NO_SESSION') {
        return createTextResult(ZALO_QR_MESSAGES.noFees);
      }
      if (outcome.code === 'THREE_TEAM_UNSUPPORTED') {
        return createTextResult(ZALO_QR_MESSAGES.threeTeams);
      }
      if (outcome.code === 'BANK_CONFIG_MISSING') {
        return createTextResult(ZALO_QR_MESSAGES.bankMissing);
      }
      if (outcome.code === 'BANK_CONFIG_INVALID') {
        return createTextResult(ZALO_QR_MESSAGES.bankInvalid);
      }
      if (outcome.code === 'QR_IMAGE_FAILED') {
        return createTextResult(ZALO_QR_MESSAGES.imageFailed);
      }
      if (outcome.code === 'QR_UNAVAILABLE') {
        return createTextResult(ZALO_QR_MESSAGES.unavailable);
      }
      if (outcome.code === 'QR_READY') {
        const caption = String(outcome.qr.caption || '');
        return outcome.qr.photoUrl
          ? createPhotoResult(caption, outcome.qr.photoUrl)
          : createTextResult(caption);
      }
      return createTextResult(ZALO_QR_MESSAGES.unavailable);
    },
  });
}

module.exports = {
  ZALO_QR_MESSAGES,
  createZaloQrCommand,
};

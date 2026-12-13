const {
  createCommandDefinition,
} = require('../../contracts/command-definition');
const {
  createPhotoResult,
  createTextResult,
} = require('../../contracts/command-result');

const ZALO_QR_MESSAGES = Object.freeze({
  privateOnly: 'Mở chat riêng với bot và gửi /qr để lấy mã QR đóng tiền.',
  zaloOnly: 'Lệnh /qr chỉ dùng trong chat Zalo.',
  usage: 'Gửi /qr, không thêm nội dung phía sau.',
  unavailable: '❌ Chưa tạo được mã QR. Vui lòng thử lại sau ít phút.',
  notLinked:
    '⚠️ Không tìm thấy bạn trong đội hiện tại. Nhờ admin kiểm tra tên Zalo của bạn.',
  ambiguous:
    '⚠️ Tên Zalo của bạn trùng với nhiều người trong đội. Nhờ admin kiểm tra lại.',
  sessionOutdated:
    '⚠️ Phiên thanh toán đã thay đổi. Nhờ admin bấm 🔄 Cập nhật trong /thanhtoan rồi thử lại.',
  completed:
    '✅ Danh sách thanh toán của đội này đã hoàn tất và lưu DB. Không cần đóng lại.',
  noFees: '⚠️ Chưa có tiền sân. Nhờ admin nhập /tiensan trước.',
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

function createZaloQrCommand({ paymentClient } = {}) {
  return createCommandDefinition({
    name: 'qr',
    aliases: [],
    instruction: {
      usage: '/qr',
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
      if (context.args.length > 0) {
        return { ok: false, code: 'INVALID_ARGUMENTS' };
      }
      return { ok: true };
    },
    action: async context => {
      if (!paymentClient || typeof paymentClient.zaloQr !== 'function') {
        return { changed: false, code: 'QR_UNAVAILABLE' };
      }

      const result = await paymentClient.zaloQr({
        zaloUserId: String(context.actor.externalId),
        zaloDisplayName: context.actor.displayName,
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
        return createTextResult(ZALO_QR_MESSAGES.notLinked);
      }
      if (outcome.code === 'ZALO_AMBIGUOUS') {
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

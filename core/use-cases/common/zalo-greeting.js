const { createTextResult } = require('../../contracts/command-result');

function buildZaloGreeting(actor, env = process.env) {
  const rawName =
    typeof actor?.displayName === 'string' ? actor.displayName : '';
  const name = rawName
    .replace(/[\p{Cc}\s]+/gu, ' ')
    .trim()
    .slice(0, 100);
  const configured =
    typeof env.ZALO_GREETING_TEXT === 'string'
      ? env.ZALO_GREETING_TEXT.trim().slice(0, 1000)
      : '';
  return configured
    ? configured.replaceAll('{name}', name || 'bạn')
    : `👋 Chào ${name || 'bạn'}! Đây là bot chiateam.`;
}

function createZaloGreetingResult(actor, env = process.env) {
  return createTextResult(
    `${buildZaloGreeting(actor, env)}\n\n` +
      '🔔 Nhắn "Đăng ký nhận thông báo" để nhận thông báo của đội\n' +
      '🗳️ Nhắn "Xem bình chọn" để xem vote đang mở\n' +
      '⚽ Nhắn "Xem đội hình" để xem đội hình\n' +
      '💳 Nhắn "Lấy mã QR" để đóng tiền sân\n' +
      '📚 Nhắn "Hướng dẫn" để xem các cách dùng'
  );
}

module.exports = { buildZaloGreeting, createZaloGreetingResult };

function action(command, args = []) {
  return Object.freeze({ command, args: Object.freeze([...args]) });
}

// Every supported Telegram command except `/start` and the deprecated `/loser`
// redirect. Keep two buttons per row, grouped by the command manifest order.
const REPLY_KEYBOARD_ROWS = Object.freeze([
  Object.freeze([
    Object.freeze(['🗳️ Vote ngay', 'vote']),
    Object.freeze(['🗳️ Tạo poll', 'taopoll']),
  ]),
  Object.freeze([
    Object.freeze(['📊 Kết quả poll', 'dempoll']),
    Object.freeze(['🗳️ Quản lý poll', 'editpoll']),
  ]),
  Object.freeze([
    Object.freeze(['🔒 Đóng poll', 'clearpoll']),
    Object.freeze(['🔄 Đồng bộ bench', 'sync']),
  ]),
  Object.freeze([
    Object.freeze(['📋 Bench', 'bench']),
    Object.freeze(['➕ Thêm mình', 'addme']),
  ]),
  Object.freeze([
    Object.freeze(['👤 Thêm người', 'add']),
    Object.freeze(['✏️ Sửa bench', 'editbench']),
  ]),
  Object.freeze([Object.freeze(['🗑️ Xoá khỏi bench', 'clearbench'])]),
  Object.freeze([
    Object.freeze(['🎲 Chia team', 'chiateam']),
    Object.freeze(['⚽ Team', 'team']),
  ]),
  Object.freeze([
    Object.freeze(['👥➕ Thêm vào team', 'addtoteam']),
    Object.freeze(['🗑️ Xoá khỏi team', 'clearteam']),
  ]),
  Object.freeze([
    Object.freeze(['🧩 Điều kiện team', 'manifest']),
    Object.freeze(['📑 DS điều kiện', 'manifests']),
  ]),
  Object.freeze([
    Object.freeze(['❌ Xoá điều kiện', 'removemanifest']),
    Object.freeze(['🧹 Xoá mọi điều kiện', 'clearmanifests']),
  ]),
  Object.freeze([
    Object.freeze(['🏟️ Sân', 'san']),
    Object.freeze(['🚫 Xoá sân', 'clearsan']),
  ]),
  Object.freeze([
    Object.freeze(['💰 Tiền sân', 'tiensan']),
    Object.freeze(['💧 Tiền nước', 'tiennuoc']),
  ]),
  Object.freeze([
    Object.freeze(['🏆 Team thắng', 'winner']),
    Object.freeze(['🧾 Chia tiền', 'chiatien']),
  ]),
  Object.freeze([
    Object.freeze(['👕 Số áo', 'register']),
    Object.freeze(['🙋 Tôi', 'me']),
  ]),
  Object.freeze([
    Object.freeze(['📅 Trận hiện tại', 'match']),
    Object.freeze(['🗂️ Các trận', 'matches']),
  ]),
  Object.freeze([
    Object.freeze(['📣 Gửi Zalo', 'zalosay']),
    Object.freeze(['♻️ Reset', 'reset']),
  ]),
]);

// Older keyboards may still be open in a chat, so keep their labels working.
const LEGACY_REPLY_KEYBOARD_ACTIONS = Object.freeze({
  '🗳️ Tạo vote': 'taopoll',
  '📊 Kết quả vote': 'dempoll',
});

const REPLY_KEYBOARD_ACTIONS = Object.freeze(
  Object.fromEntries([
    ...REPLY_KEYBOARD_ROWS.flat().map(([label, command]) => [
      label,
      action(command),
    ]),
    ...Object.entries(LEGACY_REPLY_KEYBOARD_ACTIONS).map(([label, command]) => [
      label,
      action(command),
    ]),
  ])
);

function createReplyKeyboard() {
  return {
    keyboard: REPLY_KEYBOARD_ROWS.map(row => row.map(([text]) => ({ text }))),
    resize_keyboard: true,
    one_time_keyboard: false,
    is_persistent: false,
  };
}

function getReplyKeyboardAction(text) {
  if (typeof text !== 'string') return null;
  const label = text.trim();
  return Object.prototype.hasOwnProperty.call(REPLY_KEYBOARD_ACTIONS, label)
    ? REPLY_KEYBOARD_ACTIONS[label]
    : null;
}

module.exports = {
  createReplyKeyboard,
  getReplyKeyboardAction,
};

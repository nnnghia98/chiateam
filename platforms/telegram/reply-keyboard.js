function action(command, args = []) {
  return Object.freeze({ command, args: Object.freeze([...args]) });
}

const REPLY_KEYBOARD_ROWS = Object.freeze([
  Object.freeze([
    Object.freeze(['🗳️ Bình chọn', 'hub', ['vote']]),
    Object.freeze(['📋 Bench', 'hub', ['bench']]),
  ]),
  Object.freeze([
    Object.freeze(['⚽ Chia team', 'hub', ['team']]),
    Object.freeze(['🏟️ Sân & Chi phí', 'hub', ['venue']]),
  ]),
  Object.freeze([
    Object.freeze(['🏆 Trận đấu', 'match']),
    Object.freeze(['👤 Cá nhân', 'me']),
  ]),
  Object.freeze([
    Object.freeze(['📣 Gửi Zalo', 'zalosay']),
    Object.freeze(['⚙️ Quản trị', 'hub', ['admin']]),
  ]),
]);

const LEGACY_REPLY_KEYBOARD_ACTIONS = Object.freeze({
  '🗳️ Vote ngay': action('vote'),
  '🗳️ Tạo vote': action('taopoll'),
  '🗳️ Tạo poll': action('taopoll'),
  '📊 Kết quả vote': action('dempoll'),
  '📊 Kết quả poll': action('dempoll'),
  '🗳️ Quản lý poll': action('editpoll'),
  '🔒 Đóng poll': action('clearpoll'),
  '🔄 Đồng bộ bench': action('sync'),
  '➕ Thêm mình': action('addme'),
  '👤 Thêm người': action('add'),
  '✏️ Sửa bench': action('editbench'),
  '🗑️ Xoá khỏi bench': action('clearbench'),
  '🗑️ Xóa khỏi bench': action('clearbench'),
  '🎲 Chia team': action('chiateam'),
  '⚽ Team': action('team'),
  '👥➕ Thêm vào team': action('addtoteam'),
  '➕ Thêm vào team': action('addtoteam'),
  '🗑️ Xoá khỏi team': action('clearteam'),
  '🗑️ Xóa khỏi team': action('clearteam'),
  '🧩 Điều kiện team': action('manifest'),
  '📑 DS điều kiện': action('manifests'),
  '❌ Xoá điều kiện': action('removemanifest'),
  '❌ Xóa điều kiện': action('removemanifest'),
  '🧹 Xoá mọi điều kiện': action('clearmanifests'),
  '🧹 Xóa mọi điều kiện': action('clearmanifests'),
  '🏟️ Sân': action('san'),
  '🚫 Xoá sân': action('clearsan'),
  '🚫 Xóa sân': action('clearsan'),
  '💰 Tiền sân': action('tiensan'),
  '💧 Tiền nước': action('tiennuoc'),
  '🏆 Team thắng': action('winner'),
  '🧾 Chia tiền': action('chiatien'),
  '👕 Số áo': action('register'),
  '🙋 Tôi': action('me'),
  '📅 Trận hiện tại': action('match'),
  '🗂️ Các trận': action('matches'),
  '♻️ Reset': action('reset'),
});

const REPLY_KEYBOARD_ACTIONS = Object.freeze(
  Object.fromEntries([
    ...REPLY_KEYBOARD_ROWS.flat().map(([label, command, args]) => [
      label,
      action(command, args),
    ]),
    ...Object.entries(LEGACY_REPLY_KEYBOARD_ACTIONS),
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

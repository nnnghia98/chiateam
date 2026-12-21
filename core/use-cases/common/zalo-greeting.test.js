const test = require('node:test');
const assert = require('node:assert/strict');

const {
  buildZaloGreeting,
  createZaloGreetingResult,
} = require('./zalo-greeting');

test('Zalo greeting keeps configured text and adds natural-language quick links', () => {
  const result = createZaloGreetingResult(
    { displayName: 'Nghia' },
    { ZALO_GREETING_TEXT: 'Xin chào {name}!' }
  );
  const text = result.messages[0].text;

  assert.match(text, /^Xin chào Nghia!/);
  assert.match(text, /Đăng ký nhận thông báo/);
  assert.match(text, /Xem bình chọn/);
  assert.match(text, /Xem đội hình/);
  assert.match(text, /Lấy mã QR/);
  assert.match(text, /Hướng dẫn/);
  assert.doesNotMatch(text, /\/(start|poll|team|subscribe|unsubscribe|qr)\b/);
  assert.equal(
    buildZaloGreeting(
      { displayName: 'Nghia' },
      { ZALO_GREETING_TEXT: 'Xin chào {name}!' }
    ),
    'Xin chào Nghia!'
  );
});

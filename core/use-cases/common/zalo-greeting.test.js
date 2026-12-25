const test = require('node:test');
const assert = require('node:assert/strict');

const {
  buildZaloGreeting,
  createZaloGreetingResult,
} = require('./zalo-greeting');

test('Zalo greeting keeps configured text and shows exact match words when Jev is off', () => {
  const result = createZaloGreetingResult(
    { displayName: 'Nghia' },
    { ZALO_GREETING_TEXT: 'Xin chào {name}!' }
  );
  const text = result.messages[0].text;

  assert.match(text, /^Xin chào Nghia!/);
  assert.match(text, /"subscribe"/);
  assert.match(text, /"poll"/);
  assert.match(text, /"team" \(hoặc "team 3"\)/);
  assert.match(text, /"qr"/);
  assert.match(text, /"help" \(hoặc "hướng dẫn"\)/);
  assert.doesNotMatch(text, /\/(start|poll|team|subscribe|unsubscribe|qr)\b/);
  assert.equal(
    buildZaloGreeting(
      { displayName: 'Nghia' },
      { ZALO_GREETING_TEXT: 'Xin chào {name}!' }
    ),
    'Xin chào Nghia!'
  );
});

test('Zalo greeting keeps natural-language quick links when Jev is enabled', () => {
  const result = createZaloGreetingResult(
    { displayName: 'Nghia' },
    {
      ZALO_GREETING_TEXT: 'Xin chào {name}!',
      TYPESAFE_API_KEY: 'test-key',
      ZALO_JEV_ENABLED: 'true',
    }
  );
  const text = result.messages[0].text;

  assert.match(text, /^Xin chào Nghia!/);
  assert.match(text, /Đăng ký nhận thông báo/);
  assert.match(text, /Xem bình chọn/);
  assert.match(text, /Xem đội hình/);
  assert.match(text, /Lấy mã QR/);
  assert.match(text, /Hướng dẫn/);
  assert.doesNotMatch(text, /\/(start|poll|team|subscribe|unsubscribe|qr)\b/);
});

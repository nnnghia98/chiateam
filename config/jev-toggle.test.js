const test = require('node:test');
const assert = require('node:assert/strict');
const {
  JEV_DEFAULTS,
  isJevEnabled,
  isTelegramJevEnabled,
  isZaloJevEnabled,
} = require('./jev-toggle');

test('Jev defaults to off for both Telegram and Zalo', () => {
  assert.deepEqual(JEV_DEFAULTS, { telegram: false, zalo: false });
  assert.equal(isTelegramJevEnabled({ TYPESAFE_API_KEY: 'secret' }), false);
  assert.equal(isZaloJevEnabled({ TYPESAFE_API_KEY: 'secret' }), false);
});

test('Jev requires TYPESAFE_API_KEY even when toggle env is true', () => {
  assert.equal(isTelegramJevEnabled({ TELEGRAM_JEV_ENABLED: 'true' }), false);
  assert.equal(isZaloJevEnabled({ ZALO_JEV_ENABLED: 'true' }), false);
  assert.equal(
    isZaloJevEnabled({ TYPESAFE_API_KEY: '   ', ZALO_JEV_ENABLED: 'true' }),
    false
  );
});

test('Jev env toggles enable or disable each platform independently', () => {
  assert.equal(
    isTelegramJevEnabled({
      TYPESAFE_API_KEY: 'secret',
      TELEGRAM_JEV_ENABLED: 'true',
    }),
    true
  );
  assert.equal(
    isZaloJevEnabled({
      TYPESAFE_API_KEY: 'secret',
      TELEGRAM_JEV_ENABLED: 'true',
    }),
    false
  );
  assert.equal(
    isZaloJevEnabled({
      TYPESAFE_API_KEY: 'secret',
      ZALO_JEV_ENABLED: ' TRUE ',
    }),
    true
  );
  assert.equal(
    isZaloJevEnabled({
      TYPESAFE_API_KEY: 'secret',
      ZALO_JEV_ENABLED: 'false',
    }),
    false
  );
});

test('isJevEnabled rejects unknown platform names', () => {
  assert.throws(
    () => isJevEnabled('messenger', { TYPESAFE_API_KEY: 'secret' }),
    /Unknown Jev platform/
  );
});

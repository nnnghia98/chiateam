const test = require('node:test');
const assert = require('node:assert/strict');

const { createTextResult } = require('../../core/contracts/command-result');
const { withZaloResponses } = require('./responses');

const context = {
  conversation: { type: 'private' },
  actor: { displayName: 'Nghia' },
};

function wrap(name, env) {
  return withZaloResponses(
    {
      name,
      async reply() {
        return createTextResult('original');
      },
    },
    { env, commandRules: () => ({}) }
  );
}

test('Zalo private poll copy advertises natural replies only when Jev is enabled', async () => {
  const outcome = { code: 'POLL_SHOWN', vote: { question: 'Sân A 20h' } };

  const enabled = await wrap('poll', {
    TYPESAFE_API_KEY: 'test-key',
  }).reply(outcome, context);
  assert.match(enabled.messages[0].text, /Trả lời "Đá" \(hoặc 1\)/);
  assert.match(enabled.messages[0].text, /Trả lời "Không đá" \(hoặc 0\)/);

  const missingKey = await wrap('poll', {}).reply(outcome, context);
  assert.match(missingKey.messages[0].text, /Gửi 1 nếu bạn tham gia/);
  assert.doesNotMatch(missingKey.messages[0].text, /Trả lời "Đá"/);

  const disabled = await wrap('poll', {
    TYPESAFE_API_KEY: 'test-key',
    ZALO_JEV_ENABLED: 'false',
  }).reply(outcome, context);
  assert.match(disabled.messages[0].text, /Gửi 1 nếu bạn tham gia/);
});

test('Zalo private vote prompt follows the same natural-reply switch', async () => {
  const outcome = { code: 'VOTE_PROMPTED', vote: { question: 'Sân A 20h' } };

  const enabled = await wrap('vote', {
    TYPESAFE_API_KEY: 'test-key',
  }).reply(outcome, context);
  assert.match(enabled.messages[0].text, /trả lời "Đá" hoặc gửi 1/);

  const missingKey = await wrap('vote', {}).reply(outcome, context);
  assert.match(missingKey.messages[0].text, /Tham gia: gửi 1/);
  assert.doesNotMatch(missingKey.messages[0].text, /trả lời "Đá"/);
});

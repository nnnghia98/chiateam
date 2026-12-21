const test = require('node:test');
const assert = require('node:assert/strict');

const { createTextResult } = require('../../core/contracts/command-result');
const { createZaloGreetingResult, withZaloResponses } = require('./responses');

const SLASH_COMMAND_PATTERN =
  /\/(start|poll|vote|dempoll|bench|team|qr|subscribe|unsubscribe|zalosay|say|thanhtoan|tiensan)\b/;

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
  assert.doesNotMatch(enabled.messages[0].text, SLASH_COMMAND_PATTERN);

  const missingKey = await wrap('poll', {}).reply(outcome, context);
  assert.match(missingKey.messages[0].text, /Gửi 1 nếu bạn tham gia/);
  assert.doesNotMatch(missingKey.messages[0].text, /Trả lời "Đá"/);
  assert.doesNotMatch(missingKey.messages[0].text, SLASH_COMMAND_PATTERN);

  const disabled = await wrap('poll', {
    TYPESAFE_API_KEY: 'test-key',
    ZALO_JEV_ENABLED: 'false',
  }).reply(outcome, context);
  assert.match(disabled.messages[0].text, /Gửi 1 nếu bạn tham gia/);
  assert.doesNotMatch(disabled.messages[0].text, SLASH_COMMAND_PATTERN);

  const group = await wrap('poll', {
    TYPESAFE_API_KEY: 'test-key',
  }).reply(outcome, { ...context, conversation: { type: 'group' } });
  assert.doesNotMatch(group.messages[0].text, SLASH_COMMAND_PATTERN);
});

test('Zalo private vote prompt follows the same natural-reply switch', async () => {
  const outcome = { code: 'VOTE_PROMPTED', vote: { question: 'Sân A 20h' } };

  const enabled = await wrap('vote', {
    TYPESAFE_API_KEY: 'test-key',
  }).reply(outcome, context);
  assert.match(enabled.messages[0].text, /trả lời "Đá" hoặc gửi 1/);
  assert.doesNotMatch(enabled.messages[0].text, SLASH_COMMAND_PATTERN);

  const missingKey = await wrap('vote', {}).reply(outcome, context);
  assert.match(missingKey.messages[0].text, /Tham gia: gửi 1/);
  assert.doesNotMatch(missingKey.messages[0].text, /trả lời "Đá"/);
  assert.doesNotMatch(missingKey.messages[0].text, SLASH_COMMAND_PATTERN);
});

test('Zalo help, greeting, subscribe, and error replies use natural language with no slash commands', async () => {
  const env = { TYPESAFE_API_KEY: 'test-key' };
  const greetingText = createZaloGreetingResult(context.actor, env).messages[0]
    .text;
  const startText = (
    await wrap('start', env).reply({ code: 'START_HELP' }, context)
  ).messages[0].text;
  const subSaved = (
    await wrap('subscribe', env).reply({ code: 'SAVED' }, context)
  ).messages[0].text;
  const unsubPrivate = (
    await wrap('unsubscribe', env).reply(
      { code: 'PRIVATE_CHAT_REQUIRED' },
      context
    )
  ).messages[0].text;
  const dempollText = (
    await wrap('dempoll', env).reply(
      {
        code: 'SUMMARY',
        summary: {
          question: 'Sân A 20h',
          choices: [
            { value: '0', count: 0, voterNames: [] },
            { value: '1', count: 1, voterNames: ['Nghia'] },
          ],
        },
      },
      context
    )
  ).messages[0].text;
  const teamModeError = (
    await wrap('team', env).reply({ code: 'INVALID_MODE' }, context)
  ).messages[0].text;
  const benchError = (
    await wrap('bench', env).reply({ code: 'STATE_LOAD_FAILED' }, context)
  ).messages[0].text;
  const zalosayMissing = (
    await wrap('zalosay', env).reply({ code: 'MISSING_ANNOUNCEMENT' }, context)
  ).messages[0].text;

  for (const text of [
    greetingText,
    startText,
    subSaved,
    unsubPrivate,
    dempollText,
    teamModeError,
    benchError,
    zalosayMissing,
  ]) {
    assert.doesNotMatch(text, SLASH_COMMAND_PATTERN);
  }
  assert.match(greetingText, /chiateam/);
  assert.match(startText, /^Chào Nghia, đây là bot chiateam\./);
  assert.match(startText, /Hướng dẫn chiateam/);
  const customStartText = (
    await wrap('start', {
      ...env,
      ZALO_GREETING_TEXT: 'Xin chào {name}!',
    }).reply({ code: 'START_HELP' }, context)
  ).messages[0].text;
  assert.match(customStartText, /^Xin chào Nghia!\n\nHướng dẫn chiateam/);
  assert.match(startText, /"Xem bình chọn"/);
  assert.match(startText, /"Lấy mã QR"/);
  assert.match(startText, /"Đăng ký nhận thông báo"/);
  assert.match(startText, /"Ngừng nhận thông báo"/);
  assert.match(startText, /"Hướng dẫn"/);
});

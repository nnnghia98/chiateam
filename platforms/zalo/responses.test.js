const test = require('node:test');
const assert = require('node:assert/strict');

const { createTextResult } = require('../../core/contracts/command-result');
const {
  createZaloGreetingResult,
  formatZaloChiatienMessage,
  formatZaloPollMessage,
  withZaloResponses,
} = require('./responses');

const SLASH_COMMAND_PATTERN =
  /\/(start|poll|vote|dempoll|bench|team|qr|subscribe|unsubscribe|zalosay|say|thanhtoan|tiensan)\b/;

const jevOff = { TYPESAFE_API_KEY: 'test-key' };
const jevOn = { TYPESAFE_API_KEY: 'test-key', ZALO_JEV_ENABLED: 'true' };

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

test('Zalo private poll copy advertises natural replies only when Jev is explicitly enabled', async () => {
  const outcome = { code: 'POLL_SHOWN', vote: { question: 'Sân A 20h' } };

  const enabled = await wrap('poll', {
    TYPESAFE_API_KEY: 'test-key',
    ZALO_JEV_ENABLED: 'true',
  }).reply(outcome, context);
  assert.match(enabled.messages[0].text, /Trả lời "Đá" \(hoặc 1\)/);
  assert.match(enabled.messages[0].text, /Trả lời "Không đá" \(hoặc 0\)/);
  assert.doesNotMatch(enabled.messages[0].text, SLASH_COMMAND_PATTERN);

  const defaultOff = await wrap('poll', {
    TYPESAFE_API_KEY: 'test-key',
  }).reply(outcome, context);
  assert.match(
    defaultOff.messages[0].text,
    /Gửi "1" \(hoặc "đá"\) nếu bạn tham gia/
  );
  assert.doesNotMatch(defaultOff.messages[0].text, /Trả lời "Đá"/);
  assert.doesNotMatch(defaultOff.messages[0].text, SLASH_COMMAND_PATTERN);

  const missingKey = await wrap('poll', {
    ZALO_JEV_ENABLED: 'true',
  }).reply(outcome, context);
  assert.match(
    missingKey.messages[0].text,
    /Gửi "1" \(hoặc "đá"\) nếu bạn tham gia/
  );
  assert.doesNotMatch(missingKey.messages[0].text, /Trả lời "Đá"/);
  assert.doesNotMatch(missingKey.messages[0].text, SLASH_COMMAND_PATTERN);

  const disabled = await wrap('poll', {
    TYPESAFE_API_KEY: 'test-key',
    ZALO_JEV_ENABLED: 'false',
  }).reply(outcome, context);
  assert.match(
    disabled.messages[0].text,
    /Gửi "1" \(hoặc "đá"\) nếu bạn tham gia/
  );
  assert.doesNotMatch(disabled.messages[0].text, SLASH_COMMAND_PATTERN);

  const group = await wrap('poll', {
    TYPESAFE_API_KEY: 'test-key',
    ZALO_JEV_ENABLED: 'true',
  }).reply(outcome, { ...context, conversation: { type: 'group' } });
  assert.doesNotMatch(group.messages[0].text, SLASH_COMMAND_PATTERN);
});

test('Zalo private vote prompt follows the same Jev toggle', async () => {
  const outcome = { code: 'VOTE_PROMPTED', vote: { question: 'Sân A 20h' } };

  const enabled = await wrap('vote', {
    TYPESAFE_API_KEY: 'test-key',
    ZALO_JEV_ENABLED: 'true',
  }).reply(outcome, context);
  assert.match(enabled.messages[0].text, /trả lời "Đá" hoặc gửi 1/);
  assert.doesNotMatch(enabled.messages[0].text, SLASH_COMMAND_PATTERN);

  const defaultOff = await wrap('vote', {
    TYPESAFE_API_KEY: 'test-key',
  }).reply(outcome, context);
  assert.match(defaultOff.messages[0].text, /Tham gia: gửi "1" \(hoặc "đá"\)/);
  assert.doesNotMatch(defaultOff.messages[0].text, /trả lời "Đá"/);
  assert.doesNotMatch(defaultOff.messages[0].text, SLASH_COMMAND_PATTERN);
});

test('Zalo default mode (Jev OFF) lists exact match words in help, greeting, subscribe, and errors', async () => {
  const env = {};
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
  const pollError = (
    await wrap('poll', env).reply({ code: 'NO_ACTIVE_VOTE' }, context)
  ).messages[0].text;

  for (const text of [
    greetingText,
    startText,
    subSaved,
    unsubPrivate,
    dempollText,
    teamModeError,
    benchError,
    pollError,
  ]) {
    assert.doesNotMatch(text, SLASH_COMMAND_PATTERN);
  }
  assert.match(greetingText, /chiateam/);
  assert.match(greetingText, /poll/);
  assert.match(greetingText, /help/);
  assert.match(startText, /^Chào Nghia, đây là bot chiateam\./);
  assert.match(startText, /không hỗ trợ chat tự do/);
  for (const keyword of [
    '"poll" (hoặc "xem bình chọn")',
    '"1" / "0" (hoặc "đá" / "không đá")',
    '"dempoll" (hoặc "kết quả")',
    '"bench" (hoặc "danh sách")',
    '"team" — Xem đội hình 2 đội',
    '"team 3" — Xem đội hình 3 đội',
    '"qr" — Lấy mã QR đóng tiền của bạn',
    '"subscribe" (hoặc "đăng ký nhận thông báo")',
    '"unsubscribe" (hoặc "ngừng nhận thông báo")',
    '"help" (hoặc "hướng dẫn")',
  ]) {
    assert.ok(startText.includes(keyword), `Missing keyword line: ${keyword}`);
  }
  const customStartText = (
    await wrap('start', {
      ZALO_GREETING_TEXT: 'Xin chào {name}!',
    }).reply({ code: 'START_HELP' }, context)
  ).messages[0].text;
  assert.match(customStartText, /^Xin chào Nghia!\n\nHướng dẫn chiateam/);
  assert.match(subSaved, /"unsubscribe"/);
  assert.match(unsubPrivate, /"unsubscribe"/);
  assert.match(teamModeError, /"team 3"/);
  assert.match(benchError, /"bench"/);
  assert.match(pollError, /"poll"/);
  assert.match(dempollText, /Gửi "1" \(hoặc "đá"\)/);
});

test('Zalo Jev ON keeps natural-language help, greeting, subscribe, and error replies with no slash commands', async () => {
  const env = { TYPESAFE_API_KEY: 'test-key', ZALO_JEV_ENABLED: 'true' };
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
  assert.match(startText, /"Xem bình chọn"/);
  assert.match(startText, /"Lấy mã QR"/);
  assert.match(startText, /"Đăng ký nhận thông báo"/);
  assert.match(startText, /"Ngừng nhận thông báo"/);
  assert.match(startText, /"Hướng dẫn"/);
});

test('Zalo poll message is identical to the poll reply with Jev off and on', async () => {
  const outcome = { code: 'POLL_SHOWN', vote: { question: 'Sân A 20h' } };

  for (const env of [jevOff, jevOn, { ZALO_JEV_ENABLED: 'true' }]) {
    const reply = (await wrap('poll', env).reply(outcome, context)).messages[0]
      .text;
    assert.equal(formatZaloPollMessage('Sân A 20h', { env }), reply);
    assert.doesNotMatch(reply, SLASH_COMMAND_PATTERN);
  }

  assert.equal(
    formatZaloPollMessage('Sân A 20h', { env: jevOff }),
    'Bình chọn tham gia\n\nSân A 20h\n\nGửi "1" (hoặc "đá") nếu bạn tham gia.\nGửi "0" (hoặc "không đá") nếu bạn không tham gia.\n\nBạn có thể gửi lại để đổi lựa chọn.'
  );
  assert.equal(
    formatZaloPollMessage('Sân A 20h', { env: jevOn }),
    'Bình chọn tham gia\n\nSân A 20h\n\nTrả lời "Đá" (hoặc 1) nếu bạn tham gia.\nTrả lời "Không đá" (hoặc 0) nếu bạn không tham gia.\n\nBạn có thể gửi lại để đổi lựa chọn.'
  );
});

test('Zalo chiatien message keeps the fee text and adds the QR hint for the reply mode', () => {
  const feeText = '💸 Xem trước chia tiền\nTiền sân: 300.000 VND\nSố người: 2';

  const off = formatZaloChiatienMessage(`  ${feeText}\n`, { env: jevOff });
  assert.equal(off, `${feeText}\n\nGửi "qr" để lấy mã QR đóng tiền.`);

  const on = formatZaloChiatienMessage(feeText, { env: jevOn });
  assert.equal(on, `${feeText}\n\nNhắn "Lấy mã QR" để lấy mã QR đóng tiền.`);

  // The Zalo switch alone is not enough: the TypeSafe key is required too.
  const missingKey = formatZaloChiatienMessage(feeText, {
    env: { ZALO_JEV_ENABLED: 'true' },
  });
  assert.equal(missingKey, off);

  for (const text of [off, on, missingKey]) {
    assert.doesNotMatch(text, SLASH_COMMAND_PATTERN);
  }
});

test('Zalo chiatien message is empty when there is no fee text', () => {
  for (const env of [jevOff, jevOn]) {
    for (const feeText of ['', '  \n\t ', null, undefined]) {
      assert.equal(formatZaloChiatienMessage(feeText, { env }), '');
    }
  }
});

test('Zalo message formatters read process.env when no env is given', () => {
  const before = { ...process.env };
  const restore = key => {
    if (before[key] === undefined) delete process.env[key];
    else process.env[key] = before[key];
  };

  try {
    process.env.TYPESAFE_API_KEY = 'test-key';
    process.env.ZALO_JEV_ENABLED = 'true';
    assert.match(formatZaloPollMessage('Sân A 20h'), /Trả lời "Đá"/);
    assert.match(formatZaloChiatienMessage('fee'), /Nhắn "Lấy mã QR"/);

    delete process.env.ZALO_JEV_ENABLED;
    assert.match(formatZaloPollMessage('Sân A 20h'), /Gửi "1"/);
    assert.match(formatZaloChiatienMessage('fee'), /Gửi "qr"/);
  } finally {
    restore('TYPESAFE_API_KEY');
    restore('ZALO_JEV_ENABLED');
  }
});

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { startBotRuntime } = require('./start-bot');
const { createHubCommand } = require('../core/use-cases/common/hub-command');
const {
  createStartCommand,
} = require('../core/use-cases/common/start-command');
const {
  createVoteCommand,
} = require('../core/use-cases/management/vote-command');
const {
  createTelegramPermissionPolicy,
} = require('../platforms/telegram/permission-policy');
const { createReplyKeyboard } = require('../platforms/telegram/reply-keyboard');
const {
  TELEGRAM_ALLOWED_SLASH_COMMANDS,
} = require('../platforms/telegram/command-menu');
const {
  createResetCommand,
} = require('../core/use-cases/management/reset-command');
const {
  createEditbenchCommand,
} = require('../core/use-cases/bench/editbench-command');

function createFixture(t) {
  const bot = new EventEmitter();
  const sent = [];
  const state = {
    bench: [],
    activeVote: {
      id: 'poll-1',
      platform: 'telegram',
      question: 'Sân A 20h',
      options: ['0', '+1', '+2', '+3', '+4'],
      totalVoters: 0,
      votes: {},
    },
  };
  const permissions = [];
  let saves = 0;
  let commandsEnabled = true;
  let permissionEnabled = true;
  const permissionPolicy = createTelegramPermissionPolicy({
    env: { BOT_ADMIN_IDS: '123' },
  });
  bot.sendMessage = async (chatId, text, options) => {
    sent.push({ chatId, text, options });
    return { message_id: sent.length };
  };
  const runtime = startBotRuntime({
    bot,
    definitions: [
      createStartCommand({ menuOnly: true }),
      createHubCommand(),
      createVoteCommand(),
      createResetCommand({
        voteController: { close: async () => ({ closed: true }) },
      }),
      createEditbenchCommand(),
    ],
    telegramChannelConfig: {
      chatId: '-100999',
      threads: { main: '8', default: '7' },
    },
    commandGate: {
      async check() {
        return { available: true, commandsEnabled };
      },
    },
    permissionPolicy: {
      async isAllowed(context, permission) {
        permissions.push({ command: context.command, permission });
        return (
          permissionEnabled && permissionPolicy.isAllowed(context, permission)
        );
      },
    },
    stateRepository: {
      async load() {
        return structuredClone(state);
      },
      async save(changes) {
        saves += 1;
        Object.assign(state, changes);
      },
    },
    allowedSlashCommands: TELEGRAM_ALLOWED_SLASH_COMMANDS,
  });
  t.after(() => runtime.stop());
  return {
    runtime,
    sent,
    state,
    permissions,
    get saves() {
      return saves;
    },
    pause() {
      commandsEnabled = false;
    },
    deny() {
      permissionEnabled = false;
    },
  };
}

function event(text, from = {}) {
  return {
    text,
    from: { id: 123, first_name: 'Nghia', ...from },
    chat: { id: -456, type: 'supergroup' },
    message_thread_id: 10,
  };
}

test('Telegram /start show the menu in the source chat', async t => {
  const fixture = createFixture(t);
  const privateEvent = {
    text: '/start',
    from: { id: 123, first_name: 'Nghia' },
    chat: { id: 123, type: 'private' },
  };
  await fixture.runtime.adapter.handleEvent(privateEvent);
  await fixture.runtime.adapter.handleEvent(event('/start'));

  assert.equal(fixture.sent.length, 2);
  assert.equal(fixture.sent[0].chatId, '123');
  assert.equal(fixture.sent[0].options.message_thread_id, undefined);
  assert.equal(fixture.sent[1].chatId, '-456');
  assert.equal(fixture.sent[1].options.message_thread_id, '10');
  for (const message of fixture.sent) {
    assert.match(message.text, /chiateam bot/);
    assert.deepEqual(message.options.reply_markup, createReplyKeyboard());
    assert.ok(
      message.options.reply_markup.keyboard
        .flat()
        .some(button => button.text === '🗳️ Bình chọn')
    );
  }
  assert.equal(fixture.saves, 0);
});

test('Telegram vote menu opens choices and records the selected answer', async t => {
  const fixture = createFixture(t);
  const { adapter } = fixture.runtime;

  fixture.state.activeVote.options = ['0', '1'];
  await adapter.handleEvent(event('🗳️ Vote ngay'));
  assert.match(fixture.sent[0].text, /Chọn 1 option/);
  const yesCallback =
    fixture.sent[0].options.reply_markup.inline_keyboard[0][0].callback_data;
  await adapter.handleAction({
    id: 'vote-yes',
    data: yesCallback,
    from: { id: 123, first_name: 'Nghia' },
    message: event(''),
  });
  assert.deepEqual(fixture.state.bench, []);
  assert.deepEqual(fixture.state.activeVote.votes['123'], {
    id: '123',
    platform: 'telegram',
    name: 'Nghia',
    choice: '1',
    optionIndex: 1,
    options: [1],
  });
  assert.equal(fixture.state.activeVote.totalVoters, 1);
  assert.equal(fixture.saves, 1);
  assert.match(fixture.sent[1].text, /Nghia: ⚽️ Đá/);
  assert.equal(fixture.sent[1].chatId, '-456');
  assert.equal(fixture.sent[1].options.message_thread_id, '10');

  assert.equal(await adapter.handleEvent(event('/vote 1')), false);
  assert.equal(fixture.saves, 1);
  assert.deepEqual(fixture.permissions, [
    { command: 'vote', permission: 'player' },
    { command: 'vote', permission: 'player' },
  ]);

  fixture.deny();
  await adapter.handleEvent(
    event('🗳️ Vote ngay', { id: 789, first_name: 'Minh' })
  );
  assert.equal(fixture.saves, 1);
  assert.equal(fixture.permissions.length, 3);
  assert.match(fixture.sent.at(-1).text, /không có quyền/);

  fixture.pause();
  await adapter.handleEvent(
    event('🗳️ Vote ngay', { id: 789, first_name: 'Minh' })
  );
  assert.equal(fixture.saves, 1);
  assert.equal(fixture.permissions.length, 3);
  assert.match(fixture.sent.at(-1).text, /paused/i);
  assert.equal(fixture.sent.at(-1).chatId, '-456');
  assert.equal(fixture.sent.at(-1).options.message_thread_id, '10');
});

test('Telegram ignores typed resets and requires admin hub confirmation', async t => {
  const fixture = createFixture(t);
  const { adapter } = fixture.runtime;
  fixture.state.bench = [{ name: 'Existing player' }];
  for (const text of ['/reset', '/reset@ChiaTeamBot', '/reset confirm']) {
    assert.equal(await adapter.handleEvent(event(text)), false);
  }
  assert.equal(fixture.sent.length, 0);
  await adapter.handleEvent(event('♻️ Reset', { id: 789 }));
  assert.equal(fixture.saves, 0);
  assert.equal(fixture.state.bench.length, 1);
  assert.match(fixture.sent.at(-1).text, /Chỉ admin/);
  await adapter.handleEvent(event('⚙️ Quản trị'));
  const tap = label => {
    const buttons = fixture.sent.at(-1).options.reply_markup.inline_keyboard;
    return adapter.handleAction({
      id: label,
      data: buttons.flat().find(button => button.text === label).callback_data,
      from: event('').from,
      message: { ...event(''), message_id: fixture.sent.length },
    });
  };
  await tap('♻️ Reset trận');
  assert.equal(fixture.saves, 0);
  assert.equal(fixture.state.bench.length, 1);
  assert.match(fixture.sent.at(-1).text, /Xác nhận reset/);
  await tap('✅ Xác nhận Reset');
  assert.equal(fixture.saves, 1);
  assert.deepEqual(fixture.state.bench, []);
  assert.equal(fixture.state.activeVote, null);
  assert.match(fixture.sent.at(-1).text, /ĐÃ RESET/);
});

test('the edit bench keyboard action still requires admin permission', async t => {
  const fixture = createFixture(t);
  await fixture.runtime.adapter.handleEvent(event('✏️ Sửa bench', { id: 789 }));
  assert.equal(fixture.saves, 0);
  assert.match(fixture.sent.at(-1).text, /Chỉ admin/);
  assert.deepEqual(fixture.permissions.at(-1), {
    command: 'editbench',
    permission: 'admin',
  });

  await fixture.runtime.adapter.handleEvent(event('✏️ Sửa bench'));
  assert.match(fixture.sent.at(-1).text, /Bench trống/);
  assert.deepEqual(fixture.permissions.at(-1), {
    command: 'editbench',
    permission: 'admin',
  });
});

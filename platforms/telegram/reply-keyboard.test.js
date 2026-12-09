const test = require('node:test');
const assert = require('node:assert/strict');

const { createTextResult } = require('../../core/contracts/command-result');
const { COMMAND_MANIFEST } = require('../../core/commands/command-manifest');
const { createTelegramAdapter } = require('./adapter');
const {
  createReplyKeyboard,
  getReplyKeyboardAction,
} = require('./reply-keyboard');

class MockBot {
  constructor() {
    this.sent = [];
    this.failThreadOnce = false;
  }

  on() {}

  async sendMessage(chatId, text, options) {
    this.sent.push({ chatId, text, options });
    if (this.failThreadOnce && options.message_thread_id != null) {
      this.failThreadOnce = false;
      throw new Error('message thread not found');
    }
  }
}

function event(text) {
  return {
    text,
    from: { id: 7, first_name: 'Test' },
    chat: { id: -20 },
    message_thread_id: 4,
  };
}

test('reply keyboard maps exact labels and keeps Telegram options', () => {
  const expectedActions = [
    ['🗳️ Vote ngay', 'vote'],
    ['📋 Bench', 'bench'],
    ['👤 Thêm người', 'add'],
    ['✏️ Sửa bench', 'editbench'],
    ['🗑️ Xoá khỏi bench', 'clearbench'],
    ['➕ Thêm mình', 'addme'],
    ['🎲 Chia team', 'chiateam'],
    ['⚽ Team', 'team'],
    ['👥➕ Thêm vào team', 'addtoteam'],
    ['🗑️ Xoá khỏi team', 'clearteam'],
    ['🧩 Điều kiện team', 'manifest'],
    ['📑 DS điều kiện', 'manifests'],
    ['❌ Xoá điều kiện', 'removemanifest'],
    ['🧹 Xoá mọi điều kiện', 'clearmanifests'],
    ['🏟️ Sân', 'san'],
    ['🚫 Xoá sân', 'clearsan'],
    ['💰 Tiền sân', 'tiensan'],
    ['💧 Tiền nước', 'tiennuoc'],
    ['🏆 Team thắng', 'winner'],
    ['🧾 Chia tiền', 'chiatien'],
    ['🗳️ Tạo vote', 'taopoll'],
    ['🗳️ Tạo poll', 'taopoll'],
    ['📊 Kết quả vote', 'dempoll'],
    ['📊 Kết quả poll', 'dempoll'],
    ['🔒 Đóng poll', 'clearpoll'],
    ['🗳️ Quản lý poll', 'editpoll'],
    ['🔄 Đồng bộ bench', 'sync'],
    ['👕 Số áo', 'register'],
    ['🙋 Tôi', 'me'],
    ['📅 Trận hiện tại', 'match'],
    ['🗂️ Các trận', 'matches'],
    ['♻️ Reset', 'reset'],
    ['📣 Gửi Zalo', 'zalosay'],
  ];
  for (const [label, command] of expectedActions) {
    assert.deepEqual(getReplyKeyboardAction(label), { command, args: [] });
  }
  assert.equal(getReplyKeyboardAction('hello'), null);
  assert.equal(getReplyKeyboardAction('constructor'), null);
  assert.equal(getReplyKeyboardAction('toString'), null);
  assert.equal(getReplyKeyboardAction('/bench 2'), null);
  assert.deepEqual(createReplyKeyboard(), {
    keyboard: [
      [{ text: '🗳️ Vote ngay' }, { text: '🗳️ Tạo poll' }],
      [{ text: '📊 Kết quả poll' }, { text: '🗳️ Quản lý poll' }],
      [{ text: '🔒 Đóng poll' }, { text: '🔄 Đồng bộ bench' }],
      [{ text: '📋 Bench' }, { text: '➕ Thêm mình' }],
      [{ text: '👤 Thêm người' }, { text: '✏️ Sửa bench' }],
      [{ text: '🗑️ Xoá khỏi bench' }],
      [{ text: '🎲 Chia team' }, { text: '⚽ Team' }],
      [{ text: '👥➕ Thêm vào team' }, { text: '🗑️ Xoá khỏi team' }],
      [{ text: '🧩 Điều kiện team' }, { text: '📑 DS điều kiện' }],
      [{ text: '❌ Xoá điều kiện' }, { text: '🧹 Xoá mọi điều kiện' }],
      [{ text: '🏟️ Sân' }, { text: '🚫 Xoá sân' }],
      [{ text: '💰 Tiền sân' }, { text: '💧 Tiền nước' }],
      [{ text: '🏆 Team thắng' }, { text: '🧾 Chia tiền' }],
      [{ text: '👕 Số áo' }, { text: '🙋 Tôi' }],
      [{ text: '📅 Trận hiện tại' }, { text: '🗂️ Các trận' }],
      [{ text: '📣 Gửi Zalo' }, { text: '♻️ Reset' }],
    ],
    resize_keyboard: true,
    one_time_keyboard: false,
    is_persistent: false,
  });
});

test('reply keyboard covers every supported command once with unique labels', () => {
  const keyboard = createReplyKeyboard().keyboard;
  const labels = keyboard.flat().map(button => button.text);
  const commands = labels.map(label => getReplyKeyboardAction(label)?.command);

  assert.equal(new Set(labels).size, labels.length);
  assert.ok(keyboard.every(row => row.length === 1 || row.length === 2));
  assert.ok(keyboard.every(row => row.length > 0));

  const expectedCommands = COMMAND_MANIFEST.filter(
    entry => !['start', 'loser'].includes(entry.name)
  ).map(entry => entry.name);

  assert.deepEqual([...commands].sort(), [...expectedCommands].sort());
});

test('every keyboard label routes through the command pipeline with no args', () => {
  const adapter = createTelegramAdapter({
    bot: new MockBot(),
    router: {
      run: async () => ({ handled: true, result: createTextResult('ok') }),
    },
  });

  for (const row of createReplyKeyboard().keyboard) {
    for (const { text } of row) {
      const context = adapter.toCommandContext(event(text));
      assert.ok(context, `missing context for ${text}`);
      assert.equal(context.command, getReplyKeyboardAction(text).command);
      assert.deepEqual(context.args, []);
    }
  }
});

test('keyboard labels route independently of an optional slash-command filter', async () => {
  const bot = new MockBot();
  const contexts = [];
  const adapter = createTelegramAdapter({
    bot,
    allowedSlashCommands: ['start'],
    router: {
      async run(context) {
        contexts.push(context);
        return { handled: true, result: createTextResult('ok') };
      },
    },
  });

  assert.equal(adapter.toCommandContext(event('⚽ Team')).command, 'team');
  assert.equal(adapter.toCommandContext(event('/team 2')), null);
  assert.equal(adapter.toCommandContext(event('/start')).command, 'start');
  await adapter.handleEvent(event('📋 Bench'));
  assert.equal(contexts[0].command, 'bench');
});

test('start attaches keyboard to source chat and topic', async () => {
  const bot = new MockBot();
  const adapter = createTelegramAdapter({
    bot,
    channelConfig: { chatId: '-100', threads: { main: '88' } },
    router: {
      run: async () => ({
        handled: true,
        result: createTextResult('Help', [], { channel: 'main' }),
      }),
    },
  });

  await adapter.handleEvent(event('/start'));
  assert.equal(bot.sent[0].chatId, '-20');
  assert.equal(bot.sent[0].options.message_thread_id, '4');
  assert.deepEqual(bot.sent[0].options.reply_markup, createReplyKeyboard());
});

test('start does not overwrite inline keyboards or pending input prompts', async () => {
  const bot = new MockBot();
  let call = 0;
  const adapter = createTelegramAdapter({
    bot,
    router: {
      run: async () => {
        call += 1;
        return call === 1
          ? {
              handled: true,
              result: createTextResult('Choose', [{ id: 'x', label: 'X' }]),
            }
          : {
              handled: true,
              result: createTextResult('Enter', [], {
                input: { command: 'bench' },
              }),
            };
      },
    },
  });

  await adapter.handleEvent(event('/start'));
  await adapter.handleEvent(event('/start'));
  assert.equal('inline_keyboard' in bot.sent[0].options.reply_markup, true);
  assert.equal(bot.sent[1].options.reply_markup, undefined);
});

test('keyboard output keeps markup when topic delivery retries without thread', async () => {
  const bot = new MockBot();
  bot.failThreadOnce = true;
  const adapter = createTelegramAdapter({
    bot,
    router: {
      run: async () => ({ handled: true, result: createTextResult('Help') }),
    },
  });

  await adapter.handleEvent(event('/start'));
  assert.equal(bot.sent.length, 2);
  assert.equal(bot.sent[1].options.message_thread_id, undefined);
  assert.deepEqual(bot.sent[1].options.reply_markup, createReplyKeyboard());
});

test('gate blocks keyboard labels before routing', async () => {
  const bot = new MockBot();
  let routed = false;
  const adapter = createTelegramAdapter({
    bot,
    commandGate: {
      check: async () => ({ available: true, commandsEnabled: false }),
    },
    router: {
      run: async () => {
        routed = true;
        return { handled: true, result: createTextResult('ok') };
      },
    },
  });

  await adapter.handleEvent(event('📋 Bench'));
  assert.equal(routed, false);
  assert.match(bot.sent[0].text, /paused/i);
});

test('keyboard label cancels pending input and routes its own command', async () => {
  const bot = new MockBot();
  const commands = [];
  const adapter = createTelegramAdapter({
    bot,
    router: {
      async run(context) {
        commands.push(context.command);
        return context.command === 'editbench'
          ? {
              handled: true,
              result: createTextResult('Enter', [], {
                input: { command: 'editbench' },
              }),
            }
          : { handled: true, result: createTextResult('Bench') };
      },
    },
  });

  await adapter.handleEvent(event('/editbench'));
  await adapter.handleEvent(event('📋 Bench'));
  await adapter.handleEvent(event('late reply'));
  assert.deepEqual(commands, ['editbench', 'bench']);
});

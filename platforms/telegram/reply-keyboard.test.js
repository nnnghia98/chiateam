const test = require('node:test');
const assert = require('node:assert/strict');

const { createTextResult } = require('../../core/contracts/command-result');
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

test('reply keyboard maps the four hub rows and keeps Telegram options', () => {
  const expectedActions = [
    ['🗳️ Bình chọn', 'hub', ['vote']],
    ['📋 Bench', 'hub', ['bench']],
    ['⚽ Team', 'hub', ['team']],
    ['🏟️ Sân & Chi phí', 'hub', ['venue']],
    ['🏆 Trận đấu', 'match', []],
    ['👤 Cá nhân', 'me', []],
    ['⚙️ Quản trị', 'hub', ['admin']],
  ];
  for (const [label, command, args] of expectedActions) {
    assert.deepEqual(getReplyKeyboardAction(label), { command, args });
  }
  assert.equal(getReplyKeyboardAction('hello'), null);
  assert.equal(getReplyKeyboardAction('constructor'), null);
  assert.equal(getReplyKeyboardAction('toString'), null);
  assert.equal(getReplyKeyboardAction('/bench 2'), null);
  assert.deepEqual(createReplyKeyboard(), {
    keyboard: [
      [{ text: '🗳️ Bình chọn' }, { text: '📋 Bench' }],
      [{ text: '⚽ Team' }, { text: '🏟️ Sân & Chi phí' }],
      [{ text: '🏆 Trận đấu' }, { text: '👤 Cá nhân' }],
      [{ text: '⚙️ Quản trị' }],
    ],
    resize_keyboard: true,
    one_time_keyboard: false,
    is_persistent: false,
  });
});

test('legacy reply keyboard labels keep opening their old destinations', () => {
  const legacy = [
    ['📣 Gửi Zalo', 'zalosay'],
    ['🗳️ Vote ngay', 'vote'],
    ['🗳️ Tạo vote', 'taopoll'],
    ['🗳️ Tạo poll', 'taopoll'],
    ['📊 Kết quả vote', 'dempoll'],
    ['📊 Kết quả poll', 'dempoll'],
    ['🗳️ Quản lý poll', 'editpoll'],
    ['🔒 Đóng poll', 'clearpoll'],
    ['🔄 Đồng bộ bench', 'sync'],
    ['➕ Thêm mình', 'addme'],
    ['👤 Thêm người', 'add'],
    ['✏️ Sửa bench', 'editbench'],
    ['🗑️ Xoá khỏi bench', 'clearbench'],
    ['🗑️ Xóa khỏi bench', 'clearbench'],
    ['🎲 Chia team', 'chiateam'],
    ['👥➕ Thêm vào team', 'addtoteam'],
    ['🗑️ Xoá khỏi team', 'clearteam'],
    ['🧩 Điều kiện team', 'manifest'],
    ['📑 DS điều kiện', 'manifests'],
    ['❌ Xoá điều kiện', 'removemanifest'],
    ['🧹 Xoá mọi điều kiện', 'clearmanifests'],
    ['🏟️ Sân', 'san'],
    ['🚫 Xoá sân', 'clearsan'],
    ['🚫 Xóa sân', 'clearsan'],
    ['💰 Tiền sân', 'tiensan'],
    ['💧 Tiền nước', 'tiennuoc'],
    ['🏆 Team thắng', 'winner'],
    ['🧾 Chia tiền', 'chiatien'],
    ['👕 Số áo', 'register'],
    ['🙋 Tôi', 'me'],
    ['📅 Trận hiện tại', 'match'],
    ['🗂️ Các trận', 'matches'],
    ['♻️ Reset', 'reset'],
  ];

  for (const [label, command] of legacy) {
    assert.deepEqual(getReplyKeyboardAction(label), { command, args: [] });
  }
  assert.deepEqual(getReplyKeyboardAction('⚽ Chia team'), {
    command: 'hub',
    args: ['team'],
  });
});

test('hub keyboard stays four rows of concise buttons', () => {
  const keyboard = createReplyKeyboard().keyboard;
  const labels = keyboard.flat().map(button => button.text);

  assert.equal(keyboard.length, 4);
  assert.ok(keyboard.every(row => row.length >= 1 && row.length <= 2));
  assert.equal(new Set(labels).size, 7);
  assert.ok(labels.every(label => label.length <= 20));
});

test('every keyboard label routes through the command pipeline with its args', () => {
  const adapter = createTelegramAdapter({
    bot: new MockBot(),
    router: {
      run: async () => ({ handled: true, result: createTextResult('ok') }),
    },
  });

  for (const row of createReplyKeyboard().keyboard) {
    for (const { text } of row) {
      const mapped = getReplyKeyboardAction(text);
      const context = adapter.toCommandContext(event(text));
      assert.ok(context, `missing context for ${text}`);
      assert.equal(context.command, mapped.command);
      assert.deepEqual(context.args, mapped.args);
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

  assert.equal(adapter.toCommandContext(event('⚽ Team')).command, 'hub');
  assert.deepEqual(adapter.toCommandContext(event('⚽ Team')).args, ['team']);
  assert.equal(adapter.toCommandContext(event('/team 2')), null);
  assert.equal(adapter.toCommandContext(event('/start')).command, 'start');
  await adapter.handleEvent(event('⚽ Team'));
  assert.equal(contexts[0].command, 'hub');
  assert.deepEqual(contexts[0].args, ['team']);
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

  await adapter.handleEvent(event('⚽ Team'));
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
  await adapter.handleEvent(event('⚽ Team'));
  await adapter.handleEvent(event('late reply'));
  assert.deepEqual(commands, ['editbench', 'hub']);
});

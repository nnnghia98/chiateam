const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { startBotRuntime } = require('./start-bot');
const { createHubCommand } = require('../core/use-cases/common/hub-command');
const {
  createPhikhacCommand,
} = require('../core/use-cases/management/phikhac-command');
const { createPermissionPolicy } = require('../core/ports/permission-policy');
const {
  TELEGRAM_ALLOWED_SLASH_COMMANDS,
} = require('../platforms/telegram/command-menu');

test('Telegram admin creates a custom fee with menu taps and typed replies', async t => {
  const bot = new EventEmitter();
  const screen = new Map();
  let nextId = 0;
  const state = {
    customFees: null,
    teamA: [[1, { name: 'An' }]],
    teamB: [[2, { name: 'Bình' }]],
    team3A: [],
    team3B: [],
    team3C: [],
  };
  bot.sendMessage = async (chatId, text, options = {}) => {
    nextId += 1;
    screen.set(nextId, { text, markup: options.reply_markup });
    return { message_id: nextId };
  };
  bot.editMessageText = async (text, options) => {
    screen.set(options.message_id, { text, markup: options.reply_markup });
  };
  bot.editMessageReplyMarkup = async (markup, options) => {
    screen.get(options.message_id).markup = markup;
  };
  bot.deleteMessage = async (chatId, messageId) => {
    screen.delete(messageId);
  };
  bot.answerCallbackQuery = async () => {};

  const runtime = startBotRuntime({
    bot,
    definitions: [createHubCommand(), createPhikhacCommand()],
    telegramChannelConfig: {
      chatId: '-100999',
      threads: { main: '8', default: '7' },
    },
    commandGate: {
      check: async () => ({ available: true, commandsEnabled: true }),
    },
    permissionPolicy: createPermissionPolicy({ isAllowed: async () => true }),
    stateRepository: {
      load: async () => structuredClone(state),
      save: async changes => Object.assign(state, structuredClone(changes)),
    },
    allowedSlashCommands: TELEGRAM_ALLOWED_SLASH_COMMANDS,
  });
  t.after(() => runtime.stop());

  const message = {
    chat: { id: 123, type: 'private' },
    from: { id: 123, first_name: 'Admin' },
  };
  const type = text => runtime.adapter.handleEvent({ ...message, text });
  async function tap(label) {
    for (const [messageId, { markup }] of [...screen].reverse()) {
      const button = (markup?.inline_keyboard || [])
        .flat()
        .find(entry => entry.text.includes(label));
      if (!button) continue;
      await runtime.adapter.handleAction({
        id: 'tap',
        data: button.callback_data,
        from: message.from,
        message: { ...message, message_id: messageId, date: 1 },
      });
      return;
    }
    assert.fail(`missing button: ${label}`);
  }

  await type('🏟️ Sân & Chi phí');
  await tap('Phụ phí');
  await tap('Thêm phụ phí');
  await type('Nước tăng lực');
  await type('15000');
  await tap('Tất cả, trừ');
  await tap('An');
  await tap('Xong');
  await tap('Chia đều');
  await tap('Thêm vào chia tiền');

  assert.deepEqual(
    state.customFees.items.map(({ title, enabled, groups }) => ({
      title,
      enabled,
      groups,
    })),
    [
      {
        title: 'Nước tăng lực',
        enabled: true,
        groups: [
          {
            members: null,
            except: [{ key: '1', name: 'An' }],
            amount: 15000,
            split: true,
          },
        ],
      },
    ]
  );
  const latest = [...screen.values()].at(-1);
  assert.equal(screen.size, 1, 'prompts are cleaned up into one menu');
  assert.match(latest.text, /Đã thêm vào chia tiền/);
});

test('Telegram admin sets a custom amount for one person and splits the rest', async t => {
  const bot = new EventEmitter();
  const screen = new Map();
  let nextId = 0;
  const state = {
    customFees: null,
    teamA: [
      [1, { name: 'An' }],
      [2, { name: 'Bình' }],
    ],
    teamB: [[3, { name: 'Cường' }]],
    team3A: [],
    team3B: [],
    team3C: [],
  };
  bot.sendMessage = async (chatId, text, options = {}) => {
    nextId += 1;
    screen.set(nextId, { text, markup: options.reply_markup });
    return { message_id: nextId };
  };
  bot.editMessageText = async (text, options) => {
    screen.set(options.message_id, { text, markup: options.reply_markup });
  };
  bot.editMessageReplyMarkup = async (markup, options) => {
    screen.get(options.message_id).markup = markup;
  };
  bot.deleteMessage = async (chatId, messageId) => {
    screen.delete(messageId);
  };
  bot.answerCallbackQuery = async () => {};

  const runtime = startBotRuntime({
    bot,
    definitions: [createHubCommand(), createPhikhacCommand()],
    telegramChannelConfig: {
      chatId: '-100999',
      threads: { main: '8', default: '7' },
    },
    commandGate: {
      check: async () => ({ available: true, commandsEnabled: true }),
    },
    permissionPolicy: createPermissionPolicy({ isAllowed: async () => true }),
    stateRepository: {
      load: async () => structuredClone(state),
      save: async changes => Object.assign(state, structuredClone(changes)),
    },
    allowedSlashCommands: TELEGRAM_ALLOWED_SLASH_COMMANDS,
  });
  t.after(() => runtime.stop());

  const message = {
    chat: { id: 123, type: 'private' },
    from: { id: 123, first_name: 'Admin' },
  };
  const type = text => runtime.adapter.handleEvent({ ...message, text });
  async function tap(label) {
    for (const [messageId, { markup }] of [...screen].reverse()) {
      const button = (markup?.inline_keyboard || [])
        .flat()
        .find(entry => entry.text.includes(label));
      if (!button) continue;
      await runtime.adapter.handleAction({
        id: 'tap',
        data: button.callback_data,
        from: message.from,
        message: { ...message, message_id: messageId, date: 1 },
      });
      return;
    }
    assert.fail(`missing button: ${label}`);
  }

  await type('🏟️ Sân & Chi phí');
  await tap('Phụ phí');
  await tap('Thêm phụ phí');
  await type('Nhậu');
  await type('1000000');
  await tap('Tất cả (3 người)');
  await tap('Vài người trả riêng');
  await tap('An');
  await type('200000');
  await tap('Xem trước');
  await tap('Thêm vào chia tiền');

  assert.equal(state.customFees.items.length, 1);
  assert.deepEqual(state.customFees.items[0].groups, [
    { members: [{ key: '1', name: 'An' }], split: false, amount: 200000 },
    {
      members: null,
      except: [{ key: '1', name: 'An' }],
      split: true,
      amount: 800000,
    },
  ]);
  const latest = [...screen.values()].at(-1);
  assert.equal(screen.size, 1, 'all prompts are cleaned up into one menu');
  assert.match(latest.text, /An: 200\.000 VND/);
  assert.match(latest.text, /800\.000 VND chia đều/);
});

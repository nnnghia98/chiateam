const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');

const {
  createCommandResult,
  createRichTextResult,
  createTextResult,
} = require('../../core/contracts/command-result');
const {
  createTelegramAdapter,
  createTelegramChannelConfig,
  parseCommandText,
  parseTelegramCommandAction,
} = require('./adapter');
const { startBotRuntime } = require('../../runtime/start-bot');
const {
  createClearvoteCommand,
} = require('../../core/use-cases/management/clearvote-command');
const { createAddCommand } = require('../../core/use-cases/bench/add-command');
const {
  createAddmeCommand,
} = require('../../core/use-cases/bench/addme-command');
const {
  createBenchCommand,
} = require('../../core/use-cases/bench/bench-command');
const {
  createClearbenchCommand,
} = require('../../core/use-cases/bench/clearbench-command');
const {
  createChiateamCommand,
} = require('../../core/use-cases/teams/chiateam-command');
const {
  createTeamCommand,
} = require('../../core/use-cases/teams/team-command');
const {
  createChiatienCommand,
} = require('../../core/use-cases/management/chiatien-command');
const {
  createThanhtoanCommand,
} = require('../../core/use-cases/management/thanhtoan-command');
const {
  createWinnerCommand,
} = require('../../core/use-cases/management/winner-command');
const {
  createMatchCommand,
} = require('../../core/use-cases/matches/match-command');
const {
  createTaovoteCommand,
} = require('../../core/use-cases/management/taovote-command');
const {
  createEditpollCommand,
} = require('../../core/use-cases/management/editpoll-command');
const {
  createSanCommand,
} = require('../../core/use-cases/management/san-command');
const { createHubCommand } = require('../../core/use-cases/common/hub-command');
const { createTelegramPermissionPolicy } = require('./permission-policy');

test('unified Telegram routing sends default replies and photos to the configured destination or source', async () => {
  for (const [destination, chat, thread, expectedChat, expectedThread] of [
    [null, { id: 123, type: 'private' }, undefined, '123', undefined],
    [null, { id: -456, type: 'supergroup' }, 10, '-456', '10'],
    [
      { chatId: '-100999', threadId: '88' },
      { id: 123, type: 'private' },
      undefined,
      '-100999',
      '88',
    ],
    [
      { chatId: '-100999' },
      { id: -456, type: 'group' },
      10,
      '-100999',
      undefined,
    ],
  ]) {
    const bot = new MockTelegramBot();
    const adapter = createTelegramAdapter({
      bot,
      channelConfig: createTelegramChannelConfig({
        TELEGRAM_CHANNEL_ROUTING: JSON.stringify({
          default: destination,
          channels: [],
          routes: {},
        }),
        CHAT_ID: '-100777',
        MAIN_THREAD_ID: '99',
      }),
      router: {
        run: async () => ({
          handled: true,
          result: {
            messages: [
              'source',
              'default',
              'main',
              'announcement',
              'statistics',
            ].map(channel => ({
              text: channel,
              channel,
              segments: [],
              actions: [],
              photoUrl: 'https://example.test/chart.png',
            })),
          },
        }),
      },
    });
    await adapter.handleEvent({
      ...createEvent('/start'),
      chat,
      message_thread_id: thread,
    });
    assert.equal(bot.sentMessages.length, 5);
    for (const sent of [...bot.sentMessages, ...bot.sentPhotos]) {
      assert.equal(sent.chatId, expectedChat);
      assert.equal(sent.options.message_thread_id, expectedThread);
    }
  }
});

test('unified Telegram routes select extra IDs and keep recipient-only and compose messages stable', async () => {
  const bot = new MockTelegramBot();
  const adapter = createTelegramAdapter({
    bot,
    channelConfig: createTelegramChannelConfig({
      TELEGRAM_CHANNEL_ROUTING: {
        default: { chatId: '-100999', threadId: '11' },
        channels: [{ chatId: '-100888', threadId: '22' }],
        routes: { statistics: '-100888/22' },
      },
    }),
    router: {
      run: async () => ({
        handled: true,
        result: {
          messages: [
            { text: 'stats', channel: 'statistics', segments: [], actions: [] },
            { text: 'private', channel: 'private', segments: [], actions: [] },
          ],
        },
      }),
    },
  });
  await adapter.handleEvent(createEvent('/match'));
  assert.equal(bot.sentMessages[0].chatId, '-100888');
  assert.equal(bot.sentMessages[0].options.message_thread_id, '22');
  assert.equal(bot.sentMessages[1].chatId, '123');
  assert.equal(bot.sentMessages[1].options.message_thread_id, undefined);
  await adapter.handleEvent(createEvent('/zalosay'));
  assert.equal(bot.sentMessages[2].chatId, '-456');
  assert.equal(bot.sentMessages[2].options.message_thread_id, '10');
});

test('redirected Telegram prompts accept follow-up input in their destination', async () => {
  const bot = new MockTelegramBot();
  const contexts = [];
  const adapter = createTelegramAdapter({
    bot,
    channelConfig: createTelegramChannelConfig({
      TELEGRAM_CHANNEL_ROUTING: {
        default: { chatId: '-100999', threadId: '88' },
        channels: [],
        routes: {},
      },
    }),
    router: {
      run: async context => {
        contexts.push(context);
        return {
          handled: true,
          result: createTextResult(
            context.args.length ? 'Saved' : 'Enter a name',
            [],
            context.args.length
              ? {}
              : { input: { command: 'editbench', args: [] } }
          ),
        };
      },
    },
  });
  await adapter.handleEvent({
    ...createEvent('/editbench'),
    chat: { id: 123, type: 'private' },
    message_thread_id: undefined,
  });
  assert.equal(
    await adapter.handleEvent({
      ...createEvent('New Name'),
      chat: { id: -100999, type: 'supergroup' },
      message_thread_id: 88,
    }),
    true
  );
  assert.deepEqual(contexts[1].args, ['New Name']);
  assert.equal(contexts[1].command, 'editbench');
  // A group destination keeps prompts and their results as separate messages.
  assert.equal(bot.sentMessages[1].text, 'Saved');
  assert.deepEqual(bot.editedMessages, []);
});

test('unified Telegram does not leak a closed-topic reply into the general group', async () => {
  const bot = new MockTelegramBot();
  let calls = 0;
  bot.sendMessage = async () => {
    calls++;
    throw new Error('TOPIC_CLOSED');
  };
  const adapter = createTelegramAdapter({
    bot,
    channelConfig: createTelegramChannelConfig({
      TELEGRAM_CHANNEL_ROUTING: {
        default: { chatId: '-100999', threadId: '88' },
        channels: [],
        routes: {},
      },
    }),
    router: { run: async () => ({ handled: false }) },
  });
  const context = adapter.toCommandContext(createEvent('/bench'));
  await assert.rejects(
    adapter.sendResult(context, createTextResult('Reply')),
    /TOPIC_CLOSED/
  );
  assert.equal(calls, 1);
});

class MockTelegramBot extends EventEmitter {
  constructor() {
    super();
    this.sentMessages = [];
    this.answeredCallbacks = [];
    this.sentPhotos = [];
    this.editedMessages = [];
    this.editedMarkups = [];
    this.deletedMessages = [];
    this.editAttempts = [];
    this.markupAttempts = [];
    this.editError = null;
    this.markupError = null;
    this.deleteError = null;
    this.photoError = null;
  }

  async sendMessage(chatId, text, options) {
    this.sentMessages.push({ chatId, text, options });
    return { ok: true, message_id: this.sentMessages.length };
  }

  async answerCallbackQuery(id, options) {
    this.answeredCallbacks.push({ id, options });
    return { ok: true };
  }

  async sendPhoto(chatId, photo, options, fileOptions = {}) {
    const entry = { chatId, photo, options };
    if (Object.keys(fileOptions).length > 0) entry.fileOptions = fileOptions;
    this.sentPhotos.push(entry);
    if (this.photoError) throw this.photoError;
    return { ok: true };
  }

  async editMessageReplyMarkup(markup, options) {
    this.markupAttempts.push({ markup, options });

    if (this.markupError) {
      throw this.markupError;
    }

    this.editedMarkups.push({ markup, options });
    return { ok: true, message_id: options.message_id };
  }

  async deleteMessage(chatId, messageId) {
    if (this.deleteError) {
      throw this.deleteError;
    }

    this.deletedMessages.push({ chatId, messageId });
    return { ok: true };
  }

  async editMessageText(text, options) {
    this.editAttempts.push({ text, options });

    if (this.editError) {
      throw this.editError;
    }

    this.editedMessages.push({ text, options });
    return { ok: true, message_id: options.message_id };
  }
}

function createEvent(text = '📋 Bench') {
  return {
    text,
    from: {
      id: 123,
      first_name: 'Nghia',
      last_name: 'Nguyen',
      username: 'nghia',
    },
    chat: { id: -456 },
    message_thread_id: 10,
  };
}

test('Telegram command parser supports mentions and arguments', () => {
  assert.deepEqual(parseCommandText('/TEAM@ChiaTeamBot 3'), {
    command: 'TEAM',
    args: ['3'],
    rawArgs: '3',
  });
  assert.equal(parseCommandText('hello'), null);
  assert.deepEqual(parseTelegramCommandAction('core:cmd:editbench 2'), {
    command: 'editbench',
    args: ['2'],
    rawArgs: '2',
  });
  assert.deepEqual(parseTelegramCommandAction('core:cmd:/addtoteam 2 HOME'), {
    command: 'addtoteam',
    args: ['2', 'HOME'],
    rawArgs: '2 HOME',
  });
  assert.equal(parseTelegramCommandAction('editbench:select:1'), null);
});

test('Telegram adapter supports an optional slash-command filter', () => {
  const bot = new MockTelegramBot();
  const adapter = createTelegramAdapter({
    bot,
    allowedSlashCommands: ['start'],
    router: { run: async () => ({ handled: false }) },
  });

  const context = adapter.toCommandContext(createEvent('/start@ChiaTeamBot'));

  assert.deepEqual(context, {
    command: 'start',
    args: [],
    rawArgs: '',
    actor: {
      platform: 'telegram',
      externalId: '123',
      displayName: 'Nghia Nguyen',
      username: 'nghia',
    },
    conversation: {
      externalId: '-456',
      threadId: '10',
    },
  });
  assert.equal('rawEvent' in context, false);
  assert.equal(adapter.toCommandContext(createEvent('/me')), null);
});

test('Telegram adapter preserves Telegram chat type in the context', () => {
  const bot = new MockTelegramBot();
  const adapter = createTelegramAdapter({
    bot,
    router: { run: async () => ({ handled: false }) },
  });

  const context = adapter.toCommandContext({
    ...createEvent('/start'),
    chat: { id: 123, type: 'private' },
  });

  assert.equal(context.conversation.type, 'private');
});

test('Telegram adapter keeps private results and photos in the source thread', async () => {
  const bot = new MockTelegramBot();
  const adapter = createTelegramAdapter({
    bot,
    channelConfig: {
      chatId: '-100999',
      threads: { statistics: '88' },
    },
    router: {
      run: async () => ({
        handled: true,
        result: {
          messages: [
            {
              text: 'Private stats.',
              actions: [],
              segments: [],
              channel: 'statistics',
              input: null,
              photoUrl: 'https://example.test/chart.png',
            },
          ],
        },
      }),
    },
  });

  await adapter.handleEvent({
    ...createEvent('📋 Bench'),
    chat: { id: 123, type: 'private' },
    message_thread_id: 17,
  });

  assert.deepEqual(bot.sentPhotos, [
    {
      chatId: '123',
      photo: 'https://example.test/chart.png',
      options: { message_thread_id: '17' },
    },
  ]);
  assert.deepEqual(bot.sentMessages[0], {
    chatId: '123',
    text: 'Private stats.',
    options: { message_thread_id: '17' },
  });
});

test('Telegram adapter uses source routing when no team chat is configured', async () => {
  const bot = new MockTelegramBot();
  const adapter = createTelegramAdapter({
    bot,
    channelConfig: { chatId: null, threads: { statistics: '88' } },
    router: {
      run: async () => ({
        handled: true,
        result: createTextResult('Source stats.', [], {
          channel: 'statistics',
        }),
      }),
    },
  });

  await adapter.handleEvent(createEvent('📋 Bench'));

  assert.equal(bot.sentMessages[0].chatId, '-456');
  assert.equal(bot.sentMessages[0].options.message_thread_id, '10');
});

test('Telegram adapter ignores commands not owned by the new runtime', async () => {
  const bot = new MockTelegramBot();
  const adapter = createTelegramAdapter({
    bot,
    router: {
      run: async () => ({ handled: false, result: null }),
    },
  });

  const handled = await adapter.handleEvent(createEvent('/legacy'));

  assert.equal(handled, false);
  assert.equal(bot.sentMessages.length, 0);
});

test('Telegram adapter sends common text and actions to the source thread', async () => {
  const bot = new MockTelegramBot();
  const adapter = createTelegramAdapter({
    bot,
    router: {
      run: async () => ({
        handled: true,
        result: createTextResult('Bench ready.', [
          { id: 'view_team', label: 'View team' },
        ]),
      }),
    },
  });

  const handled = await adapter.handleEvent(createEvent());

  assert.equal(handled, true);
  assert.deepEqual(bot.sentMessages, [
    {
      chatId: '-456',
      text: 'Bench ready.',
      options: {
        message_thread_id: '10',
        reply_markup: {
          inline_keyboard: [
            [{ text: 'View team', callback_data: 'view_team' }],
          ],
        },
      },
    },
  ]);
});

test('Telegram adapter routes command actions and their next text input', async () => {
  const bot = new MockTelegramBot();
  const contexts = [];
  const adapter = createTelegramAdapter({
    bot,
    router: {
      async run(context) {
        contexts.push(context);

        if (context.args.length === 1) {
          return {
            handled: true,
            result: createTextResult('Enter a new name.', [], {
              input: { command: 'editbench', args: context.args },
            }),
          };
        }

        return {
          handled: true,
          result: createTextResult(`Renamed to ${context.args[1]}.`),
        };
      },
    },
  });

  const actionHandled = await adapter.handleAction({
    id: 'callback-1',
    data: 'core:cmd:editbench 2',
    from: createEvent().from,
    message: {
      chat: { id: -456 },
      message_thread_id: 10,
      message_id: 99,
    },
  });
  const inputHandled = await adapter.handleEvent(createEvent('New Name'));

  assert.equal(actionHandled, true);
  assert.equal(inputHandled, true);
  assert.deepEqual(
    contexts.map(context => ({
      command: context.command,
      args: context.args,
    })),
    [
      { command: 'editbench', args: ['2'] },
      { command: 'editbench', args: ['2', 'New Name'] },
    ]
  );
  assert.deepEqual(bot.answeredCallbacks, [
    {
      id: 'callback-1',
      options: { text: '', show_alert: false },
    },
  ]);
  // The tap message has no chat type, so it is treated as a group: prompts and
  // their results stay separate messages.
  assert.equal(bot.sentMessages[0].text, 'Enter a new name.');
  assert.equal(bot.sentMessages[1].text, 'Renamed to New Name.');
  assert.deepEqual(bot.editedMessages, []);
});

test('Telegram menu taps edit the tapped message in place', async () => {
  const bot = new MockTelegramBot();
  const adapter = createTelegramAdapter({
    bot,
    router: {
      run: async context => ({
        handled: true,
        result: createTextResult(`Trang ${context.args[1]}`, [
          {
            id: 'editbench_page_3',
            label: 'Tiếp >',
            command: '/editbench page 3',
          },
        ]),
      }),
    },
  });

  const handled = await adapter.handleAction({
    id: 'page-2',
    data: 'core:cmd:editbench page 2',
    from: createEvent().from,
    message: {
      chat: { id: -456, type: 'supergroup' },
      message_thread_id: 10,
      message_id: 77,
    },
  });

  assert.equal(handled, true);
  assert.deepEqual(bot.sentMessages, []);
  assert.deepEqual(bot.editedMessages, [
    {
      text: 'Trang 2',
      options: {
        chat_id: '-456',
        message_id: 77,
        reply_markup: {
          inline_keyboard: [
            [{ text: 'Tiếp >', callback_data: 'core:cmd:editbench page 3' }],
          ],
        },
      },
    },
  ]);
});

test('Telegram removes the keyboard when an edit has no actions left', async () => {
  const bot = new MockTelegramBot();
  const adapter = createTelegramAdapter({
    bot,
    router: {
      run: async () => ({
        handled: true,
        result: createTextResult('✅ Đã đổi tên: Minh → Nam'),
      }),
    },
  });

  await adapter.handleAction({
    id: 'rename-done',
    data: 'core:cmd:editbench 2 Nam',
    from: createEvent().from,
    message: {
      chat: { id: 123, type: 'private' },
      message_id: 55,
    },
  });

  assert.deepEqual(bot.editedMessages, [
    {
      text: '✅ Đã đổi tên: Minh → Nam',
      options: {
        chat_id: '123',
        message_id: 55,
        reply_markup: { inline_keyboard: [] },
      },
    },
  ]);
  assert.deepEqual(bot.sentMessages, []);
});

test('Telegram keeps the tapped menu and sends a typed prompt as a second message', async () => {
  const bot = new MockTelegramBot();
  const contexts = [];
  const adapter = createTelegramAdapter({
    bot,
    router: {
      async run(context) {
        contexts.push(context);

        if (context.args.length === 1) {
          return {
            handled: true,
            result: createTextResult('✏️ Nhập tên mới cho Minh.', [], {
              input: { command: 'editbench', args: ['2'] },
            }),
          };
        }

        return {
          handled: true,
          result: createTextResult(`✅ Đã đổi tên: Minh → ${context.args[1]}`),
        };
      },
    },
  });

  await adapter.handleAction({
    id: 'select-2',
    data: 'core:cmd:editbench 2',
    from: createEvent().from,
    message: {
      chat: { id: 123, type: 'private' },
      message_id: 77,
      text: '📋 Chọn member:',
      reply_markup: {
        inline_keyboard: [
          [{ text: '2. Minh', callback_data: 'core:cmd:editbench 2' }],
        ],
      },
    },
  });

  assert.deepEqual(
    bot.sentMessages.map(message => message.text),
    ['✏️ Nhập tên mới cho Minh.']
  );
  assert.deepEqual(bot.editedMessages, []);
  assert.equal(bot.editedMarkups.length, 1);
  assert.deepEqual(bot.editedMarkups[0].options, {
    chat_id: '123',
    message_id: 77,
  });
  const backButton = bot.editedMarkups[0].markup.inline_keyboard.at(-1)[0];
  assert.equal(backButton.text, '◀️ Quay lại');
  assert.match(backButton.callback_data, /^ib:/);
  assert.ok(backButton.callback_data.length <= 64);

  assert.equal(
    await adapter.handleEvent({
      ...createEvent('Nam'),
      chat: { id: 123, type: 'private' },
      message_thread_id: undefined,
    }),
    true
  );

  assert.deepEqual(bot.deletedMessages, [{ chatId: '123', messageId: 1 }]);
  assert.deepEqual(
    bot.editedMessages.map(message => ({
      text: message.text,
      messageId: message.options.message_id,
    })),
    [{ text: '✅ Đã đổi tên: Minh → Nam', messageId: 77 }]
  );
  assert.deepEqual(bot.editedMessages[0].options.reply_markup, {
    inline_keyboard: [],
  });
  assert.deepEqual(contexts[1].args, ['2', 'Nam']);
});

test('Telegram Back removes the temporary prompt and restores the menu', async () => {
  const bot = new MockTelegramBot();
  const adapter = createTelegramAdapter({
    bot,
    router: {
      async run(context) {
        if (context.args.length === 1) {
          return {
            handled: true,
            result: createTextResult('✏️ Nhập tên mới:', [], {
              input: { command: 'editbench', args: ['2'] },
            }),
          };
        }

        return { handled: true, result: createTextResult('Saved') };
      },
    },
  });
  const menu = {
    chat: { id: 123, type: 'private' },
    message_id: 77,
    text: '📋 Chọn member:',
    reply_markup: {
      inline_keyboard: [
        [{ text: '2. Minh', callback_data: 'core:cmd:editbench 2' }],
      ],
    },
  };
  const from = createEvent().from;

  await adapter.handleAction({
    id: 'select',
    data: 'core:cmd:editbench 2',
    from,
    message: menu,
  });
  const back = bot.editedMarkups[0].markup.inline_keyboard.at(-1)[0];

  assert.equal(
    await adapter.handleAction({
      id: 'back',
      data: back.callback_data,
      from,
      message: menu,
    }),
    true
  );

  assert.deepEqual(bot.deletedMessages, [{ chatId: '123', messageId: 1 }]);
  assert.deepEqual(bot.editedMarkups.at(-1).markup, menu.reply_markup);
  assert.equal(await adapter.handleEvent(typedEvent('Nam')), false);
});

test('Telegram dismisses a temporary prompt when another menu button is tapped', async () => {
  const bot = new MockTelegramBot();
  const adapter = createTelegramAdapter({
    bot,
    router: {
      async run(context) {
        if (context.args[0] === 'page') {
          return {
            handled: true,
            result: createTextResult('Trang 2', [
              { id: 'next', label: 'Tiếp >', command: '/editbench page 3' },
            ]),
          };
        }

        return {
          handled: true,
          result: createTextResult('✏️ Nhập tên mới:', [], {
            input: { command: 'editbench', args: ['2'] },
          }),
        };
      },
    },
  });
  const menu = { chat: { id: 123, type: 'private' }, message_id: 77 };
  const from = createEvent().from;

  await adapter.handleAction({
    id: 'select',
    data: 'core:cmd:editbench 2',
    from,
    message: menu,
  });
  await adapter.handleAction({
    id: 'page',
    data: 'core:cmd:editbench page 2',
    from,
    message: menu,
  });

  assert.deepEqual(bot.deletedMessages, [{ chatId: '123', messageId: 1 }]);
  assert.match(bot.editedMessages.at(-1).text, /Trang 2/);
  assert.equal(await adapter.handleEvent(typedEvent('Nam')), false);
});

test('Telegram dismisses a temporary prompt when a typed command starts', async () => {
  const bot = new MockTelegramBot();
  const adapter = createTelegramAdapter({
    bot,
    router: {
      async run(context) {
        if (context.command === 'bench') {
          return { handled: true, result: createTextResult('Bench') };
        }

        if (context.args.length === 0) {
          return {
            handled: true,
            result: createTextResult('✏️ Nhập tên mới:', [], {
              input: { command: 'editbench', args: ['2'] },
            }),
          };
        }

        return { handled: true, result: createTextResult('Saved') };
      },
    },
  });

  await adapter.handleEvent(typedEvent('/editbench'));
  assert.equal(bot.sentMessages.length, 1);

  await adapter.handleEvent(typedEvent('/bench'));

  assert.deepEqual(bot.deletedMessages, [{ chatId: '123', messageId: 1 }]);
  assert.equal(await adapter.handleEvent(typedEvent('Nam')), false);
});

test('Telegram survives missing or failing deleteMessage cleanup', async () => {
  for (const mode of ['missing', 'failing']) {
    const bot = new MockTelegramBot();
    const adapter = createTelegramAdapter({
      bot,
      router: {
        async run(context) {
          if (context.args.length === 1) {
            return {
              handled: true,
              result: createTextResult('✏️ Nhập tên mới:', [], {
                input: { command: 'editbench', args: ['2'] },
              }),
            };
          }

          return { handled: true, result: createTextResult('Saved') };
        },
      },
    });
    const menu = { chat: { id: 123, type: 'private' }, message_id: 77 };

    await adapter.handleAction({
      id: `select-${mode}`,
      data: 'core:cmd:editbench 2',
      from: createEvent().from,
      message: menu,
    });

    if (mode === 'missing') {
      bot.deleteMessage = undefined;
    } else {
      bot.deleteError = new Error('message to delete not found');
    }

    assert.equal(await adapter.handleEvent(typedEvent('Nam')), true, mode);
    assert.match(bot.editedMessages.at(-1).text, /Saved/, mode);
  }
});

test('Telegram keeps short choices on inline buttons without a second message', async () => {
  const bot = new MockTelegramBot();
  const adapter = createTelegramAdapter({
    bot,
    router: {
      run: async () => ({
        handled: true,
        result: createTextResult('Chọn đội:', [
          { id: 'home', label: 'HOME', command: '/chiateam home' },
          { id: 'away', label: 'AWAY', command: '/chiateam away' },
        ]),
      }),
    },
  });

  await adapter.handleAction({
    id: 'choice',
    data: 'core:cmd:chiateam',
    from: createEvent().from,
    message: { chat: { id: 123, type: 'private' }, message_id: 88 },
  });

  assert.deepEqual(bot.sentMessages, []);
  assert.equal(bot.editedMessages.length, 1);
  assert.match(bot.editedMessages[0].text, /Chọn đội/);
  assert.equal(
    bot.editedMessages[0].options.reply_markup.inline_keyboard.flat().length,
    2
  );
  assert.deepEqual(bot.deletedMessages, []);
  assert.deepEqual(bot.editedMarkups, []);
});

test('Telegram group prompts stay temporary and keep the shared menu intact', async () => {
  const bot = new MockTelegramBot();
  const adapter = createTelegramAdapter({
    bot,
    router: {
      async run(context) {
        if (context.args.length === 1) {
          return {
            handled: true,
            result: createTextResult('✏️ Nhập tên mới:', [], {
              input: { command: 'editbench', args: ['2'] },
            }),
          };
        }

        return { handled: true, result: createTextResult('Saved') };
      },
    },
  });
  const menu = {
    chat: { id: -456, type: 'supergroup' },
    message_thread_id: 10,
    message_id: 77,
  };

  await adapter.handleAction({
    id: 'select',
    data: 'core:cmd:editbench 2',
    from: createEvent().from,
    message: menu,
  });
  assert.deepEqual(bot.editedMarkups, []);

  assert.equal(
    await adapter.handleEvent({
      ...createEvent('Nam'),
      chat: { id: -456, type: 'supergroup' },
      message_thread_id: 10,
    }),
    true
  );

  assert.deepEqual(
    bot.sentMessages.map(message => message.text),
    ['✏️ Nhập tên mới:', 'Saved']
  );
  assert.deepEqual(bot.deletedMessages, [{ chatId: '-456', messageId: 1 }]);
  assert.deepEqual(bot.editedMessages, []);
});

test('Telegram posts a new message when a tap reply cannot replace the tapped one', async () => {
  const tap = {
    chat: { id: -456, type: 'supergroup' },
    message_thread_id: 10,
    message_id: 77,
  };
  const cases = [
    {
      label: 'several messages',
      expectedSends: 2,
      result: createCommandResult({
        messages: [{ text: 'First' }, { text: 'Second' }],
      }),
    },
    {
      label: 'a photo',
      result: createCommandResult({
        messages: [
          { text: 'Chart', photoUrl: 'https://example.test/chart.png' },
        ],
      }),
    },
    {
      label: 'another destination',
      channelConfig: createTelegramChannelConfig({
        TELEGRAM_CHANNEL_ROUTING: JSON.stringify({
          default: { chatId: '-100999', threadId: '88' },
          channels: [],
          routes: {},
        }),
      }),
      result: createTextResult('Routed'),
    },
    {
      label: 'a missing message id',
      message: {
        chat: { id: -456, type: 'supergroup' },
        message_thread_id: 10,
      },
      result: createTextResult('Routed'),
    },
    {
      label: 'a non-positive message id',
      message: {
        chat: { id: -456, type: 'supergroup' },
        message_thread_id: 10,
        message_id: 0,
      },
      result: createTextResult('Routed'),
    },
    {
      label: 'an inaccessible message',
      message: {
        chat: { id: -456, type: 'supergroup' },
        message_thread_id: 10,
        message_id: 77,
        date: 0,
      },
      result: createTextResult('Routed'),
    },
    {
      label: 'a topic-only mismatch',
      channelConfig: createTelegramChannelConfig({
        TELEGRAM_CHANNEL_ROUTING: JSON.stringify({
          default: null,
          channels: [{ chatId: '-456', threadId: '88' }],
          routes: { main: '-456/88' },
        }),
      }),
      result: createCommandResult({
        messages: [{ text: 'Main topic', channel: 'main' }],
      }),
    },
    {
      label: 'a missing edit client',
      withoutEditClient: true,
      result: createTextResult('Routed'),
    },
    {
      label: 'an edit error',
      expectedAttempts: 1,
      message: { chat: { id: 123, type: 'private' }, message_id: 77 },
      editError: Object.assign(
        new Error("ETELEGRAM: 400 Bad Request: message can't be edited"),
        { response: { body: { error_code: 400 } } }
      ),
      result: createTextResult('Routed'),
    },
  ];

  for (const testCase of cases) {
    const bot = new MockTelegramBot();
    bot.editError = testCase.editError ?? null;
    if (testCase.withoutEditClient) {
      bot.editMessageText = undefined;
    }
    const adapter = createTelegramAdapter({
      bot,
      onError: () => {},
      ...(testCase.channelConfig
        ? { channelConfig: testCase.channelConfig }
        : {}),
      router: {
        run: async () => ({ handled: true, result: testCase.result }),
      },
    });

    const handled = await adapter.handleAction({
      id: `case-${testCase.label}`,
      data: 'core:cmd:editbench 2',
      from: createEvent().from,
      message: testCase.message ?? tap,
    });

    assert.equal(handled, true, testCase.label);
    assert.equal(
      bot.editAttempts.length,
      testCase.expectedAttempts ?? 0,
      testCase.label
    );
    assert.deepEqual(bot.editedMessages, [], testCase.label);
    assert.equal(
      bot.sentMessages.length,
      testCase.expectedSends ?? 1,
      testCase.label
    );
  }
});

test('Telegram treats an unchanged edit as a successful tap', async () => {
  const bot = new MockTelegramBot();
  bot.editError = Object.assign(
    new Error(
      'ETELEGRAM: 400 Bad Request: message is not modified: specified new ' +
        'message content and reply markup are exactly the same as a current ' +
        'content and reply markup of the message'
    ),
    {
      response: {
        body: {
          error_code: 400,
          description:
            'Bad Request: message is not modified: specified new message ' +
            'content and reply markup are exactly the same as a current ' +
            'content and reply markup of the message',
        },
      },
    }
  );
  const adapter = createTelegramAdapter({
    bot,
    router: {
      run: async () => ({
        handled: true,
        result: createTextResult('Trang 2', [
          { id: 'next', label: 'Tiếp >', command: '/editbench page 2' },
        ]),
      }),
    },
  });

  assert.equal(
    await adapter.handleAction({
      id: 'double-tap',
      data: 'core:cmd:editbench page 2',
      from: createEvent().from,
      message: {
        chat: { id: -456, type: 'supergroup' },
        message_thread_id: 10,
        message_id: 77,
      },
    }),
    true
  );

  assert.equal(bot.editAttempts.length, 1);
  assert.deepEqual(bot.sentMessages, []);
});

test('Telegram group menus only edit menu navigation', async () => {
  const tap = {
    chat: { id: -456, type: 'supergroup' },
    message_thread_id: 10,
    message_id: 77,
  };
  const plainResults = [
    ['a confirmation', '✅ Đã đóng và xóa vote.'],
    ['a denial', '⛔ Chỉ admin mới có quyền.'],
    ['an error', '❌ Không thể tải bench hiện tại từ API.'],
  ];

  for (const [label, text] of plainResults) {
    const bot = new MockTelegramBot();
    const adapter = createTelegramAdapter({
      bot,
      router: {
        run: async () => ({
          handled: true,
          result: createTextResult(text),
        }),
      },
    });

    await adapter.handleAction({
      id: `plain-${label}`,
      data: 'core:cmd:clearpoll confirm',
      from: createEvent().from,
      message: tap,
    });

    assert.equal(bot.editedMessages.length, 0, label);
    assert.equal(bot.sentMessages.length, 1, label);
  }

  const promptBot = new MockTelegramBot();
  const promptAdapter = createTelegramAdapter({
    bot: promptBot,
    router: {
      run: async () => ({
        handled: true,
        result: createTextResult('✏️ Nhập tên mới cho Minh.', [], {
          input: { command: 'editbench', args: ['2'] },
        }),
      }),
    },
  });
  await promptAdapter.handleAction({
    id: 'group-prompt',
    data: 'core:cmd:editbench 2',
    from: createEvent().from,
    message: tap,
  });
  assert.equal(promptBot.editedMessages.length, 0);
  assert.equal(promptBot.sentMessages.length, 1);

  const navBot = new MockTelegramBot();
  const navAdapter = createTelegramAdapter({
    bot: navBot,
    router: {
      run: async () => ({
        handled: true,
        result: createTextResult('Trang 2', [
          { id: 'next', label: 'Tiếp >', command: '/editbench page 2' },
        ]),
      }),
    },
  });
  await navAdapter.handleAction({
    id: 'navigate',
    data: 'core:cmd:editbench page 2',
    from: createEvent().from,
    message: tap,
  });
  assert.equal(navBot.editedMessages.length, 1);
  assert.deepEqual(navBot.sentMessages, []);
});

test('Telegram edits keep the rendered MarkdownV2 text', async () => {
  const bot = new MockTelegramBot();
  const adapter = createTelegramAdapter({
    bot,
    router: {
      run: async () => ({
        handled: true,
        result: createRichTextResult(
          [{ text: 'HOME (1):', bold: true }, { text: '\nHome_player' }],
          [{ id: 'next', label: 'Tiếp >', command: '/bench page 2' }]
        ),
      }),
    },
  });

  await adapter.handleAction({
    id: 'rich',
    data: 'core:cmd:bench page 2',
    from: createEvent().from,
    message: {
      chat: { id: -456, type: 'supergroup' },
      message_thread_id: 10,
      message_id: 77,
    },
  });

  assert.deepEqual(bot.editedMessages, [
    {
      text: '*HOME \\(1\\):*\nHome\\_player',
      options: {
        chat_id: '-456',
        message_id: 77,
        parse_mode: 'MarkdownV2',
        reply_markup: {
          inline_keyboard: [
            [{ text: 'Tiếp >', callback_data: 'core:cmd:bench page 2' }],
          ],
        },
      },
    },
  ]);
  assert.deepEqual(bot.sentMessages, []);
});

test('Telegram replaces an invalid retry prompt and drops an expired reply', async () => {
  const bot = new MockTelegramBot();
  let clock = 1000;
  const adapter = createTelegramAdapter({
    bot,
    now: () => clock,
    interactionTtlMs: 5000,
    router: {
      async run(context) {
        if (context.args.length === 1) {
          return {
            handled: true,
            result: createTextResult('✏️ Nhập tên mới cho Minh.', [], {
              input: { command: 'editbench', args: ['2'] },
            }),
          };
        }

        if (String(context.args[1]).includes('!')) {
          return {
            handled: true,
            result: createTextResult(
              '⚠️ Tên mới không hợp lệ.\n\n✏️ Nhập tên mới cho Minh.',
              [],
              { input: { command: 'editbench', args: ['2'] } }
            ),
          };
        }

        return {
          handled: true,
          result: createTextResult(`✅ Đã đổi tên: Minh → ${context.args[1]}`),
        };
      },
    },
  });
  const menu = { chat: { id: 123, type: 'private' }, message_id: 77 };
  const typed = text => ({
    ...createEvent(text),
    chat: { id: 123, type: 'private' },
    message_thread_id: undefined,
  });

  await adapter.handleAction({
    id: 'select',
    data: 'core:cmd:editbench 2',
    from: createEvent().from,
    message: menu,
  });
  assert.equal(await adapter.handleEvent(typed('bad!')), true);
  assert.equal(await adapter.handleEvent(typed('Nam')), true);

  assert.deepEqual(
    bot.sentMessages.map(message => message.text),
    [
      '✏️ Nhập tên mới cho Minh.',
      '⚠️ Tên mới không hợp lệ.\n\n✏️ Nhập tên mới cho Minh.',
    ]
  );
  assert.deepEqual(bot.deletedMessages, [
    { chatId: '123', messageId: 1 },
    { chatId: '123', messageId: 2 },
  ]);
  assert.deepEqual(
    bot.editedMessages.map(message => message.text),
    ['✅ Đã đổi tên: Minh → Nam']
  );
  assert.deepEqual(
    bot.editedMessages.map(message => message.options.message_id),
    [77]
  );

  // The linked menu now shows a result, so the next tap arms a fresh prompt.
  await adapter.handleAction({
    id: 'select-again',
    data: 'core:cmd:editbench 2',
    from: createEvent().from,
    message: menu,
  });
  assert.deepEqual(
    bot.sentMessages.map(message => message.text),
    [
      '✏️ Nhập tên mới cho Minh.',
      '⚠️ Tên mới không hợp lệ.\n\n✏️ Nhập tên mới cho Minh.',
      '✏️ Nhập tên mới cho Minh.',
    ]
  );

  const editsBeforeExpiry = bot.editedMessages.length;
  const sendsBeforeExpiry = bot.sentMessages.length;
  clock += 6000;

  assert.equal(await adapter.handleEvent(typed('Late')), false);
  assert.equal(bot.editedMessages.length, editsBeforeExpiry);
  assert.equal(bot.sentMessages.length, sendsBeforeExpiry);
});

test('Telegram group prompts stay separate messages for two admins', async () => {
  const bot = new MockTelegramBot();
  const contexts = [];
  const adapter = createTelegramAdapter({
    bot,
    router: {
      async run(context) {
        contexts.push({ actor: context.actor.externalId, args: context.args });

        if (context.args.length === 1) {
          return {
            handled: true,
            result: createTextResult(
              `✏️ Nhập tên mới cho #${context.args[0]}.`,
              [],
              { input: { command: 'editbench', args: context.args } }
            ),
          };
        }

        return {
          handled: true,
          result: createTextResult(
            `✅ Đã đổi tên #${context.args[0]} → ${context.args[1]}`
          ),
        };
      },
    },
  });
  const groupMenu = {
    chat: { id: -456, type: 'supergroup' },
    message_thread_id: 10,
    message_id: 77,
  };

  await adapter.handleAction({
    id: 'admin-a',
    data: 'core:cmd:editbench 1',
    from: { id: 123, first_name: 'A' },
    message: groupMenu,
  });
  await adapter.handleAction({
    id: 'admin-b',
    data: 'core:cmd:editbench 2',
    from: { id: 456, first_name: 'B' },
    message: groupMenu,
  });
  await adapter.handleEvent({
    ...createEvent('Nam'),
    from: { id: 123, first_name: 'A' },
    chat: { id: -456, type: 'supergroup' },
    message_thread_id: 10,
  });

  assert.deepEqual(bot.editedMessages, []);
  assert.deepEqual(
    bot.sentMessages.map(message => message.text),
    [
      '✏️ Nhập tên mới cho #1.',
      '✏️ Nhập tên mới cho #2.',
      '✅ Đã đổi tên #1 → Nam',
    ]
  );
  assert.deepEqual(contexts.at(-1), { actor: '123', args: ['1', 'Nam'] });
});

test('Telegram drops a slower earlier tap when a newer tap wins', async () => {
  const bot = new MockTelegramBot();
  let releaseSlow;
  const slowGate = new Promise(resolve => {
    releaseSlow = resolve;
  });
  const adapter = createTelegramAdapter({
    bot,
    router: {
      async run(context) {
        if (context.args[1] === '2') {
          await slowGate;
          return {
            handled: true,
            result: createTextResult('First page', [
              { id: 'next', label: 'Tiếp >', command: '/editbench page 2' },
            ]),
          };
        }

        return {
          handled: true,
          result: createTextResult('Second page', [
            { id: 'next', label: 'Tiếp >', command: '/editbench page 3' },
          ]),
        };
      },
    },
  });
  const menu = { chat: { id: 123, type: 'private' }, message_id: 77 };

  const slow = adapter.handleAction({
    id: 'slow',
    data: 'core:cmd:editbench page 2',
    from: createEvent().from,
    message: menu,
  });
  const fast = await adapter.handleAction({
    id: 'fast',
    data: 'core:cmd:editbench page 3',
    from: createEvent().from,
    message: menu,
  });
  releaseSlow();

  assert.equal(await slow, true);
  assert.equal(fast, true);
  assert.deepEqual(
    bot.editedMessages.map(message => message.text),
    ['Second page']
  );
  assert.deepEqual(bot.sentMessages, []);
});

test('Telegram zalosay actions keep posting new messages', async () => {
  const bot = new MockTelegramBot();
  const adapter = createTelegramAdapter({
    bot,
    router: {
      async run(context) {
        if (context.args[0] === 'confirm') {
          return {
            handled: true,
            result: createTextResult('Draft ready.'),
          };
        }

        if (context.args.length === 0) {
          return {
            handled: true,
            result: createTextResult('Enter the broadcast.', [], {
              input: { command: 'zalosay', args: [] },
            }),
          };
        }

        return {
          handled: true,
          result: createTextResult('Broadcast queued.'),
        };
      },
    },
  });

  await adapter.handleAction({
    id: 'compose',
    data: 'core:cmd:zalosay confirm 11111111-1111-4111-8111-111111111111',
    from: createEvent().from,
    message: { chat: { id: 123, type: 'private' }, message_id: 77 },
  });
  assert.equal(await adapter.handleEvent(createEvent('/zalosay')), true);
  assert.equal(await adapter.handleEvent(createEvent('Hello team')), true);

  assert.equal(bot.editAttempts.length, 0);
  assert.deepEqual(
    bot.sentMessages.map(message => message.text),
    ['Draft ready.', 'Enter the broadcast.', 'Broadcast queued.']
  );
});

test('Telegram keeps a prompt input keyed to the chat it actually reached', async () => {
  const bot = new MockTelegramBot();
  const send = bot.sendMessage.bind(bot);
  let attempts = 0;
  bot.sendMessage = async (...args) => {
    attempts += 1;

    if (attempts === 1) {
      throw new Error('TOPIC_CLOSED');
    }

    return send(...args);
  };
  const contexts = [];
  const adapter = createTelegramAdapter({
    bot,
    channelConfig: { chatId: '-100999', threads: { default: '7' } },
    router: {
      async run(context) {
        contexts.push(context.args);

        if (context.args.length === 0) {
          return {
            handled: true,
            result: createTextResult('✏️ Nhập tên mới cho Minh.', [], {
              input: { command: 'editbench', args: ['2'] },
            }),
          };
        }

        return {
          handled: true,
          result: createTextResult(`✅ Đã đổi tên: Minh → ${context.args[1]}`),
        };
      },
    },
  });

  await adapter.handleEvent({
    ...createEvent('/editbench'),
    chat: { id: 123, type: 'private' },
    message_thread_id: 17,
  });
  assert.equal(bot.sentMessages.length, 1);

  assert.equal(
    await adapter.handleEvent({
      ...createEvent('Nam'),
      chat: { id: 123, type: 'private' },
      message_thread_id: undefined,
    }),
    true
  );

  assert.deepEqual(contexts[1], ['2', 'Nam']);
  assert.deepEqual(bot.deletedMessages, [{ chatId: '123', messageId: 1 }]);
  assert.deepEqual(
    bot.sentMessages.map(message => ({
      text: message.text,
      messageId: message.options.message_id,
    })),
    [
      { text: '✏️ Nhập tên mới cho Minh.', messageId: undefined },
      { text: '✅ Đã đổi tên: Minh → Nam', messageId: undefined },
    ]
  );
  assert.deepEqual(bot.editedMessages, []);
});

test('Telegram compose confirmations keep reporting when another tap lands', async () => {
  const bot = new MockTelegramBot();
  let releaseConfirm;
  const confirmStarted = new Promise(resolve => {
    releaseConfirm = resolve;
  });
  let calls = 0;
  const adapter = createTelegramAdapter({
    bot,
    router: {
      async run() {
        calls += 1;

        if (calls === 1) {
          await confirmStarted;
          return {
            handled: true,
            result: createTextResult('📤 Đã gửi 3 tin nhắn.'),
          };
        }

        return {
          handled: true,
          result: createTextResult('Trang 2', [
            { id: 'next', label: 'Tiếp >', command: '/editbench page 2' },
          ]),
        };
      },
    },
  });
  const menu = { chat: { id: 123, type: 'private' }, message_id: 77 };

  const slowConfirm = adapter.handleAction({
    id: 'confirm',
    data: 'core:cmd:zalosay confirm 11111111-1111-4111-8111-111111111111',
    from: createEvent().from,
    message: menu,
  });
  const other = await adapter.handleAction({
    id: 'other',
    data: 'core:cmd:editbench page 2',
    from: createEvent().from,
    message: menu,
  });
  releaseConfirm();

  assert.equal(await slowConfirm, true);
  assert.equal(other, true);
  assert.deepEqual(
    bot.sentMessages.map(message => message.text),
    ['📤 Đã gửi 3 tin nhắn.']
  );
  assert.deepEqual(
    bot.editedMessages.map(message => message.text),
    ['Trang 2']
  );
});

test('Telegram keeps a newer prompt answerable while a compose confirmation finishes', async () => {
  const bot = new MockTelegramBot();
  let releaseConfirm;
  const confirmGate = new Promise(resolve => {
    releaseConfirm = resolve;
  });
  const contexts = [];
  const adapter = createTelegramAdapter({
    bot,
    router: {
      async run(context) {
        contexts.push(context.args);

        if (context.args[0] === 'confirm') {
          await confirmGate;
          return {
            handled: true,
            result: createTextResult('📤 Đã gửi 3 tin nhắn.'),
          };
        }

        if (context.args.length === 1) {
          return {
            handled: true,
            result: createTextResult('✏️ Nhập tên mới cho Minh.', [], {
              input: { command: 'editbench', args: ['2'] },
            }),
          };
        }

        return {
          handled: true,
          result: createTextResult(`✅ Đã đổi tên: Minh → ${context.args[1]}`),
        };
      },
    },
  });
  const menu = { chat: { id: 123, type: 'private' }, message_id: 77 };

  const slowConfirm = adapter.handleAction({
    id: 'confirm',
    data: 'core:cmd:zalosay confirm 11111111-1111-4111-8111-111111111111',
    from: createEvent().from,
    message: menu,
  });
  const promptTap = await adapter.handleAction({
    id: 'select',
    data: 'core:cmd:editbench 2',
    from: createEvent().from,
    message: menu,
  });
  releaseConfirm();

  assert.equal(await slowConfirm, true);
  assert.equal(promptTap, true);
  assert.equal(await adapter.handleEvent(typedEvent('Nam')), true);

  assert.deepEqual(contexts.at(-1), ['2', 'Nam']);
  assert.deepEqual(
    bot.sentMessages.map(message => message.text),
    ['✏️ Nhập tên mới cho Minh.', '📤 Đã gửi 3 tin nhắn.']
  );
  assert.deepEqual(
    bot.editedMessages.map(message => message.text),
    ['✅ Đã đổi tên: Minh → Nam']
  );
  assert.deepEqual(bot.deletedMessages, [{ chatId: '123', messageId: 1 }]);
});

test('Telegram keeps an applied rename when a blocked tap arrives', async () => {
  const bot = new MockTelegramBot();
  let releaseRename;
  let renameStarted;
  const renameGate = new Promise(resolve => {
    releaseRename = resolve;
  });
  const renameRouting = new Promise(resolve => {
    renameStarted = resolve;
  });
  let checks = 0;
  const adapter = createTelegramAdapter({
    bot,
    commandGate: {
      check: async () => {
        checks += 1;
        return { available: true, commandsEnabled: checks <= 2 };
      },
    },
    router: {
      async run(context) {
        if (context.args.length === 1) {
          return {
            handled: true,
            result: createTextResult('✏️ Nhập tên mới cho Minh.', [], {
              input: { command: 'editbench', args: ['2'] },
            }),
          };
        }

        renameStarted();
        await renameGate;
        return {
          handled: true,
          result: createTextResult(`✅ Đã đổi tên: Minh → ${context.args[1]}`),
        };
      },
    },
  });
  const menu = { chat: { id: 123, type: 'private' }, message_id: 77 };

  await adapter.handleAction({
    id: 'select',
    data: 'core:cmd:editbench 2',
    from: createEvent().from,
    message: menu,
  });

  const rename = adapter.handleEvent(typedEvent('Nam'));
  await renameRouting;
  const blocked = await adapter.handleAction({
    id: 'blocked',
    data: 'core:cmd:editbench 3',
    from: createEvent().from,
    message: menu,
  });
  releaseRename();

  assert.equal(await rename, true);
  assert.equal(blocked, true);
  assert.match(bot.sentMessages.at(-1).text, /paused/i);
  assert.match(bot.editedMessages.at(-1).text, /Đã đổi tên: Minh → Nam/);
});

test('Telegram applies two edits to one message in order', async () => {
  const bot = new MockTelegramBot();
  const edit = bot.editMessageText.bind(bot);
  let releaseFirstEdit;
  let firstEditStarted;
  const firstEditGate = new Promise(resolve => {
    releaseFirstEdit = resolve;
  });
  const firstEditStartedPromise = new Promise(resolve => {
    firstEditStarted = resolve;
  });
  bot.editMessageText = async (text, options) => {
    if (text === 'First page') {
      firstEditStarted();
      await firstEditGate;
    }

    return edit(text, options);
  };
  let pageThreeRouted;
  const pageThree = new Promise(resolve => {
    pageThreeRouted = resolve;
  });
  const adapter = createTelegramAdapter({
    bot,
    router: {
      run: async context => {
        if (context.args[1] === '2') {
          return {
            handled: true,
            result: createTextResult('First page', [
              { id: 'next', label: 'Tiếp >', command: '/editbench page 3' },
            ]),
          };
        }

        pageThreeRouted();
        return {
          handled: true,
          result: createTextResult('Second page', [
            { id: 'next', label: 'Tiếp >', command: '/editbench page 3' },
          ]),
        };
      },
    },
  });
  const menu = { chat: { id: 123, type: 'private' }, message_id: 77 };

  const slow = adapter.handleAction({
    id: 'slow',
    data: 'core:cmd:editbench page 2',
    from: createEvent().from,
    message: menu,
  });
  await firstEditStartedPromise;
  const fast = adapter.handleAction({
    id: 'fast',
    data: 'core:cmd:editbench page 3',
    from: createEvent().from,
    message: menu,
  });
  await pageThree;
  releaseFirstEdit();

  assert.equal(await slow, true);
  assert.equal(await fast, true);
  assert.deepEqual(
    bot.editedMessages.map(message => message.text),
    ['First page', 'Second page']
  );
});

test('Telegram drops a tap that stalls before its acknowledgement', async () => {
  const bot = new MockTelegramBot();
  let releaseAck;
  const ackStarted = new Promise(resolve => {
    releaseAck = resolve;
  });
  let acks = 0;
  const answer = bot.answerCallbackQuery.bind(bot);
  bot.answerCallbackQuery = async (id, options) => {
    acks += 1;

    if (acks === 1) {
      await ackStarted;
    }

    return answer(id, options);
  };
  const adapter = createTelegramAdapter({
    bot,
    router: {
      run: async context => ({
        handled: true,
        result: createTextResult(`Page ${context.args[1]}`, [
          { id: 'next', label: 'Tiếp >', command: '/editbench page 3' },
        ]),
      }),
    },
  });
  const menu = { chat: { id: 123, type: 'private' }, message_id: 77 };

  const stalled = adapter.handleAction({
    id: 'stalled',
    data: 'core:cmd:editbench page 2',
    from: createEvent().from,
    message: menu,
  });
  const fast = await adapter.handleAction({
    id: 'fast',
    data: 'core:cmd:editbench page 3',
    from: createEvent().from,
    message: menu,
  });
  releaseAck();

  assert.equal(await stalled, true);
  assert.equal(fast, true);
  assert.deepEqual(
    bot.editedMessages.map(message => message.text),
    ['Page 3']
  );
  assert.deepEqual(bot.sentMessages, []);
});

function createEditbenchRouter(contexts) {
  return {
    async run(context) {
      contexts.push(context.args);

      if (context.args.length === 0) {
        return {
          handled: true,
          result: createTextResult('✏️ Nhập tên mới cho Minh.', [], {
            input: { command: 'editbench', args: ['2'] },
          }),
        };
      }

      return {
        handled: true,
        result: createTextResult(
          `✅ Đã đổi tên: Minh → ${context.args.at(-1)}`
        ),
      };
    },
  };
}

function typedEvent(text, replyTo) {
  return {
    ...createEvent(text),
    chat: { id: 123, type: 'private' },
    message_thread_id: undefined,
    ...(replyTo ? { reply_to_message: replyTo } : {}),
  };
}

test('Telegram hints when a reply targets an older prompt it issued', async () => {
  const bot = new MockTelegramBot();
  const contexts = [];
  const adapter = createTelegramAdapter({
    bot,
    router: createEditbenchRouter(contexts),
  });

  await adapter.handleEvent(typedEvent('/editbench'));
  await adapter.handleEvent(typedEvent('/editbench'));
  const olderPromptId = 1;
  const activePromptId = 2;

  assert.equal(
    await adapter.handleEvent(
      typedEvent('Old', {
        message_id: olderPromptId,
        from: { id: 999, is_bot: true },
      })
    ),
    true
  );
  assert.match(bot.sentMessages.at(-1).text, /Câu hỏi này đã cũ/);
  assert.deepEqual(contexts, [[], []]);

  assert.equal(
    await adapter.handleEvent(
      typedEvent('Nam', {
        message_id: activePromptId,
        from: { id: 999, is_bot: true },
      })
    ),
    true
  );
  assert.deepEqual(contexts.at(-1), ['2', 'Nam']);
});

test('Telegram keeps zalosay compose replies working after a newer prompt', async () => {
  const bot = new MockTelegramBot();
  const contexts = [];
  const adapter = createTelegramAdapter({
    bot,
    router: {
      async run(context) {
        contexts.push(context.args);

        if (context.args.length === 0) {
          return {
            handled: true,
            result: createTextResult('Nhập nội dung tin nhắn.', [], {
              input: { command: 'zalosay', args: [] },
            }),
          };
        }

        return {
          handled: true,
          result: createTextResult('📤 Xem trước tin nhắn.'),
        };
      },
    },
  });

  await adapter.handleEvent(typedEvent('/zalosay'));
  await adapter.handleEvent(typedEvent('/zalosay'));

  assert.equal(
    await adapter.handleEvent(
      typedEvent('Hello team', {
        message_id: 1,
        from: { id: 999, is_bot: true },
      })
    ),
    true
  );
  assert.doesNotMatch(bot.sentMessages.at(-1).text, /Câu hỏi này đã cũ/);
  assert.deepEqual(contexts.at(-1), ['Hello team']);
});

const BENCH_ACTIONS = Object.freeze([
  { id: 'bench_page_2', label: 'Tiếp >', command: '/editbench page 2' },
  { id: 'bench_m2', label: '2. M2', command: '/editbench 2' },
  { id: 'bench_m3', label: '3. M3', command: '/editbench 3' },
]);

function createBenchRouter(contexts, { hold } = {}) {
  return {
    async run(context) {
      contexts.push(context.args);

      if (hold) {
        await hold(context);
      }

      const [first, second] = context.args;

      if (first == null || first === 'page') {
        return {
          handled: true,
          result: createTextResult('📋 Chọn member:', BENCH_ACTIONS),
        };
      }

      if (second == null) {
        return {
          handled: true,
          result: createTextResult(`✏️ Nhập tên mới cho M${first}.`, [], {
            input: { command: 'editbench', args: [first] },
          }),
        };
      }

      if (second === '123') {
        return {
          handled: true,
          result: createTextResult(
            `⚠️ Tên mới không hợp lệ.\n\n✏️ Nhập tên mới cho M${first}.`,
            [],
            { input: { command: 'editbench', args: [first] } }
          ),
        };
      }

      return {
        handled: true,
        result: createTextResult(`✅ Đã đổi tên: M${first} → ${second}`),
      };
    },
  };
}

function benchTap(adapter, chat, messageId, number) {
  return adapter.handleAction({
    id: `bench-${number}-${messageId}`,
    data: `core:cmd:editbench ${number}`,
    from: createEvent().from,
    message: { chat, message_id: messageId },
  });
}

test('Telegram skips a superseded prompt once a newer tap is admitted', async () => {
  const bot = new MockTelegramBot();
  const contexts = [];
  const adapter = createTelegramAdapter({
    bot,
    router: createBenchRouter(contexts),
  });
  const privateChat = { id: 123, type: 'private' };

  await adapter.handleEvent(typedEvent('/editbench'));
  await adapter.handleEvent(typedEvent('/editbench'));

  const edit = bot.editMessageText.bind(bot);
  let releasePage;
  let pageStarted;
  const pageGate = new Promise(resolve => {
    releasePage = resolve;
  });
  const pageStartedPromise = new Promise(resolve => {
    pageStarted = resolve;
  });
  bot.editMessageText = async (text, options) => {
    if (options.message_id === 1 && /Chọn member/.test(text)) {
      pageStarted();
      await pageGate;
    }

    return edit(text, options);
  };

  const page = adapter.handleAction({
    id: 'page',
    data: 'core:cmd:editbench page 2',
    from: createEvent().from,
    message: { chat: privateChat, message_id: 1 },
  });
  await pageStartedPromise;
  const pickM2 = benchTap(adapter, privateChat, 1, 2);
  await benchTap(adapter, privateChat, 2, 3);
  releasePage();
  await page;
  await pickM2;

  assert.ok(!bot.sentMessages.some(message => /cho M2/.test(message.text)));
  assert.ok(bot.sentMessages.some(message => /cho M3/.test(message.text)));
  assert.ok(
    !bot.editedMessages.some(message => /cho M[23]/.test(message.text))
  );
});

test('Telegram still confirms a change whose reply was superseded', async () => {
  const bot = new MockTelegramBot();
  const contexts = [];
  let releaseRename;
  let renameStarted;
  const renameGate = new Promise(resolve => {
    releaseRename = resolve;
  });
  const renameStartedPromise = new Promise(resolve => {
    renameStarted = resolve;
  });
  const adapter = createTelegramAdapter({
    bot,
    router: createBenchRouter(contexts, {
      hold: async context => {
        if (context.args[1] === 'Ten Hai') {
          renameStarted();
          await renameGate;
        }
      },
    }),
  });
  const privateChat = { id: 123, type: 'private' };

  await benchTap(adapter, privateChat, 1, 2);
  const rename = adapter.handleEvent(typedEvent('Ten Hai'));
  await renameStartedPromise;
  await benchTap(adapter, privateChat, 1, 3);
  releaseRename();
  await rename;

  assert.ok(
    bot.sentMessages.some(message =>
      /Đã đổi tên: M2 → Ten Hai/.test(message.text)
    )
  );
  // The bubble shows the M2 prompt, so the newer M3 prompt is its own message.
  assert.ok(bot.sentMessages.some(message => /cho M3/.test(message.text)));
});

test('Telegram does not deliver a retry prompt from a superseded reply', async () => {
  const bot = new MockTelegramBot();
  const contexts = [];
  let releaseRetry;
  let retryStarted;
  const retryGate = new Promise(resolve => {
    releaseRetry = resolve;
  });
  const retryStartedPromise = new Promise(resolve => {
    retryStarted = resolve;
  });
  const adapter = createTelegramAdapter({
    bot,
    router: createBenchRouter(contexts, {
      hold: async context => {
        if (context.args[1] === '123') {
          retryStarted();
          await retryGate;
        }
      },
    }),
  });
  const privateChat = { id: 123, type: 'private' };

  await benchTap(adapter, privateChat, 1, 2);
  const retry = adapter.handleEvent(typedEvent('123'));
  await retryStartedPromise;
  await benchTap(adapter, privateChat, 1, 3);
  releaseRetry();
  await retry;

  assert.ok(
    !bot.editedMessages.some(message => /không hợp lệ/.test(message.text))
  );
  assert.ok(
    !bot.sentMessages.some(message => /không hợp lệ/.test(message.text))
  );

  await adapter.handleEvent(typedEvent('Ten Moi'));
  assert.deepEqual(contexts.at(-1), ['3', 'Ten Moi']);
});

test('Telegram keeps the newer prompt when a late prompt lands as a new message', async () => {
  const bot = new MockTelegramBot();
  const contexts = [];
  const adapter = createTelegramAdapter({
    bot,
    router: createBenchRouter(contexts),
  });
  const groupChat = { id: -456, type: 'supergroup' };
  const groupTap = number =>
    adapter.handleAction({
      id: `group-${number}`,
      data: `core:cmd:editbench ${number}`,
      from: createEvent().from,
      message: { chat: groupChat, message_thread_id: 10, message_id: 1 },
    });
  const groupTyped = (text, replyTo) => ({
    ...createEvent(text),
    chat: groupChat,
    message_thread_id: 10,
    ...(replyTo ? { reply_to_message: replyTo } : {}),
  });

  const send = bot.sendMessage.bind(bot);
  let releaseM2;
  const m2Gate = new Promise(resolve => {
    releaseM2 = resolve;
  });
  bot.sendMessage = async (chatId, text, options) => {
    if (/cho M2/.test(text)) {
      await m2Gate;
    }

    return send(chatId, text, options);
  };

  const m2 = groupTap(2);
  await new Promise(resolve => setImmediate(resolve));
  await groupTap(3);
  releaseM2();
  await m2;

  const prompts = bot.sentMessages
    .map((message, index) => ({ ...message, messageId: index + 1 }))
    .filter(message => /Nhập tên mới cho/.test(message.text));
  const m2Prompt = prompts.find(message => /cho M2/.test(message.text));
  const m3Prompt = prompts.find(message => /cho M3/.test(message.text));
  assert.ok(m2Prompt);
  assert.ok(m3Prompt);

  await adapter.handleEvent(
    groupTyped('Old', {
      message_id: m2Prompt.messageId,
      from: { id: 9, is_bot: true },
    })
  );
  assert.match(bot.sentMessages.at(-1).text, /Câu hỏi này đã cũ/);

  await adapter.handleEvent(groupTyped('Ten Moi'));
  assert.deepEqual(contexts.at(-1), ['3', 'Ten Moi']);
});

test('Telegram warns about a prompt message that landed after being superseded', async () => {
  const bot = new MockTelegramBot();
  const contexts = [];
  const adapter = createTelegramAdapter({
    bot,
    router: createBenchRouter(contexts),
  });
  const privateChat = { id: 123, type: 'private' };

  await adapter.handleEvent(typedEvent('/editbench'));
  await adapter.handleEvent(typedEvent('/editbench'));

  const send = bot.sendMessage.bind(bot);
  let releaseM2;
  let m2Started;
  const m2Gate = new Promise(resolve => {
    releaseM2 = resolve;
  });
  const m2StartedPromise = new Promise(resolve => {
    m2Started = resolve;
  });
  bot.sendMessage = async (chatId, text, options) => {
    if (/cho M2/.test(text)) {
      m2Started();
      await m2Gate;
    }

    return send(chatId, text, options);
  };

  const pickM2 = benchTap(adapter, privateChat, 1, 2);
  await m2StartedPromise;
  await benchTap(adapter, privateChat, 2, 3);
  releaseM2();
  await pickM2;

  const prompts = bot.sentMessages
    .map((message, index) => ({ ...message, messageId: index + 1 }))
    .filter(message => /Nhập tên mới cho/.test(message.text));
  const m2Prompt = prompts.find(message => /cho M2/.test(message.text));
  const m3Prompt = prompts.find(message => /cho M3/.test(message.text));
  assert.ok(m2Prompt);
  assert.ok(m3Prompt);

  await adapter.handleEvent(
    typedEvent('Old', {
      message_id: m2Prompt.messageId,
      from: { id: 9, is_bot: true },
    })
  );
  assert.match(bot.sentMessages.at(-1).text, /Câu hỏi này đã cũ/);

  await adapter.handleEvent(typedEvent('Ten Moi'));
  assert.deepEqual(contexts.at(-1), ['3', 'Ten Moi']);
});

test('Telegram keeps a retry when the pause gate rejects a tap', async () => {
  const bot = new MockTelegramBot();
  const contexts = [];
  let blocked = false;
  let releaseRetry;
  let retryStarted;
  const retryGate = new Promise(resolve => {
    releaseRetry = resolve;
  });
  const retryStartedPromise = new Promise(resolve => {
    retryStarted = resolve;
  });
  const adapter = createTelegramAdapter({
    bot,
    commandGate: {
      check: async () => ({ available: true, commandsEnabled: !blocked }),
    },
    router: createBenchRouter(contexts, {
      hold: async context => {
        if (context.args[1] === '123') {
          retryStarted();
          await retryGate;
        }
      },
    }),
  });
  const privateChat = { id: 123, type: 'private' };

  await benchTap(adapter, privateChat, 1, 2);
  const retry = adapter.handleEvent(typedEvent('123'));
  await retryStartedPromise;
  blocked = true;
  await benchTap(adapter, privateChat, 1, 3);
  blocked = false;
  releaseRetry();
  await retry;

  assert.ok(
    bot.sentMessages.some(message => /không hợp lệ/.test(message.text))
  );

  await adapter.handleEvent(typedEvent('Ten Moi'));
  assert.deepEqual(contexts.at(-1), ['2', 'Ten Moi']);
});

test('Telegram lets a typed command cancel a pending retry', async () => {
  const bot = new MockTelegramBot();
  const contexts = [];
  let releaseRetry;
  let retryStarted;
  const retryGate = new Promise(resolve => {
    releaseRetry = resolve;
  });
  const retryStartedPromise = new Promise(resolve => {
    retryStarted = resolve;
  });
  const adapter = createTelegramAdapter({
    bot,
    router: createBenchRouter(contexts, {
      hold: async context => {
        if (context.args[1] === '123') {
          retryStarted();
          await retryGate;
        }
      },
    }),
  });
  const privateChat = { id: 123, type: 'private' };

  await benchTap(adapter, privateChat, 1, 2);
  const retry = adapter.handleEvent(typedEvent('123'));
  await retryStartedPromise;
  await adapter.handleEvent(typedEvent('/editbench'));
  releaseRetry();
  await retry;

  assert.ok(
    !bot.editedMessages.some(message => /không hợp lệ/.test(message.text))
  );
  assert.ok(
    !bot.sentMessages.some(message => /không hợp lệ/.test(message.text))
  );

  await adapter.handleEvent(typedEvent('Ten Moi'));
  assert.ok(!contexts.some(args => args.join(' ') === '2 Ten Moi'));
});

test('Telegram keeps a compose preview when a tap lands during the pause check', async () => {
  const bot = new MockTelegramBot();
  let releaseGate;
  let gateStarted;
  const gateHold = new Promise(resolve => {
    releaseGate = resolve;
  });
  const gateStartedPromise = new Promise(resolve => {
    gateStarted = resolve;
  });
  let gateCalls = 0;
  const adapter = createTelegramAdapter({
    bot,
    commandGate: {
      check: async () => {
        gateCalls += 1;

        if (gateCalls === 2) {
          gateStarted();
          await gateHold;
        }

        return { available: true, commandsEnabled: true };
      },
    },
    router: {
      async run(context) {
        if (context.command === 'editbench') {
          return {
            handled: true,
            result: createTextResult('MENU page', [
              { id: 'next', label: 'Tiếp >', command: '/editbench page 2' },
            ]),
          };
        }

        if (context.args.length === 1) {
          return {
            handled: true,
            result: createTextResult('COMPOSE PROMPT', [], {
              input: { command: 'zalosay', args: ['--text'], kind: 'text' },
            }),
          };
        }

        return {
          handled: true,
          result: createTextResult(
            `PREVIEW ${context.args.slice(1).join(' ')}`,
            [{ id: 'confirm', label: 'Gửi', command: '/zalosay confirm' }]
          ),
        };
      },
    },
  });

  await adapter.handleEvent(typedEvent('/zalosay --text'));
  const reply = adapter.handleEvent(typedEvent('Hello team'));
  await gateStartedPromise;
  await adapter.handleAction({
    id: 'menu',
    data: 'core:cmd:editbench page 2',
    from: createEvent().from,
    message: { chat: { id: 123, type: 'private' }, message_id: 50 },
  });
  releaseGate();

  assert.equal(await reply, true);
  assert.ok(
    bot.sentMessages.some(message => /PREVIEW Hello team/.test(message.text))
  );
});

test('Telegram keeps a confirmation when an old menu is tapped again', async () => {
  const bot = new MockTelegramBot();
  const adapter = createTelegramAdapter({
    bot,
    router: {
      run: async context => ({
        handled: true,
        result:
          context.args.length === 0
            ? createTextResult('MENU', [
                { id: 'm1', label: '1. M1', command: '/clearbench 1' },
              ])
            : createTextResult(`✅ Đã xóa M${context.args[0]} khỏi bench.`),
      }),
    },
  });
  const menu = { chat: { id: 123, type: 'private' }, message_id: 1 };

  await adapter.handleEvent(typedEvent('/clearbench'));
  await adapter.handleAction({
    id: 'm1',
    data: 'core:cmd:clearbench 1',
    from: createEvent().from,
    message: menu,
  });
  await adapter.handleAction({
    id: 'm1-again',
    data: 'core:cmd:clearbench 1',
    from: createEvent().from,
    message: menu,
  });

  assert.equal(
    bot.editedMessages.filter(message => message.options.message_id === 1)
      .length,
    1
  );
  assert.equal(
    bot.sentMessages.filter(message => /Đã xóa M1/.test(message.text)).length,
    1
  );
});

test('Telegram keeps replies to expired or unrelated bot messages silent', async () => {
  const bot = new MockTelegramBot();
  const contexts = [];
  let clock = 1000;
  const adapter = createTelegramAdapter({
    bot,
    now: () => clock,
    interactionTtlMs: 5000,
    router: createEditbenchRouter(contexts),
  });

  await adapter.handleEvent(typedEvent('/editbench'));
  clock += 6000;

  // The prompt expired, so the reply is handled as today: no hint, no command.
  assert.equal(
    await adapter.handleEvent(
      typedEvent('Late', { message_id: 1, from: { id: 999, is_bot: true } })
    ),
    false
  );
  assert.doesNotMatch(bot.sentMessages.at(-1).text, /Câu hỏi này đã cũ/);
  assert.deepEqual(contexts, [[]]);

  clock = 20000;
  await adapter.handleEvent(typedEvent('/editbench'));

  // A reply to another bot, or to this bot's non-prompt message, is unchanged.
  assert.equal(
    await adapter.handleEvent(
      typedEvent('Other', { message_id: 55, from: { id: 5, is_bot: true } })
    ),
    true
  );
  assert.doesNotMatch(bot.sentMessages.at(-1).text, /Câu hỏi này đã cũ/);
  assert.deepEqual(contexts.at(-1), ['2', 'Other']);
});

test('Telegram keeps a prompt without a usable message id as a plain send', async () => {
  for (const promptMessageId of [undefined, 0, -3, 'abc']) {
    const bot = new MockTelegramBot();
    const send = bot.sendMessage.bind(bot);
    bot.sendMessage = async (chatId, text, options) => ({
      ...(await send(chatId, text, options)),
      message_id: promptMessageId,
    });
    const adapter = createTelegramAdapter({
      bot,
      router: {
        async run(context) {
          if (context.args.length === 0) {
            return {
              handled: true,
              result: createTextResult('Nhập tên mới.', [], {
                input: { command: 'editbench', args: ['2'] },
              }),
            };
          }

          return {
            handled: true,
            result: createTextResult(`Đã đổi tên: ${context.args.at(-1)}`),
          };
        },
      },
    });

    await adapter.handleEvent({
      ...createEvent('/editbench'),
      chat: { id: 123, type: 'private' },
      message_thread_id: undefined,
    });
    await adapter.handleEvent({
      ...createEvent('Nam'),
      chat: { id: 123, type: 'private' },
      message_thread_id: undefined,
    });

    assert.deepEqual(bot.editedMessages, [], String(promptMessageId));
    assert.equal(
      bot.sentMessages.at(-1).text,
      'Đã đổi tên: Nam',
      String(promptMessageId)
    );
  }
});

test('Telegram private clearpoll confirmations edit in place', async () => {
  const { runtime, bot } = createFlowRuntime();
  const menu = { chat: { id: 123, type: 'private' }, message_id: 50 };
  const from = createEvent().from;

  await runtime.adapter.handleAction({
    id: 'clearpoll',
    data: 'core:cmd:clearpoll',
    from,
    message: menu,
  });
  assert.match(bot.editedMessages[0].text, /Đóng và xóa vote/);
  assert.deepEqual(
    bot.editedMessages[0].options.reply_markup.inline_keyboard
      .flat()
      .map(button => button.callback_data),
    [
      'core:cmd:clearpoll confirm',
      'core:cmd:clearpoll cancel',
      'core:cmd:editpoll',
    ]
  );

  await runtime.adapter.handleAction({
    id: 'clearpoll-confirm',
    data: 'core:cmd:clearpoll confirm',
    from,
    message: menu,
  });
  assert.match(bot.editedMessages[1].text, /Đã đóng và xóa vote/);
  assert.deepEqual(bot.editedMessages[1].options.reply_markup, {
    inline_keyboard: [],
  });
  assert.deepEqual(bot.sentMessages, []);

  runtime.stop();
});

test('Telegram private clearpoll cancel edits in place', async () => {
  const { runtime, bot } = createFlowRuntime();
  const menu = { chat: { id: 123, type: 'private' }, message_id: 50 };

  await runtime.adapter.handleAction({
    id: 'clearpoll-cancel',
    data: 'core:cmd:clearpoll cancel',
    from: createEvent().from,
    message: menu,
  });

  assert.match(bot.editedMessages[0].text, /Đã hủy xóa vote/);
  assert.deepEqual(bot.sentMessages, []);

  runtime.stop();
});

test('Telegram group clearpoll replaces its confirmation card in place', async () => {
  const { runtime, bot } = createFlowRuntime();
  const menu = {
    chat: { id: -456, type: 'supergroup' },
    message_thread_id: 10,
    message_id: 50,
  };
  const from = createEvent().from;

  await runtime.adapter.handleAction({
    id: 'clearpoll',
    data: 'core:cmd:clearpoll',
    from,
    message: menu,
  });
  assert.match(bot.editedMessages[0].text, /Đóng và xóa vote/);

  await runtime.adapter.handleAction({
    id: 'clearpoll-confirm',
    data: 'core:cmd:clearpoll confirm',
    from,
    message: menu,
  });
  assert.equal(bot.editedMessages.length, 2);
  assert.match(bot.editedMessages[1].text, /Đã đóng và xóa vote/);
  assert.deepEqual(bot.editedMessages[1].options.reply_markup, {
    inline_keyboard: [],
  });
  assert.deepEqual(bot.sentMessages, []);

  runtime.stop();
});

test('Telegram keeps private add and taopoll menus while prompting', async () => {
  const add = createFlowRuntime();
  const addMenu = { chat: { id: 123, type: 'private' }, message_id: 60 };
  const from = createEvent().from;
  const typed = text => ({
    ...createEvent(text),
    chat: { id: 123, type: 'private' },
    message_thread_id: undefined,
  });

  await add.runtime.adapter.handleAction({
    id: 'add',
    data: 'core:cmd:add',
    from,
    message: addMenu,
  });
  assert.match(add.bot.sentMessages[0].text, /Nhập tên cầu ngoài/);

  assert.equal(await add.runtime.adapter.handleEvent(typed('Nam')), true);
  assert.match(add.bot.editedMessages[0].text, /Đã thêm 1 member/);
  assert.deepEqual(add.bot.deletedMessages, [{ chatId: '123', messageId: 1 }]);
  add.runtime.stop();

  const poll = createFlowRuntime({ activeVote: null });
  const pollMenu = { chat: { id: 123, type: 'private' }, message_id: 70 };

  await poll.runtime.adapter.handleAction({
    id: 'taopoll',
    data: 'core:cmd:taopoll',
    from,
    message: pollMenu,
  });
  assert.match(poll.bot.sentMessages[0].text, /Nhập câu hỏi cho vote/);

  assert.equal(
    await poll.runtime.adapter.handleEvent(typed('Sân A 20h')),
    true
  );
  assert.match(poll.bot.editedMessages[0].text, /Đã tạo vote: Sân A 20h/);
  assert.deepEqual(poll.bot.deletedMessages, [{ chatId: '123', messageId: 1 }]);
  poll.runtime.stop();
});

test('Telegram add action replies in the clicked chat and topic instead of default channel', async () => {
  const { runtime, bot } = createFlowRuntime();
  const from = createEvent().from;
  const menu = {
    chat: { id: -456, type: 'supergroup' },
    message_id: 61,
    message_thread_id: 42,
  };

  await runtime.adapter.handleAction({
    id: 'add-source',
    data: 'core:cmd:add',
    from,
    message: menu,
  });

  assert.equal(bot.sentMessages.length, 1);
  assert.equal(bot.sentMessages[0].chatId, '-456');
  assert.equal(bot.sentMessages[0].options.message_thread_id, '42');
  assert.match(bot.sentMessages[0].text, /Nhập tên cầu ngoài/);

  const handled = await runtime.adapter.handleEvent({
    ...createEvent('Nam'),
    chat: { id: -456, type: 'supergroup' },
    message_thread_id: 42,
  });

  assert.equal(handled, true);
  assert.equal(bot.sentMessages.length, 2);
  assert.equal(bot.sentMessages[1].chatId, '-456');
  assert.equal(bot.sentMessages[1].options.message_thread_id, '42');
  assert.match(bot.sentMessages[1].text, /Đã thêm 1 member/);
  runtime.stop();
});

test('Telegram editpoll question keeps its menu, adds Back, and restores it', async () => {
  const { runtime, bot } = createFlowRuntime();
  const from = createEvent().from;
  const message = {
    chat: { id: 123, type: 'private' },
    message_id: 80,
    text: '🗳️ QUẢN LÝ POLL',
    reply_markup: { inline_keyboard: [] },
  };

  await runtime.adapter.handleAction({
    id: 'open',
    data: 'core:cmd:editpoll',
    from,
    message,
  });
  const menuMarkup = bot.editedMessages[0].options.reply_markup;
  const questionButton = menuMarkup.inline_keyboard
    .flat()
    .find(button => button.callback_data === 'core:cmd:editpoll question');
  assert.ok(questionButton);
  const menu = { ...message, reply_markup: menuMarkup };

  await runtime.adapter.handleAction({
    id: 'question',
    data: questionButton.callback_data,
    from,
    message: menu,
  });
  assert.match(bot.sentMessages[0].text, /Nhập câu hỏi mới/);
  const back = bot.editedMarkups
    .at(-1)
    .markup.inline_keyboard.flat()
    .find(button => button.text === '◀️ Quay lại');
  assert.ok(back);

  await runtime.adapter.handleAction({
    id: 'back',
    data: back.callback_data,
    from,
    message: menu,
  });
  assert.deepEqual(bot.deletedMessages.at(-1), {
    chatId: '123',
    messageId: 1,
  });
  assert.deepEqual(bot.editedMarkups.at(-1).markup, menuMarkup);

  await runtime.adapter.handleAction({
    id: 'question-again',
    data: questionButton.callback_data,
    from,
    message: menu,
  });
  assert.equal(
    await runtime.adapter.handleEvent({
      ...createEvent('Sân B 21h'),
      chat: { id: 123, type: 'private' },
      message_thread_id: undefined,
    }),
    true
  );
  assert.match(bot.editedMessages.at(-1).text, /Đã cập nhật câu hỏi poll/);
  assert.deepEqual(bot.deletedMessages.at(-1), {
    chatId: '123',
    messageId: 2,
  });
  runtime.stop();
});

test('Telegram editpoll add keeps two choices inline before the name prompt', async () => {
  const { runtime, bot, store } = createFlowRuntime();
  const from = createEvent().from;
  const message = {
    chat: { id: 123, type: 'private' },
    message_id: 81,
    text: '🗳️ QUẢN LÝ POLL',
    reply_markup: { inline_keyboard: [] },
  };

  await runtime.adapter.handleAction({
    id: 'open',
    data: 'core:cmd:editpoll',
    from,
    message,
  });
  const rootMarkup = bot.editedMessages[0].options.reply_markup;
  const addButton = rootMarkup.inline_keyboard
    .flat()
    .find(button => button.callback_data === 'core:cmd:editpoll add');
  assert.ok(addButton);
  const rootMenu = { ...message, reply_markup: rootMarkup };

  await runtime.adapter.handleAction({
    id: 'add',
    data: addButton.callback_data,
    from,
    message: rootMenu,
  });
  const choiceMarkup = bot.editedMessages[1].options.reply_markup;
  assert.equal(choiceMarkup.inline_keyboard.flat().length, 3);
  assert.equal(
    choiceMarkup.inline_keyboard.flat().at(-1).callback_data,
    'core:cmd:editpoll'
  );
  assert.deepEqual(bot.sentMessages, []);
  const choiceButton = choiceMarkup.inline_keyboard
    .flat()
    .find(button => /add-choice .* 1$/.test(button.callback_data));
  assert.ok(choiceButton);
  const choiceMenu = { ...message, reply_markup: choiceMarkup };

  await runtime.adapter.handleAction({
    id: 'choice',
    data: choiceButton.callback_data,
    from,
    message: choiceMenu,
  });
  assert.match(bot.sentMessages[0].text, /Nhập tên người cần thêm/);
  const back = bot.editedMarkups
    .at(-1)
    .markup.inline_keyboard.flat()
    .find(button => button.text === '◀️ Quay lại');
  assert.ok(back);

  await runtime.adapter.handleAction({
    id: 'back',
    data: back.callback_data,
    from,
    message: choiceMenu,
  });
  assert.deepEqual(bot.editedMarkups.at(-1).markup, choiceMarkup);
  assert.deepEqual(bot.deletedMessages.at(-1), {
    chatId: '123',
    messageId: 1,
  });

  await runtime.adapter.handleAction({
    id: 'choice-again',
    data: choiceButton.callback_data,
    from,
    message: choiceMenu,
  });
  assert.equal(
    await runtime.adapter.handleEvent({
      ...createEvent('Khách A'),
      chat: { id: 123, type: 'private' },
      message_thread_id: undefined,
    }),
    true
  );
  assert.match(bot.editedMessages.at(-1).text, /Đã thêm Khách A/);
  assert.ok(
    Object.values(store.activeVote.votes).some(
      voter => voter.name === 'Khách A' && voter.choice === '1'
    )
  );
  runtime.stop();
});

test('Telegram rejects Back tokens from another actor, chat, or message', async () => {
  const bot = new MockTelegramBot();
  const adapter = createTelegramAdapter({
    bot,
    router: {
      async run(context) {
        if (context.args.length === 1) {
          return {
            handled: true,
            result: createTextResult('✏️ Nhập tên mới:', [], {
              input: { command: 'editbench', args: ['2'] },
            }),
          };
        }

        return { handled: true, result: createTextResult('Saved') };
      },
    },
  });
  const from = createEvent().from;
  const menu = {
    chat: { id: 123, type: 'private' },
    message_id: 77,
    text: '📋 Menu',
    reply_markup: {
      inline_keyboard: [
        [{ text: '2. Minh', callback_data: 'core:cmd:editbench 2' }],
      ],
    },
  };

  await adapter.handleAction({
    id: 'select',
    data: 'core:cmd:editbench 2',
    from,
    message: menu,
  });
  const back = bot.editedMarkups.at(-1).markup.inline_keyboard.at(-1)[0];
  assert.match(back.callback_data, /^ib:[0-9a-f]{12}$/);

  const attempts = [
    {
      id: 'other-actor',
      from: { ...from, id: 999 },
      message: menu,
    },
    {
      id: 'other-chat',
      from,
      message: { ...menu, chat: { id: 124, type: 'private' } },
    },
    {
      id: 'other-message',
      from,
      message: { ...menu, message_id: 78 },
    },
  ];

  for (const attempt of attempts) {
    assert.equal(
      await adapter.handleAction({
        id: attempt.id,
        data: back.callback_data,
        from: attempt.from,
        message: attempt.message,
      }),
      true
    );
    assert.deepEqual(bot.deletedMessages, [], attempt.id);
    assert.equal(bot.editedMarkups.length, 1, attempt.id);
  }

  assert.equal(
    await adapter.handleAction({
      id: 'owner-back',
      data: back.callback_data,
      from,
      message: menu,
    }),
    true
  );
  assert.deepEqual(bot.deletedMessages, [{ chatId: '123', messageId: 1 }]);
  assert.deepEqual(bot.editedMarkups.at(-1).markup, menu.reply_markup);
});

test('Telegram never stacks Back buttons when prompts change on one menu', async () => {
  const bot = new MockTelegramBot();
  const adapter = createTelegramAdapter({
    bot,
    router: {
      async run(context) {
        return {
          handled: true,
          result: createTextResult(`✏️ Nhập tên cho ${context.args[1]}:`, [], {
            input: { command: 'editbench', args: context.args },
          }),
        };
      },
    },
  });
  const from = createEvent().from;
  const originalMarkup = {
    inline_keyboard: [
      [{ text: '2. Minh', callback_data: 'core:cmd:editbench 2' }],
      [{ text: '3. Nam', callback_data: 'core:cmd:editbench 3' }],
    ],
  };
  const menu = {
    chat: { id: 123, type: 'private' },
    message_id: 77,
    text: '📋 Menu',
    reply_markup: originalMarkup,
  };

  await adapter.handleAction({
    id: 'select-a',
    data: 'core:cmd:editbench 2',
    from,
    message: menu,
  });
  const menuWithA = {
    ...menu,
    reply_markup: bot.editedMarkups.at(-1).markup,
  };

  await adapter.handleAction({
    id: 'select-b',
    data: 'core:cmd:editbench 3',
    from,
    message: menuWithA,
  });
  const menuWithB = {
    ...menu,
    reply_markup: bot.editedMarkups.at(-1).markup,
  };
  const backRows = menuWithB.reply_markup.inline_keyboard.filter(row =>
    row.some(button => /^ib:/.test(button.callback_data))
  );
  assert.equal(backRows.length, 1);
  assert.deepEqual(
    menuWithB.reply_markup.inline_keyboard.slice(0, 2),
    originalMarkup.inline_keyboard
  );

  const back = backRows[0][0];
  await adapter.handleAction({
    id: 'back-b',
    data: back.callback_data,
    from,
    message: menuWithB,
  });

  assert.deepEqual(bot.editedMarkups.at(-1).markup, originalMarkup);
});

test('Telegram keeps a newer Back button through a deferred old deletion', async () => {
  const bot = new MockTelegramBot();
  const adapter = createTelegramAdapter({
    bot,
    router: {
      async run(context) {
        return {
          handled: true,
          result: createTextResult(`✏️ Nhập tên cho ${context.args[1]}:`, [], {
            input: { command: 'editbench', args: context.args },
          }),
        };
      },
    },
  });
  const from = createEvent().from;
  const originalMarkup = {
    inline_keyboard: [
      [{ text: '2. Minh', callback_data: 'core:cmd:editbench 2' }],
      [{ text: '3. Nam', callback_data: 'core:cmd:editbench 3' }],
    ],
  };
  const menuA = {
    chat: { id: 123, type: 'private' },
    message_id: 77,
    text: 'Menu A',
    reply_markup: originalMarkup,
  };

  await adapter.handleAction({
    id: 'select-a',
    data: 'core:cmd:editbench 2',
    from,
    message: menuA,
  });
  const backA = bot.editedMarkups.at(-1).markup.inline_keyboard.at(-1)[0];
  const menuWithA = {
    ...menuA,
    reply_markup: bot.editedMarkups.at(-1).markup,
  };

  // Force the text fallback so a stale restore would also rewrite the menu.
  bot.editMessageReplyMarkup = undefined;
  const deleteMessage = bot.deleteMessage.bind(bot);
  let releaseDelete;
  let deleteStarted;
  const deleteGate = new Promise(resolve => {
    releaseDelete = resolve;
  });
  const deleteStartedPromise = new Promise(resolve => {
    deleteStarted = resolve;
  });
  bot.deleteMessage = async (chatId, messageId) => {
    deleteStarted();
    await deleteGate;
    return deleteMessage(chatId, messageId);
  };

  const oldBack = adapter.handleAction({
    id: 'back-a',
    data: backA.callback_data,
    from,
    message: menuWithA,
  });
  await deleteStartedPromise;

  await adapter.handleAction({
    id: 'select-b',
    data: 'core:cmd:editbench 3',
    from,
    message: { ...menuWithA, text: 'Menu B' },
  });

  releaseDelete();
  await oldBack;

  const lastEdit = bot.editedMessages.at(-1);
  const lastRow = lastEdit.options.reply_markup.inline_keyboard.at(-1)[0];
  assert.equal(lastEdit.text, 'Menu B');
  assert.match(lastRow.callback_data, /^ib:/);
  assert.equal(
    bot.editedMessages.filter(message => message.text === 'Menu A').length,
    0
  );

  await adapter.handleAction({
    id: 'back-b',
    data: lastRow.callback_data,
    from,
    message: { ...menuWithA, text: 'Menu B' },
  });
  assert.deepEqual(
    bot.editedMessages.at(-1).options.reply_markup,
    originalMarkup
  );
});

test('Telegram rejects an expired Back token without touching the menu', async () => {
  const bot = new MockTelegramBot();
  let clock = 1000;
  const adapter = createTelegramAdapter({
    bot,
    now: () => clock,
    interactionTtlMs: 1000,
    router: {
      async run() {
        return {
          handled: true,
          result: createTextResult('✏️ Nhập tên mới:', [], {
            input: { command: 'editbench', args: ['2'] },
          }),
        };
      },
    },
  });
  const from = createEvent().from;
  const menu = {
    chat: { id: 123, type: 'private' },
    message_id: 77,
    text: '📋 Menu',
    reply_markup: {
      inline_keyboard: [
        [{ text: '2. Minh', callback_data: 'core:cmd:editbench 2' }],
      ],
    },
  };

  await adapter.handleAction({
    id: 'select',
    data: 'core:cmd:editbench 2',
    from,
    message: menu,
  });
  const back = bot.editedMarkups.at(-1).markup.inline_keyboard.at(-1)[0];
  const editsBefore = bot.editedMarkups.length;
  clock += 2000;

  assert.equal(
    await adapter.handleAction({
      id: 'expired-back',
      data: back.callback_data,
      from,
      message: menu,
    }),
    true
  );
  assert.deepEqual(bot.deletedMessages, []);
  assert.equal(bot.editedMarkups.length, editsBefore);
});

test('Telegram command gate blocks Back taps while paused', async () => {
  const bot = new MockTelegramBot();
  let paused = false;
  const adapter = createTelegramAdapter({
    bot,
    commandGate: {
      check: async () => ({ available: true, commandsEnabled: !paused }),
    },
    router: {
      async run() {
        return {
          handled: true,
          result: createTextResult('✏️ Nhập tên mới:', [], {
            input: { command: 'editbench', args: ['2'] },
          }),
        };
      },
    },
  });
  const from = createEvent().from;
  const menu = {
    chat: { id: 123, type: 'private' },
    message_id: 77,
    text: '📋 Menu',
    reply_markup: {
      inline_keyboard: [
        [{ text: '2. Minh', callback_data: 'core:cmd:editbench 2' }],
      ],
    },
  };

  await adapter.handleAction({
    id: 'select',
    data: 'core:cmd:editbench 2',
    from,
    message: menu,
  });
  const back = bot.editedMarkups.at(-1).markup.inline_keyboard.at(-1)[0];
  paused = true;

  assert.equal(
    await adapter.handleAction({
      id: 'paused-back',
      data: back.callback_data,
      from,
      message: menu,
    }),
    true
  );
  assert.match(bot.sentMessages.at(-1).text, /paused/i);
  assert.deepEqual(bot.deletedMessages, []);
  assert.equal(bot.editedMarkups.length, 1);

  paused = false;
  assert.equal(
    await adapter.handleAction({
      id: 'resumed-back',
      data: back.callback_data,
      from,
      message: menu,
    }),
    true
  );
  assert.deepEqual(bot.deletedMessages, [{ chatId: '123', messageId: 1 }]);
});

test('Telegram slow prompt A cannot remove the Back button displayed by B', async () => {
  const bot = new MockTelegramBot();
  let releaseA;
  let aStarted;
  const aGate = new Promise(resolve => {
    releaseA = resolve;
  });
  const aStartedPromise = new Promise(resolve => {
    aStarted = resolve;
  });
  const adapter = createTelegramAdapter({
    bot,
    router: {
      async run(context) {
        if (context.args[0] === '2') {
          aStarted();
          await aGate;
        }

        return {
          handled: true,
          result: createTextResult(`✏️ Nhập tên cho M${context.args[0]}:`, [], {
            input: { command: 'editbench', args: context.args },
          }),
        };
      },
    },
  });
  const from = createEvent().from;
  const originalMarkup = {
    inline_keyboard: [
      [{ text: '2. Minh', callback_data: 'core:cmd:editbench 2' }],
      [{ text: '3. Nam', callback_data: 'core:cmd:editbench 3' }],
    ],
  };
  const menu = {
    chat: { id: 123, type: 'private' },
    message_id: 77,
    text: '📋 Menu',
    reply_markup: originalMarkup,
  };

  const slowA = adapter.handleAction({
    id: 'slow-a',
    data: 'core:cmd:editbench 2',
    from,
    message: menu,
  });
  await aStartedPromise;

  await adapter.handleAction({
    id: 'fast-b',
    data: 'core:cmd:editbench 3',
    from,
    message: menu,
  });
  const menuB = {
    ...menu,
    reply_markup: bot.editedMarkups.at(-1).markup,
  };
  const backB = menuB.reply_markup.inline_keyboard.at(-1)[0];

  releaseA();
  await slowA;

  assert.deepEqual(
    bot.sentMessages.map(message => message.text),
    ['✏️ Nhập tên cho M3:']
  );
  assert.deepEqual(bot.editedMarkups.at(-1).markup, menuB.reply_markup);

  await adapter.handleAction({
    id: 'back-b',
    data: backB.callback_data,
    from,
    message: menuB,
  });

  assert.deepEqual(bot.deletedMessages, [{ chatId: '123', messageId: 1 }]);
  assert.deepEqual(bot.editedMarkups.at(-1).markup, originalMarkup);
  assert.equal(await adapter.handleEvent(typedEvent('Nam')), false);
});

test('Telegram san card keeps its menu while the edit prompt is temporary', async () => {
  const { runtime, bot, store } = createFlowRuntime({ san: 'Sân A' });
  const from = createEvent().from;
  const typed = text => ({
    ...createEvent(text),
    chat: { id: 123, type: 'private' },
    message_thread_id: undefined,
  });

  await runtime.adapter.handleEvent(typed('/san'));
  const card = bot.sentMessages[0];
  assert.match(card.text, /Sân hiện tại: Sân A/);
  const editButton = card.options.reply_markup.inline_keyboard
    .flat()
    .find(button => button.callback_data === 'core:cmd:san --prompt');
  assert.ok(editButton);
  const menu = {
    chat: { id: 123, type: 'private' },
    message_id: 1,
    text: card.text,
    reply_markup: card.options.reply_markup,
  };

  await runtime.adapter.handleAction({
    id: 'edit-san',
    data: editButton.callback_data,
    from,
    message: menu,
  });
  assert.match(bot.sentMessages[1].text, /Nhập tên sân mới/);
  const back = bot.editedMarkups.at(-1).markup.inline_keyboard.at(-1)[0];
  assert.equal(back.text, '◀️ Quay lại');

  await runtime.adapter.handleAction({
    id: 'back-san',
    data: back.callback_data,
    from,
    message: menu,
  });
  assert.deepEqual(bot.deletedMessages.at(-1), {
    chatId: '123',
    messageId: 2,
  });
  assert.deepEqual(bot.editedMarkups.at(-1).markup, card.options.reply_markup);

  await runtime.adapter.handleAction({
    id: 'edit-san-again',
    data: editButton.callback_data,
    from,
    message: menu,
  });
  assert.equal(await runtime.adapter.handleEvent(typed('Sân B')), true);
  assert.equal(store.san, 'Sân B');
  assert.match(bot.editedMessages.at(-1).text, /Đã lưu sân: Sân B/);
  assert.deepEqual(bot.deletedMessages.at(-1), {
    chatId: '123',
    messageId: 3,
  });
  runtime.stop();
});

test('Telegram venue hub routes its edit button through the prompt flow', async () => {
  const { runtime, bot } = createFlowRuntime({ san: 'Sân A' });
  const from = createEvent().from;
  const typed = text => ({
    ...createEvent(text),
    chat: { id: 123, type: 'private' },
    message_thread_id: undefined,
  });

  await runtime.adapter.handleEvent(typed('🏟️ Sân & Chi phí'));
  const card = bot.sentMessages[0];
  assert.match(card.text, /SÂN & CHI PHÍ/);
  const editButton = card.options.reply_markup.inline_keyboard
    .flat()
    .find(button => button.callback_data === 'core:cmd:san --prompt');
  assert.ok(editButton);
  const menu = {
    chat: { id: 123, type: 'private' },
    message_id: 1,
    text: card.text,
    reply_markup: card.options.reply_markup,
  };

  await runtime.adapter.handleAction({
    id: 'hub-edit-venue',
    data: editButton.callback_data,
    from,
    message: menu,
  });
  assert.match(bot.sentMessages[1].text, /Nhập tên sân mới/);
  const back = bot.editedMarkups.at(-1).markup.inline_keyboard.at(-1)[0];
  assert.equal(back.text, '◀️ Quay lại');

  await runtime.adapter.handleAction({
    id: 'hub-back',
    data: back.callback_data,
    from,
    message: menu,
  });
  assert.deepEqual(bot.deletedMessages.at(-1), {
    chatId: '123',
    messageId: 2,
  });
  assert.deepEqual(bot.editedMarkups.at(-1).markup, card.options.reply_markup);
  runtime.stop();
});

function createFlowRuntime(state = {}) {
  const bot = new MockTelegramBot();
  const store = {
    activeVote: {
      id: 'poll-1',
      question: 'Sân A 20h',
      options: ['🫷 Thôi', '⚽️ Đá'],
      totalVoters: 0,
      votes: {},
    },
    bench: [['guest', 'Minh']],
    san: null,
    ...state,
  };
  const runtime = startBotRuntime({
    bot,
    stateRepository: {
      load: async () => structuredClone(store),
      save: async changes => {
        Object.assign(store, changes);
        return store;
      },
    },
    permissionPolicy: createTelegramPermissionPolicy({
      env: { BOT_OWNER_ID: '123' },
    }),
    definitions: [
      createClearvoteCommand({
        voteController: { close: async () => ({ closed: true }) },
      }),
      createAddCommand(),
      createTaovoteCommand({
        votePublisher: {
          publish: async () => ({
            id: 'poll-2',
            chatId: '123',
            messageId: 90,
            platform: 'telegram',
          }),
        },
        now: () => new Date('2026-08-10T10:00:00.000Z'),
      }),
      createEditpollCommand(),
      createSanCommand(),
      createHubCommand(),
    ],
    telegramChannelConfig: { chatId: '-100999', threads: { default: '7' } },
    commandGate: {
      check: async () => ({ available: true, commandsEnabled: true }),
    },
  });

  return { runtime, bot, store };
}

test('Telegram adapter encodes action fallback commands in buttons', async () => {
  const bot = new MockTelegramBot();
  const adapter = createTelegramAdapter({
    bot,
    router: {
      run: async () => ({
        handled: true,
        result: createTextResult('Choose.', [
          {
            id: 'editbench_select_2',
            label: '2. Minh',
            command: '/editbench 2',
          },
        ]),
      }),
    },
  });

  await adapter.handleEvent(createEvent('✏️ Sửa bench'));

  assert.equal(
    bot.sentMessages[0].options.reply_markup.inline_keyboard[0][0]
      .callback_data,
    'core:cmd:editbench 2'
  );
});

test('Telegram acknowledges a button before running a slow command', async () => {
  const bot = new MockTelegramBot();
  let completeCommand;
  let commandStarted;
  const started = new Promise(resolve => {
    commandStarted = resolve;
  });
  const command = new Promise(resolve => {
    completeCommand = resolve;
  });
  const adapter = createTelegramAdapter({
    bot,
    router: {
      async run() {
        commandStarted();
        await command;
        return { handled: true, result: createTextResult('Finished') };
      },
    },
  });
  const handling = adapter.handleAction({
    id: 'slow-callback',
    data: 'core:cmd:zalosay confirm 11111111-1111-4111-8111-111111111111',
    from: createEvent().from,
    message: { chat: { id: -456 }, message_thread_id: 10 },
  });
  await started;
  assert.deepEqual(bot.answeredCallbacks, [
    { id: 'slow-callback', options: { text: '', show_alert: false } },
  ]);
  assert.equal(bot.sentMessages.length, 0);
  completeCommand();
  await handling;
  assert.equal(bot.sentMessages[0].text, 'Finished');
});

test('Telegram gate blocks menu buttons, inline actions, and pending replies', async () => {
  const bot = new MockTelegramBot();
  const calls = [];
  const adapter = createTelegramAdapter({
    bot,
    commandGate: {
      check: async context => {
        calls.push(context.command);
        return { available: true, commandsEnabled: calls.length === 1 };
      },
    },
    router: {
      run: async () => ({
        handled: true,
        result: createTextResult('Enter', [], {
          input: { command: 'bench', args: [] },
        }),
      }),
    },
  });
  assert.equal(await adapter.handleEvent(createEvent('⚙️ Quản trị')), true);
  assert.equal(
    await adapter.handleAction({
      id: 'paused',
      data: 'core:cmd:bench',
      from: createEvent().from,
      message: createEvent(),
    }),
    true
  );
  assert.equal(await adapter.handleEvent(createEvent('pending text')), true);
  assert.deepEqual(calls, ['hub', 'bench', 'bench']);
  assert.equal(bot.sentMessages.length, 3);
  assert.match(bot.sentMessages[1].text, /paused/i);
  assert.match(bot.sentMessages[2].text, /paused/i);
});

test('Telegram keeps the QR caption when photo delivery fails', async () => {
  const bot = new MockTelegramBot();
  bot.photoError = new Error('photo failed');
  const router = {
    run: async () => ({
      handled: true,
      result: createCommandResult({
        messages: [
          {
            text: 'Bank details',
            photoUrl: 'https://example.test/qr.png',
            photoFallback: true,
          },
        ],
      }),
    }),
  };
  const adapter = createTelegramAdapter({ bot, router });

  await adapter.handleEvent(createEvent('/start'));

  assert.equal(bot.sentPhotos.length, 1);
  assert.match(bot.sentMessages[0].text, /Không gửi được ảnh QR/);
  assert.match(bot.sentMessages[0].text, /Bank details/);
});

test('Telegram poll answer events bypass command gate', async () => {
  const bot = new MockTelegramBot();
  let checks = 0;
  const adapter = createTelegramAdapter({
    bot,
    commandGate: {
      check: async () => {
        checks += 1;
        return { available: false, commandsEnabled: false };
      },
    },
    router: { run: async () => ({ handled: false }) },
  });
  assert.equal(
    await adapter.handleEvent({ poll_answer: { user: { id: 1 } } }),
    false
  );
  assert.equal(checks, 0);
});

test('Telegram adapter renders generic rich text and escapes platform markup', async () => {
  const bot = new MockTelegramBot();
  const adapter = createTelegramAdapter({
    bot,
    router: {
      run: async () => ({
        handled: true,
        result: createRichTextResult([
          { text: 'HOME (1):', bold: true },
          { text: '\nHome_player' },
        ]),
      }),
    },
  });

  await adapter.handleEvent(createEvent('⚽ Team'));

  assert.equal(bot.sentMessages[0].text, '*HOME \\(1\\):*\nHome\\_player');
  assert.equal(bot.sentMessages[0].options.parse_mode, 'MarkdownV2');
});

test('Telegram adapter maps a logical channel to configured chat and thread', async () => {
  const bot = new MockTelegramBot();
  const adapter = createTelegramAdapter({
    bot,
    channelConfig: {
      chatId: '-100999',
      threads: { announcement: '88' },
    },
    router: {
      run: async () => ({
        handled: true,
        result: createTextResult('Fee ready.', [], {
          channel: 'announcement',
        }),
      }),
    },
  });

  await adapter.handleAction({
    id: 'fee-action',
    data: 'core:cmd:chiatien',
    from: createEvent().from,
    message: createEvent(),
  });

  assert.deepEqual(bot.sentMessages, [
    {
      chatId: '-100999',
      text: 'Fee ready.',
      options: { message_thread_id: '88' },
    },
  ]);
});

test('Telegram adapter start and stop keep legacy listeners untouched', () => {
  const bot = new MockTelegramBot();
  const legacyListener = () => {};
  bot.on('message', legacyListener);
  const adapter = createTelegramAdapter({
    bot,
    router: { run: async () => ({ handled: false }) },
  });

  adapter.start();
  adapter.start();
  assert.equal(bot.listenerCount('message'), 2);

  adapter.stop();
  assert.equal(bot.listenerCount('message'), 1);
  assert.equal(bot.listeners('message')[0], legacyListener);
});

test('Telegram adapter registers and removes its shared action handler', () => {
  const bot = new MockTelegramBot();
  let registeredHandler = null;
  let registerCount = 0;
  let unregisterCount = 0;
  const adapter = createTelegramAdapter({
    bot,
    router: { run: async () => ({ handled: false }) },
    registerActionHandler(handler) {
      registerCount += 1;
      registeredHandler = handler;
      return () => {
        unregisterCount += 1;
      };
    },
  });

  adapter.start();
  adapter.start();

  assert.equal(typeof registeredHandler, 'function');
  assert.equal(registerCount, 1);
  assert.equal(bot.listenerCount('callback_query'), 0);

  adapter.stop();
  adapter.stop();

  assert.equal(unregisterCount, 1);
});

test('Telegram sends QR photo with caption and inline buttons', async () => {
  const bot = new MockTelegramBot();
  const router = {
    run: async () => ({
      handled: true,
      result: createCommandResult({
        messages: [
          {
            text: 'Alice • HOME',
            photoUrl: 'https://example.test/qr.png',
            actions: [
              {
                id: 'qr_other',
                label: 'Chọn người khác',
                command: '/thanhtoan qr',
              },
            ],
          },
        ],
      }),
    }),
  };
  const adapter = createTelegramAdapter({ bot, router });

  await adapter.handleEvent(createEvent('/start'));

  assert.equal(bot.sentPhotos.length, 1);
  assert.equal(bot.sentPhotos[0].photo, 'https://example.test/qr.png');
  assert.match(bot.sentMessages[0].text, /Alice • HOME/);
  assert.deepEqual(bot.sentMessages[0].options.reply_markup.inline_keyboard, [
    [{ text: 'Chọn người khác', callback_data: 'core:cmd:thanhtoan qr' }],
  ]);
});

test('Telegram sends a local PNG QR buffer with caption and buttons', async () => {
  const bot = new MockTelegramBot();
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64'
  );
  const router = {
    run: async () => ({
      handled: true,
      result: createCommandResult({
        messages: [
          {
            text: 'Alice • HOME',
            photoBuffer: png,
            photoFilename: 'vietqr.png',
            photoContentType: 'image/png',
            actions: [
              {
                id: 'qr_other',
                label: 'Chọn người khác',
                command: '/thanhtoan qr',
              },
            ],
          },
        ],
      }),
    }),
  };
  const adapter = createTelegramAdapter({ bot, router });

  await adapter.handleEvent(createEvent('/start'));

  assert.equal(
    bot.sentPhotos[0].photo.subarray(0, 4).toString('hex'),
    '89504e47'
  );
  assert.equal(bot.sentPhotos[0].fileOptions.filename, 'vietqr.png');
  assert.equal(bot.sentPhotos[0].fileOptions.contentType, 'image/png');
  assert.match(bot.sentMessages[0].text, /Alice • HOME/);
  assert.deepEqual(bot.sentMessages[0].options.reply_markup.inline_keyboard, [
    [{ text: 'Chọn người khác', callback_data: 'core:cmd:thanhtoan qr' }],
  ]);
});

test('Telegram deletes tapped confirmation cards when dismissSource is set', async () => {
  const bot = new MockTelegramBot();
  const router = {
    run: async context => {
      if (context.command === 'reset' && context.args[0] === 'confirm') {
        return {
          handled: true,
          result: createTextResult('🔄 ĐÃ RESET', [], {
            channel: 'announcement',
            dismissSource: true,
          }),
        };
      }
      if (context.command === 'sync' && context.args[0] === 'cancel') {
        return {
          handled: true,
          result: createTextResult('❌ Đã hủy đồng bộ bench.', [], {
            dismissSource: true,
          }),
        };
      }
      return {
        handled: true,
        result: createTextResult('⛔ Chỉ admin mới có quyền.'),
      };
    },
  };
  const adapter = createTelegramAdapter({
    bot,
    router,
    channelConfig: {
      chatId: '-100999',
      threads: { default: '1', announcement: '88' },
    },
  });
  const groupChat = { id: -100999, type: 'supergroup' };

  await adapter.handleAction({
    id: 'cb-1',
    data: 'core:cmd:reset confirm',
    from: createEvent().from,
    message: { chat: groupChat, message_id: 101, message_thread_id: 1 },
  });
  await adapter.handleAction({
    id: 'cb-2',
    data: 'core:cmd:sync cancel',
    from: createEvent().from,
    message: { chat: groupChat, message_id: 102, message_thread_id: 1 },
  });
  await adapter.handleAction({
    id: 'cb-3',
    data: 'core:cmd:reset denied',
    from: createEvent().from,
    message: { chat: groupChat, message_id: 103, message_thread_id: 1 },
  });

  assert.deepEqual(bot.deletedMessages, [
    { chatId: -100999, messageId: 101 },
    { chatId: -100999, messageId: 102 },
  ]);
});

test('Telegram group button with replaceSource edits in place across threads while plain denials stay separate', async () => {
  const bot = new MockTelegramBot();
  const router = {
    run: async context => {
      if (context.command === 'sync' && context.args[0] === 'confirm') {
        return {
          handled: true,
          result: createTextResult('✅ Đã đồng bộ bench.', [], {
            channel: 'source',
            replaceSource: true,
          }),
        };
      }
      return {
        handled: true,
        result: createTextResult('⛔ Chỉ admin mới có quyền.'),
      };
    },
  };
  const adapter = createTelegramAdapter({
    bot,
    router,
    channelConfig: createTelegramChannelConfig({
      CHAT_ID: '-100999',
      DEFAULT_THREAD_ID: '77',
    }),
  });
  const groupChat = { id: -100999, type: 'supergroup' };

  await adapter.handleAction({
    id: 'cb-replace',
    data: 'core:cmd:sync confirm',
    from: createEvent().from,
    message: { chat: groupChat, message_id: 201, message_thread_id: 12 },
  });
  await adapter.handleAction({
    id: 'cb-denied',
    data: 'core:cmd:sync denied',
    from: createEvent().from,
    message: { chat: groupChat, message_id: 202, message_thread_id: 12 },
  });

  assert.deepEqual(
    bot.editedMessages.map(message => ({
      text: message.text,
      chatId: message.options.chat_id,
      messageId: message.options.message_id,
      keyboard: message.options.reply_markup.inline_keyboard,
    })),
    [
      {
        text: '✅ Đã đồng bộ bench.',
        chatId: '-100999',
        messageId: 201,
        keyboard: [],
      },
    ]
  );
  assert.deepEqual(
    bot.sentMessages.map(message => ({
      text: message.text,
      chatId: message.chatId,
      threadId: message.options.message_thread_id,
    })),
    [
      {
        text: '⛔ Chỉ admin mới có quyền.',
        chatId: '-100999',
        threadId: '12',
      },
    ]
  );
});

test('Telegram zalosay menu chooser replaces tapped card in place while confirm posts a new message', async () => {
  const bot = new MockTelegramBot();
  const router = {
    run: async context => {
      if (context.command === 'zalosay' && context.args.length === 0) {
        return {
          handled: true,
          result: createTextResult('Chọn loại nội dung Zalo:', [
            { id: 'zalo_text', label: 'Text', command: '/zalosay --text' },
            { id: 'zalo_image', label: 'Image', command: '/zalosay --image' },
          ]),
        };
      }
      return {
        handled: true,
        result: createTextResult('Đã gửi thông báo Zalo.'),
      };
    },
  };
  const adapter = createTelegramAdapter({ bot, router });
  const from = createEvent().from;

  await adapter.handleAction({
    id: 'zalo-private',
    data: 'core:cmd:zalosay',
    from,
    message: { chat: { id: 123, type: 'private' }, message_id: 301 },
  });
  await adapter.handleAction({
    id: 'zalo-group',
    data: 'core:cmd:zalosay',
    from,
    message: {
      chat: { id: -456, type: 'supergroup' },
      message_id: 302,
      message_thread_id: 10,
    },
  });
  await adapter.handleAction({
    id: 'zalo-confirm',
    data: 'core:cmd:zalosay confirm 11111111-1111-4111-8111-111111111111',
    from,
    message: { chat: { id: 123, type: 'private' }, message_id: 303 },
  });

  assert.deepEqual(
    bot.editedMessages.map(message => ({
      text: message.text,
      chatId: message.options.chat_id,
      messageId: message.options.message_id,
      labels: message.options.reply_markup.inline_keyboard
        .flat()
        .map(button => button.text),
    })),
    [
      {
        text: 'Chọn loại nội dung Zalo:',
        chatId: '123',
        messageId: 301,
        labels: ['Text', 'Image'],
      },
      {
        text: 'Chọn loại nội dung Zalo:',
        chatId: '-456',
        messageId: 302,
        labels: ['Text', 'Image'],
      },
    ]
  );
  assert.deepEqual(
    bot.sentMessages.map(message => message.text),
    ['Đã gửi thông báo Zalo.']
  );
});

test('Telegram group Xem bench and menu chain actions replace tapped messages in place', async () => {
  const bot = new MockTelegramBot();
  const store = {
    bench: [
      ['1', { name: 'Minh' }],
      ['2', { name: 'Nam' }],
    ],
    teamA: [['1', { name: 'Minh' }]],
    teamB: [['2', { name: 'Nam' }]],
    team3A: [],
    team3B: [],
    team3C: [],
    teamThua: null,
  };
  const runtime = startBotRuntime({
    bot,
    stateRepository: {
      load: async () => structuredClone(store),
      save: async changes => {
        Object.assign(store, changes);
        return store;
      },
    },
    permissionPolicy: createTelegramPermissionPolicy({
      env: { BOT_OWNER_ID: '123' },
    }),
    definitions: [
      createBenchCommand(),
      createClearbenchCommand(),
      createTeamCommand(),
      createWinnerCommand(),
    ],
    telegramChannelConfig: {
      chatId: '-100999',
      threads: { default: '77', announcement: '88' },
    },
    commandGate: {
      check: async () => ({ available: true, commandsEnabled: true }),
    },
  });

  const groupChat = { id: -100999, type: 'supergroup' };
  const admin = createEvent().from;
  const nonAdmin = { id: 999, first_name: 'Guest' };

  await runtime.adapter.handleAction({
    id: 'bench-view',
    data: 'core:cmd:bench',
    from: nonAdmin,
    message: { chat: groupChat, message_id: 401, message_thread_id: 12 },
  });
  await runtime.adapter.handleAction({
    id: 'team-view',
    data: 'core:cmd:team',
    from: nonAdmin,
    message: { chat: groupChat, message_id: 402, message_thread_id: 12 },
  });
  await runtime.adapter.handleAction({
    id: 'clearbench-denied',
    data: 'core:cmd:clearbench',
    from: nonAdmin,
    message: { chat: groupChat, message_id: 403, message_thread_id: 12 },
  });
  await runtime.adapter.handleAction({
    id: 'clearbench-pick',
    data: 'core:cmd:clearbench',
    from: admin,
    message: { chat: groupChat, message_id: 404, message_thread_id: 12 },
  });
  await runtime.adapter.handleAction({
    id: 'clearbench-remove',
    data: 'core:cmd:clearbench 1',
    from: admin,
    message: { chat: groupChat, message_id: 404, message_thread_id: 12 },
  });
  await runtime.adapter.handleAction({
    id: 'winner-pick',
    data: 'core:cmd:winner',
    from: admin,
    message: { chat: groupChat, message_id: 405, message_thread_id: 12 },
  });
  await runtime.adapter.handleAction({
    id: 'winner-save',
    data: 'core:cmd:winner HOME',
    from: admin,
    message: { chat: groupChat, message_id: 405, message_thread_id: 12 },
  });

  assert.deepEqual(
    bot.editedMessages.map(message => message.options.message_id),
    [401, 402, 404, 404, 405, 405]
  );
  assert.match(bot.editedMessages[0].text, /Minh/);
  assert.match(bot.editedMessages[1].text, /HOME/);
  assert.match(bot.editedMessages[3].text, /Đã xóa Minh/);
  assert.match(bot.editedMessages[5].text, /Đã chọn team thắng: \*HOME\*/);
  assert.equal(bot.sentMessages.length, 1);
  assert.match(bot.sentMessages[0].text, /Chỉ admin/);
  assert.equal(bot.sentMessages[0].options.message_thread_id, '12');

  runtime.stop();
});

function createStubPlayerRepository(overrides = {}) {
  return {
    registerActor: async () => null,
    registerGuest: async () => null,
    deleteByNumber: async () => false,
    findByActor: async () => null,
    findByNumber: async () => null,
    list: async () => [],
    ...overrides,
  };
}

function createStubMatchRepository(getMatch, overrides = {}) {
  return {
    findByDate: async () => getMatch(),
    findWithPlayers: async () => getMatch(),
    save: async () => getMatch(),
    updateScore: async () => getMatch(),
    applyResult: async () => ({ unchanged: false, winners: 1, losers: 1 }),
    syncPlayerLinks: async () => ({
      linked: 0,
      alreadyLinked: 2,
      unmatched: 0,
      ambiguous: 0,
      total: 2,
      winnerSide: null,
    }),
    deleteByDate: async () => true,
    list: async () => [],
    containsPlayer: async () => false,
    addPlayerStat: async () => getMatch(),
    setMvp: async () => getMatch(),
    ...overrides,
  };
}

test('Telegram group broadcast chain actions preserve broadcasts while replacing tapped cards across distinct threads', async () => {
  const bot = new MockTelegramBot();
  const store = {
    bench: [
      ['1', { name: 'Minh', userId: 1 }],
      ['2', { name: 'Nam', userId: 2 }],
    ],
    teamA: [],
    teamB: [],
    team3A: [],
    team3B: [],
    team3C: [],
    manifest: [],
    tiensan: 300000,
    tiennuoc: 60000,
    teamThua: 'AWAY',
  };
  let syncWithResult = false;
  const matchRecord = {
    id: 1,
    match_date: '2026-08-06',
    san: 'Sân A',
    tiensan: 300000,
    home_score: 2,
    away_score: 1,
    winner_side: null,
    homePlayers: [{ playerId: 101, number: 10, label: 'Minh - 10' }],
    awayPlayers: [{ playerId: 102, number: 11, label: 'Nam - 11' }],
    extraPlayers: [],
  };
  const runtime = startBotRuntime({
    bot,
    stateRepository: {
      load: async () => structuredClone(store),
      save: async changes => {
        Object.assign(store, changes);
        return store;
      },
    },
    permissionPolicy: createTelegramPermissionPolicy({
      env: { BOT_OWNER_ID: '123' },
    }),
    definitions: [
      createAddmeCommand(),
      createChiateamCommand({ random: () => 0 }),
      createChiatienCommand(),
      createMatchCommand({
        now: () => new Date('2026-08-06T12:00:00.000Z'),
        playerRepository: createStubPlayerRepository(),
        summaryGenerator: { generate: async () => null },
        matchRepository: createStubMatchRepository(() => matchRecord, {
          syncPlayerLinks: async () =>
            syncWithResult
              ? {
                  linked: 1,
                  alreadyLinked: 1,
                  unmatched: 0,
                  ambiguous: 0,
                  total: 2,
                  winnerSide: 'HOME',
                }
              : {
                  linked: 0,
                  alreadyLinked: 2,
                  unmatched: 0,
                  ambiguous: 0,
                  total: 2,
                  winnerSide: null,
                },
        }),
      }),
    ],
    telegramChannelConfig: {
      chatId: '-100999',
      threads: {
        default: '77',
        main: '80',
        announcement: '88',
        statistics: '90',
      },
    },
    commandGate: {
      check: async () => ({ available: true, commandsEnabled: true }),
    },
  });

  const groupChat = { id: -100999, type: 'supergroup' };
  const admin = createEvent().from;

  // 1. /addme from source thread 12 -> broadcasts to main (80) and replaces card 501.
  await runtime.adapter.handleAction({
    id: 'bench-addme',
    data: 'core:cmd:addme',
    from: admin,
    message: { chat: groupChat, message_id: 501, message_thread_id: 12 },
  });
  assert.equal(bot.sentMessages.length, 1);
  assert.equal(bot.sentMessages[0].options.message_thread_id, '80');
  assert.match(bot.sentMessages[0].text, /lên bench/);
  assert.equal(bot.editedMessages.length, 1);
  assert.equal(bot.editedMessages[0].options.message_id, 501);
  assert.deepEqual(bot.editedMessages[0].options.reply_markup, {
    inline_keyboard: [],
  });
  assert.equal(bot.deletedMessages.length, 0);

  // 2. /chiateam 2 from source thread 12 -> broadcasts to announcement (88) and replaces card 502.
  await runtime.adapter.handleAction({
    id: 'team-split',
    data: 'core:cmd:chiateam 2',
    from: admin,
    message: { chat: groupChat, message_id: 502, message_thread_id: 12 },
  });
  assert.equal(bot.sentMessages.length, 2);
  assert.equal(bot.sentMessages[1].options.message_thread_id, '88');
  assert.match(bot.sentMessages[1].text, /Chia team/);
  assert.equal(bot.editedMessages.length, 2);
  assert.equal(bot.editedMessages[1].options.message_id, 502);
  assert.equal(bot.deletedMessages.length, 0);

  // 3. /chiatien from source thread 12 -> broadcasts with payment buttons to announcement (88)
  //    and replaces card 503 with the fee preview + payment buttons.
  await runtime.adapter.handleAction({
    id: 'venue-split',
    data: 'core:cmd:chiatien',
    from: admin,
    message: { chat: groupChat, message_id: 503, message_thread_id: 12 },
  });
  assert.equal(bot.sentMessages.length, 3);
  assert.equal(bot.sentMessages[2].options.message_thread_id, '88');
  assert.match(bot.sentMessages[2].text, /Xem trước chia tiền/);
  assert.equal(
    bot.sentMessages[2].options.reply_markup.inline_keyboard.flat().length,
    2
  );
  assert.equal(bot.editedMessages.length, 3);
  assert.equal(bot.editedMessages[2].options.message_id, 503);
  assert.equal(
    bot.editedMessages[2].options.reply_markup.inline_keyboard.flat().length,
    2
  );
  assert.equal(bot.deletedMessages.length, 0);

  // 4. /match sync without result sync -> stays on source thread and edits card 504 in place (no send).
  await runtime.adapter.handleAction({
    id: 'match-sync-source',
    data: 'core:cmd:match sync 06/08/2026',
    from: admin,
    message: { chat: groupChat, message_id: 504, message_thread_id: 12 },
  });
  assert.equal(bot.sentMessages.length, 3);
  assert.equal(bot.editedMessages.length, 4);
  assert.equal(bot.editedMessages[3].options.message_id, 504);
  assert.match(bot.editedMessages[3].text, /đã liên kết/);
  assert.equal(bot.deletedMessages.length, 0);

  // 5. /match sync with result sync -> broadcasts to statistics (90) and replaces card 505.
  syncWithResult = true;
  await runtime.adapter.handleAction({
    id: 'match-sync-stats',
    data: 'core:cmd:match sync 06/08/2026',
    from: admin,
    message: { chat: groupChat, message_id: 505, message_thread_id: 12 },
  });
  assert.equal(bot.sentMessages.length, 4);
  assert.equal(bot.sentMessages[3].options.message_thread_id, '90');
  assert.match(bot.sentMessages[3].text, /Đã đồng bộ 1 cầu thủ/);
  assert.equal(bot.editedMessages.length, 5);
  assert.equal(bot.editedMessages[4].options.message_id, 505);
  assert.equal(bot.deletedMessages.length, 0);

  // 6. /match winner HOME -> broadcasts to statistics (90) and replaces card 506 (never deleted).
  await runtime.adapter.handleAction({
    id: 'match-winner-home',
    data: 'core:cmd:match winner HOME 06/08/2026',
    from: admin,
    message: { chat: groupChat, message_id: 506, message_thread_id: 12 },
  });
  assert.equal(bot.sentMessages.length, 5);
  assert.equal(bot.sentMessages[4].options.message_thread_id, '90');
  assert.match(bot.sentMessages[4].text, /HOME thắng, AWAY thua/);
  assert.equal(bot.editedMessages.length, 6);
  assert.equal(bot.editedMessages[5].options.message_id, 506);
  assert.match(bot.editedMessages[5].text, /HOME thắng, AWAY thua/);
  assert.equal(bot.deletedMessages.length, 0);

  // 7. Same-thread broadcast (/chiatien tapped inside announcement thread 88) -> edits once, 0 sends.
  await runtime.adapter.handleAction({
    id: 'venue-split-same-thread',
    data: 'core:cmd:chiatien',
    from: admin,
    message: { chat: groupChat, message_id: 507, message_thread_id: 88 },
  });
  assert.equal(bot.sentMessages.length, 5);
  assert.equal(bot.editedMessages.length, 7);
  assert.equal(bot.editedMessages[6].options.message_id, 507);
  assert.equal(bot.deletedMessages.length, 0);

  runtime.stop();
});

test('Telegram shared-menu errors keep inline keyboards intact for retry across match and thanhtoan', async () => {
  const bot = new MockTelegramBot();
  const paymentSession = {
    sessionId: 'abcdef12',
    version: 1,
    active: true,
    players: [
      {
        key: 'p1',
        name: 'Minh',
        team: 'HOME',
        amount: 100000,
        paidAmount: 0,
        paid: false,
      },
    ],
    reviews: [],
    processed: [],
  };
  const store = {
    tiensan: 200000,
    tiennuoc: 0,
    teamThua: null,
    teamA: [['1', { name: 'Minh' }]],
    teamB: [['2', { name: 'Nam' }]],
    team3A: [],
    team3B: [],
    team3C: [],
    paymentSession,
    completedPaymentMarker: null,
  };
  let matchRecord = {
    id: 1,
    match_date: '2026-08-06',
    san: 'Sân A',
    tiensan: 200000,
    home_score: 2,
    away_score: 1,
    winner_side: null,
    homePlayers: [{ playerId: 101, number: 10, label: 'Minh - 10' }],
    awayPlayers: [{ playerId: 102, number: 11, label: 'Nam - 11' }],
    extraPlayers: [],
  };
  const runtime = startBotRuntime({
    bot,
    stateRepository: {
      load: async () => structuredClone(store),
      save: async changes => {
        Object.assign(store, changes);
        return store;
      },
    },
    permissionPolicy: createTelegramPermissionPolicy({
      env: { BOT_OWNER_ID: '123' },
    }),
    definitions: [
      createMatchCommand({
        now: () => new Date('2026-08-06T12:00:00.000Z'),
        playerRepository: createStubPlayerRepository(),
        summaryGenerator: { generate: async () => null },
        matchRepository: createStubMatchRepository(() => matchRecord),
      }),
      createThanhtoanCommand({
        paymentClient: {
          getSession: async () => structuredClone(store.paymentSession),
          mark: async (sessionId, key, paid) => {
            if (sessionId !== store.paymentSession.sessionId) {
              return { ok: false, error: 'STALE_SESSION' };
            }
            if (key !== 'p1') {
              return { ok: false, error: 'PLAYER_NOT_FOUND' };
            }
            store.paymentSession.players[0].paid = paid;
            store.paymentSession.players[0].paidAmount = paid ? 100000 : 0;
            return { ok: true, session: structuredClone(store.paymentSession) };
          },
          dismiss: async () => ({ ok: false, error: 'REVIEW_NOT_FOUND' }),
          complete: async () => ({
            ok: false,
            error: 'UNPAID_PLAYERS_REMAINING',
            data: { unpaidCount: 1 },
          }),
        },
      }),
    ],
    telegramChannelConfig: {
      chatId: '-100999',
      threads: {
        default: '77',
        main: '80',
        announcement: '88',
        statistics: '90',
      },
    },
    commandGate: {
      check: async () => ({ available: true, commandsEnabled: true }),
    },
  });

  const groupChat = { id: -100999, type: 'supergroup' };
  const admin = createEvent().from;

  // Match score conflict (AWAY when score is 2-1) and draw errors keep winner menu 601 intact.
  await runtime.adapter.handleAction({
    id: 'match-conflict',
    data: 'core:cmd:match winner AWAY 06/08/2026',
    from: admin,
    message: { chat: groupChat, message_id: 601, message_thread_id: 12 },
  });
  matchRecord = { ...matchRecord, home_score: 2, away_score: 2 };
  await runtime.adapter.handleAction({
    id: 'match-draw',
    data: 'core:cmd:match winner HOME 06/08/2026',
    from: admin,
    message: { chat: groupChat, message_id: 601, message_thread_id: 12 },
  });
  assert.equal(bot.editedMessages.length, 0);
  assert.equal(bot.deletedMessages.length, 0);
  assert.equal(bot.sentMessages.length, 2);
  assert.match(bot.sentMessages[0].text, /tỷ số đã lưu/i);
  assert.match(bot.sentMessages[1].text, /hòa/);

  // Retrying on the same retained menu 601 once score is fixed succeeds and replaces card 601.
  matchRecord = { ...matchRecord, home_score: 2, away_score: 1 };
  await runtime.adapter.handleAction({
    id: 'match-retry-ok',
    data: 'core:cmd:match winner HOME 06/08/2026',
    from: admin,
    message: { chat: groupChat, message_id: 601, message_thread_id: 12 },
  });
  assert.equal(bot.editedMessages.length, 1);
  assert.equal(bot.editedMessages[0].options.message_id, 601);
  assert.equal(bot.sentMessages.length, 3);
  assert.equal(bot.sentMessages[2].options.message_thread_id, '90');
  assert.equal(bot.deletedMessages.length, 0);

  // Payment menu errors (stale session, missing player, missing review, unpaid done) keep payment card 602 intact.
  await runtime.adapter.handleAction({
    id: 'pay-stale-session',
    data: 'core:cmd:thanhtoan --reviews deadbeef 1',
    from: admin,
    message: { chat: groupChat, message_id: 602, message_thread_id: 12 },
  });
  await runtime.adapter.handleAction({
    id: 'pay-missing-player',
    data: 'core:cmd:thanhtoan --mark abcdef12 p999 paid',
    from: admin,
    message: { chat: groupChat, message_id: 602, message_thread_id: 12 },
  });
  await runtime.adapter.handleAction({
    id: 'pay-missing-review',
    data: 'core:cmd:thanhtoan --dismiss abcdef12 r999',
    from: admin,
    message: { chat: groupChat, message_id: 602, message_thread_id: 12 },
  });
  await runtime.adapter.handleAction({
    id: 'pay-unpaid-done',
    data: 'core:cmd:thanhtoan done abcdef12',
    from: admin,
    message: { chat: groupChat, message_id: 602, message_thread_id: 12 },
  });
  assert.equal(bot.editedMessages.length, 1);
  assert.equal(bot.deletedMessages.length, 0);
  assert.equal(bot.sentMessages.length, 7);

  // Valid retry on retained card 602 edits card 602 in place with updated checklist keyboard.
  await runtime.adapter.handleAction({
    id: 'pay-valid-retry',
    data: 'core:cmd:thanhtoan --mark abcdef12 p1 paid',
    from: admin,
    message: { chat: groupChat, message_id: 602, message_thread_id: 12 },
  });
  assert.equal(bot.editedMessages.length, 2);
  assert.equal(bot.editedMessages[1].options.message_id, 602);
  assert.ok(
    bot.editedMessages[1].options.reply_markup.inline_keyboard.flat().length > 0
  );
  assert.equal(bot.deletedMessages.length, 0);

  runtime.stop();
});

test('Telegram never mirrors channel private replaceSource messages onto a group card', async () => {
  const bot = new MockTelegramBot();
  const adapter = createTelegramAdapter({
    bot,
    router: {
      run: async () => ({
        handled: true,
        result: createTextResult('Secret DM payload', [], {
          channel: 'private',
          replaceSource: true,
        }),
      }),
    },
  });

  await adapter.handleAction({
    id: 'private-leak-guard',
    data: 'core:cmd:bench',
    from: createEvent().from,
    message: {
      chat: { id: -100999, type: 'supergroup' },
      message_id: 701,
      message_thread_id: 12,
    },
  });

  assert.equal(bot.editedMessages.length, 0);
  assert.equal(bot.deletedMessages.length, 0);
  assert.equal(bot.sentMessages.length, 1);
  assert.equal(bot.sentMessages[0].chatId, '123');
});

test('unified TELEGRAM_CHANNEL_ROUTING keeps source callbacks in source thread and mirrors only same-chat broadcasts', async () => {
  const bot = new MockTelegramBot();
  const store = {
    bench: [
      ['1', { name: 'Minh', userId: 1 }],
      ['2', { name: 'Nam', userId: 2 }],
    ],
    teamA: [],
    teamB: [],
    team3A: [],
    team3B: [],
    team3C: [],
    manifest: [],
  };
  const runtime = startBotRuntime({
    bot,
    stateRepository: {
      load: async () => structuredClone(store),
      save: async changes => {
        Object.assign(store, changes);
        return store;
      },
    },
    permissionPolicy: createTelegramPermissionPolicy({
      env: { BOT_OWNER_ID: '123' },
    }),
    definitions: [
      createHubCommand(),
      createBenchCommand(),
      createClearbenchCommand(),
      createChiateamCommand({ random: () => 0 }),
    ],
    telegramChannelConfig: createTelegramChannelConfig({
      TELEGRAM_CHANNEL_ROUTING: JSON.stringify({
        default: { chatId: '-100999', threadId: '77' },
        channels: [{ chatId: '-100999', threadId: '88' }],
        routes: { announcement: '-100999/88' },
      }),
    }),
    commandGate: {
      check: async () => ({ available: true, commandsEnabled: true }),
    },
  });

  const groupChat = { id: -100999, type: 'supergroup' };
  const admin = createEvent().from;
  const nonAdmin = { id: 999, first_name: 'Guest' };

  // /bench callback from thread 12 under non-null unified default (77) -> 1 edit, 0 sends, 0 deletes.
  await runtime.adapter.handleAction({
    id: 'unified-bench',
    data: 'core:cmd:bench',
    from: nonAdmin,
    message: { chat: groupChat, message_id: 801, message_thread_id: 12 },
  });
  assert.equal(bot.editedMessages.length, 1);
  assert.equal(bot.editedMessages[0].options.message_id, 801);
  assert.match(bot.editedMessages[0].text, /Minh/);
  assert.equal(bot.sentMessages.length, 0);
  assert.equal(bot.deletedMessages.length, 0);

  // Unflagged source menu callback (/hub bench) also edits source in place instead of jumping to default (77).
  await runtime.adapter.handleAction({
    id: 'unified-hub',
    data: 'core:cmd:hub bench',
    from: admin,
    message: { chat: groupChat, message_id: 802, message_thread_id: 12 },
  });
  assert.equal(bot.editedMessages.length, 2);
  assert.equal(bot.editedMessages[1].options.message_id, 802);
  assert.equal(bot.sentMessages.length, 0);
  assert.equal(bot.deletedMessages.length, 0);

  // Unflagged source denial stays in source thread 12 (does not jump to default thread 77) and keeps card intact.
  await runtime.adapter.handleAction({
    id: 'unified-denied',
    data: 'core:cmd:clearbench',
    from: nonAdmin,
    message: { chat: groupChat, message_id: 803, message_thread_id: 12 },
  });
  assert.equal(bot.editedMessages.length, 2);
  assert.equal(bot.sentMessages.length, 1);
  assert.equal(bot.sentMessages[0].chatId, '-100999');
  assert.equal(bot.sentMessages[0].options.message_thread_id, '12');
  assert.match(bot.sentMessages[0].text, /Chỉ admin/);
  assert.equal(bot.deletedMessages.length, 0);

  // Same-chat broadcast (/chiateam 2 -> announcement -100999/88) sends to 88 and replaces source card 804.
  await runtime.adapter.handleAction({
    id: 'unified-same-chat-broadcast',
    data: 'core:cmd:chiateam 2',
    from: admin,
    message: { chat: groupChat, message_id: 804, message_thread_id: 12 },
  });
  assert.equal(bot.sentMessages.length, 2);
  assert.equal(bot.sentMessages[1].chatId, '-100999');
  assert.equal(bot.sentMessages[1].options.message_thread_id, '88');
  assert.equal(bot.editedMessages.length, 3);
  assert.equal(bot.editedMessages[2].options.message_id, 804);
  assert.equal(bot.deletedMessages.length, 0);

  runtime.stop();
});

test('unified TELEGRAM_CHANNEL_ROUTING does not mirror cross-chat broadcasts onto the source chat card', async () => {
  const bot = new MockTelegramBot();
  const matchRecord = {
    id: 1,
    match_date: '2026-08-06',
    san: 'Sân A',
    tiensan: 300000,
    home_score: 2,
    away_score: 1,
    winner_side: null,
    homePlayers: [{ playerId: 101, number: 10, label: 'Minh - 10' }],
    awayPlayers: [{ playerId: 102, number: 11, label: 'Nam - 11' }],
    extraPlayers: [],
  };
  const runtime = startBotRuntime({
    bot,
    stateRepository: {
      load: async () => ({}),
      save: async changes => changes,
    },
    permissionPolicy: createTelegramPermissionPolicy({
      env: { BOT_OWNER_ID: '123' },
    }),
    definitions: [
      createMatchCommand({
        now: () => new Date('2026-08-06T12:00:00.000Z'),
        playerRepository: createStubPlayerRepository(),
        summaryGenerator: { generate: async () => null },
        matchRepository: createStubMatchRepository(() => matchRecord),
      }),
    ],
    telegramChannelConfig: createTelegramChannelConfig({
      TELEGRAM_CHANNEL_ROUTING: JSON.stringify({
        default: { chatId: '-100999', threadId: '77' },
        channels: [{ chatId: '-100888', threadId: '90' }],
        routes: { statistics: '-100888/90' },
      }),
    }),
    commandGate: {
      check: async () => ({ available: true, commandsEnabled: true }),
    },
  });

  const admin = createEvent().from;

  // Triggered from group -100999/12 while statistics targets another chat -100888/90.
  await runtime.adapter.handleAction({
    id: 'cross-chat-group',
    data: 'core:cmd:match winner HOME 06/08/2026',
    from: admin,
    message: {
      chat: { id: -100999, type: 'supergroup' },
      message_id: 901,
      message_thread_id: 12,
    },
  });
  // Triggered from private DM 123 while statistics targets another chat -100888/90.
  await runtime.adapter.handleAction({
    id: 'cross-chat-private',
    data: 'core:cmd:match winner HOME 06/08/2026',
    from: admin,
    message: {
      chat: { id: 123, type: 'private' },
      message_id: 902,
    },
  });

  assert.equal(bot.sentMessages.length, 2);
  assert.equal(bot.sentMessages[0].chatId, '-100888');
  assert.equal(bot.sentMessages[0].options.message_thread_id, '90');
  assert.equal(bot.sentMessages[1].chatId, '-100888');
  assert.equal(bot.sentMessages[1].options.message_thread_id, '90');
  assert.equal(bot.editedMessages.length, 0);
  assert.equal(bot.deletedMessages.length, 0);

  runtime.stop();
});

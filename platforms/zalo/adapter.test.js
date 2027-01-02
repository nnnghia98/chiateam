const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');

const {
  createPhotoResult,
  createRichTextResult,
  createTextResult,
} = require('../../core/contracts/command-result');
const {
  ZALO_CAPABILITIES,
  createZaloAdapter,
  parseZaloCommandText,
} = require('./adapter');

class MockZaloClient extends EventEmitter {
  constructor() {
    super();
    this.sentMessages = [];
    this.sentPhotos = [];
    this.photoError = null;
  }

  async sendMessage(chatId, text, options) {
    this.sentMessages.push({ chatId, text, options });
    return { message_id: `sent-${this.sentMessages.length}` };
  }

  async sendPhoto(chatId, photoUrl, options) {
    if (this.photoError) throw this.photoError;
    this.sentPhotos.push({ chatId, photoUrl, options });
    return { message_id: `photo-${this.sentPhotos.length}` };
  }
}

function createUpdate(text = '/bench', overrides = {}) {
  return {
    ok: true,
    result: {
      event_name: overrides.event_name ?? 'message.text.received',
      message: {
        from: {
          id: 'user-1',
          display_name: 'Nghia',
          is_bot: false,
          ...overrides.from,
        },
        chat: {
          id: 'chat-1',
          chat_type: 'PRIVATE',
          ...overrides.chat,
        },
        text,
        message_id: overrides.messageId || 'message-1',
        date: 1,
      },
    },
  };
}

test('Zalo command parser supports command arguments', () => {
  assert.deepEqual(parseZaloCommandText('/TEAM 3'), {
    command: 'TEAM',
    args: ['3'],
    rawArgs: '3',
  });
  assert.equal(parseZaloCommandText('hello'), null);
  assert.equal(parseZaloCommandText('/bad.command'), null);
});

test('Zalo slash allowlist normalizes names and rejects invalid configuration', () => {
  const options = {
    client: new MockZaloClient(),
    router: { run: async () => ({ handled: false }) },
  };
  assert.throws(
    () => createZaloAdapter({ ...options, allowedSlashCommands: 'team' }),
    /must be an array/
  );
  const adapter = createZaloAdapter({
    ...options,
    allowedSlashCommands: ['/TEAM'],
  });
  assert.equal(
    adapter.toCommandContext(createUpdate('/team 3')).command,
    'team'
  );
  assert.equal(adapter.toCommandContext(createUpdate('/start')), null);
});

test('Zalo adapter creates a platform-neutral context', () => {
  const adapter = createZaloAdapter({
    client: new MockZaloClient(),
    router: { run: async () => ({ handled: false }) },
  });

  assert.deepEqual(adapter.toCommandContext(createUpdate('/team 3')), {
    command: 'team',
    args: ['3'],
    rawArgs: '3',
    actor: {
      platform: 'zalo',
      externalId: 'user-1',
      displayName: 'Nghia',
      username: null,
    },
    conversation: {
      externalId: 'chat-1',
      threadId: null,
      type: 'private',
    },
  });
  assert.deepEqual(adapter.capabilities, ZALO_CAPABILITIES);
});

test('Zalo adapter renders rich text and replies to the source chat', async () => {
  const client = new MockZaloClient();
  const adapter = createZaloAdapter({
    client,
    router: {
      async run() {
        return {
          handled: true,
          result: createRichTextResult(
            [{ text: 'Choose', bold: true }],
            [
              {
                id: 'view_team',
                label: 'View team',
                command: '/team',
              },
            ],
            { channel: 'main' }
          ),
        };
      },
    },
  });

  assert.equal(await adapter.handleUpdate(createUpdate('/start')), true);
  assert.deepEqual(client.sentMessages, [
    {
      chatId: 'chat-1',
      text: 'Choose\n\n1. View team — /team',
      options: {},
    },
  ]);
});

test('Zalo adapter handles pending text and ignores duplicate events', async () => {
  const client = new MockZaloClient();
  const contexts = [];
  const adapter = createZaloAdapter({
    client,
    router: {
      async run(context) {
        contexts.push(context);

        if (context.args.length === 1) {
          return {
            handled: true,
            result: createTextResult('Enter name.', [], {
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

  const command = createUpdate('/editbench 2');
  assert.equal(await adapter.handleUpdate(command), true);
  assert.equal(await adapter.handleUpdate(command), true);
  assert.equal(
    await adapter.handleUpdate(
      createUpdate('Minh New', { messageId: 'message-2' })
    ),
    true
  );

  assert.deepEqual(
    contexts.map(context => ({
      command: context.command,
      args: context.args,
    })),
    [
      { command: 'editbench', args: ['2'] },
      { command: 'editbench', args: ['2', 'Minh New'] },
    ]
  );
  assert.equal(client.sentMessages.length, 2);
});

test('private numeric votes respect pending input and command controls', async () => {
  const client = new MockZaloClient();
  const contexts = [];
  let enabled = true;
  const adapter = createZaloAdapter({
    client,
    commandGate: {
      check: async () => ({ available: true, commandsEnabled: enabled }),
    },
    router: {
      async run(context) {
        contexts.push(context);
        return {
          handled: true,
          result:
            context.command === 'editbench'
              ? createTextResult('Enter name.', [], {
                  input: { command: 'rename', args: [] },
                })
              : createTextResult('OK'),
        };
      },
    },
  });
  await adapter.handleUpdate(createUpdate('/editbench'));
  await adapter.handleUpdate(createUpdate('1', { messageId: '2' }));
  assert.equal(contexts[1].command, 'rename');
  assert.deepEqual(contexts[1].args, ['1']);
  enabled = false;
  await adapter.handleUpdate(createUpdate('0', { messageId: '3' }));
  assert.equal(contexts.length, 2);
  assert.match(client.sentMessages.at(-1).text, /tạm dừng/);
});

test('Zalo adapter registers and removes one message listener', () => {
  const client = new MockZaloClient();
  const adapter = createZaloAdapter({
    client,
    router: { run: async () => ({ handled: false }) },
  });

  adapter.start();
  adapter.start();
  assert.equal(client.listenerCount('message'), 1);

  adapter.stop();
  assert.equal(client.listenerCount('message'), 0);
});

test('only exact private human opt-outs bypass a pending action or pause', async () => {
  const contexts = [];
  const adapter = createZaloAdapter({
    client: new MockZaloClient(),
    naturalLanguage: null,
    allowedSlashCommands: [],
    commandGate: {
      check: async () => ({ available: false, commandsEnabled: false }),
    },
    router: {
      async run(context) {
        contexts.push(context);
        return { handled: true, result: createTextResult('OK') };
      },
    },
  });
  for (const text of [
    '  NGỪNG NHẬN THÔNG BÁO  ',
    'Hủy nhận thông báo',
    'Huỷ nhận thông báo',
    'Tắt thông báo',
    'Unsubscribe',
  ]) {
    assert.equal(await adapter.handleEvent(createUpdate(text)), true);
    const { command, args, rawArgs } = contexts.at(-1);
    assert.deepEqual(
      { command, args, rawArgs },
      {
        command: 'unsubscribe',
        args: [],
        rawArgs: '',
      }
    );
  }
  for (const event of [
    createUpdate('unsubscribe please'),
    createUpdate('/unsubscribe'),
    createUpdate('unsubscribe', { event_name: 'message.image.received' }),
  ]) {
    assert.equal(await adapter.handleEvent(event), true);
  }
  for (const event of [
    createUpdate('unsubscribe', { chat: { chat_type: 'GROUP' } }),
    createUpdate('unsubscribe', { from: { is_bot: true } }),
  ]) {
    assert.equal(await adapter.handleEvent(event), false);
  }
  assert.equal(contexts.length, 5);
});

test('Zalo Jev-off routes exact match words, media/blank fallback to help, and preserves pending QR', async () => {
  const client = new MockZaloClient();
  const routed = [];
  let claims = 0;
  let requestPendingQr = false;
  const adapter = createZaloAdapter({
    client,
    naturalLanguage: null,
    allowedSlashCommands: [],
    greetingEnabled: true,
    greetingRepository: { claim: async () => ++claims === 1 },
    router: {
      run: async context => {
        routed.push({
          command: context.command,
          args: context.args,
          rawArgs: context.rawArgs,
        });
        if (context.command === 'qr' && requestPendingQr) {
          requestPendingQr = false;
          return {
            handled: true,
            result: createTextResult('Pick slot', [], {
              input: { command: 'qr', args: [] },
            }),
          };
        }
        return {
          handled: true,
          result: createTextResult(`reply:${context.command}`),
        };
      },
    },
  });

  for (const [event, expected] of [
    [createUpdate('Hi'), { command: 'start', args: [], rawArgs: '' }],
    [createUpdate('   '), { command: 'start', args: [], rawArgs: '' }],
    [
      createUpdate('', { event_name: 'message.image.received' }),
      { command: 'start', args: [], rawArgs: '' },
    ],
    [createUpdate('/poll'), { command: 'start', args: [], rawArgs: '' }],
    [createUpdate('Poll'), { command: 'poll', args: [], rawArgs: '' }],
    [createUpdate('Xem bình chọn'), { command: 'poll', args: [], rawArgs: '' }],
    [createUpdate('đá'), { command: 'vote', args: ['1'], rawArgs: '1' }],
    [createUpdate('Không đá'), { command: 'vote', args: ['0'], rawArgs: '0' }],
    [createUpdate('dempoll'), { command: 'dempoll', args: [], rawArgs: '' }],
    [createUpdate('Kết quả'), { command: 'dempoll', args: [], rawArgs: '' }],
    [
      createUpdate('Kết quả bình chọn'),
      { command: 'dempoll', args: [], rawArgs: '' },
    ],
    [createUpdate('bench'), { command: 'bench', args: [], rawArgs: '' }],
    [createUpdate('Danh sách'), { command: 'bench', args: [], rawArgs: '' }],
    [
      createUpdate('Xem danh sách'),
      { command: 'bench', args: [], rawArgs: '' },
    ],
    [createUpdate('team'), { command: 'team', args: [], rawArgs: '' }],
    [createUpdate('Xem đội hình'), { command: 'team', args: [], rawArgs: '' }],
    [createUpdate('team 3'), { command: 'team', args: ['3'], rawArgs: '3' }],
    [createUpdate('team3'), { command: 'team', args: ['3'], rawArgs: '3' }],
    [
      createUpdate('Xem đội hình 3 đội'),
      { command: 'team', args: ['3'], rawArgs: '3' },
    ],
    [createUpdate('qr'), { command: 'qr', args: [], rawArgs: '' }],
    [createUpdate('Lấy mã QR'), { command: 'qr', args: [], rawArgs: '' }],
    [
      createUpdate('subscribe'),
      { command: 'subscribe', args: [], rawArgs: '' },
    ],
    [
      createUpdate('Đăng ký nhận thông báo'),
      { command: 'subscribe', args: [], rawArgs: '' },
    ],
    [
      createUpdate('Bật thông báo'),
      { command: 'subscribe', args: [], rawArgs: '' },
    ],
    [createUpdate('help'), { command: 'start', args: [], rawArgs: '' }],
    [createUpdate('Hướng dẫn'), { command: 'start', args: [], rawArgs: '' }],
  ]) {
    assert.equal(await adapter.handleEvent(event), true);
    assert.deepEqual(routed.at(-1), expected);
  }

  assert.equal(client.sentMessages[0].text, 'reply:start');

  requestPendingQr = true;
  assert.equal(await adapter.handleEvent(createUpdate('qr')), true);
  assert.equal(await adapter.handleEvent(createUpdate('/poll')), true);
  assert.deepEqual(routed.at(-1), { command: 'start', args: [], rawArgs: '' });
  assert.equal(await adapter.handleEvent(createUpdate('1')), true);
  assert.deepEqual(routed.at(-1), {
    command: 'qr',
    args: ['1'],
    rawArgs: undefined,
  });

  requestPendingQr = true;
  assert.equal(await adapter.handleEvent(createUpdate('qr')), true);
  assert.equal(await adapter.handleEvent(createUpdate('unsubscribe')), true);
  assert.deepEqual(routed.at(-1), {
    command: 'unsubscribe',
    args: [],
    rawArgs: '',
  });
  assert.equal(await adapter.handleEvent(createUpdate('1')), true);
  assert.deepEqual(routed.at(-1), {
    command: 'vote',
    args: ['1'],
    rawArgs: '1',
  });

  assert.equal(
    await adapter.handleEvent(
      createUpdate('hi', { chat: { chat_type: 'GROUP' } })
    ),
    false
  );
  assert.equal(
    await adapter.handleEvent(createUpdate('hi', { from: { is_bot: true } })),
    false
  );
});

test('Zalo unsubscribe stays available when controls API is down', async () => {
  const client = new MockZaloClient();
  let routed = 0;
  const adapter = createZaloAdapter({
    client,
    commandGate: {
      check: async context =>
        context.command === 'unsubscribe'
          ? { available: true, commandsEnabled: true }
          : { available: false, commandsEnabled: false },
    },
    router: {
      run: async () => {
        routed += 1;
        return { handled: true, result: createTextResult('ok') };
      },
    },
  });
  assert.equal(await adapter.handleUpdate(createUpdate('/unsubscribe')), true);
  assert.equal(routed, 1);
  assert.equal(
    await adapter.handleUpdate(
      createUpdate('/bench', { messageId: 'message-2' })
    ),
    true
  );
  assert.equal(routed, 1);
  assert.match(client.sentMessages.at(-1).text, /tạm thời không nhận lệnh/);
});

test('Zalo gate blocks paused commands and pending replies before routing', async () => {
  const client = new MockZaloClient();
  const checked = [];
  let routed = 0;
  const adapter = createZaloAdapter({
    client,
    commandGate: {
      check: async context => {
        checked.push(context.command);
        return { available: true, commandsEnabled: checked.length === 1 };
      },
    },
    router: {
      run: async () => {
        routed += 1;
        return {
          handled: true,
          result: createTextResult('Enter a value.', [], {
            input: { command: 'bench', args: [] },
          }),
        };
      },
    },
  });

  assert.equal(
    await adapter.handleUpdate(createUpdate('/bench', { messageId: 'zalo-1' })),
    true
  );
  assert.equal(
    await adapter.handleUpdate(createUpdate('value', { messageId: 'zalo-2' })),
    true
  );
  assert.deepEqual(checked, ['bench', 'bench']);
  assert.equal(routed, 1);
  assert.match(client.sentMessages.at(-1).text, /tạm dừng nhận lệnh/);
});

test('private text refreshes names once, including plain text and unknown commands', async () => {
  const profiles = [];
  const client = new MockZaloClient();
  const adapter = createZaloAdapter({
    client,
    router: { run: async () => ({ handled: false }) },
    onPrivateMessage: async profile => profiles.push(profile),
  });
  const hello = createUpdate('hello');
  await Promise.all([adapter.handleUpdate(hello), adapter.handleUpdate(hello)]);
  await adapter.handleUpdate(hello);
  await adapter.handleUpdate(
    createUpdate('/unknown', {
      messageId: '2',
      from: { display_name: 'New name' },
    })
  );
  await adapter.handleUpdate(
    createUpdate('group text', { messageId: '3', chat: { chat_type: 'GROUP' } })
  );
  await adapter.handleUpdate(
    createUpdate('blank name', { messageId: '4', from: { display_name: '  ' } })
  );
  await adapter.handleUpdate(
    createUpdate('bot', { messageId: '5', from: { is_bot: true } })
  );
  await adapter.handleUpdate({ invalid: true });
  assert.deepEqual(profiles, [
    {
      userId: 'user-1',
      chatId: 'chat-1',
      chatType: 'private',
      displayName: 'Nghia',
    },
    {
      userId: 'user-1',
      chatId: 'chat-1',
      chatType: 'private',
      displayName: 'New name',
    },
  ]);
  assert.equal(client.sentMessages.length, 0);
});

test('failed name refresh does not prevent replies or expose raw errors', async () => {
  const errors = [];
  const client = new MockZaloClient();
  const adapter = createZaloAdapter({
    client,
    router: {
      run: async () => ({
        handled: true,
        result: createTextResult('Team reply'),
      }),
    },
    onPrivateMessage: async () => {
      throw new Error('secret token and user data');
    },
    onError: error => {
      errors.push(error.message);
      throw new Error('logger failed');
    },
  });
  assert.equal(await adapter.handleUpdate(createUpdate()), true);
  assert.equal(client.sentMessages[0].text, 'Team reply');
  assert.deepEqual(errors, ['Zalo subscriber name refresh failed.']);
});

test('a failed automatic greeting does not stop the first command', async () => {
  const errors = [];
  const client = new MockZaloClient();
  const sendMessage = client.sendMessage.bind(client);
  let attempts = 0;
  client.sendMessage = async (...args) => {
    if (++attempts === 1) throw new Error('private send error');
    return sendMessage(...args);
  };
  let claimed = false;
  const adapter = createZaloAdapter({
    client,
    greetingRepository: {
      claim: async () => {
        const first = !claimed;
        claimed = true;
        return first;
      },
    },
    router: {
      run: async () => ({
        handled: true,
        result: createTextResult('Command reply'),
      }),
    },
    onError: error => errors.push(error.message),
  });
  await adapter.handleUpdate(createUpdate('/subscribe'));
  assert.equal(client.sentMessages[0].text, 'Command reply');
  assert.deepEqual(errors, ['Zalo greeting failed.']);
  await adapter.handleUpdate(createUpdate('hello', { messageId: 'later' }));
  assert.equal(attempts, 3);
  assert.deepEqual(errors, ['Zalo greeting failed.']);
});

test('Zalo adapter sends a QR photo with caption and falls back to text', async () => {
  const client = new MockZaloClient();
  const adapter = createZaloAdapter({
    client,
    router: {
      async run() {
        return {
          handled: true,
          result: createPhotoResult(
            'Số tiền: 50.000 VND\nNội dung CK: CHIATEAM ZABC123 MINH',
            'https://cdn.example/vietqr.png'
          ),
        };
      },
    },
  });

  await adapter.handleUpdate(createUpdate('/qr'));
  assert.equal(client.sentPhotos.length, 1);
  assert.equal(client.sentPhotos[0].photoUrl, 'https://cdn.example/vietqr.png');
  assert.match(client.sentPhotos[0].options.caption, /Nội dung CK/);
  assert.equal(client.sentMessages.length, 0);

  client.photoError = new Error('photo failed');
  await adapter.handleUpdate(createUpdate('/qr', { messageId: 'message-2' }));
  assert.equal(client.sentMessages.length, 1);
  assert.match(client.sentMessages[0].text, /Nội dung CK/);
});

test('Zalo adapter sends direct messages to any chat in chunks', async () => {
  const client = new MockZaloClient();
  const adapter = createZaloAdapter({
    client,
    router: { run: async () => ({ handled: false }) },
  });

  const results = await adapter.sendDirectMessage(
    ' chat-42 ',
    `${'A'.repeat(1999)}\nB`,
    { parse_mode: 'markdown' }
  );

  assert.deepEqual(
    client.sentMessages.map(message => ({
      chatId: message.chatId,
      text: message.text,
      options: message.options,
    })),
    [
      {
        chatId: 'chat-42',
        text: `${'A'.repeat(1999)}\n`,
        options: { parse_mode: 'markdown' },
      },
      { chatId: 'chat-42', text: 'B', options: { parse_mode: 'markdown' } },
    ]
  );
  assert.equal(results.length, 2);
});

test('Zalo adapter rejects invalid direct messages', async () => {
  const client = new MockZaloClient();
  const adapter = createZaloAdapter({
    client,
    router: { run: async () => ({ handled: false }) },
  });

  await assert.rejects(
    () => adapter.sendDirectMessage('', 'hello'),
    /requires a chat ID/
  );
  await assert.rejects(
    () => adapter.sendDirectMessage('chat-1', '   '),
    /text is required/
  );
  assert.equal(client.sentMessages.length, 0);
});

test('failed pending QR reply restores input so redelivery stays QR and never votes', async () => {
  const client = new MockZaloClient();
  const routed = [];
  let failOnce = true;
  const adapter = createZaloAdapter({
    client,
    naturalLanguage: null,
    allowedSlashCommands: [],
    router: {
      async run(context) {
        routed.push({ command: context.command, args: context.args });
        if (context.command === 'qr' && context.args.length === 0) {
          return {
            handled: true,
            result: createTextResult('Pick slot', [], {
              input: { command: 'qr', args: [] },
            }),
          };
        }
        if (context.command === 'qr' && context.args[0] === '1' && failOnce) {
          failOnce = false;
          throw new Error('temporary payment API failure');
        }
        return {
          handled: true,
          result: createTextResult(`ok:${context.command}:${context.args}`),
        };
      },
    },
  });

  await adapter.handleUpdate(createUpdate('qr', { messageId: 'm-1' }));
  const qrReply = createUpdate('1', { messageId: 'm-2' });
  await assert.rejects(
    () => adapter.handleUpdate(qrReply),
    /temporary payment API failure/
  );
  assert.equal(await adapter.handleUpdate(qrReply), true);
  assert.equal(
    await adapter.handleUpdate(createUpdate('1', { messageId: 'm-3' })),
    true
  );

  assert.deepEqual(routed, [
    { command: 'qr', args: [] },
    { command: 'qr', args: ['1'] },
    { command: 'qr', args: ['1'] },
    { command: 'vote', args: ['1'] },
  ]);
});

test('restoring failed pending input does not clobber newer input', async () => {
  const client = new MockZaloClient();
  const routed = [];
  let releaseOlder;
  const olderGate = new Promise(resolve => {
    releaseOlder = resolve;
  });
  const adapter = createZaloAdapter({
    client,
    naturalLanguage: null,
    allowedSlashCommands: ['rename'],
    interactionTtlMs: 5_000,
    now: () => 1_000,
    router: {
      async run(context) {
        routed.push({ command: context.command, args: context.args });
        if (context.command === 'qr' && context.args.length === 0) {
          return {
            handled: true,
            result: createTextResult('Pick QR', [], {
              input: { command: 'qr', args: [] },
            }),
          };
        }
        if (context.command === 'rename' && context.args.length === 0) {
          return {
            handled: true,
            result: createTextResult('Enter name', [], {
              input: { command: 'rename', args: [] },
            }),
          };
        }
        if (context.command === 'qr' && context.args[0] === '1') {
          await olderGate;
          throw new Error('older qr failed');
        }
        return { handled: true, result: createTextResult('ok') };
      },
    },
  });

  await adapter.handleUpdate(createUpdate('qr', { messageId: 'a-1' }));
  const olderAttempt = adapter.handleUpdate(
    createUpdate('1', { messageId: 'a-2' })
  );
  await adapter.handleUpdate(createUpdate('/rename', { messageId: 'a-3' }));
  releaseOlder();
  await assert.rejects(() => olderAttempt, /older qr failed/);
  await adapter.handleUpdate(createUpdate('1', { messageId: 'a-4' }));

  assert.deepEqual(routed.slice(-1), [{ command: 'rename', args: ['1'] }]);
});

test('restoring failed pending input respects expiry', async () => {
  const client = new MockZaloClient();
  const routed = [];
  let currentTime = 1_000;
  const adapter = createZaloAdapter({
    client,
    naturalLanguage: null,
    allowedSlashCommands: [],
    interactionTtlMs: 5_000,
    now: () => currentTime,
    router: {
      async run(context) {
        routed.push({ command: context.command, args: context.args });
        if (context.command === 'qr' && context.args.length === 0) {
          return {
            handled: true,
            result: createTextResult('Pick QR', [], {
              input: { command: 'qr', args: [] },
            }),
          };
        }
        if (context.command === 'qr' && context.args[0] === '1') {
          currentTime += 6_000;
          throw new Error('expired qr failed');
        }
        return { handled: true, result: createTextResult('ok') };
      },
    },
  });

  await adapter.handleUpdate(createUpdate('qr', { messageId: 'e-1' }));
  await assert.rejects(
    () => adapter.handleUpdate(createUpdate('1', { messageId: 'e-2' })),
    /expired qr failed/
  );
  await adapter.handleUpdate(createUpdate('1', { messageId: 'e-3' }));

  assert.deepEqual(routed.slice(-1), [{ command: 'vote', args: ['1'] }]);
});

test('interleaved message before failed QR retry rejects superseded retry without voting or consuming newer prompt', async () => {
  const client = new MockZaloClient();
  const routed = [];
  let failOnce = true;
  const adapter = createZaloAdapter({
    client,
    naturalLanguage: null,
    allowedSlashCommands: ['rename'],
    interactionTtlMs: 5_000,
    now: () => 1_000,
    router: {
      async run(context) {
        routed.push({ command: context.command, args: context.args });
        if (context.command === 'qr' && context.args.length === 0) {
          return {
            handled: true,
            result: createTextResult('Pick QR', [], {
              input: { command: 'qr', args: [] },
            }),
          };
        }
        if (context.command === 'rename' && context.args.length === 0) {
          return {
            handled: true,
            result: createTextResult('Enter name', [], {
              input: { command: 'rename', args: [] },
            }),
          };
        }
        if (context.command === 'qr' && context.args[0] === '1' && failOnce) {
          failOnce = false;
          throw new Error('temporary payment API failure');
        }
        return { handled: true, result: createTextResult('ok') };
      },
    },
  });

  // Case 1: Interleaved message consumes the restored QR prompt before retry.
  await adapter.handleUpdate(createUpdate('qr', { messageId: 'i-1' }));
  const failedQrReply = createUpdate('1', { messageId: 'i-2' });
  await assert.rejects(
    () => adapter.handleUpdate(failedQrReply),
    /temporary payment API failure/
  );
  // Another message consumes the restored QR prompt.
  assert.equal(
    await adapter.handleUpdate(createUpdate('2', { messageId: 'i-3' })),
    true
  );
  // Retrying i-2 must be rejected as superseded, NOT routed to vote 1.
  assert.equal(await adapter.handleUpdate(failedQrReply), false);
  assert.deepEqual(routed, [
    { command: 'qr', args: [] },
    { command: 'qr', args: ['1'] },
    { command: 'qr', args: ['2'] },
  ]);

  // Case 2: Interleaved command installs a newer prompt before retry.
  failOnce = true;
  await adapter.handleUpdate(createUpdate('qr', { messageId: 'i-4' }));
  const failedQrReply2 = createUpdate('1', { messageId: 'i-5' });
  await assert.rejects(
    () => adapter.handleUpdate(failedQrReply2),
    /temporary payment API failure/
  );
  await adapter.handleUpdate(createUpdate('/rename', { messageId: 'i-6' }));
  // Retrying i-5 must NOT consume /rename's prompt and must NOT vote.
  assert.equal(await adapter.handleUpdate(failedQrReply2), false);
  // Next fresh message still reaches /rename's prompt intact.
  assert.equal(
    await adapter.handleUpdate(createUpdate('1', { messageId: 'i-7' })),
    true
  );
  assert.deepEqual(routed.slice(-2), [
    { command: 'rename', args: [] },
    { command: 'rename', args: ['1'] },
  ]);
});

test('pinned failed QR retry rejects without voting if clock crosses expiry inside takeInput', async () => {
  const client = new MockZaloClient();
  const routed = [];
  const clock = 1_000;
  let advanceOnRetryCheck = false;
  let retryReads = 0;
  const adapter = createZaloAdapter({
    client,
    naturalLanguage: null,
    allowedSlashCommands: [],
    interactionTtlMs: 5_000,
    eventTtlMs: 60_000,
    now: () => {
      if (advanceOnRetryCheck) {
        retryReads += 1;
        // Advance from expiry - 1 on the guard check to expiry inside takeInput.
        return retryReads <= 2 ? 5_999 : 6_000;
      }
      return clock;
    },
    router: {
      async run(context) {
        routed.push({ command: context.command, args: context.args });
        if (context.command === 'qr' && context.args.length === 0) {
          return {
            handled: true,
            result: createTextResult('Pick QR', [], {
              input: { command: 'qr', args: [] },
            }),
          };
        }
        if (context.command === 'qr' && context.args[0] === '1') {
          throw new Error('temporary payment API failure');
        }
        return { handled: true, result: createTextResult('ok') };
      },
    },
  });

  await adapter.handleUpdate(createUpdate('qr', { messageId: 'c-1' }));
  const qrReply = createUpdate('1', { messageId: 'c-2' });
  await assert.rejects(
    () => adapter.handleUpdate(qrReply),
    /temporary payment API failure/
  );

  // Trigger boundary crossing on retry of c-2 via handleEvent directly.
  advanceOnRetryCheck = true;
  assert.equal(await adapter.handleEvent(qrReply), false);
  assert.deepEqual(routed, [
    { command: 'qr', args: [] },
    { command: 'qr', args: ['1'] },
  ]);
});

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');

const { createTextResult } = require('../../core/contracts/command-result');
const { createZaloAdapter } = require('./adapter');
const { MESSAGES } = require('./jev-vote-router');

class MockZaloClient extends EventEmitter {
  constructor() {
    super();
    this.sentMessages = [];
  }

  async sendMessage(chatId, text, options) {
    this.sentMessages.push({ chatId, text, options });
    return { message_id: `sent-${this.sentMessages.length}` };
  }
}

function createUpdate(text = 'Đá', overrides = {}) {
  return {
    ok: true,
    result: {
      event_name: 'message.text.received',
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

function createNaturalLanguage(result) {
  const calls = [];
  return {
    calls,
    accepts(event) {
      const message = event.result.message;
      return (
        String(message.chat.chat_type).toLowerCase() === 'private' &&
        Boolean(message.text) &&
        !message.text.startsWith('/')
      );
    },
    async classify(event) {
      calls.push(event);
      return result;
    },
  };
}

function createAdapter({
  naturalLanguage,
  run,
  commandGate,
  allowedSlashCommands,
} = {}) {
  const client = new MockZaloClient();
  const contexts = [];
  const adapter = createZaloAdapter({
    client,
    naturalLanguage,
    commandGate,
    allowedSlashCommands,
    router: {
      async run(context) {
        contexts.push(context);
        return run
          ? run(context, contexts.length)
          : { handled: true, result: createTextResult('ok') };
      },
    },
  });

  return { adapter, client, contexts };
}

test('Zalo adapter routes a natural private reply into the vote command', async () => {
  const naturalLanguage = createNaturalLanguage({
    command: 'vote',
    args: ['1'],
    rawArgs: '1',
  });
  const { adapter, client, contexts } = createAdapter({
    naturalLanguage,
    run: async () => ({
      handled: true,
      result: createTextResult('Đã ghi nhận'),
    }),
  });

  assert.equal(await adapter.handleUpdate(createUpdate('Đá')), true);
  assert.equal(naturalLanguage.calls.length, 1);
  assert.equal(contexts[0].command, 'vote');
  assert.deepEqual(contexts[0].args, ['1']);
  assert.equal(client.sentMessages[0].text, 'Đã ghi nhận');
});

test('Zalo adapter skips Jev for groups, slash commands, and 1/0 shortcuts', async () => {
  const naturalLanguage = createNaturalLanguage({
    command: 'vote',
    args: ['1'],
    rawArgs: '1',
  });
  const { adapter, contexts } = createAdapter({ naturalLanguage });

  assert.equal(
    await adapter.handleUpdate(
      createUpdate('Đá', {
        chat: { chat_type: 'GROUP' },
        messageId: 'message-group',
      })
    ),
    false
  );
  await adapter.handleUpdate(
    createUpdate('/vote 1', { messageId: 'message-slash' })
  );
  await adapter.handleUpdate(createUpdate('1', { messageId: 'message-one' }));

  assert.equal(naturalLanguage.calls.length, 0);
  assert.deepEqual(
    contexts.map(context => [context.command, context.args]),
    [
      ['vote', ['1']],
      ['vote', ['1']],
    ]
  );
});

test('Zalo adapter gives a pending text prompt precedence over Jev', async () => {
  const naturalLanguage = createNaturalLanguage({
    command: 'vote',
    args: ['1'],
    rawArgs: '1',
  });
  const { adapter, contexts } = createAdapter({
    naturalLanguage,
    run: async (_context, call) => ({
      handled: true,
      result:
        call === 1
          ? createTextResult('prompt', [], {
              input: { command: 'vote', args: [] },
            })
          : createTextResult('ok'),
    }),
  });

  await adapter.handleUpdate(
    createUpdate('/poll', { messageId: 'message-poll' })
  );
  await adapter.handleUpdate(
    createUpdate('Đá', { messageId: 'message-reply' })
  );

  assert.equal(naturalLanguage.calls.length, 0);
  assert.deepEqual(contexts[1].args, ['Đá']);
});

test('QR slot and name replies take priority over numeric votes and Jev', async () => {
  const naturalLanguage = createNaturalLanguage({
    command: 'qr',
    args: [],
    rawArgs: '',
  });
  const { adapter, contexts } = createAdapter({
    naturalLanguage,
    allowedSlashCommands: [],
    run: async (_context, call) => ({
      handled: true,
      result:
        call < 3
          ? createTextResult('Chọn người', [], {
              input: { command: 'qr', args: [] },
            })
          : createTextResult('OK'),
    }),
  });
  for (const text of ['Lấy mã QR', '/vote 1', '1', 'Nam', '0']) {
    await adapter.handleUpdate(createUpdate(text, { messageId: text }));
  }
  assert.equal(naturalLanguage.calls.length, 1);
  assert.deepEqual(
    contexts.map(({ command, args }) => [command, args]),
    [
      ['qr', []],
      ['qr', ['1']],
      ['qr', ['Nam']],
      ['vote', ['0']],
    ]
  );
});

test('Zalo adapter sends the Jev clarification hint without a slash command', async () => {
  const naturalLanguage = createNaturalLanguage({
    message: MESSAGES.clarify,
  });
  const { adapter, client, contexts } = createAdapter({ naturalLanguage });

  assert.equal(await adapter.handleUpdate(createUpdate('đá + 1 bạn')), true);
  assert.equal(contexts.length, 0);
  assert.equal(client.sentMessages.length, 1);
  assert.equal(client.sentMessages[0].text, MESSAGES.clarify);
  assert.doesNotMatch(client.sentMessages[0].text, /\//);
});

test('Zalo adapter stays quiet when Jev ignores a message', async () => {
  const naturalLanguage = createNaturalLanguage({ ignored: true });
  const { adapter, client, contexts } = createAdapter({ naturalLanguage });

  assert.equal(await adapter.handleUpdate(createUpdate('thời tiết')), false);
  assert.equal(contexts.length, 0);
  assert.equal(client.sentMessages.length, 0);
});

test('Zalo adapter does not call Jev while commands are paused', async () => {
  const naturalLanguage = createNaturalLanguage({
    command: 'vote',
    args: ['1'],
    rawArgs: '1',
  });
  const { adapter, client, contexts } = createAdapter({
    naturalLanguage,
    commandGate: {
      async check() {
        return { available: true, commandsEnabled: false };
      },
    },
  });

  assert.equal(await adapter.handleUpdate(createUpdate('Đá')), false);
  assert.equal(naturalLanguage.calls.length, 0);
  assert.equal(contexts.length, 0);
  assert.equal(client.sentMessages.length, 0);
});

test('private opt-out works with Jev disabled and commands paused', async () => {
  const { adapter, contexts } = createAdapter({
    naturalLanguage: null,
    allowedSlashCommands: [],
    commandGate: {
      check: async () => ({ available: true, commandsEnabled: false }),
    },
  });
  assert.equal(
    await adapter.handleUpdate(createUpdate('Ngừng nhận thông báo')),
    true
  );
  assert.equal(contexts[0].command, 'unsubscribe');
});

test('bot messages leave a pending QR prompt intact and human opt-out clears it', async () => {
  const naturalLanguage = createNaturalLanguage({
    command: 'qr',
    args: [],
    rawArgs: '',
  });
  const { adapter, contexts } = createAdapter({
    naturalLanguage,
    allowedSlashCommands: [],
    run: async context => ({
      handled: true,
      result:
        context.command === 'qr'
          ? createTextResult('Chọn người', [], {
              input: { command: 'qr', args: [] },
            })
          : createTextResult('OK'),
    }),
  });
  await adapter.handleEvent(createUpdate('Lấy mã QR'));
  for (const text of ['1', 'Nam', 'unsubscribe']) {
    const bot = createUpdate(text, { from: { is_bot: true } });
    assert.equal(await adapter.handleEvent(bot), false);
  }
  await adapter.handleEvent(createUpdate('Nam'));
  await adapter.handleEvent(createUpdate('Ngừng nhận thông báo'));
  await adapter.handleEvent(createUpdate('1'));
  assert.equal(naturalLanguage.calls.length, 1);
  assert.deepEqual(
    contexts.map(({ command, args }) => [command, args]),
    [
      ['qr', []],
      ['qr', ['Nam']],
      ['unsubscribe', []],
      ['vote', ['1']],
    ]
  );
});

test('Zalo adapter keeps the pre-write gate check after Jev', async () => {
  const naturalLanguage = createNaturalLanguage({
    command: 'vote',
    args: ['1'],
    rawArgs: '1',
  });
  let checks = 0;
  const { adapter, client, contexts } = createAdapter({
    naturalLanguage,
    commandGate: {
      async check() {
        checks += 1;
        return { available: true, commandsEnabled: checks === 1 };
      },
    },
  });

  assert.equal(await adapter.handleUpdate(createUpdate('Đá')), true);
  assert.equal(checks, 2);
  assert.equal(naturalLanguage.calls.length, 1);
  assert.equal(contexts.length, 0);
  assert.match(client.sentMessages[0].text, /tạm dừng nhận lệnh/);
});

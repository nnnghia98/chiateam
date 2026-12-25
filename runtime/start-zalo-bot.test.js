const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');

const {
  ATTENDANCE_VOTE_OPTIONS,
} = require('../core/use-cases/management/attendance-vote');
const { createStateRepository } = require('../core/ports/state-repository');
const {
  createZaloPermissionPolicy,
} = require('../platforms/zalo/permission-policy');
const {
  ZALO_COMMAND_NAMES,
  createZaloCommandDefinitions,
} = require('./create-zalo-command-definitions');
const {
  startZaloBotRuntime: startZaloBotRuntimeRuntime,
} = require('./start-zalo-bot');
const { createPermissiveBotControlsGate } = require('./bot-controls');

function startZaloBotRuntime(options) {
  return startZaloBotRuntimeRuntime({
    ...options,
    commandGate: createPermissiveBotControlsGate(),
  });
}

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

function createUpdate(text, userId, displayName, messageId) {
  return {
    ok: true,
    result: {
      event_name: 'message.text.received',
      message: {
        from: { id: userId, display_name: displayName, is_bot: false },
        chat: { id: 'zalo-chat', chat_type: 'GROUP' },
        text,
        message_id: messageId,
        date: 1,
      },
    },
  };
}

test('Zalo runtime ignores typed commands and routes private player requests', async () => {
  const client = new MockZaloClient();
  const state = {
    activeVote: {
      id: 'telegram-poll-1',
      platform: 'telegram',
      question: 'Sân A 20h',
      options: ATTENDANCE_VOTE_OPTIONS,
      totalVoters: 1,
      votes: {
        123: { id: 123, name: 'Lan', options: [1] },
      },
    },
    bench: [
      ['member-1', { name: 'Lan', memberId: 'member-1' }],
      ['member-2', { name: 'Minh', memberId: 'member-2' }],
    ],
    teamA: [['member-1', { name: 'Lan', memberId: 'member-1' }]],
    teamB: [['member-2', { name: 'Minh', memberId: 'member-2' }]],
    team3A: [],
    team3B: [],
    team3C: [],
    manifest: [],
  };
  const saves = [];
  const repository = createStateRepository({
    async load(keys) {
      return Object.fromEntries(keys.map(key => [key, state[key]]));
    },
    async save(changes) {
      saves.push(changes);
      Object.assign(state, changes);
      return state;
    },
  });
  const intents = new Map([
    ['Hướng dẫn', 'start'],
    ['Xem bình chọn', 'poll'],
    ['Kết quả', 'dempoll'],
    ['Danh sách cầu thủ', 'bench'],
    ['Xem đội hình', 'team'],
  ]);
  const runtime = startZaloBotRuntime({
    client,
    naturalLanguage: {
      accepts: event => event.result.message.chat.chat_type === 'PRIVATE',
      classify: async event => ({
        command: intents.get(event.result.message.text),
        args: [],
      }),
    },
    env: { TYPESAFE_API_KEY: 'test-key', ZALO_JEV_ENABLED: 'true' },
    stateRepository: repository,
    permissionPolicy: createZaloPermissionPolicy({
      env: { ZALO_BOT_OWNER_ID: 'owner' },
    }),
    definitions: createZaloCommandDefinitions({
      env: { TYPESAFE_API_KEY: 'test-key', ZALO_JEV_ENABLED: 'true' },
    }),
  });

  assert.deepEqual(
    runtime.registry.list().map(definition => definition.name),
    ZALO_COMMAND_NAMES
  );

  async function privateMessage(text) {
    const update = createUpdate(text, 'player-2', 'Minh', `private-${text}`);
    update.result.message.chat.chat_type = 'PRIVATE';
    return runtime.adapter.handleUpdate(update);
  }
  for (const command of [...ZALO_COMMAND_NAMES, 'say', 'demvote', 'vote 1']) {
    assert.equal(await privateMessage(`/${command}`), false);
  }
  assert.equal(client.sentMessages.length, 0);
  assert.equal(await privateMessage('Hướng dẫn'), true);
  const help = client.sentMessages.at(-1).text;
  assert.match(help, /Hướng dẫn chiateam/);
  assert.doesNotMatch(help, /\/[a-z]/i);

  assert.equal(
    await runtime.adapter.handleUpdate(
      createUpdate('/addme', 'owner', 'Owner', 'message-2')
    ),
    false
  );
  assert.equal(
    await runtime.adapter.handleUpdate(
      createUpdate('/chiateam', 'owner', 'Owner', 'message-3')
    ),
    false
  );
  assert.equal(client.sentMessages.length, 1);
  assert.equal(saves.length, 0);

  assert.equal(
    await runtime.adapter.handleUpdate(
      createUpdate('/poll', 'player-2', 'Minh', 'message-4')
    ),
    false
  );
  assert.equal(await privateMessage('1'), true);
  assert.equal(state.activeVote.votes['zalo:player-2'].choice, '1');
  assert.equal(state.activeVote.votes['zalo:player-2'].platform, 'zalo');
  assert.equal(state.activeVote.totalVoters, 2);
  assert.equal(saves.length, 1);

  const privateVote = createUpdate('0', 'player-2', 'Minh', 'message-private');
  privateVote.result.message.chat.chat_type = 'PRIVATE';
  assert.equal(await runtime.adapter.handleUpdate(privateVote), true);
  assert.equal(state.activeVote.votes['zalo:player-2'].choice, '0');
  assert.equal(state.activeVote.totalVoters, 1);
  assert.equal(await runtime.adapter.handleUpdate(privateVote), true);
  assert.equal(saves.length, 2);
  assert.equal(
    await runtime.adapter.handleUpdate(
      createUpdate('1', 'player-2', 'Minh', 'message-group-number')
    ),
    false
  );
  assert.equal(state.activeVote.votes['zalo:player-2'].choice, '0');

  assert.equal(await privateMessage('Xem bình chọn'), true);
  assert.match(client.sentMessages.at(-1).text, /Bình chọn tham gia/);
  assert.match(
    client.sentMessages.at(-1).text,
    /Trả lời "Đá" \(hoặc 1\) nếu bạn tham gia/
  );

  const privateYes = createUpdate(
    '1',
    'player-2',
    'Minh',
    'message-private-yes'
  );
  privateYes.result.message.chat.chat_type = 'PRIVATE';
  await runtime.adapter.handleUpdate(privateYes);
  assert.equal(state.activeVote.votes['zalo:player-2'].choice, '1');

  assert.equal(await privateMessage('Kết quả'), true);
  assert.match(client.sentMessages.at(-1).text, /Minh/);
  assert.match(client.sentMessages.at(-1).text, /Tham gia: 2 người/);

  assert.equal(await privateMessage('Danh sách cầu thủ'), true);
  assert.match(client.sentMessages.at(-1).text, /1\. Lan\n2\. Minh/);

  assert.equal(await privateMessage('Xem đội hình'), true);
  assert.match(client.sentMessages.at(-1).text, /HOME — 1 người/);
  assert.match(client.sentMessages.at(-1).text, /AWAY — 1 người/);

  runtime.stop();
  assert.equal(client.listenerCount('message'), 0);
});

test('Zalo runtime respects an explicit slash override and admin permissions', async () => {
  const client = new MockZaloClient();
  let loadCount = 0;
  let saveCount = 0;
  const runtime = startZaloBotRuntime({
    client,
    allowedSlashCommands: ['zalosay', 'say'],
    stateRepository: createStateRepository({
      async load() {
        loadCount += 1;
        return {};
      },
      async save() {
        saveCount += 1;
        return {};
      },
    }),
    permissionPolicy: createZaloPermissionPolicy({
      env: { ZALO_BOT_OWNER_ID: 'owner' },
    }),
    definitions: createZaloCommandDefinitions(),
  });

  assert.equal(
    await runtime.adapter.handleUpdate(
      createUpdate('/zalosay Hello team', 'player', 'Player', 'message-1')
    ),
    true
  );
  assert.deepEqual(client.sentMessages.at(-1), {
    chatId: 'zalo-chat',
    text: 'Chỉ admin mới có quyền gửi thông báo.',
    options: {},
  });

  assert.equal(
    await runtime.adapter.handleUpdate(
      createUpdate('/say Hello team', 'owner', 'Owner', 'message-2')
    ),
    true
  );
  assert.deepEqual(client.sentMessages.at(-1), {
    chatId: 'zalo-chat',
    text: 'Hello team',
    options: {},
  });

  assert.equal(
    await runtime.adapter.handleUpdate(
      createUpdate('/zalosay', 'owner', 'Owner', 'message-3')
    ),
    true
  );
  assert.equal(client.sentMessages.at(-1).chatId, 'zalo-chat');
  assert.match(client.sentMessages.at(-1).text, /thông báo/i);
  assert.equal(loadCount, 0);
  assert.equal(saveCount, 0);

  runtime.stop();
});

test('Zalo runtime can skip client listeners for webhook delivery', () => {
  const client = new MockZaloClient();
  const runtime = startZaloBotRuntime({
    client,
    definitions: [],
    stateRepository: createStateRepository({
      load: async () => ({}),
      save: async changes => changes,
    }),
    listenForClientEvents: false,
  });

  assert.equal(client.listenerCount('message'), 0);
  runtime.stop();
});

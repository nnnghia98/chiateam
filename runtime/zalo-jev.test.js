const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');

const { createStateRepository } = require('../core/ports/state-repository');
const {
  createApiStateRepository,
} = require('./repositories/api-state-repository');
const {
  createZaloWebhookApplication,
} = require('./create-zalo-webhook-application');
const { createPermissiveBotControlsGate } = require('./bot-controls');

class MockZaloClient extends EventEmitter {
  constructor() {
    super();
    this.messages = [];
  }

  async sendMessage(chatId, text, options) {
    this.messages.push({ chatId, text, options });
    return { message_id: `sent-${this.messages.length}` };
  }
}

function createUpdate(text = 'Đá') {
  return {
    ok: true,
    result: {
      event_name: 'message.text.received',
      message: {
        from: { id: 'user-1', display_name: 'Nghia' },
        chat: { id: 'chat-1', chat_type: 'PRIVATE' },
        text,
        message_id: 'message-1',
      },
    },
  };
}

function createVoteState() {
  return {
    activeVote: {
      id: 'poll-1',
      platform: 'telegram',
      question: 'Đá không?',
      options: ['0', '1'],
      votes: {},
    },
  };
}

function createApplication({
  client,
  state,
  env = {},
  stateRepository,
  paymentClient,
}) {
  let saves = 0;
  const application = createZaloWebhookApplication({
    client,
    paymentClient,
    env: {
      TYPESAFE_API_KEY: 'test-key',
      ZALO_JEV_ENABLED: 'true',
      ...env,
    },
    commandGate: createPermissiveBotControlsGate(),
    secretToken: 'secret-123',
    greetingRepository: { claim: async () => false },
    subscriptionRepository: { refreshSubscriber: async () => {} },
    stateRepository:
      stateRepository ||
      createStateRepository({
        async load(keys) {
          return Object.fromEntries(
            keys.map(key => [key, structuredClone(state[key])])
          );
        },
        async save(changes) {
          saves += 1;
          Object.assign(state, structuredClone(changes));
          return structuredClone(state);
        },
      }),
    eventRepository: {
      async claim() {
        return { state: 'claimed', claimId: 'claim-1' };
      },
      async complete() {
        return true;
      },
      async release() {
        return true;
      },
    },
  });

  return { application, saves: () => saves };
}

test('Zalo webhook casts a natural-language vote through Jev', async t => {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    requests.push({ url, body: JSON.parse(options.body) });
    return {
      ok: true,
      json: async () => ({
        answers: {
          action: {
            type: 'choice',
            choice: 'vote_yes',
            confidence: 0.99,
            probabilities: { vote_yes: 0.99 },
          },
        },
      }),
    };
  });

  const client = new MockZaloClient();
  const state = createVoteState();
  const { application, saves } = createApplication({ client, state });

  const response = await application.handleWebhook({
    headers: { 'X-Bot-Api-Secret-Token': 'secret-123' },
    body: createUpdate('Đá'),
  });

  assert.deepEqual(response, { statusCode: 200, body: { ok: true } });
  assert.equal(requests[0].url, 'https://api.typesafe.ai/v1/systemone');
  assert.deepEqual(requests[0].body.state, {
    activeVote: { question: 'Đá không?' },
    message: 'Đá',
  });
  assert.equal(state.activeVote.votes['zalo:user-1'].choice, '1');
  assert.equal(saves(), 1);
  assert.equal(client.messages.length, 1);
  assert.match(client.messages[0].text, /Đã ghi nhận: Nghia tham gia/);
});

test('Zalo webhook routes natural help without an active poll', async t => {
  mockChoice(t, 'help');
  const client = new MockZaloClient();
  const state = { activeVote: null };
  const { application, saves } = createApplication({ client, state });

  const response = await application.handleWebhook({
    headers: { 'X-Bot-Api-Secret-Token': 'secret-123' },
    body: createUpdate('Hướng dẫn'),
  });

  assert.deepEqual(response, { statusCode: 200, body: { ok: true } });
  assert.equal(saves(), 0);
  assert.equal(client.messages.length, 1);
  assert.match(client.messages[0].text, /Hướng dẫn chiateam/);
});

test('Jev QR request accepts a slot and name without voting or reclassifying', async t => {
  const fetch = mockChoice(t, 'payment_qr');
  const targets = [];
  const client = new MockZaloClient();
  const state = createVoteState();
  const { application, saves } = createApplication({
    client,
    state,
    paymentClient: {
      async zaloQr({ target }) {
        targets.push(target);
        return target === 'Nam'
          ? { alreadyPaid: true, player: { expectedAmount: 50000 } }
          : {
              ok: false,
              error: 'PLAYER_NOT_FOUND',
              data: { unpaid: [{ slot: 2, name: 'Nam', remaining: 50000 }] },
            };
      },
    },
  });
  for (const text of ['Lấy mã QR', '1', 'Nam']) {
    const update = createUpdate(text);
    update.result.message.message_id = `qr-${text}`;
    await application.handleWebhook({
      headers: { 'X-Bot-Api-Secret-Token': 'secret-123' },
      body: update,
    });
  }
  assert.deepEqual(targets, [undefined, '1', 'Nam']);
  assert.equal(fetch.mock.callCount(), 1);
  assert.equal(saves(), 0);
  assert.deepEqual(state.activeVote.votes, {});
});

function createSwappingRepository(swapAtRead) {
  const first = createVoteState();
  const second = createVoteState();
  second.activeVote.id = 'poll-2';
  let reads = 0;
  let writes = 0;
  const repository = createApiStateRepository({
    async read() {
      reads += 1;
      return structuredClone(reads >= swapAtRead ? second : first);
    },
    async write(body) {
      writes += 1;
      return structuredClone(body);
    },
  });

  return {
    first,
    second,
    repository,
    reads: () => reads,
    writes: () => writes,
  };
}

function mockChoice(t, choice) {
  return t.mock.method(globalThis, 'fetch', async () => ({
    ok: true,
    json: async () => ({
      answers: {
        action: {
          type: 'choice',
          choice,
          confidence: 0.99,
          probabilities: { [choice]: 0.99 },
        },
      },
    }),
  }));
}

test('Zalo webhook rejects a vote when the poll swaps before the vote command loads', async t => {
  mockChoice(t, 'vote_yes');
  const client = new MockZaloClient();
  const swap = createSwappingRepository(3);
  const { application } = createApplication({
    client,
    state: swap.first,
    stateRepository: swap.repository,
  });

  const response = await application.handleWebhook({
    headers: { 'X-Bot-Api-Secret-Token': 'secret-123' },
    body: createUpdate('Đá'),
  });

  assert.deepEqual(response, { statusCode: 200, body: { ok: true } });
  assert.equal(swap.reads(), 3);
  assert.equal(swap.writes(), 0);
  assert.deepEqual(swap.second.activeVote.votes, {});
  assert.match(client.messages.at(-1).text, /Bình chọn vừa thay đổi/);
});

test('Zalo webhook rejects a vote when the poll swaps at save time', async t => {
  mockChoice(t, 'vote_yes');
  const client = new MockZaloClient();
  const swap = createSwappingRepository(4);
  const { application } = createApplication({
    client,
    state: swap.first,
    stateRepository: swap.repository,
  });

  const response = await application.handleWebhook({
    headers: { 'X-Bot-Api-Secret-Token': 'secret-123' },
    body: createUpdate('Đá'),
  });

  assert.deepEqual(response, { statusCode: 200, body: { ok: true } });
  assert.equal(swap.reads(), 4);
  assert.equal(swap.writes(), 0);
  assert.deepEqual(swap.second.activeVote.votes, {});
  assert.match(client.messages.at(-1).text, /Bình chọn vừa thay đổi/);
});

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');

const { createStateRepository } = require('../core/ports/state-repository');
const apiClient = require('../bot/utils/api-client');
const {
  createZaloWebhookApplication,
  requireEnvironmentValue,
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

function createStartUpdate(text = 'Hướng dẫn', messageId = 'message-1') {
  return {
    ok: true,
    result: {
      event_name: 'message.text.received',
      message: {
        from: { id: 'user-1', display_name: 'Nghia' },
        chat: { id: 'chat-1', chat_type: 'PRIVATE' },
        text,
        message_id: messageId,
      },
    },
  };
}

test('Zalo webhook ignores typed commands and sends first-message help once', async () => {
  const client = new MockZaloClient();
  const lifecycle = [];
  const profiles = [];
  const application = createZaloWebhookApplication({
    client,
    naturalLanguage: {
      accepts: () => true,
      classify: async () => ({ command: 'start', args: [], rawArgs: '' }),
    },
    commandGate: createPermissiveBotControlsGate(),
    secretToken: 'secret-123',
    greetingRepository: { claim: async () => true },
    subscriptionRepository: {
      refreshSubscriber: async profile => profiles.push(profile),
    },
    stateRepository: createStateRepository({
      load: async () => ({}),
      save: async changes => changes,
    }),
    eventRepository: {
      async claim(event) {
        lifecycle.push(['claim', event]);
        return { state: 'claimed', claimId: 'claim-1' };
      },
      async complete(event) {
        lifecycle.push(['complete', event]);
        return true;
      },
      async release(event) {
        lifecycle.push(['release', event]);
        return true;
      },
    },
  });

  assert.equal(client.listenerCount('message'), 0);
  assert.deepEqual(
    await application.handleWebhook({
      headers: { 'X-Bot-Api-Secret-Token': 'secret-123' },
      body: createStartUpdate('/start', 'typed-start'),
    }),
    { statusCode: 200, body: { ok: true } }
  );
  assert.equal(client.messages.length, 0);
  assert.deepEqual(
    await application.handleWebhook({
      headers: { 'X-Bot-Api-Secret-Token': 'secret-123' },
      body: createStartUpdate(),
    }),
    { statusCode: 200, body: { ok: true } }
  );
  assert.equal(client.messages.length, 1);
  assert.match(client.messages[0].text, /Hướng dẫn chiateam/);
  assert.deepEqual(profiles, [
    {
      userId: 'user-1',
      chatId: 'chat-1',
      chatType: 'private',
      displayName: 'Nghia',
    },
  ]);
  assert.doesNotMatch(client.messages[0].text, /\/[a-z]/i);
  assert.deepEqual(
    lifecycle.map(([operation]) => operation),
    ['claim', 'complete', 'claim', 'complete']
  );
});

test('Zalo webhook application requires production secrets', () => {
  assert.equal(requireEnvironmentValue({ TOKEN: ' value ' }, 'TOKEN'), 'value');
  assert.throws(() => requireEnvironmentValue({}, 'TOKEN'), /Missing TOKEN/);
});

test('Zalo webhook state reads forward the abort signal', async t => {
  t.mock.method(globalThis, 'fetch', async () => ({ ok: false }));
  const originalRequestJson = apiClient.requestJson;
  const calls = [];
  apiClient.requestJson = async (pathname, options) => {
    calls.push({ pathname, options });
    return { activeVote: null };
  };
  t.after(() => {
    apiClient.requestJson = originalRequestJson;
  });

  const application = createZaloWebhookApplication({
    client: new MockZaloClient(),
    env: { TYPESAFE_API_KEY: 'test-key', ZALO_JEV_ENABLED: 'true' },
    commandGate: createPermissiveBotControlsGate(),
    secretToken: 'secret-123',
    greetingRepository: { claim: async () => false },
    subscriptionRepository: { refreshSubscriber: async () => {} },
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
  const update = createStartUpdate();
  update.result.message.text = 'Đá';
  update.result.message.message_id = 'message-signal';

  await application.handleWebhook({
    headers: { 'X-Bot-Api-Secret-Token': 'secret-123' },
    body: update,
  });

  const read = calls.find(
    call =>
      call.pathname === '/api/bot-storage' && call.options?.method === 'GET'
  );
  assert.ok(read);
  assert.ok(read.options.signal);
});

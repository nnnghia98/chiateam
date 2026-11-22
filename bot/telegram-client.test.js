const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');

const TELEGRAM_REQUIRED_UPDATES = [
  'message',
  'edited_message',
  'channel_post',
  'edited_channel_post',
  'callback_query',
  'poll',
  'poll_answer',
];

function loadClientWithStubBot() {
  const botModulePath = require.resolve('node-telegram-bot-api');
  const loggerPath = require.resolve('./utils/logger');
  const clientPath = require.resolve('./telegram-client');
  const calls = [];

  class StubTelegramBot extends EventEmitter {
    constructor(token, options) {
      super();
      calls.push({ token, options });
    }
  }

  const previousBotModule = require.cache[botModulePath];
  const previousLoggerModule = require.cache[loggerPath];
  const previousClientModule = require.cache[clientPath];
  const previousToken = process.env.TELEGRAM_BOT_TOKEN;

  require.cache[botModulePath] = {
    id: botModulePath,
    filename: botModulePath,
    loaded: true,
    exports: StubTelegramBot,
  };
  require.cache[loggerPath] = {
    id: loggerPath,
    filename: loggerPath,
    loaded: true,
    exports: { logEvent: () => {} },
  };
  delete require.cache[clientPath];
  process.env.TELEGRAM_BOT_TOKEN = 'test-token';

  try {
    require(clientPath);
  } finally {
    delete require.cache[clientPath];
    process.env.TELEGRAM_BOT_TOKEN = previousToken;
    for (const [modulePath, previous] of [
      [botModulePath, previousBotModule],
      [loggerPath, previousLoggerModule],
      [clientPath, previousClientModule],
    ]) {
      if (previous) {
        require.cache[modulePath] = previous;
      } else {
        delete require.cache[modulePath];
      }
    }
  }

  return calls;
}

test('telegram client polls for every update type the bot handles', () => {
  const calls = loadClientWithStubBot();

  assert.equal(calls.length, 1);
  const [call] = calls;
  assert.equal(call.token, 'test-token');
  assert.ok(call.options.polling);

  const { allowed_updates: allowedUpdates } = call.options.polling.params;
  // The library form-encodes polling params, so Telegram needs one JSON array.
  assert.equal(typeof allowedUpdates, 'string');

  const parsed = JSON.parse(allowedUpdates);
  for (const updateType of TELEGRAM_REQUIRED_UPDATES) {
    assert.ok(parsed.includes(updateType), updateType);
  }
  assert.equal(new Set(parsed).size, parsed.length);
});

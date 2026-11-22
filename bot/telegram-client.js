const TelegramBot = require('node-telegram-bot-api');
const { logEvent } = require('./utils/logger');

const token = process.env.TELEGRAM_BOT_TOKEN;

// Telegram keeps the last allowed_updates saved for the token, so polling must
// name every update this bot handles. Button taps arrive as callback_query.
const TELEGRAM_ALLOWED_UPDATES = Object.freeze([
  'message',
  'edited_message',
  'channel_post',
  'edited_channel_post',
  'callback_query',
  'poll',
  'poll_answer',
]);

// node-telegram-bot-api form-encodes polling params, so an array would be sent
// as repeated fields; Telegram expects one JSON-serialized array.
function createTelegramPollingOptions() {
  return {
    params: {
      allowed_updates: JSON.stringify(TELEGRAM_ALLOWED_UPDATES),
    },
  };
}

if (!token) {
  logEvent(
    'telegram.client',
    'missing bot token',
    { env: 'TELEGRAM_BOT_TOKEN' },
    'error'
  );
  process.exit(1);
}

let bot;

try {
  bot = new TelegramBot(token, {
    polling: createTelegramPollingOptions(),
    request: {
      agentOptions: {
        keepAlive: true,
        family: 4,
      },
    },
  });

  bot.on('polling_error', error => {
    logEvent(
      'telegram.client',
      'polling error',
      { error: error.message },
      'error'
    );
  });

  bot.on('webhook_error', error => {
    logEvent(
      'telegram.client',
      'webhook error',
      { error: error.message },
      'error'
    );
  });

  logEvent('telegram.client', 'initialized', {}, 'success');
} catch (error) {
  logEvent(
    'telegram.client',
    'initialization failed',
    { error: error.message },
    'error'
  );
  bot = null;
}

module.exports = bot;

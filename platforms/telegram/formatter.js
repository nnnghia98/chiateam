function escapeMarkdownV2(text) {
  return String(text).replace(/[_*[\]()~`>#+\-=|{}.!\\]/g, '\\$&');
}

const TELEGRAM_COMMAND_ACTION_PREFIX = 'core:cmd:';

function getCallbackData(action) {
  const callbackData = action.command
    ? `${TELEGRAM_COMMAND_ACTION_PREFIX}${action.command.replace(/^\//, '')}`
    : action.id;

  if (Buffer.byteLength(callbackData, 'utf8') > 64) {
    throw new RangeError('Telegram callback data must not exceed 64 bytes.');
  }

  return callbackData;
}

function formatTelegramMessage(message) {
  const options = {};
  let text = message.text;

  if (message.segments.length > 0) {
    text = message.segments
      .map(segment => {
        const escaped = escapeMarkdownV2(segment.text);
        return segment.bold ? `*${escaped}*` : escaped;
      })
      .join('');
    options.parse_mode = 'MarkdownV2';
  }

  if (message.actions.length > 0) {
    const rows = [];
    const groupedRows = new Map();

    for (const action of message.actions) {
      const button = {
        text: action.label,
        callback_data: getCallbackData(action),
      };

      if (action.row == null) {
        rows.push([button]);
        continue;
      }

      const key = String(action.row);
      if (!groupedRows.has(key)) {
        const row = [];
        groupedRows.set(key, row);
        rows.push(row);
      }
      groupedRows.get(key).push(button);
    }

    options.reply_markup = { inline_keyboard: rows };
  }

  return {
    text,
    options,
  };
}

module.exports = {
  TELEGRAM_COMMAND_ACTION_PREFIX,
  escapeMarkdownV2,
  formatTelegramMessage,
  getCallbackData,
};

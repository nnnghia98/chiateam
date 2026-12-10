const test = require('node:test');
const assert = require('node:assert/strict');

const { createTextResult } = require('../../core/contracts/command-result');
const {
  escapeMarkdownV2,
  formatTelegramMessage,
  getCallbackData,
} = require('./formatter');

test('formatter keeps one button per row when no row group is set', () => {
  const result = createTextResult('Choose', [
    { id: 'a', label: 'A', command: '/a' },
    { id: 'b', label: 'B', command: '/b' },
  ]);
  const rendered = formatTelegramMessage(result.messages[0]);

  assert.deepEqual(rendered.options.reply_markup.inline_keyboard, [
    [{ text: 'A', callback_data: 'core:cmd:a' }],
    [{ text: 'B', callback_data: 'core:cmd:b' }],
  ]);
});

test('formatter groups buttons that share a row key', () => {
  const result = createTextResult('Choose', [
    { id: 'home', label: 'HOME', command: '/winner HOME', row: 'side' },
    { id: 'away', label: 'AWAY', command: '/winner AWAY', row: 'side' },
    { id: 'back', label: 'Quay lại', command: '/start' },
    { id: 'reset', label: 'Reset', command: '/reset' },
  ]);
  const rendered = formatTelegramMessage(result.messages[0]);

  assert.deepEqual(rendered.options.reply_markup.inline_keyboard, [
    [
      { text: 'HOME', callback_data: 'core:cmd:winner HOME' },
      { text: 'AWAY', callback_data: 'core:cmd:winner AWAY' },
    ],
    [{ text: 'Quay lại', callback_data: 'core:cmd:start' }],
    [{ text: 'Reset', callback_data: 'core:cmd:reset' }],
  ]);
});

test('formatter rejects callback data above Telegram limits', () => {
  assert.throws(
    () =>
      getCallbackData({
        command: `/match ${'x'.repeat(60)}`,
      }),
    /64 bytes/
  );
});

test('formatter escapes MarkdownV2 for bold rich text', () => {
  const rendered = formatTelegramMessage({
    text: 'Sân A (20h)',
    segments: [{ text: 'Sân A (20h)', bold: true }],
    actions: [],
  });

  assert.equal(rendered.text, '*Sân A \\(20h\\)*');
  assert.equal(rendered.options.parse_mode, 'MarkdownV2');
  assert.equal(escapeMarkdownV2('a.b'), 'a\\.b');
});

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  createPhotoResult,
  createRichTextResult,
  createTextResult,
} = require('./command-result');

test('text result provides a plain platform-neutral message', () => {
  const result = createTextResult('Bench is empty.');

  assert.equal(result.messages[0].text, 'Bench is empty.');
  assert.deepEqual(result.messages[0].segments, []);
});

test('rich text result keeps whitespace and creates a plain fallback', () => {
  const result = createRichTextResult([
    { text: '🎲 ' },
    { text: 'Current team', bold: true },
    { text: '\nHome_player' },
  ]);

  assert.equal(result.messages[0].text, '🎲 Current team\nHome_player');
  assert.deepEqual(result.messages[0].segments, [
    { text: '🎲 ', bold: false },
    { text: 'Current team', bold: true },
    { text: '\nHome_player', bold: false },
  ]);
  assert.equal(result.messages[0].channel, 'source');
});

test('command result keeps a logical delivery channel', () => {
  const result = createTextResult('Fee ready.', [], {
    channel: 'announcement',
  });

  assert.equal(result.messages[0].channel, 'announcement');
});

test('command result keeps a platform-neutral follow-up input', () => {
  const result = createTextResult('Enter a new name.', [], {
    input: { command: '/editbench', args: ['2'] },
  });

  assert.deepEqual(result.messages[0].input, {
    command: 'editbench',
    args: ['2'],
  });
});

test('photo result keeps the image URL, caption, and actions', () => {
  const result = createPhotoResult('Pay this', 'https://example.test/qr.png', [
    { id: 'back', label: 'Back', command: '/start' },
  ]);

  assert.equal(result.messages[0].text, 'Pay this');
  assert.equal(result.messages[0].photoUrl, 'https://example.test/qr.png');
  assert.deepEqual(result.messages[0].actions, [
    { id: 'back', label: 'Back', command: '/start' },
  ]);
});

test('command result preserves explicit replaceSource and dismissSource flags', () => {
  const textResult = createTextResult('Done.', [], {
    replaceSource: true,
    dismissSource: true,
  });
  const richResult = createRichTextResult([{ text: 'List' }], [], {
    replaceSource: true,
  });
  const plainResult = createTextResult('Plain.');

  assert.equal(textResult.messages[0].replaceSource, true);
  assert.equal(textResult.messages[0].dismissSource, true);
  assert.equal(richResult.messages[0].replaceSource, true);
  assert.equal(plainResult.messages[0].replaceSource, undefined);
});

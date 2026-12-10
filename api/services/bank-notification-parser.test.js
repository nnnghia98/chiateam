const test = require('node:test');
const assert = require('node:assert/strict');

const { parseBankNotification } = require('./bank-notification-parser');

test('parses bank transfer incoming amounts with commas, dots and prefixes', () => {
  const samples = [
    ['bank transfer: +50,000 VND. ND: NGUYEN VAN A', 50000, 'NGUYEN VAN A'],
    ['PS:+50.000VND GD: 123 ND: Tran B', 50000, 'Tran B'],
    ['GD: +50,000 VND Noi dung: Le C', 50000, 'Le C'],
    ['bank transfer +1,250,000VND ND: Pham D', 1250000, 'Pham D'],
  ];

  for (const [text, amount, memo] of samples) {
    const parsed = parseBankNotification({ text });
    assert.equal(parsed.ok, true, text);
    assert.equal(parsed.amount, amount, text);
    assert.equal(parsed.direction, 'incoming', text);
    assert.equal(parsed.memo, memo, text);
  }
});

test('ignores outgoing debits cleanly', () => {
  assert.deepEqual(
    parseBankNotification({ text: '-50,000 VND ND: OUTGOING' }),
    { ok: true, ignored: true, direction: 'outgoing' }
  );
  assert.deepEqual(
    parseBankNotification({
      text: 'bank transfer ghi nợ 50,000 VND ND: OUTGOING',
    }),
    { ok: true, ignored: true, direction: 'outgoing' }
  );
});

test('accepts structured amount and content fallbacks', () => {
  const parsed = parseBankNotification({
    text: 'bank transfer notification',
    amount: 75000,
    content: 'Nguyen E',
  });

  assert.equal(parsed.ok, true);
  assert.equal(parsed.amount, 75000);
  assert.equal(parsed.memo, 'Nguyen E');
});

test('rejects malformed or missing amounts and memo', () => {
  assert.equal(
    parseBankNotification({ text: 'bank transfer hello' }).code,
    'AMOUNT_NOT_FOUND'
  );
  assert.equal(parseBankNotification({ text: '' }).code, 'EMPTY_NOTIFICATION');
  assert.equal(
    parseBankNotification({ text: '+50,000 VND' }).code,
    'MEMO_NOT_FOUND'
  );
});

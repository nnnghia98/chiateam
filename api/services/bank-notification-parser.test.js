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

test('TPBank uses only PS for amount, redacts balances and reads wrapped ND', () => {
  const text = [
    'TPBank: GD den tu TK',
    'PS: +50,000 VND',
    'ND: CHIATEAM 42',
    'MINH TRAN',
    'SO GD: 215ITC1263451897',
    'SD: 9000000 VND',
    'SD KHA DUNG: 8000000 VND',
  ].join('\n');

  const parsed = parseBankNotification({ text });

  assert.equal(parsed.ok, true);
  assert.equal(parsed.amount, 50000);
  assert.equal(parsed.memo, 'CHIATEAM 42 MINH TRAN');
  assert.equal(parsed.transactionId, '215ITC1263451897');
  assert.equal(parsed.rawText.includes('SD:'), false);
  assert.equal(parsed.rawText.includes('SD KHA DUNG:'), false);
  assert.equal(parsed.rawText.includes('9000000'), false);
  assert.equal(parsed.rawText.includes('8000000'), false);
});

test('TPBank ignores outgoing PS amounts and does not use balance fields', () => {
  const outgoing = parseBankNotification({
    text: 'PS: -50,000 VND\nND: CHIATEAM 42\nSO GD: ABC123',
  });
  const noPaidAmount = parseBankNotification({
    text: 'SD: 9000000 VND\nND: CHIATEAM 42\nSO GD: ABC123',
  });

  assert.deepEqual(outgoing, {
    ok: true,
    ignored: true,
    direction: 'outgoing',
  });
  assert.equal(noPaidAmount.code, 'AMOUNT_NOT_FOUND');
});

test('TPBank memo stops at SO GD and strips trailing balance text', () => {
  const parsed = parseBankNotification({
    text: 'PS: +1,000,000 VND\nND: CHIATEAM 42 MINH\nSO GD: 215ITC1\nSD: 123',
  });

  assert.equal(parsed.memo, 'CHIATEAM 42 MINH');
  assert.equal(parsed.amount, 1000000);
});

test('redacts uncolonized and wrapped balance variants completely', () => {
  const samples = [
    'PS: +50,000 VND\nND: CHIATEAM 42 MINH\nSD 7654321 VND\nSO GD: ABC1',
    'PS: +50,000 VND\nND: CHIATEAM 42 MINH\nsD KhA DuNg 7654321 VND\nSO GD: ABC2',
    'PS: +50,000 VND\nND: CHIATEAM 42 MINH\nSD: 7654\n321 VND\nSO GD: ABC3',
    'PS: +50,000 VND\nND: CHIATEAM 42 MINH\nSo du 7654321 VND\nSO GD: ABC4',
  ];

  for (const text of samples) {
    const parsed = parseBankNotification({ text });
    assert.equal(parsed.ok, true, text);
    assert.equal(parsed.memo, 'CHIATEAM 42 MINH', text);
    assert.equal(
      /7654321|7654|321 VND|SD|So du/i.test(parsed.rawText),
      false,
      text
    );
  }
});

test('redacts accented Vietnamese balance lines with and without colon', () => {
  const labels = ['SỐ DƯ: 7654321 VND', 'SỐ DƯ KHẢ DỤNG: 7654321 VND'];

  for (const label of labels) {
    const parsed = parseBankNotification({
      text: `PS: +50,000 VND\nND: CHIATEAM 42 MINH\n${label}\nSO GD: ACCENT1`,
    });

    assert.equal(parsed.ok, true, label);
    assert.equal(parsed.memo, 'CHIATEAM 42 MINH', label);
    assert.equal(parsed.rawText.includes('7654321'), false, label);
    assert.equal(/SỐ DƯ|SỐ DƯ KHẢ DỤNG/i.test(parsed.rawText), false, label);
  }
});

test('parses single-line TPBank notifications while still redacting balances', () => {
  const parsed = parseBankNotification({
    text: '(TPBank): 15/12/26;14:06 TK: xxxx2118501 PS:+38.500VND SD: 1.314.823VND SD KHA DUNG: 1.314.823VND ND: CHIATEAM 5 TUNG SO GD: 215V403263490440',
  });

  assert.equal(parsed.ok, true);
  assert.equal(parsed.amount, 38500);
  assert.equal(parsed.memo, 'CHIATEAM 5 TUNG');
  assert.equal(parsed.transactionId, '215V403263490440');
  assert.equal(parsed.rawText.includes('1.314.823'), false);
  assert.equal(/\bSD\b/i.test(parsed.rawText), false);
});

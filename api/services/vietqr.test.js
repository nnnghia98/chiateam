const test = require('node:test');
const assert = require('node:assert/strict');

const { createVietQrPayload } = require('./payment-providers/vietqr');

test('VietQR payload carries beneficiary, amount and transfer note', () => {
  const payload = createVietQrPayload({
    bankBin: '970422',
    accountNumber: '0123456789',
    accountName: 'Nguyen Van A',
    amount: 50000,
    transferNote: 'CT12345678901',
  });

  assert.match(payload, /^000201/);
  assert.match(payload, /0006970422/);
  assert.match(payload, /01100123456789/);
  assert.match(payload, /5303704/);
  assert.match(payload, /540550000/);
  assert.match(payload, /CT12345678901/);
  assert.match(payload, /6304[0-9A-F]{4}$/);
});

test('VietQR rejects invalid amounts and notes', () => {
  const base = {
    bankBin: '970422',
    accountNumber: '0123456789',
    accountName: 'Nguyen Van A',
    amount: 50000,
    transferNote: 'CT12345678901',
  };

  assert.throws(() => createVietQrPayload({ ...base, amount: 0 }));
  assert.throws(() => createVietQrPayload({ ...base, bankBin: '9704' }));
  assert.throws(() =>
    createVietQrPayload({ ...base, transferNote: 'x'.repeat(26) })
  );
});

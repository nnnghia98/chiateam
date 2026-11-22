const test = require('node:test');
const assert = require('node:assert/strict');
const { createHmac } = require('node:crypto');

const { createVietQrPayload } = require('./payment-providers/vietqr');
const { createSepayProvider } = require('./payment-providers/sepay');
const { createPay2sProvider } = require('./payment-providers/pay2s');
const { createPayosProvider, signData } = require('./payment-providers/payos');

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

test('SePay HMAC signatures cover the raw body and timestamp', () => {
  const now = () => 1_760_000_000_000;
  const secret = 'sepay-secret';
  const rawBody = JSON.stringify({ id: 1, transferAmount: 1000 });
  const timestamp = String(Math.floor(now() / 1000));
  const signature = createHmac('sha256', secret)
    .update(`${timestamp}.${rawBody}`)
    .digest('hex');

  const provider = createSepayProvider({ signatureSecret: secret, now });
  assert.deepEqual(
    provider.verify({
      headers: {
        'x-sepay-signature': `sha256=${signature}`,
        'x-sepay-timestamp': timestamp,
      },
      rawBody,
    }),
    { ok: true }
  );

  assert.equal(
    provider.verify({
      headers: {
        'x-sepay-signature': `sha256=${signature}`,
        'x-sepay-timestamp': timestamp,
      },
      rawBody: rawBody.replace('1000', '9999'),
    }).ok,
    false
  );

  assert.equal(
    provider.verify({
      headers: {
        'x-sepay-signature': `sha256=${signature}`,
        'x-sepay-timestamp': String(Number(timestamp) - 3600),
      },
      rawBody,
    }).ok,
    false
  );
});

test('SePay API key authentication and payload parsing', () => {
  const provider = createSepayProvider({ apiKey: 'sepay-key' });

  assert.deepEqual(
    provider.verify({ headers: { authorization: 'Apikey sepay-key' } }),
    { ok: true }
  );
  assert.equal(
    provider.verify({ headers: { authorization: 'Apikey other' } }).ok,
    false
  );
  assert.equal(provider.verify({ headers: {} }).ok, false);

  const parsed = provider.parse({
    body: {
      id: 92704,
      gateway: 'Vietcombank',
      transactionDate: '2024-07-02 11:08:33',
      accountNumber: '1017588888',
      code: 'CT12345678901',
      content: 'CT12345678901 chuyen tien',
      transferType: 'in',
      transferAmount: 5000000,
      referenceCode: 'FT24012345678',
    },
  });

  assert.equal(parsed.ok, true);
  assert.equal(parsed.transactions.length, 1);
  const [transaction] = parsed.transactions;
  assert.equal(transaction.eventId, 'sepay:92704');
  assert.equal(transaction.direction, 'in');
  assert.equal(transaction.amount, 5000000);
  assert.equal(transaction.transactionId, '92704');
  assert.deepEqual(transaction.references, ['CT12345678901']);
  assert.equal(transaction.occurredAt, '2024-07-02T11:08:33+07:00');
});

test('Pay2S bearer token and multi-transaction payload', () => {
  const provider = createPay2sProvider({ token: 'pay2s-token' });

  assert.deepEqual(
    provider.verify({ headers: { authorization: 'Bearer pay2s-token' } }),
    { ok: true }
  );
  assert.equal(
    provider.verify({ headers: { authorization: 'Bearer wrong' } }).ok,
    false
  );
  assert.equal(provider.verify({ headers: {} }).ok, false);

  const parsed = provider.parse({
    body: {
      transactions: [
        {
          id: 10001,
          accountNumber: 'P2S99999999',
          content: 'THANHTOAN CT12345678901',
          transferType: 'IN',
          transferAmount: 2000,
          transactionNumber: 'DEMO10001',
          transactionDate: '2026-10-11 09:00:00',
        },
        {
          id: 10002,
          accountNumber: 'P2S99999999',
          content: 'OTHER',
          transferType: 'IN',
          transferAmount: 3000,
        },
      ],
    },
  });

  assert.equal(parsed.ok, true);
  assert.equal(parsed.transactions.length, 2);
  assert.deepEqual(parsed.transactions[0].references, ['CT12345678901']);
  assert.equal(parsed.transactions[0].eventId, 'pay2s:10001');
});

test('payOS signature verification and tamper rejection', () => {
  const checksumKey = 'checksum-key';
  const data = {
    orderCode: 26011112345,
    amount: 3000,
    description: 'CT26011112345',
    accountNumber: '12345678',
    reference: 'TF230204212323',
    transactionDateTime: '2023-02-04 18:25:00',
    currency: 'VND',
    paymentLinkId: '124c33293c43417ab7879e14c8d9eb18',
    code: '00',
    desc: 'Thanh cong',
  };
  const signature = createHmac('sha256', checksumKey)
    .update(
      Object.keys(data)
        .sort()
        .map(key => `${key}=${data[key]}`)
        .join('&')
    )
    .digest('hex');

  const provider = createPayosProvider({
    clientId: 'client',
    apiKey: 'key',
    checksumKey,
  });

  assert.deepEqual(provider.verify({ body: { code: '00', data, signature } }), {
    ok: true,
  });
  assert.equal(
    provider.verify({
      body: { code: '00', data: { ...data, amount: 4000 }, signature },
    }).ok,
    false
  );

  const parsed = provider.parse({
    body: { code: '00', success: true, data, signature },
  });
  assert.equal(parsed.ok, true);
  const [transaction] = parsed.transactions;
  assert.equal(transaction.eventId, 'payos:TF230204212323');
  assert.ok(transaction.references.includes('CT26011112345'));
  assert.equal(transaction.amount, 3000);
});

test('payOS payment link signs the request fields and validates the target account', async () => {
  const checksumKey = 'checksum-key';
  const account = { bankBin: '970422', accountNumber: '12345678' };
  let captured = null;
  const provider = createPayosProvider({
    clientId: 'client',
    apiKey: 'key',
    checksumKey,
    returnUrl: 'https://example.com/return',
    cancelUrl: 'https://example.com/cancel',
    fetchImpl: async (url, options) => {
      captured = { url, options, body: JSON.parse(options.body) };
      const data = {
        bin: '970422',
        accountNumber: '12345678',
        amount: 3000,
        orderCode: 26011112345,
        description: 'Match fee',
        checkoutUrl: 'https://pay.example/abc',
        qrCode: 'QR',
      };
      return {
        ok: true,
        json: async () => ({
          code: '00',
          data,
          signature: signData(data, checksumKey),
        }),
      };
    },
  });

  const result = await provider.createPaymentLink({
    order: { reference: 'CT26011112345', amount: 3000 },
    account,
    description: 'Match fee',
  });

  assert.equal(result.paymentLink, 'https://pay.example/abc');
  assert.equal(
    captured.url,
    'https://api-merchant.payos.vn/v2/payment-requests'
  );
  const expected = signData(
    {
      amount: 3000,
      cancelUrl: 'https://example.com/cancel',
      description: 'Match fee',
      orderCode: 26011112345,
      returnUrl: 'https://example.com/return',
    },
    checksumKey
  );
  assert.equal(captured.body.signature, expected);
  assert.equal(captured.body.orderCode, 26011112345);
});

test('payOS link creation rejects another account, a bad signature or a long description', async () => {
  const checksumKey = 'checksum-key';
  const account = { bankBin: '970422', accountNumber: '12345678' };
  let responseData = {};
  const provider = createPayosProvider({
    clientId: 'client',
    apiKey: 'key',
    checksumKey,
    returnUrl: 'https://example.com/return',
    cancelUrl: 'https://example.com/cancel',
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({
        code: '00',
        data: responseData,
        signature: signData(responseData, checksumKey),
      }),
    }),
  });

  const base = {
    bin: '970422',
    accountNumber: '12345678',
    amount: 3000,
    orderCode: 26011112345,
    checkoutUrl: 'https://pay.example/abc',
  };

  responseData = { ...base, accountNumber: '99999999' };
  await assert.rejects(
    provider.createPaymentLink({
      order: { reference: 'CT26011112345', amount: 3000 },
      account,
    }),
    { message: 'PAYOS_TARGET_MISMATCH' }
  );

  responseData = { ...base, bin: '970436' };
  await assert.rejects(
    provider.createPaymentLink({
      order: { reference: 'CT26011112345', amount: 3000 },
      account,
    }),
    { message: 'PAYOS_TARGET_MISMATCH' }
  );

  responseData = base;
  const unsigned = createPayosProvider({
    clientId: 'client',
    apiKey: 'key',
    checksumKey,
    returnUrl: 'https://example.com/return',
    cancelUrl: 'https://example.com/cancel',
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({ code: '00', data: responseData }),
    }),
  });
  await assert.rejects(
    unsigned.createPaymentLink({
      order: { reference: 'CT26011112345', amount: 3000 },
      account,
    }),
    { message: 'PAYOS_TARGET_UNVERIFIED' }
  );

  let sent = null;
  const short = createPayosProvider({
    clientId: 'client',
    apiKey: 'key',
    checksumKey,
    returnUrl: 'https://example.com/return',
    cancelUrl: 'https://example.com/cancel',
    fetchImpl: async (_url, options) => {
      sent = JSON.parse(options.body);
      const data = { ...base, description: sent.description };
      return {
        ok: true,
        json: async () => ({
          code: '00',
          data,
          signature: signData(data, checksumKey),
        }),
      };
    },
  });
  await short.createPaymentLink({
    order: { reference: 'CT26011112345', amount: 3000 },
    account,
    description: 'Tien san bong thang 11',
  });
  assert.equal(sent.description, 'Tien san');
});

test('payOS trusts only the signed data.code for payment success', () => {
  const checksumKey = 'checksum-key';
  const provider = createPayosProvider({
    clientId: 'client',
    apiKey: 'key',
    checksumKey,
  });
  const data = {
    orderCode: 26011112345,
    amount: 3000,
    description: 'CT26011112345',
    accountNumber: '12345678',
    reference: 'TF230204212323',
    transactionDateTime: '2023-02-04 18:25:00',
    currency: 'VND',
    paymentLinkId: '124c33293c43417ab7879e14c8d9eb18',
    code: '01',
    desc: 'That bai',
  };
  const signature = signData(data, checksumKey);

  assert.deepEqual(provider.verify({ body: { data, signature } }), {
    ok: true,
  });
  assert.deepEqual(
    provider.parse({
      body: { code: '00', success: true, data, signature },
    }),
    { ok: true, transactions: [] }
  );
});

test('reference extraction rejects adjacent digits and accepts separators', () => {
  const { extractReferences } = require('./payment-providers/common');

  assert.deepEqual(extractReferences('CT12345678901'), ['CT12345678901']);
  assert.deepEqual(extractReferences('chuyen CT12345678901 nhe'), [
    'CT12345678901',
  ]);
  assert.deepEqual(extractReferences('CT123456789012'), []);
  assert.deepEqual(extractReferences('XCT12345678901'), []);
  assert.deepEqual(extractReferences('CT12345678901X'), []);
  assert.deepEqual(extractReferences('ct12345678901'), ['CT12345678901']);
  assert.deepEqual(extractReferences('REF_CT12345678901_END'), [
    'CT12345678901',
  ]);
  assert.deepEqual(extractReferences('CT12345678901 CT98765432109'), [
    'CT12345678901',
    'CT98765432109',
  ]);
});

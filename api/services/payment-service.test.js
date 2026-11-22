const test = require('node:test');
const assert = require('node:assert/strict');

const { createPaymentService } = require('./payment-service');
const { createPaymentProviders } = require('./payment-providers');
const { signData } = require('./payment-providers/payos');

const FIXED_NOW = new Date('2026-01-11T10:00:00+07:00');

function createAccount(overrides = {}) {
  return {
    id: 1,
    provider: 'sepay',
    label: null,
    bankBin: '970422',
    bankName: 'MB Bank',
    accountNumber: '0123456789',
    accountName: 'NGUYEN VAN A',
    isActive: true,
    quotaLimit: 50,
    quotaUsed: 0,
    ...overrides,
  };
}

function createFakeRepository(accounts = []) {
  const orders = [];
  const events = new Map();
  const calls = { applyEvent: [], createOrder: [] };
  let nextId = 0;

  return {
    calls,
    orders,
    ensureTables: async () => {},
    listAccounts: async ({ provider } = {}) =>
      accounts.filter(account => !provider || account.provider === provider),
    createOrder: async input => {
      calls.createOrder.push(input);
      const order = {
        id: (nextId += 1),
        status: 'pending',
        createdAt: FIXED_NOW,
        ...input,
      };
      orders.push(order);
      return order;
    },
    findOrderByReference: async reference =>
      orders.find(order => order.reference === reference) || null,
    findOrdersByReferences: async references =>
      orders.filter(order => references.includes(order.reference)),
    listOrders: async ({ status, needsReview, limit } = {}) =>
      orders
        .filter(order => !status || order.status === status)
        .filter(order => !needsReview || order.reviewRequired)
        .slice(0, limit),
    listEvents: async ({ status, limit } = {}) =>
      [...events.values()]
        .filter(event => !status || event.status === status)
        .map(event => ({
          ...event,
          reference:
            orders.find(order => order.id === event.orderId)?.reference ?? null,
        }))
        .slice(0, limit),
    applyEvent: async payload => {
      calls.applyEvent.push(payload);
      const key = `${payload.provider}:${payload.eventId}`;
      if (events.has(key)) {
        return { ok: true, duplicate: true, status: 'ignored' };
      }
      events.set(key, payload);
      const order = orders.find(item => item.id === payload.orderId);
      let status = payload.status;
      let reason = payload.reason;
      if (payload.status === 'applied' && order) {
        const alreadyUsed = orders.some(
          item =>
            item.id !== order.id &&
            item.paidTransactionId === payload.paidTransactionId
        );
        if (order.status !== 'pending' || alreadyUsed) {
          status = 'review';
          reason = alreadyUsed
            ? 'DUPLICATE_TRANSACTION'
            : 'ORDER_ALREADY_SETTLED';
        } else {
          order.status = 'paid';
          order.paidTransactionId = payload.paidTransactionId;
          order.reviewRequired = false;
          order.reviewReason = null;
        }
      }
      if (status === 'review' && order) {
        if (order.status === 'pending' || order.status === 'review') {
          order.status = 'review';
        }
        order.reviewRequired = true;
        order.reviewReason = reason;
      }
      events.set(key, { ...payload, status, reason });
      return { ok: true, duplicate: false, status, reason };
    },
    resolveOrder: async ({ reference, decision, note }) => {
      const order = orders.find(item => item.reference === reference);
      if (!order) return null;
      const allowed =
        decision === 'paid'
          ? ['pending', 'review', 'paid'].includes(order.status)
          : ['pending', 'review'].includes(order.status);
      if (!allowed) return null;
      order.status = decision === 'paid' ? 'paid' : 'cancelled';
      order.reviewRequired = false;
      order.reviewReason = note ?? null;
      return order;
    },
    createAccount: async input => ({ id: 99, ...input }),
    setAccountActive: async (id, isActive) => {
      const account = accounts.find(item => item.id === id);
      if (!account) return null;
      account.isActive = isActive;
      return account;
    },
  };
}

function createService({
  accounts = [createAccount()],
  stopPercent = 80,
} = {}) {
  const repository = createFakeRepository(accounts);
  const providers = createPaymentProviders({
    env: {
      SEPAY_WEBHOOK_API_KEY: 'sepay-key',
      PAY2S_WEBHOOK_TOKEN: 'pay2s-token',
    },
  });
  const service = createPaymentService({
    repository,
    providers,
    now: () => FIXED_NOW,
    stopPercent,
  });
  return { service, repository, accounts };
}

function sepayHeaders() {
  return { authorization: 'Apikey sepay-key' };
}

test('createOrder assigns the automatic provider and builds a VietQR target', async () => {
  const { service } = createService();

  const result = await service.createOrder({
    amount: 50000,
    description: 'Tien san',
  });

  assert.equal(result.ok, true);
  assert.equal(result.order.provider, 'sepay');
  assert.match(result.order.reference, /^CT[0-9]{11}$/);
  assert.match(result.order.qrPayload, /000201/);
  assert.ok(result.order.qrPayload.includes(result.order.reference));
  assert.equal(result.target.bank.accountNumber, '0123456789');
  assert.equal(result.target.bank.bin, '970422');
});

test('createOrder rejects invalid amounts and unavailable providers', async () => {
  const { service } = createService();

  assert.equal(
    (await service.createOrder({ amount: 0 })).code,
    'INVALID_AMOUNT'
  );
  assert.equal(
    (await service.createOrder({ amount: 1000, provider: 'unknown' })).code,
    'INVALID_PROVIDER'
  );

  const empty = createService({ accounts: [] });
  const result = await empty.service.createOrder({ amount: 1000 });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'NO_ELIGIBLE_PROVIDER');
  assert.equal(result.statusCode, 409);
});

test('quota threshold stops assigning an account and falls back', async () => {
  const { service } = createService({
    accounts: [
      createAccount({ quotaUsed: 40 }),
      createAccount({
        id: 2,
        provider: 'vietqr',
        accountNumber: '999999999',
        quotaLimit: null,
      }),
    ],
    stopPercent: 80,
  });

  const result = await service.createOrder({ amount: 20000 });
  assert.equal(result.ok, true);
  assert.equal(result.order.provider, 'vietqr');
});

test('an exact webhook payment settles the order once', async () => {
  const { service, repository } = createService();
  const created = await service.createOrder({ amount: 50000 });
  const reference = created.order.reference;

  const result = await service.handleWebhook({
    provider: 'sepay',
    headers: sepayHeaders(),
    rawBody: JSON.stringify({
      id: 92704,
      accountNumber: '0123456789',
      content: `${reference} chuyen tien`,
      transferType: 'in',
      transferAmount: 50000,
      referenceCode: 'FT24012345678',
    }),
  });

  assert.equal(result.statusCode, 200);
  assert.equal(result.body.received, 1);
  const applied = repository.calls.applyEvent[0];
  assert.equal(applied.status, 'applied');
  assert.equal(applied.orderId, created.order.id);
  assert.equal(applied.paidTransactionId, '92704');

  const duplicate = await service.handleWebhook({
    provider: 'sepay',
    headers: sepayHeaders(),
    rawBody: JSON.stringify({
      id: 92704,
      accountNumber: '0123456789',
      content: `${reference} chuyen tien`,
      transferType: 'in',
      transferAmount: 50000,
    }),
  });

  assert.equal(duplicate.body.received, 0);
  assert.equal(duplicate.body.duplicates, 1);
});

test('unauthenticated and malformed webhooks are rejected', async () => {
  const { service, repository } = createService();

  const unauthorized = await service.handleWebhook({
    provider: 'sepay',
    headers: { authorization: 'Apikey wrong' },
    rawBody: '{}',
  });
  assert.equal(unauthorized.statusCode, 401);

  const malformed = await service.handleWebhook({
    provider: 'sepay',
    headers: sepayHeaders(),
    rawBody: '{not json',
  });
  assert.equal(malformed.statusCode, 400);

  const disabled = await service.handleWebhook({
    provider: 'pay2s',
    headers: { authorization: 'Bearer pay2s-token' },
    rawBody: '{"transactions":[]}',
  });
  assert.equal(disabled.statusCode, 200);
  assert.equal(repository.calls.applyEvent.length, 0);
});

test('partial, unknown and mismatched payments go to manual review', async () => {
  const { service, repository } = createService();
  const created = await service.createOrder({ amount: 50000 });
  const reference = created.order.reference;

  await service.handleWebhook({
    provider: 'sepay',
    headers: sepayHeaders(),
    rawBody: JSON.stringify({
      id: 1,
      accountNumber: '0123456789',
      content: reference,
      transferType: 'in',
      transferAmount: 20000,
    }),
  });
  assert.equal(repository.calls.applyEvent[0].reason, 'PARTIAL_PAYMENT');

  await service.handleWebhook({
    provider: 'sepay',
    headers: sepayHeaders(),
    rawBody: JSON.stringify({
      id: 2,
      accountNumber: '0123456789',
      content: 'CT00000000000',
      transferType: 'in',
      transferAmount: 50000,
    }),
  });
  assert.equal(repository.calls.applyEvent[1].reason, 'UNKNOWN_REFERENCE');

  const fallback = createService({
    accounts: [
      createAccount({ quotaUsed: 50 }),
      createAccount({
        id: 2,
        provider: 'vietqr',
        accountNumber: '999999999',
        quotaLimit: null,
      }),
    ],
  });
  const manual = await fallback.service.createOrder({ amount: 30000 });
  await fallback.service.handleWebhook({
    provider: 'sepay',
    headers: sepayHeaders(),
    rawBody: JSON.stringify({
      id: 3,
      accountNumber: '0123456789',
      content: manual.order.reference,
      transferType: 'in',
      transferAmount: 30000,
    }),
  });
  assert.equal(
    fallback.repository.calls.applyEvent[0].reason,
    'PROVIDER_MISMATCH'
  );
});

test('resolve marks a reviewed order paid or cancelled', async () => {
  const { service } = createService();
  const created = await service.createOrder({ amount: 45000 });
  const reference = created.order.reference;

  const invalid = await service.resolveOrder({
    reference,
    decision: 'refund',
  });
  assert.equal(invalid.code, 'INVALID_DECISION');

  const paid = await service.resolveOrder({
    reference,
    decision: 'paid',
    note: 'Bank statement checked',
  });
  assert.equal(paid.ok, true);
  assert.equal(paid.order.status, 'paid');

  const cancelPaid = await service.resolveOrder({
    reference,
    decision: 'cancelled',
  });
  assert.equal(cancelPaid.code, 'ORDER_ALREADY_PAID');
  assert.equal(cancelPaid.statusCode, 409);

  const other = await service.createOrder({ amount: 30000 });
  const cancelled = await service.resolveOrder({
    reference: other.order.reference,
    decision: 'cancelled',
  });
  assert.equal(cancelled.order.status, 'cancelled');

  const reopen = await service.resolveOrder({
    reference: other.order.reference,
    decision: 'paid',
  });
  assert.equal(reopen.code, 'ORDER_NOT_RESOLVABLE');
  assert.equal(reopen.statusCode, 409);
});

test('payOS webhook verifies the parsed body and settles the order', async () => {
  const checksumKey = 'checksum-key';
  const repository = createFakeRepository([
    createAccount({
      provider: 'payos',
      accountNumber: '12345678',
      bankBin: '970422',
      bankName: 'MB Bank',
    }),
  ]);
  const providers = createPaymentProviders({
    env: {
      PAYOS_CLIENT_ID: 'client',
      PAYOS_API_KEY: 'key',
      PAYOS_CHECKSUM_KEY: checksumKey,
      PAYMENT_RETURN_URL: 'https://example.com/return',
      PAYMENT_CANCEL_URL: 'https://example.com/cancel',
    },
  });
  const service = createPaymentService({
    repository,
    providers,
    now: () => FIXED_NOW,
  });
  const reference = 'CT26011112345';
  const order = await repository.createOrder({
    reference,
    provider: 'payos',
    accountId: 1,
    amount: 5000,
  });

  const data = {
    orderCode: 26011112345,
    amount: 5000,
    description: reference,
    accountNumber: '12345678',
    reference: 'TF230204212323',
    transactionDateTime: '2026-01-11 10:00:00',
    currency: 'VND',
    paymentLinkId: '124c33293c43417ab7879e14c8d9eb18',
    code: '00',
    desc: 'Thanh cong',
  };
  const body = {
    code: '00',
    success: true,
    data,
    signature: signData(data, checksumKey),
  };

  const result = await service.handleWebhook({
    provider: 'payos',
    headers: { 'content-type': 'application/json' },
    rawBody: JSON.stringify(body),
  });

  assert.equal(result.statusCode, 200);
  assert.equal(result.body.received, 1);
  assert.equal(order.status, 'paid');
  assert.equal(order.paidTransactionId, 'TF230204212323');

  const tampered = await service.handleWebhook({
    provider: 'payos',
    headers: { 'content-type': 'application/json' },
    rawBody: JSON.stringify(body).replace('5000', '6000'),
  });
  assert.equal(tampered.statusCode, 401);
});

test('multiple references in one transfer are ambiguous and settle nothing', async () => {
  const repository = createFakeRepository([createAccount()]);
  const service = createPaymentService({
    repository,
    providers: createPaymentProviders({
      env: { SEPAY_WEBHOOK_API_KEY: 'sepay-key' },
    }),
    now: () => FIXED_NOW,
  });
  const first = await repository.createOrder({
    reference: 'CT11111111111',
    provider: 'sepay',
    accountId: 1,
    amount: 30000,
  });
  const second = await repository.createOrder({
    reference: 'CT22222222222',
    provider: 'sepay',
    accountId: 1,
    amount: 30000,
  });

  const result = await service.handleWebhook({
    provider: 'sepay',
    headers: sepayHeaders(),
    rawBody: JSON.stringify({
      id: 50,
      gateway: 'MB Bank',
      accountNumber: '0123456789',
      content: 'CT11111111111 va CT22222222222',
      transferType: 'in',
      transferAmount: 30000,
    }),
  });

  assert.equal(result.statusCode, 200);
  assert.equal(repository.calls.applyEvent[0].status, 'review');
  assert.equal(repository.calls.applyEvent[0].reason, 'AMBIGUOUS_REFERENCE');
  assert.equal(repository.calls.applyEvent[0].orderId, null);
  assert.equal(first.status, 'pending');
  assert.equal(second.status, 'pending');
});

test('bank identity disambiguates accounts with the same number', async () => {
  const accounts = [
    createAccount({
      id: 1,
      label: 'VCB',
      bankBin: '970436',
      bankName: 'Vietcombank',
      accountNumber: '0123456789',
    }),
    createAccount({
      id: 2,
      label: 'TCB',
      bankBin: '970407',
      bankName: 'Techcombank',
      accountNumber: '0123456789',
    }),
  ];
  const repository = createFakeRepository(accounts);
  const service = createPaymentService({
    repository,
    providers: createPaymentProviders({
      env: { SEPAY_WEBHOOK_API_KEY: 'sepay-key' },
    }),
    now: () => FIXED_NOW,
  });
  await repository.createOrder({
    reference: 'CT12345678901',
    provider: 'sepay',
    accountId: 1,
    amount: 20000,
  });

  const matched = await service.handleWebhook({
    provider: 'sepay',
    headers: sepayHeaders(),
    rawBody: JSON.stringify({
      id: 60,
      gateway: 'Vietcombank',
      accountNumber: '0123456789',
      content: 'CT12345678901',
      transferType: 'in',
      transferAmount: 20000,
    }),
  });
  assert.equal(matched.statusCode, 200);
  assert.equal(repository.calls.applyEvent[0].status, 'applied');
  assert.equal(repository.calls.applyEvent[0].accountId, 1);

  const singleBank = createService({
    accounts: [
      createAccount({
        bankBin: '970436',
        bankName: 'Vietcombank',
        accountNumber: '0123456789',
      }),
    ],
  });
  await singleBank.repository.createOrder({
    reference: 'CT12345678901',
    provider: 'sepay',
    accountId: 1,
    amount: 20000,
  });
  const unknownBank = await singleBank.service.handleWebhook({
    provider: 'sepay',
    headers: sepayHeaders(),
    rawBody: JSON.stringify({
      id: 61,
      gateway: 'Some Other Bank',
      accountNumber: '0123456789',
      content: 'CT12345678901',
      transferType: 'in',
      transferAmount: 20000,
    }),
  });
  assert.equal(unknownBank.statusCode, 200);
  assert.equal(
    singleBank.repository.calls.applyEvent[0].reason,
    'BANK_MISMATCH'
  );
  assert.equal(singleBank.repository.calls.applyEvent[0].status, 'review');
});

test('an account number without a bank identity is ambiguous', async () => {
  const accounts = [
    createAccount({
      id: 1,
      bankBin: '970436',
      bankName: 'Vietcombank',
      accountNumber: '0123456789',
    }),
    createAccount({
      id: 2,
      bankBin: '970407',
      bankName: 'Techcombank',
      accountNumber: '0123456789',
    }),
  ];
  const repository = createFakeRepository(accounts);
  const service = createPaymentService({
    repository,
    providers: createPaymentProviders({
      env: { SEPAY_WEBHOOK_API_KEY: 'sepay-key' },
    }),
    now: () => FIXED_NOW,
  });
  await repository.createOrder({
    reference: 'CT12345678901',
    provider: 'sepay',
    accountId: 1,
    amount: 20000,
  });

  await service.handleWebhook({
    provider: 'sepay',
    headers: sepayHeaders(),
    rawBody: JSON.stringify({
      id: 62,
      accountNumber: '0123456789',
      content: 'CT12345678901',
      transferType: 'in',
      transferAmount: 20000,
    }),
  });

  assert.equal(repository.calls.applyEvent[0].status, 'review');
  assert.equal(repository.calls.applyEvent[0].reason, 'ACCOUNT_AMBIGUOUS');
});

test('a second transfer after settlement flags review without rewriting paid', async () => {
  const { service, repository } = createService();
  const created = await service.createOrder({ amount: 50000 });
  const reference = created.order.reference;

  await service.handleWebhook({
    provider: 'sepay',
    headers: sepayHeaders(),
    rawBody: JSON.stringify({
      id: 70,
      accountNumber: '0123456789',
      content: reference,
      transferType: 'in',
      transferAmount: 50000,
    }),
  });
  assert.equal(created.order.status, 'paid');

  const again = await service.handleWebhook({
    provider: 'sepay',
    headers: sepayHeaders(),
    rawBody: JSON.stringify({
      id: 71,
      accountNumber: '0123456789',
      content: reference,
      transferType: 'in',
      transferAmount: 50000,
    }),
  });

  assert.equal(again.statusCode, 200);
  assert.equal(created.order.status, 'paid');
  assert.equal(created.order.reviewRequired, true);
  assert.equal(created.order.reviewReason, 'DUPLICATE_PAYMENT');

  const resolved = await service.resolveOrder({
    reference,
    decision: 'paid',
    note: 'Duplicate refunded in cash',
  });
  assert.equal(resolved.ok, true);
  assert.equal(resolved.order.status, 'paid');
  assert.equal(resolved.order.reviewRequired, false);
  assert.equal(
    repository.calls.applyEvent.filter(event => event.status === 'applied')
      .length,
    1
  );
});

test('a reused transaction id is stored for review, not rejected', async () => {
  const repository = createFakeRepository([
    createAccount({
      provider: 'pay2s',
      bankBin: '970422',
      bankName: 'MB Bank',
      accountNumber: 'P2S99999999',
    }),
  ]);
  const service = createPaymentService({
    repository,
    providers: createPaymentProviders({
      env: { PAY2S_WEBHOOK_TOKEN: 'pay2s-token' },
    }),
    now: () => FIXED_NOW,
  });
  await repository.createOrder({
    reference: 'CT11111111111',
    provider: 'pay2s',
    accountId: 1,
    amount: 2000,
  });
  const second = await repository.createOrder({
    reference: 'CT22222222222',
    provider: 'pay2s',
    accountId: 1,
    amount: 3000,
  });

  const result = await service.handleWebhook({
    provider: 'pay2s',
    headers: { authorization: 'Bearer pay2s-token' },
    rawBody: JSON.stringify({
      transactions: [
        {
          id: 1001,
          transactionNumber: 'TXN-SAME',
          accountNumber: 'P2S99999999',
          content: 'CT11111111111',
          transferType: 'IN',
          transferAmount: 2000,
        },
        {
          id: 1002,
          transactionNumber: 'TXN-SAME',
          accountNumber: 'P2S99999999',
          content: 'CT22222222222',
          transferType: 'IN',
          transferAmount: 3000,
        },
      ],
    }),
  });

  assert.equal(result.statusCode, 200);
  assert.equal(result.body.received, 2);
  assert.equal(repository.calls.applyEvent[0].status, 'applied');
  assert.equal(repository.calls.applyEvent[1].status, 'applied');
  assert.equal(second.status, 'review');
  assert.equal(second.reviewRequired, true);
  assert.equal(second.reviewReason, 'DUPLICATE_TRANSACTION');
});

test('review queue and unmatched events are listable', async () => {
  const { service, repository } = createService();
  const created = await service.createOrder({ amount: 50000 });

  await service.handleWebhook({
    provider: 'sepay',
    headers: sepayHeaders(),
    rawBody: JSON.stringify({
      id: 80,
      accountNumber: '0123456789',
      content: created.order.reference,
      transferType: 'in',
      transferAmount: 10000,
    }),
  });

  const orders = await service.listOrders({ needsReview: true });
  assert.equal(orders.ok, true);
  assert.equal(orders.orders.length, 1);
  assert.equal(orders.orders[0].reference, created.order.reference);
  assert.equal(orders.orders[0].reviewRequired, true);

  const events = await service.listEvents({ status: 'review' });
  assert.equal(events.ok, true);
  assert.equal(events.events.length, 1);
  assert.equal(events.events[0].reference, created.order.reference);
  assert.equal(events.events[0].reason, 'PARTIAL_PAYMENT');
  assert.equal(
    (await service.listEvents({ status: 'bogus' })).code,
    'INVALID_STATUS'
  );
});

test('provider status reports quota warnings', async () => {
  const { service } = createService({
    accounts: [createAccount({ quotaUsed: 45, quotaLimit: 50 })],
  });

  const status = await service.providerStatus();
  assert.equal(status.ok, true);
  assert.equal(status.warnings.length, 1);
  assert.equal(status.warnings[0].provider, 'sepay');
  assert.equal(status.warnings[0].usagePercent, 90);
  assert.equal(status.providers[0].accounts[0].acceptsNewOrders, false);
});

test('account creation validates bank details', async () => {
  const { service } = createService();

  assert.equal(
    (
      await service.createAccount({
        provider: 'sepay',
        bankBin: '123',
        accountNumber: '0123',
        accountName: 'A',
      })
    ).code,
    'INVALID_BANK_BIN'
  );

  const created = await service.createAccount({
    provider: 'pay2s',
    bankBin: '970422',
    accountNumber: '0123456789',
    accountName: 'NGUYEN VAN A',
    quotaLimit: 50,
  });
  assert.equal(created.ok, true);
  assert.equal(created.account.quotaLimit, 50);
});

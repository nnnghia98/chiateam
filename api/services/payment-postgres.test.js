// Optional real-PostgreSQL checks against a dedicated test database.
// Set PAYMENT_TEST_DATABASE_URL to run; skipped otherwise.
const test = require('node:test');
const assert = require('node:assert/strict');

const connectionString = process.env.PAYMENT_TEST_DATABASE_URL;
const skip = connectionString ? false : 'PAYMENT_TEST_DATABASE_URL not set';

test(
  'payment persistence settles once under real constraints',
  { skip },
  async t => {
    const { Pool } = require('pg');
    const {
      createPaymentRepository,
      ensurePaymentTables,
    } = require('../routes/payments');
    const { createPaymentService } = require('./payment-service');
    const { createPaymentProviders } = require('./payment-providers');

    const pool = new Pool({ connectionString });
    t.after(() => pool.end());

    await ensurePaymentTables(pool);
    await pool.query(
      'TRUNCATE payment_accounts, payment_orders, payment_events RESTART IDENTITY CASCADE'
    );

    const repository = createPaymentRepository({ database: pool });
    const service = createPaymentService({
      repository,
      providers: createPaymentProviders({
        env: {
          SEPAY_WEBHOOK_API_KEY: 'test-key',
          PAY2S_WEBHOOK_TOKEN: 'pay2s-key',
        },
      }),
    });

    await repository.createAccount({
      provider: 'sepay',
      bankBin: '970422',
      bankName: 'MB Bank',
      accountNumber: '0123456789',
      accountName: 'NGUYEN VAN A',
      quotaLimit: 50,
    });
    await repository.createAccount({
      provider: 'pay2s',
      bankBin: '970422',
      bankName: 'MB Bank',
      accountNumber: 'P2S99999999',
      accountName: 'NGUYEN VAN A',
    });

    const order = await service.createOrder({ amount: 50000 });
    const reference = order.order.reference;
    const body = (id, amount, note = reference) =>
      JSON.stringify({
        id,
        gateway: 'MB Bank',
        accountNumber: '0123456789',
        content: `${note} chuyen tien`,
        transferType: 'in',
        transferAmount: amount,
      });
    const deliver = rawBody =>
      service.handleWebhook({
        provider: 'sepay',
        headers: { authorization: 'Apikey test-key' },
        rawBody,
      });

    await deliver(body(1, 50000));
    assert.equal(
      (await repository.findOrderByReference(reference)).status,
      'paid'
    );

    const replay = await deliver(body(1, 50000));
    assert.equal(replay.body.duplicates, 1);
    assert.equal(
      (await repository.findOrderByReference(reference)).status,
      'paid'
    );

    const partial = await service.createOrder({ amount: 30000 });
    await deliver(body(2, 10000, partial.order.reference));
    const partialOrder = await repository.findOrderByReference(
      partial.order.reference
    );
    assert.equal(partialOrder.status, 'review');
    assert.equal(partialOrder.reviewRequired, true);
    assert.equal(partialOrder.reviewReason, 'PARTIAL_PAYMENT');

    const raced = await service.createOrder({ amount: 40000 });
    await Promise.all([
      deliver(body(3, 40000, raced.order.reference)),
      deliver(body(4, 40000, raced.order.reference)),
    ]);
    const racedOrder = await repository.findOrderByReference(
      raced.order.reference
    );
    assert.equal(racedOrder.status, 'paid');
    assert.equal(racedOrder.reviewRequired, true);
    const { rows: events } = await pool.query(
      'SELECT status FROM payment_events WHERE order_id = $1',
      [racedOrder.id]
    );
    assert.equal(events.length, 2);
    assert.equal(events.filter(event => event.status === 'applied').length, 1);

    const duplicate = await service.createOrder({ amount: 20000 });
    await deliver(body(5, 20000, duplicate.order.reference));
    await deliver(body(6, 20000, duplicate.order.reference));
    const duplicateOrder = await repository.findOrderByReference(
      duplicate.order.reference
    );
    assert.equal(duplicateOrder.status, 'paid');
    assert.equal(duplicateOrder.reviewRequired, true);
    assert.equal(duplicateOrder.reviewReason, 'DUPLICATE_PAYMENT');

    const cancelPaid = await service.resolveOrder({
      reference: duplicate.order.reference,
      decision: 'cancelled',
    });
    assert.equal(cancelPaid.ok, false);
    assert.equal(cancelPaid.code, 'ORDER_ALREADY_PAID');
    assert.equal(cancelPaid.statusCode, 409);

    const cleared = await service.resolveOrder({
      reference: duplicate.order.reference,
      decision: 'paid',
      note: 'Duplicate checked and refunded',
    });
    assert.equal(cleared.ok, true);
    assert.equal(cleared.order.status, 'paid');
    assert.equal(cleared.order.reviewRequired, false);
    assert.equal(
      (await repository.findOrderByReference(duplicate.order.reference))
        .reviewRequired,
      false
    );

    // Distinct webhook event IDs that reuse one bank transaction ID must not
    // fail with a unique-index error, and only one order may settle.
    const first = await service.createOrder({
      amount: 12000,
      provider: 'pay2s',
    });
    const second = await service.createOrder({
      amount: 13000,
      provider: 'pay2s',
    });
    const pay2sBody = (id, amount, note) =>
      JSON.stringify({
        transactions: [
          {
            id,
            transactionNumber: 'TXN-SHARED',
            accountNumber: 'P2S99999999',
            gateway: 'MB Bank',
            content: `${note} chuyen tien`,
            transferType: 'IN',
            transferAmount: amount,
          },
        ],
      });
    const pay2s = rawBody =>
      service.handleWebhook({
        provider: 'pay2s',
        headers: { authorization: 'Bearer pay2s-key' },
        rawBody,
      });

    const shared = await Promise.all([
      pay2s(pay2sBody(9001, 12000, first.order.reference)),
      pay2s(pay2sBody(9002, 13000, second.order.reference)),
    ]);
    assert.deepEqual(
      shared.map(result => result.statusCode),
      [200, 200]
    );
    const sharedOrders = await Promise.all([
      repository.findOrderByReference(first.order.reference),
      repository.findOrderByReference(second.order.reference),
    ]);
    assert.equal(sharedOrders.filter(item => item.status === 'paid').length, 1);
    const flagged = sharedOrders.find(item => item.status !== 'paid');
    assert.equal(flagged.reviewRequired, true);
    assert.ok(
      ['DUPLICATE_TRANSACTION', 'ORDER_ALREADY_SETTLED'].includes(
        flagged.reviewReason
      )
    );
    const { rows: sharedEvents } = await pool.query(
      `SELECT status FROM payment_events WHERE provider = 'pay2s'`
    );
    assert.equal(sharedEvents.length, 2);
    assert.equal(
      sharedEvents.filter(event => event.status === 'applied').length,
      1
    );

    // Amounts beyond the int4 range must still be recorded for review.
    const huge = await deliver(body(9100, 5_000_000_000, 'CT00000000000'));
    assert.equal(huge.statusCode, 200);
    const { rows: hugeEvents } = await pool.query(
      `SELECT amount, reason, order_id FROM payment_events
       WHERE provider = 'sepay' AND event_id = 'sepay:9100'`
    );
    assert.equal(hugeEvents.length, 1);
    assert.equal(String(hugeEvents[0].amount), '5000000000');
    assert.equal(hugeEvents[0].reason, 'UNKNOWN_REFERENCE');
    assert.equal(hugeEvents[0].order_id, null);

    const unmatched = await repository.listEvents({ status: 'review' });
    assert.ok(
      unmatched.some(
        event =>
          event.provider === 'sepay' &&
          event.eventId === 'sepay:9100' &&
          event.reference === null
      )
    );
    const reviewQueue = await repository.listOrders({ needsReview: true });
    assert.ok(
      reviewQueue.some(item => item.reference === partial.order.reference)
    );
  }
);

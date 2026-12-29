const test = require('node:test');
const assert = require('node:assert/strict');
const { createZaloBroadcastService } = require('./broadcast-service');

const id = '11111111-1111-4111-8111-111111111111';
const context = {
  actor: { platform: 'telegram', externalId: 'admin' },
  conversation: { externalId: 'source' },
};

const identity = {
  platform: 'telegram',
  actorId: 'admin',
  sourceChatId: 'source',
  sourceThreadId: '',
};

function harness({
  send,
  getMe,
  record,
  prepare,
  claim,
  cancel,
  env,
  client: useClient = true,
  onDiagnostic,
} = {}) {
  const sent = [],
    records = [],
    diagnostics = [],
    waits = [],
    prepared = [],
    cancels = [];
  let claimed = false,
    finished = false;
  const recipients = ['a', 'b'];
  const repository = {
    // Remembers what was stored, the way a saved draft would.
    prepare:
      prepare ||
      (async payload => {
        prepared.push(payload);
        return { id, total: 2 };
      }),
    claim:
      claim ||
      (async () => {
        if (claimed) return null;
        claimed = true;
        return { id, message: prepared.at(-1)?.message ?? 'Hello' };
      }),
    next: async () =>
      recipients.length ? { chatId: recipients.shift() } : null,
    record:
      record ||
      (async r => {
        records.push(r);
        return true;
      }),
    finish: async () => {
      finished = true;
    },
    status: async () => ({ id, status: finished ? 'finished' : 'sending' }),
    cancel:
      cancel ||
      (async payload => {
        cancels.push(payload);
        return true;
      }),
  };
  const client = {
    getMe: getMe || (async () => ({})),
    sendMessage: async (chatId, message) => {
      sent.push([chatId, message]);
      if (send) await send(chatId);
    },
  };
  const service = createZaloBroadcastService({
    repository,
    env: env || {},
    ...(useClient ? { client } : {}),
    wait: async ms => waits.push(ms),
    onDiagnostic: onDiagnostic || (d => diagnostics.push(d)),
  });
  return {
    service,
    repository,
    sent,
    records,
    diagnostics,
    waits,
    remaining: recipients,
    prepared,
    cancels,
  };
}

test('broadcast sends each recipient once, paces delivery and ignores repeated confirmation', async () => {
  const h = harness();
  await h.service.prepare('Hello', context);
  assert.equal(h.sent.length, 0);
  const results = await Promise.all([
    h.service.confirm(id, context),
    h.service.confirm(id, context),
  ]);
  assert.deepEqual(results.map(r => r.code).sort(), [
    'FINISHED',
    'UNAVAILABLE',
  ]);
  assert.deepEqual(h.sent, [
    ['a', 'Hello'],
    ['b', 'Hello'],
  ]);
  assert.ok(h.records.every(r => r.status === 'sent'));
  assert.ok(h.waits.every(ms => ms === 1000));
});

test('invalid or missing token cannot consume a draft or send to anyone', async () => {
  const error = Object.assign(new Error('sensitive token'), {
    name: 'ZaloApiError',
    statusCode: 200,
    errorCode: 401,
  });
  const invalid = harness({
    getMe: async () => {
      throw error;
    },
  });
  assert.equal(
    (await invalid.service.confirm(id, context)).code,
    'UNAUTHORIZED'
  );
  assert.equal(invalid.sent.length, 0);
  assert.doesNotMatch(JSON.stringify(invalid.diagnostics), /sensitive token/);
  const missing = harness({ client: false });
  assert.equal(
    (await missing.service.confirm(id, context)).code,
    'MISSING_TOKEN'
  );
  assert.equal(missing.sent.length, 0);
});

test('a recipient rejection does not hide successful deliveries to others', async () => {
  const h = harness({
    send: async chat => {
      if (chat === 'a')
        throw Object.assign(new Error('private error'), {
          name: 'ZaloApiError',
          statusCode: 403,
          errorCode: 403,
        });
    },
  });
  assert.equal((await h.service.confirm(id, context)).code, 'FINISHED');
  assert.deepEqual(
    h.records.map(r => r.status),
    ['failed', 'sent']
  );
});

test('rate limits and uncertain network results stop without automatic retries', async () => {
  for (const [error, category, status] of [
    [
      Object.assign(new Error('token-in-url'), {
        name: 'ZaloApiError',
        errorCode: 429,
        statusCode: 200,
      }),
      'RATE_LIMITED',
      'failed',
    ],
    [new TypeError('fetch failed secret-url'), 'NETWORK_ERROR', 'unknown'],
    ...[
      { statusCode: 503, errorCode: null },
      { statusCode: 200, errorCode: 500 },
      { statusCode: 200, errorCode: null },
    ].map(fields => [
      Object.assign(new Error('Unconfirmed response'), {
        name: 'ZaloApiError',
        ...fields,
      }),
      'NETWORK_ERROR',
      'unknown',
    ]),
  ]) {
    const h = harness({
      send: async () => {
        throw error;
      },
    });
    const result = await h.service.confirm(id, context);
    assert.equal(result.stopReason, category);
    assert.equal(h.sent.length, 1);
    assert.equal(h.remaining.length, 1);
    assert.equal(h.records[0].status, status);
    assert.doesNotMatch(
      JSON.stringify(h.diagnostics),
      /token-in-url|secret-url/
    );
    await h.service.confirm(id, context);
    assert.equal(h.sent.length, 1);
  }
});

test('a lost delivery receipt stops the batch instead of resending', async () => {
  const h = harness({
    record: async () => {
      throw new Error('DB unavailable');
    },
  });
  const result = await h.service.confirm(id, context);
  assert.equal(result.code, 'PROGRESS_UNAVAILABLE');
  assert.equal(result.id, id);
  assert.equal(h.sent.length, 1);
  await h.service.confirm(id, context);
  assert.equal(h.sent.length, 1);
});

test('broadcastNow sends to every subscriber and finishes cleanly', async () => {
  const h = harness();
  assert.equal(typeof h.service.broadcastNow, 'function');
  assert.ok(Object.isFrozen(h.service));

  const result = await h.service.broadcastNow('  Hello  ', context);

  assert.deepEqual(result, {
    code: 'FINISHED',
    stopReason: null,
    summary: { id, status: 'finished' },
  });
  assert.deepEqual(h.prepared, [{ ...identity, message: 'Hello' }]);
  assert.deepEqual(h.sent, [
    ['a', 'Hello'],
    ['b', 'Hello'],
  ]);
  assert.ok(h.records.every(r => r.status === 'sent'));
  assert.equal(h.cancels.length, 0);
  assert.deepEqual(h.diagnostics, []);
});

test('broadcastNow with no subscribers cancels the empty draft and sends nothing', async () => {
  let lookups = 0;
  const h = harness({
    prepare: async () => ({ id, total: 0 }),
    getMe: async () => {
      lookups += 1;
      return {};
    },
  });

  assert.deepEqual(await h.service.broadcastNow('Hello', context), {
    code: 'NO_SUBSCRIBERS',
    total: 0,
  });
  assert.deepEqual(h.cancels, [{ id, ...identity }]);
  assert.equal(lookups, 0);
  assert.equal(h.sent.length, 0);
  assert.equal(h.records.length, 0);
  assert.deepEqual(h.diagnostics, []);

  // Nothing was stored, so there is no draft to cancel.
  const unstored = harness({ prepare: async () => null });
  assert.deepEqual(await unstored.service.broadcastNow('Hello', context), {
    code: 'NO_SUBSCRIBERS',
    total: 0,
  });
  assert.equal(unstored.cancels.length, 0);
  assert.equal(unstored.sent.length, 0);

  // A cancel that fails must not turn the safe result into an exception.
  const stuck = harness({
    prepare: async () => ({ id, total: 0 }),
    cancel: async () => {
      throw new Error('cancel failed');
    },
  });
  assert.deepEqual(await stuck.service.broadcastNow('Hello', context), {
    code: 'NO_SUBSCRIBERS',
    total: 0,
  });
});

test('broadcastNow rejects an empty message before touching storage or Zalo', async () => {
  for (const message of ['', '   \n\t', null, undefined]) {
    const h = harness();

    assert.deepEqual(await h.service.broadcastNow(message, context), {
      code: 'EMPTY_MESSAGE',
    });
    assert.equal(h.prepared.length, 0);
    assert.equal(h.sent.length, 0);
    assert.equal(h.cancels.length, 0);
    assert.deepEqual(h.diagnostics, []);
  }
});

test('broadcastNow cuts a message over 2000 characters to a length Zalo accepts', async () => {
  // A message already at the limit is left alone.
  const exact = 'x'.repeat(2000);
  const kept = harness();
  assert.equal(
    (await kept.service.broadcastNow(`  ${exact}  `, context)).code,
    'FINISHED'
  );
  assert.equal(kept.prepared[0].message, exact);

  const long = 'x'.repeat(2400);
  const cut = harness();
  assert.equal(
    (await cut.service.broadcastNow(long, context)).code,
    'FINISHED'
  );
  const shortened = cut.prepared[0].message;
  assert.equal(shortened, `${long.slice(0, 1999)}…`);
  assert.equal(shortened.length, 2000);
  assert.deepEqual(
    cut.sent.map(([, text]) => text.length),
    [2000, 2000]
  );
});

test('broadcastNow never cuts an emoji in half', async () => {
  // This emoji takes two units, and the limit falls between them.
  const split = `${'x'.repeat(1998)}📣${'y'.repeat(99)}`;
  const h = harness();
  await h.service.broadcastNow(split, context);
  const shortened = h.prepared[0].message;

  assert.equal(shortened, `${'x'.repeat(1998)}…`);
  assert.ok(shortened.length <= 2000);
  // Neither half of an emoji is left on its own.
  assert.doesNotMatch(
    shortened,
    /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/
  );

  // An emoji that sits wholly before the limit is kept.
  const whole = `${'x'.repeat(1997)}📣${'y'.repeat(99)}`;
  const kept = harness();
  await kept.service.broadcastNow(whole, context);
  assert.equal(kept.prepared[0].message, `${'x'.repeat(1997)}📣…`);
  assert.equal(kept.prepared[0].message.length, 2000);
});

test('broadcastNow reports a failed prepare safely and logs no sensitive detail', async () => {
  const secret = 'postgres://admin:secret-password@db.internal/chiateam';
  const failing = {
    prepare: async () => {
      throw new Error(secret);
    },
  };
  const h = harness(failing);

  assert.deepEqual(
    await h.service.broadcastNow('Private fee breakdown', context),
    { code: 'STORAGE_ERROR' }
  );
  assert.equal(h.sent.length, 0);
  assert.equal(h.cancels.length, 0);
  assert.deepEqual(h.diagnostics, [
    { operation: 'autopost_prepare', code: 'STORAGE_ERROR' },
  ]);
  assert.doesNotMatch(
    JSON.stringify(h.diagnostics),
    /secret-password|db\.internal|Private fee breakdown/
  );

  // A broken log sink must not turn the safe result into an exception.
  const brokenSink = harness({
    ...failing,
    onDiagnostic: () => {
      throw new Error('log sink down');
    },
  });
  assert.deepEqual(
    await brokenSink.service.broadcastNow('Private fee breakdown', context),
    { code: 'STORAGE_ERROR' }
  );
});

test('broadcastNow reports a failed draft claim without throwing', async () => {
  const h = harness({
    claim: async () => {
      throw new Error('database offline secret');
    },
  });

  assert.deepEqual(await h.service.broadcastNow('Hello', context), {
    code: 'STORAGE_ERROR',
  });
  assert.equal(h.sent.length, 0);
  assert.deepEqual(h.diagnostics, [
    { operation: 'autopost_confirm', code: 'STORAGE_ERROR' },
  ]);
  assert.doesNotMatch(JSON.stringify(h.diagnostics), /secret/);
});

test('broadcastNow returns the Zalo failure code, cancels the unused draft, and sends nothing', async () => {
  const unauthorized = harness({
    getMe: async () => {
      throw Object.assign(new Error('token-in-error'), {
        name: 'ZaloApiError',
        statusCode: 200,
        errorCode: 401,
      });
    },
  });

  assert.deepEqual(await unauthorized.service.broadcastNow('Hello', context), {
    code: 'UNAUTHORIZED',
  });
  assert.equal(unauthorized.sent.length, 0);
  assert.equal(unauthorized.cancels.length, 1);
  assert.deepEqual(unauthorized.diagnostics, [
    { operation: 'preflight', code: 'UNAUTHORIZED' },
  ]);
  assert.doesNotMatch(
    JSON.stringify(unauthorized.diagnostics),
    /token-in-error/
  );

  const missingToken = harness({ client: false });
  assert.deepEqual(await missingToken.service.broadcastNow('Hello', context), {
    code: 'MISSING_TOKEN',
  });
  assert.equal(missingToken.sent.length, 0);
  assert.equal(missingToken.cancels.length, 1);

  assert.deepEqual(
    await missingToken.service.broadcastNow(Object.create(null), context),
    { code: 'EMPTY_MESSAGE' }
  );
});

const test = require('node:test');
const assert = require('node:assert/strict');

const { createApiStateRepository } = require('./api-state-repository');

test('API repository loads only requested state', async () => {
  const repository = createApiStateRepository({
    read: async () => ({
      bench: [['1', { name: 'Nghia' }]],
      teamA: [],
      tiensan: 100000,
    }),
    write: async state => state,
  });

  const state = await repository.load(['bench', 'tiensan']);

  assert.deepEqual(state, {
    bench: [['1', { name: 'Nghia' }]],
    tiensan: 100000,
  });
  assert.equal('teamA' in state, false);
});

test('API repository merges changes into the latest storage snapshot', async () => {
  const current = {
    bench: [],
    teamA: [['1', { name: 'Minh' }]],
    tiensan: 100000,
    lastUpdated: 'old-value',
  };
  let written = null;
  let synchronized = null;
  const repository = createApiStateRepository({
    read: async () => current,
    write: async state => {
      written = state;
      return { ...state, lastUpdated: 'new-value' };
    },
    afterSave: async saved => {
      synchronized = saved;
    },
  });

  const saved = await repository.save({
    bench: [['2', { name: 'Nghia' }]],
  });

  assert.deepEqual(written, {
    ...current,
    bench: [['2', { name: 'Nghia' }]],
  });
  assert.equal(saved.lastUpdated, 'new-value');
  assert.deepEqual(synchronized, saved);
});

test('API repository forwards the abort signal to storage reads', async () => {
  const controller = new AbortController();
  let received = null;
  const repository = createApiStateRepository({
    read: async options => {
      received = options;
      return { activeVote: null };
    },
    write: async state => state,
  });

  await repository.load(['activeVote'], { signal: controller.signal });

  assert.equal(received.signal, controller.signal);
});

test('API repository sends the poll guard and vote patch, and maps HTTP 409', async () => {
  let written = null;
  const repository = createApiStateRepository({
    read: async () => ({
      activeVote: { id: 'poll-1', votes: {} },
    }),
    write: async state => {
      written = state;
      throw Object.assign(new Error('conflict'), { statusCode: 409 });
    },
  });

  await assert.rejects(
    repository.save(
      { activeVote: { id: 'poll-1', votes: {} } },
      {
        expectedActiveVoteId: 'poll-1',
        vote: { key: 'zalo:user-1', value: { choice: '1' } },
      }
    ),
    error => error.code === 'STATE_CONFLICT'
  );

  assert.equal(written.expectedActiveVoteId, 'poll-1');
  assert.deepEqual(written.vote, {
    key: 'zalo:user-1',
    value: { choice: '1' },
  });
});

test('API repository sends a guarded question patch', async () => {
  let written = null;
  const repository = createApiStateRepository({
    read: async () => ({ activeVote: { id: 'poll-1', votes: {} } }),
    write: async state => {
      written = state;
      return state;
    },
  });
  await repository.save(
    { activeVote: { id: 'poll-1', question: 'New question', votes: {} } },
    { expectedActiveVoteId: 'poll-1', question: 'New question' }
  );

  assert.equal(written.expectedActiveVoteId, 'poll-1');
  assert.equal(written.question, 'New question');
});

test('API repository forwards a field-level voter patch', async () => {
  let written = null;
  const repository = createApiStateRepository({
    read: async () => ({ activeVote: { id: 'poll-1', votes: {} } }),
    write: async state => {
      written = state;
      return state;
    },
  });
  const vote = {
    key: 'telegram:1',
    patch: { name: 'New name' },
  };

  await repository.save(
    { activeVote: { id: 'poll-1', votes: {} } },
    { expectedActiveVoteId: 'poll-1', vote }
  );

  assert.deepEqual(written.vote, vote);
});

test('API repository preserves payment sessions on ordinary saves and clears only on reset', async () => {
  const current = {
    bench: [],
    paymentSession: { id: 'pay-1', sessionId: 'abc123' },
  };
  const writes = [];
  const repository = createApiStateRepository({
    read: async () => current,
    write: async state => {
      writes.push(state);
      return state;
    },
  });

  await repository.save({ bench: [['1', { name: 'Nghia' }]] });
  await repository.save({ paymentSession: null });

  assert.equal('paymentSession' in writes[0], false);
  assert.equal(writes[0].clearPaymentSession, undefined);
  assert.equal(writes[1].clearPaymentSession, true);
  assert.equal('paymentSession' in writes[1], false);
});

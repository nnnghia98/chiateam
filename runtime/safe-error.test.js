const test = require('node:test');
const assert = require('node:assert/strict');

const { safeError } = require('./safe-error');

test('safeError exposes only known codes and never the original message', () => {
  const known = Object.assign(new Error('token=secret'), {
    code: 'DATABASE_NOT_CONFIGURED',
  });
  const unknown = Object.assign(
    new Error('https://secret.example?token=leak'),
    {
      code: 'PROVIDER_TOKEN',
    }
  );

  assert.deepEqual(safeError(known), {
    code: 'DATABASE_NOT_CONFIGURED',
    message: 'DATABASE_NOT_CONFIGURED',
  });
  assert.deepEqual(safeError(unknown), {
    code: 'START_FAILED',
    message: 'START_FAILED',
  });
  assert.equal(JSON.stringify(safeError(unknown)).includes('leak'), false);
});

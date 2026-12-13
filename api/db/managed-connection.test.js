const test = require('node:test');
const assert = require('node:assert/strict');

const {
  managedConnectionOptions,
  managedPoolOptions,
} = require('./managed-connection');

test('production connections verify TLS unless the URL supplies sslmode', () => {
  const production = managedConnectionOptions(
    'postgresql://user:pass@db.example/app',
    { NODE_ENV: 'production' }
  );
  assert.deepEqual(production, {
    connectionString: 'postgresql://user:pass@db.example/app',
    ssl: { rejectUnauthorized: true },
  });

  const explicit = managedConnectionOptions(
    'postgresql://user:pass@db.example/app?sslmode=no-verify',
    { NODE_ENV: 'production' }
  );
  assert.equal(
    explicit.connectionString,
    'postgresql://user:pass@db.example/app?sslmode=no-verify'
  );
  assert.deepEqual(explicit.ssl, { rejectUnauthorized: true });
});

test('development connections keep pg defaults and pool extras are preserved', () => {
  assert.deepEqual(
    managedConnectionOptions('postgresql://localhost/app', {
      NODE_ENV: 'development',
    }),
    { connectionString: 'postgresql://localhost/app' }
  );

  assert.deepEqual(
    managedPoolOptions(
      'postgresql://localhost/app',
      { NODE_ENV: 'production' },
      { statement_timeout: 2000, connectionTimeoutMillis: 5000 }
    ),
    {
      connectionString: 'postgresql://localhost/app',
      ssl: { rejectUnauthorized: true },
      statement_timeout: 2000,
      connectionTimeoutMillis: 5000,
    }
  );
});

// A URL sslmode option remains authoritative in pg. Otherwise production
// connections require TLS with normal certificate validation.
function managedConnectionOptions(connectionString, env = process.env) {
  return {
    connectionString,
    ...(env.NODE_ENV === 'production'
      ? { ssl: { rejectUnauthorized: true } }
      : {}),
  };
}

function managedPoolOptions(connectionString, env = process.env, extra = {}) {
  return {
    ...managedConnectionOptions(connectionString, env),
    ...extra,
  };
}
module.exports = { managedConnectionOptions, managedPoolOptions };

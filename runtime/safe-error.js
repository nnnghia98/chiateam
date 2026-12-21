const SAFE_ERROR_CODES = new Set(['DATABASE_NOT_CONFIGURED', 'STATE_CONFLICT']);

function safeError(error) {
  const candidate = error?.code;
  const code = SAFE_ERROR_CODES.has(candidate) ? candidate : 'START_FAILED';
  return { code, message: code };
}

module.exports = { safeError };

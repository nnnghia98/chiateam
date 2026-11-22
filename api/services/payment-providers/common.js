const { createHmac, timingSafeEqual } = require('node:crypto');

function safeEqual(received, expected) {
  if (typeof received !== 'string' || typeof expected !== 'string') {
    return false;
  }
  const left = Buffer.from(received, 'utf8');
  const right = Buffer.from(expected, 'utf8');
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

function headerValue(headers, name) {
  if (!headers) return '';
  const direct = headers[name];
  if (typeof direct === 'string') return direct;
  if (Array.isArray(direct)) return direct[0] || '';
  const found = Object.keys(headers).find(
    key => key.toLowerCase() === name.toLowerCase()
  );
  const value = found ? headers[found] : '';
  return Array.isArray(value) ? value[0] || '' : String(value || '');
}

function bearerToken(headers) {
  const authorization = headerValue(headers, 'authorization').trim();
  const match = /^Bearer\s+(\S+)$/i.exec(authorization);
  return match ? match[1] : '';
}

function hmacHex(secret, text) {
  return createHmac('sha256', secret).update(text, 'utf8').digest('hex');
}

const REFERENCE_PATTERN = /(?<![A-Z0-9])CT[0-9]{11}(?![A-Z0-9])/g;

function extractReferences(...texts) {
  const found = new Set();
  for (const text of texts) {
    if (typeof text !== 'string' || !text) continue;
    const upper = text.toUpperCase();
    for (const match of upper.match(REFERENCE_PATTERN) || []) found.add(match);
  }
  return [...found];
}

function normalizeAccountNumber(value) {
  return String(value ?? '')
    .trim()
    .toUpperCase();
}

module.exports = {
  safeEqual,
  headerValue,
  bearerToken,
  hmacHex,
  extractReferences,
  normalizeAccountNumber,
};

const {
  safeEqual,
  headerValue,
  hmacHex,
  extractReferences,
  normalizeAccountNumber,
} = require('./common');

const SIGNATURE_TOLERANCE_SECONDS = 300;

function toVietnamDate(value) {
  const text = String(value ?? '').trim();
  if (!/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}$/.test(text)) return null;
  return `${text.replace(' ', 'T')}+07:00`;
}

function createSepayProvider({
  apiKey = '',
  signatureSecret = '',
  now = () => Date.now(),
} = {}) {
  const enabled = Boolean(apiKey || signatureSecret);

  function verify({ headers, rawBody }) {
    if (signatureSecret) {
      const signature = headerValue(headers, 'x-sepay-signature');
      const timestamp = headerValue(headers, 'x-sepay-timestamp');
      const seconds = Number(timestamp);
      if (!signature.startsWith('sha256=') || !Number.isFinite(seconds)) {
        return { ok: false, code: 'UNAUTHORIZED' };
      }
      if (
        Math.abs(Math.floor(now() / 1000) - seconds) >
        SIGNATURE_TOLERANCE_SECONDS
      ) {
        return { ok: false, code: 'UNAUTHORIZED' };
      }
      const expected = `sha256=${hmacHex(
        signatureSecret,
        `${timestamp}.${rawBody}`
      )}`;
      return safeEqual(signature.toLowerCase(), expected)
        ? { ok: true }
        : { ok: false, code: 'UNAUTHORIZED' };
    }

    const match = /^Apikey\s+(\S+)$/i.exec(
      headerValue(headers, 'authorization').trim()
    );
    if (!match || !safeEqual(match[1], apiKey)) {
      return { ok: false, code: 'UNAUTHORIZED' };
    }
    return { ok: true };
  }

  function parse({ body }) {
    if (!body || typeof body !== 'object') {
      return { ok: false, code: 'INVALID_PAYLOAD' };
    }
    const transactionId = body.id ?? body.referenceCode;
    const amount = Number(body.transferAmount);
    if (transactionId == null || !Number.isSafeInteger(amount) || amount <= 0) {
      return { ok: false, code: 'INVALID_PAYLOAD' };
    }
    const direction =
      String(body.transferType ?? '').toLowerCase() === 'in' ? 'in' : 'out';

    return {
      ok: true,
      transactions: [
        {
          eventId: `sepay:${transactionId}`,
          transactionId: String(transactionId),
          direction,
          amount,
          accountNumber: normalizeAccountNumber(body.accountNumber),
          bankHint: body.gateway ? String(body.gateway).trim() : null,
          references: extractReferences(
            body.code,
            body.content,
            body.description
          ),
          occurredAt: toVietnamDate(body.transactionDate),
          raw: body,
        },
      ],
    };
  }

  return { name: 'sepay', enabled, verify, parse, supportsLink: false };
}

module.exports = { createSepayProvider, toVietnamDate };

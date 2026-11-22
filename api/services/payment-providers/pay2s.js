const {
  safeEqual,
  bearerToken,
  extractReferences,
  normalizeAccountNumber,
} = require('./common');

function toVietnamDate(value) {
  const text = String(value ?? '').trim();
  if (!/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}$/.test(text)) return null;
  return `${text.replace(' ', 'T')}+07:00`;
}

function createPay2sProvider({ token = '' } = {}) {
  const enabled = Boolean(token);

  function verify({ headers }) {
    const received = bearerToken(headers);
    return received && safeEqual(received, token)
      ? { ok: true }
      : { ok: false, code: 'UNAUTHORIZED' };
  }

  function parse({ body }) {
    const list =
      body && Array.isArray(body.transactions) ? body.transactions : null;
    if (!list) return { ok: false, code: 'INVALID_PAYLOAD' };

    const transactions = [];
    for (const item of list) {
      if (!item || typeof item !== 'object') {
        return { ok: false, code: 'INVALID_PAYLOAD' };
      }
      const transactionId = item.id ?? item.transactionNumber;
      const amount = Number(item.transferAmount);
      if (
        transactionId == null ||
        !Number.isSafeInteger(amount) ||
        amount <= 0
      ) {
        return { ok: false, code: 'INVALID_PAYLOAD' };
      }
      const direction =
        String(item.transferType ?? '').toUpperCase() === 'IN' ? 'in' : 'out';

      transactions.push({
        eventId: `pay2s:${transactionId}`,
        transactionId: String(item.transactionNumber ?? transactionId),
        direction,
        amount,
        accountNumber: normalizeAccountNumber(item.accountNumber),
        bankHint: item.gateway ? String(item.gateway).trim() : null,
        references: extractReferences(item.content, item.paymentCode),
        occurredAt: toVietnamDate(item.transactionDate),
        raw: item,
      });
    }

    return { ok: true, transactions };
  }

  return { name: 'pay2s', enabled, verify, parse, supportsLink: false };
}

module.exports = { createPay2sProvider };

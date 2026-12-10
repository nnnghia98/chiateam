const OUTGOING_PATTERN =
  /(?:ghi\s*n[oơ]|tr[uừ]\s*ti[eề]n|chuy[eể]n\s*[đd]i|outgoing|debit)/i;
const MEMO_PATTERN =
  /(?:n[oộ]i\s*dung|noi\s*dung|content|memo|nd)\s*:\s*([^\n|]+)/i;
const AMOUNT_PATTERN =
  /([+-])\s*((?:\d{1,3}(?:[.,]\d{3})+|\d{4,}))\s*(?:vnd|[đd]|dong)?/i;
const PREFIX_AMOUNT_PATTERN =
  /(?:ps|gd)\s*:\s*([+-])?\s*((?:\d{1,3}(?:[.,]\d{3})+|\d{4,}))/i;

function normalizeAmount(raw) {
  const digits = String(raw ?? '').replace(/[.,\s]/g, '');

  if (!/^\d+$/.test(digits)) {
    return null;
  }

  const amount = Number(digits);
  return Number.isSafeInteger(amount) && amount > 0 ? amount : null;
}

function extractAmount(text, structuredAmount) {
  if (structuredAmount != null && structuredAmount !== '') {
    const numeric = Number(structuredAmount);
    if (!Number.isSafeInteger(numeric) || numeric === 0) {
      return null;
    }
    return { amount: Math.abs(numeric), outgoing: numeric < 0 };
  }

  const signed = text.match(AMOUNT_PATTERN);
  if (signed) {
    const amount = normalizeAmount(signed[2]);
    return amount ? { amount, outgoing: signed[1] === '-' } : null;
  }

  const prefixed = text.match(PREFIX_AMOUNT_PATTERN);
  if (prefixed) {
    const amount = normalizeAmount(prefixed[2]);
    return amount ? { amount, outgoing: prefixed[1] === '-' } : null;
  }

  if (OUTGOING_PATTERN.test(text)) {
    const unsigned = text.match(
      /((?:\d{1,3}(?:[.,]\d{3})+|\d{4,}))\s*(?:vnd|[đd]|dong)?/i
    );
    const amount = unsigned ? normalizeAmount(unsigned[1]) : null;
    return amount ? { amount, outgoing: true } : null;
  }

  return null;
}

function extractMemo(text, structuredContent) {
  if (structuredContent != null && String(structuredContent).trim()) {
    return String(structuredContent).trim();
  }

  const explicit = text.match(MEMO_PATTERN);
  if (explicit?.[1]?.trim()) {
    return explicit[1].trim();
  }

  return text
    .replace(AMOUNT_PATTERN, ' ')
    .replace(PREFIX_AMOUNT_PATTERN, ' ')
    .replace(/^(?:ps|gd|nd)\s*:\s*/i, '')
    .replace(/\b(?:vnd|dong|[đd])\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s:|,-]+|[\s:|,-]+$/g, '')
    .trim();
}

function parseBankNotification(input = {}) {
  const text =
    typeof input.text === 'string'
      ? input.text.trim()
      : typeof input.message === 'string'
        ? input.message.trim()
        : typeof input.body === 'string'
          ? input.body.trim()
          : typeof input.notification === 'string'
            ? input.notification.trim()
            : '';
  const structuredContent =
    typeof input.content === 'string' ? input.content : null;

  if (!text && !structuredContent && input.amount == null) {
    return { ok: false, code: 'EMPTY_NOTIFICATION' };
  }

  const extracted = extractAmount(text, input.amount);
  if (!extracted) {
    return { ok: false, code: 'AMOUNT_NOT_FOUND' };
  }

  if (extracted.outgoing || OUTGOING_PATTERN.test(text)) {
    return { ok: true, ignored: true, direction: 'outgoing' };
  }

  const memo = extractMemo(text, structuredContent);
  if (!memo) {
    return { ok: false, code: 'MEMO_NOT_FOUND' };
  }

  return {
    ok: true,
    ignored: false,
    direction: 'incoming',
    amount: extracted.amount,
    memo,
    rawText: text,
  };
}

module.exports = {
  extractMemo,
  normalizeAmount,
  parseBankNotification,
};

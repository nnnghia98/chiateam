const {
  safeEqual,
  hmacHex,
  extractReferences,
  normalizeAccountNumber,
} = require('./common');

const PAYOS_API_URL = 'https://api-merchant.payos.vn/v2/payment-requests';
const DEFAULT_DESCRIPTION_LIMIT = 9;

function signatureValue(value) {
  if (value == null) return '';
  if (Array.isArray(value) || typeof value === 'object') {
    return JSON.stringify(value);
  }
  return String(value);
}

function signData(data, checksumKey) {
  const text = Object.keys(data)
    .sort()
    .map(key => `${key}=${signatureValue(data[key])}`)
    .join('&');
  return hmacHex(checksumKey, text);
}

function shortDescription(reference, limit) {
  const digits = String(reference ?? '').replace(/^CT/, '');
  return `CT${digits.slice(-7)}`.slice(0, limit);
}

function parsePayosDate(value) {
  const text = String(value ?? '').trim();
  if (!/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}$/.test(text)) return null;
  return `${text.replace(' ', 'T')}+07:00`;
}

function createPayosProvider({
  clientId = '',
  apiKey = '',
  checksumKey = '',
  returnUrl = '',
  cancelUrl = '',
  descriptionLimit = DEFAULT_DESCRIPTION_LIMIT,
  fetchImpl = globalThis.fetch,
} = {}) {
  const enabled = Boolean(clientId && apiKey && checksumKey);
  const limit =
    Number.isInteger(descriptionLimit) &&
    descriptionLimit > 0 &&
    descriptionLimit <= 25
      ? descriptionLimit
      : DEFAULT_DESCRIPTION_LIMIT;

  function verify({ body }) {
    if (!checksumKey || !body || typeof body !== 'object') {
      return { ok: false, code: 'UNAUTHORIZED' };
    }
    const data = body.data;
    const signature = body.signature;
    if (!data || typeof data !== 'object' || typeof signature !== 'string') {
      return { ok: false, code: 'INVALID_PAYLOAD' };
    }
    const expected = signData(data, checksumKey);
    return safeEqual(signature.toLowerCase(), expected)
      ? { ok: true }
      : { ok: false, code: 'UNAUTHORIZED' };
  }

  function parse({ body }) {
    const data = body?.data;
    if (!data || typeof data !== 'object') {
      return { ok: false, code: 'INVALID_PAYLOAD' };
    }
    if (data.code !== '00') {
      return { ok: true, transactions: [] };
    }

    const amount = Number(data.amount);
    const orderCode = Number(data.orderCode);
    if (!Number.isSafeInteger(amount) || amount <= 0) {
      return { ok: false, code: 'INVALID_PAYLOAD' };
    }

    const references = extractReferences(data.description);
    if (Number.isSafeInteger(orderCode) && orderCode > 0) {
      references.push(`CT${String(orderCode).padStart(11, '0')}`);
    }

    const eventId =
      data.reference ||
      `${data.paymentLinkId || 'link'}:${data.transactionDateTime || ''}`;

    return {
      ok: true,
      transactions: [
        {
          eventId: `payos:${eventId}`,
          transactionId: String(data.reference || eventId),
          direction: 'in',
          amount,
          accountNumber: normalizeAccountNumber(
            data.accountNumber || data.virtualAccountNumber
          ),
          bankHint: null,
          references: [...new Set(references)],
          occurredAt: parsePayosDate(data.transactionDateTime),
          raw: body,
        },
      ],
    };
  }

  async function createPaymentLink({ order, account, description }) {
    if (!enabled) throw new Error('PAYOS_NOT_CONFIGURED');
    if (typeof fetchImpl !== 'function') throw new Error('FETCH_UNAVAILABLE');
    if (!returnUrl || !cancelUrl) {
      throw new Error('PAYOS_REDIRECTS_NOT_CONFIGURED');
    }
    if (!account) throw new Error('PAYMENT_ACCOUNT_REQUIRED');

    const orderCode = Number(String(order.reference).slice(2));
    if (!Number.isSafeInteger(orderCode) || orderCode <= 0) {
      throw new Error('PAYOS_INVALID_ORDER_CODE');
    }
    const text =
      String(description ?? '')
        .slice(0, limit)
        .trim() || shortDescription(order.reference, limit);
    const payload = {
      orderCode,
      amount: order.amount,
      description: text,
      items: [{ name: 'ChiaTeam', quantity: 1, price: order.amount }],
      cancelUrl,
      returnUrl,
    };
    payload.signature = signData(
      {
        amount: payload.amount,
        cancelUrl: payload.cancelUrl,
        description: payload.description,
        orderCode: payload.orderCode,
        returnUrl: payload.returnUrl,
      },
      checksumKey
    );

    const response = await fetchImpl(PAYOS_API_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-client-id': clientId,
        'x-api-key': apiKey,
      },
      body: JSON.stringify(payload),
    });
    const result = await response.json().catch(() => null);
    const data = result?.data;
    const validTarget =
      response.ok &&
      result?.code === '00' &&
      data &&
      typeof data.checkoutUrl === 'string' &&
      Number(data.orderCode) === orderCode &&
      Number(data.amount) === Number(order.amount) &&
      normalizeAccountNumber(data.bin) ===
        normalizeAccountNumber(account.bankBin) &&
      normalizeAccountNumber(data.accountNumber) ===
        normalizeAccountNumber(account.accountNumber);

    if (!validTarget) throw new Error('PAYOS_TARGET_MISMATCH');
    if (typeof result.signature !== 'string' || !result.signature) {
      throw new Error('PAYOS_TARGET_UNVERIFIED');
    }
    const expected = signData(data, checksumKey);
    if (!safeEqual(result.signature.toLowerCase(), expected)) {
      throw new Error('PAYOS_TARGET_MISMATCH');
    }

    return {
      paymentLink: data.checkoutUrl,
      qrPayload: data.qrCode || null,
    };
  }

  return {
    name: 'payos',
    enabled,
    verify,
    parse,
    supportsLink: true,
    createPaymentLink,
    descriptionLimit: limit,
  };
}

module.exports = { createPayosProvider, signData, shortDescription };

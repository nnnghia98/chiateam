const { requestJson } = require('./api-client');

function createPaymentClient({ request = requestJson } = {}) {
  if (typeof request !== 'function') {
    throw new TypeError('Payment client requires a request function.');
  }

  async function call(body) {
    try {
      return await request('/api/payment-session', {
        method: 'POST',
        body,
      });
    } catch (error) {
      if (error.statusCode >= 400 && error.statusCode < 500) {
        return {
          ok: false,
          error: error.responseBody?.error || 'PAYMENT_ACTION_FAILED',
          data: error.responseBody?.data || null,
        };
      }
      throw error;
    }
  }

  return {
    async getSession() {
      const response = await request('/api/payment-session', {
        method: 'GET',
      });
      return response?.session ?? null;
    },
    async start({ chatId, threadId, sessionId } = {}) {
      return call({ action: 'start', chatId, threadId, sessionId });
    },
    async qr({ rosterFingerprint, playerKey, sessionId }) {
      return call({
        action: 'qr',
        rosterFingerprint,
        playerKey,
        sessionId,
      });
    },
    async zaloQr({
      zaloUserId,
      zaloDisplayName,
      target = null,
      uploadPhoto = true,
    }) {
      return call({
        action: 'zalo-qr',
        zaloUserId,
        zaloDisplayName,
        ...(target ? { target } : {}),
        uploadPhoto,
      });
    },
    async mark(sessionId, playerKey, paid) {
      return call({ action: 'mark', sessionId, playerKey, paid });
    },
    async assign(sessionId, reviewId, playerKey) {
      return call({ action: 'assign', sessionId, reviewId, playerKey });
    },
    async dismiss(sessionId, reviewId) {
      return call({ action: 'dismiss', sessionId, reviewId });
    },
    async post(sessionId) {
      return call({ action: 'post', sessionId });
    },
    async complete(sessionId) {
      return call({ action: 'complete', sessionId });
    },
  };
}

module.exports = {
  createPaymentClient,
};

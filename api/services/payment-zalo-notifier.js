const { createZaloBotClient } = require('../../platforms/zalo/client');
const { splitZaloText } = require('../../platforms/zalo/formatter');
const {
  paymentProgress,
} = require('../../core/use-cases/management/payment-session');

const DEFAULT_TIMEOUT_MS = 5000;

function requireChatId(value) {
  const chatId = value == null ? '' : String(value).trim();
  return chatId || null;
}

function buildPaymentText({ session, player, amount, excess = 0 }) {
  const progress = paymentProgress(session);
  const paid = Number(amount);
  const transferAmount = Number.isFinite(paid) ? paid : 0;
  const expected = Number(player?.expectedAmount);
  const paidAmount = Number(player?.paidAmount);
  const remaining =
    Number.isFinite(expected) && Number.isFinite(paidAmount)
      ? Math.max(expected - paidAmount, 0)
      : 0;
  const overpaid = Number(excess);

  let text =
    `✅ ${player?.name || 'Người chơi'} đã đóng ` +
    `${transferAmount.toLocaleString('vi-VN')} VND ` +
    `(${progress.paid}/${progress.total})`;

  if (player?.status === 'partial') {
    text += `\nCòn thiếu: ${remaining.toLocaleString('vi-VN')} VND`;
  } else if (Number.isFinite(overpaid) && overpaid > 0) {
    text += `\nThừa: ${overpaid.toLocaleString('vi-VN')} VND`;
  }

  return text;
}

function withTimeout(promise, milliseconds) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const error = new Error('ZALO_TIMEOUT');
      error.code = 'ZALO_TIMEOUT';
      reject(error);
    }, milliseconds);
  });

  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function createPaymentZaloNotifier({
  env = process.env,
  createClient = createZaloBotClient,
  logger = console,
  timeoutMs = Number(env.PAYMENT_ZALO_TIMEOUT_MS || DEFAULT_TIMEOUT_MS),
} = {}) {
  if (typeof createClient !== 'function') {
    throw new TypeError('Payment Zalo notifier requires a client factory.');
  }

  const token = String(env.ZALO_BOT_TOKEN || '').trim();
  const requestTimeoutMs =
    Number.isFinite(timeoutMs) && timeoutMs > 0
      ? timeoutMs
      : DEFAULT_TIMEOUT_MS;
  let client = null;

  function getClient() {
    if (!token) return null;
    if (!client) {
      client = createClient({ token });
      if (!client || typeof client.sendMessage !== 'function') {
        client = null;
        throw new TypeError(
          'Payment Zalo notifier client must expose sendMessage.'
        );
      }
    }
    return client;
  }

  async function notifyPayment({ session, player, amount, excess = 0 } = {}) {
    const chatId = requireChatId(player?.zaloChatId);
    const zaloUserId = requireChatId(player?.zaloUserId);

    // Only a player linked through a trusted Zalo user ID may receive a DM.
    if (!chatId || !zaloUserId) {
      return { sent: false, reason: 'NO_ZALO_CHAT' };
    }

    let activeClient;
    try {
      activeClient = getClient();
    } catch (error) {
      logger.warn('[payments] Zalo payment notice unavailable:', error.message);
      return { sent: false, reason: 'CLIENT_UNAVAILABLE' };
    }

    if (!activeClient) {
      logger.warn('[payments] ZALO_BOT_TOKEN is not configured.');
      return { sent: false, reason: 'NO_TOKEN' };
    }

    const text = buildPaymentText({ session, player, amount, excess });
    const results = [];

    try {
      for (const chunk of splitZaloText(text)) {
        results.push(
          await withTimeout(
            activeClient.sendMessage(chatId, chunk),
            requestTimeoutMs
          )
        );
      }
      return { sent: true, results };
    } catch (error) {
      logger.warn(
        '[payments] Zalo payment notice failed:',
        error?.message || 'unknown error'
      );
      return {
        sent: false,
        reason: error?.code === 'ZALO_TIMEOUT' ? 'TIMEOUT' : 'SEND_FAILED',
      };
    }
  }

  return Object.freeze({
    buildPaymentText,
    notifyPayment,
  });
}

module.exports = {
  createPaymentZaloNotifier,
};

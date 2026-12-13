const {
  createTelegramChannelConfig,
  resolveTelegramDestination,
} = require('../../platforms/telegram/channel-routing');
const {
  buildPaymentChecklistText,
  paymentProgress,
} = require('../../core/use-cases/management/payment-session');

function createPaymentTelegramNotifier({
  env = process.env,
  fetchImpl = globalThis.fetch,
  logger = console,
  timeoutMs = Number(env.PAYMENT_TELEGRAM_TIMEOUT_MS || 5000),
} = {}) {
  if (typeof fetchImpl !== 'function') {
    throw new TypeError('Payment Telegram notifier requires fetch.');
  }

  const token = String(env.TELEGRAM_BOT_TOKEN || '').trim();
  const requestTimeoutMs =
    Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 5000;
  const channelConfig = createTelegramChannelConfig(env);

  function resolveDestination(session) {
    if (session?.chatId) {
      return {
        chatId: String(session.chatId),
        threadId: session.threadId == null ? null : String(session.threadId),
      };
    }

    return resolveTelegramDestination(
      channelConfig,
      {
        conversation: { externalId: channelConfig.chatId || '', type: 'group' },
        command: 'thanhtoan',
      },
      'announcement'
    );
  }

  async function call(method, payload) {
    if (!token) {
      logger.warn('[payments] TELEGRAM_BOT_TOKEN is not configured.');
      return null;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), requestTimeoutMs);

    try {
      const response = await fetchImpl(
        `https://api.telegram.org/bot${token}/${method}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
          signal: controller.signal,
        }
      );
      let body = null;
      try {
        body = await response.json();
      } catch (error) {
        if (error.name === 'AbortError') throw error;
      }

      if (!response.ok || !body?.ok) {
        throw new Error(
          `Telegram ${method} failed: ${body?.description || response.status}`
        );
      }

      return body.result;
    } finally {
      clearTimeout(timer);
    }
  }

  function buildPayload(destination, text) {
    const payload = {
      chat_id: destination.chatId,
      text,
      disable_web_page_preview: true,
    };
    if (destination.threadId != null) {
      payload.message_thread_id = destination.threadId;
    }
    return payload;
  }

  async function sendMessageWithThreadFallback(destination, text) {
    try {
      return {
        result: await call('sendMessage', buildPayload(destination, text)),
        threadId: destination.threadId,
      };
    } catch (error) {
      const threadMissing =
        !channelConfig.routing &&
        destination.threadId != null &&
        /message thread not found|TOPIC_CLOSED/i.test(error.message || '');

      if (!threadMissing) {
        throw error;
      }

      const fallbackDestination = { ...destination, threadId: null };
      return {
        result: await call(
          'sendMessage',
          buildPayload(fallbackDestination, text)
        ),
        threadId: null,
      };
    }
  }

  async function sendChecklistMessage(session, destination, text) {
    const sent = await sendMessageWithThreadFallback(
      destination,
      text || buildPaymentChecklistText(session)
    );
    return sent.result?.message_id == null
      ? null
      : {
          chatId: destination.chatId,
          threadId: sent.threadId,
          messageId: sent.result.message_id,
        };
  }

  async function upsertChecklist(session, text) {
    const destination = resolveDestination(session);
    if (!destination?.chatId) {
      return null;
    }

    const existing = session?.checklist;
    if (existing?.messageId) {
      const editDestination = {
        chatId: existing.chatId ? String(existing.chatId) : destination.chatId,
        threadId: Object.hasOwn(existing, 'threadId')
          ? existing.threadId == null
            ? null
            : String(existing.threadId)
          : destination.threadId,
      };
      try {
        await call('editMessageText', {
          ...buildPayload(editDestination, text),
          message_id: existing.messageId,
        });
        return {
          chatId: editDestination.chatId,
          threadId: editDestination.threadId,
          messageId: existing.messageId,
        };
      } catch (error) {
        if (error.name === 'AbortError') {
          throw error;
        }
        if (/message is not modified/i.test(error.message)) {
          return {
            chatId: editDestination.chatId,
            threadId: editDestination.threadId,
            messageId: existing.messageId,
          };
        }
        logger.warn(
          '[payments] Could not edit checklist message; sending a new one:',
          error.message
        );
      }
    }

    return sendChecklistMessage(session, destination, text);
  }

  async function syncChecklist(session) {
    return upsertChecklist(session, buildPaymentChecklistText(session));
  }

  async function notifyCompleted({ session }) {
    return upsertChecklist(
      session,
      `${buildPaymentChecklistText(session)}\n\n✅ Đã hoàn tất và lưu danh sách thanh toán vào DB.`
    );
  }

  async function notifyPayment({ session, player, amount, excess = 0 }) {
    const destination = resolveDestination(session);
    if (!destination?.chatId) {
      return null;
    }

    const progress = paymentProgress(session);
    const details =
      player.status === 'partial'
        ? ` còn thiếu ${Math.max(
            player.expectedAmount - player.paidAmount,
            0
          ).toLocaleString('vi-VN')} VND`
        : excess > 0
          ? ` thừa ${excess.toLocaleString('vi-VN')} VND`
          : '';

    const sent = await sendMessageWithThreadFallback(
      destination,
      `✅ ${player.name} đã đóng ${Number(amount).toLocaleString(
        'vi-VN'
      )} VND (${progress.paid}/${progress.total})${details}`
    );
    return sent.result;
  }

  async function notifyReview({ session, review }) {
    const destination = resolveDestination(session);
    if (!destination?.chatId) {
      return null;
    }

    const sent = await sendMessageWithThreadFallback(
      destination,
      `⚠️ Chuyển khoản chưa khớp: ${Number(review.amount).toLocaleString(
        'vi-VN'
      )} VND — ${review.memo || 'không có nội dung'}\n` +
        'Admin dùng /thanhtoan để gán hoặc bỏ qua.'
    );
    return sent.result;
  }

  return {
    notifyCompleted,
    notifyPayment,
    notifyReview,
    resolveDestination,
    syncChecklist,
  };
}

module.exports = {
  createPaymentTelegramNotifier,
};

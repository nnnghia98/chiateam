const { parseBankNotification } = require('./bank-notification-parser');
const { readWebhookSecret } = require('./payment-session-service');

function createIncomingPaymentWebhookService({
  paymentSessions,
  env = process.env,
  now = () => new Date(),
} = {}) {
  if (!paymentSessions) {
    throw new TypeError('Incoming payment service requires sessions.');
  }

  async function handleWebhook({ headers = {}, payload } = {}) {
    const auth = readWebhookSecret(headers, env);

    if (auth.status === 503) {
      return {
        statusCode: 503,
        body: { ok: false, error: 'WEBHOOK_NOT_CONFIGURED' },
      };
    }

    if (auth.status === 401) {
      return {
        statusCode: 401,
        body: { ok: false, error: 'UNAUTHORIZED' },
      };
    }

    const body = payload && typeof payload === 'object' ? payload : {};
    const parsed = parseBankNotification(body);

    if (!parsed.ok) {
      return {
        statusCode: 400,
        body: { ok: false, error: parsed.code },
      };
    }

    if (parsed.ignored) {
      return {
        statusCode: 200,
        body: { ok: true, ignored: true },
      };
    }

    const eventId =
      typeof body.eventId === 'string' && body.eventId.trim()
        ? body.eventId.trim().slice(0, 200)
        : null;
    const receivedAt =
      typeof body.receivedAt === 'string' && body.receivedAt.trim()
        ? body.receivedAt.trim()
        : null;
    const result = await paymentSessions.recordTransfer(parsed, {
      eventId,
      receivedAt,
      now,
    });

    if (result.duplicate) {
      return {
        statusCode: 200,
        body: { ok: true, duplicate: true },
      };
    }

    if (result.ignored) {
      return {
        statusCode: 200,
        body: { ok: true, ignored: true },
      };
    }

    return {
      statusCode: 200,
      body: {
        ok: true,
        matched: result.matched,
        review: result.review,
        ignored: false,
        duplicate: false,
        player: result.player
          ? {
              key: result.player.key,
              name: result.player.name,
              status: result.player.status,
              paidAmount: result.player.paidAmount,
            }
          : null,
        reviewEntry: result.reviewEntry || null,
      },
    };
  }

  return { handleWebhook };
}

module.exports = {
  createIncomingPaymentWebhookService,
};

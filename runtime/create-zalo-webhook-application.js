const { createZaloBotClient } = require('../platforms/zalo/client');
const {
  createZaloPermissionPolicy,
} = require('../platforms/zalo/permission-policy');
const { createZaloWebhookHandler } = require('../platforms/zalo/webhook');
const {
  createZaloCommandDefinitions,
} = require('./create-zalo-command-definitions');
const { createPaymentClient } = require('../bot/utils/payment-client');
const {
  createApiStateRepository,
} = require('./repositories/api-state-repository');
const {
  createApiWebhookEventRepository,
} = require('./repositories/api-webhook-event-repository');
const { startZaloBotRuntime } = require('./start-zalo-bot');
const {
  createApiZaloGreetingRepository,
} = require('./repositories/api-zalo-greeting-repository');
const {
  createApiZaloAnnouncementRepository,
} = require('./repositories/api-zalo-announcement-repository');

function requireEnvironmentValue(env, name) {
  const value = String(env?.[name] ?? '').trim();

  if (!value) {
    throw new Error(`Missing ${name}.`);
  }

  return value;
}

function createZaloWebhookApplication({
  env = process.env,
  client,
  stateRepository,
  eventRepository,
  permissionPolicy,
  definitions,
  commandGate,
  subscriptionRepository,
  greetingRepository,
  paymentClient,
  secretToken,
  onError = () => console.error('Zalo webhook command failed'),
  naturalLanguage,
  allowedSlashCommands,
} = {}) {
  const request = (pathname, options) =>
    require('../bot/utils/api-client').requestJson(pathname, {
      ...options,
      env,
    });
  subscriptionRepository ||= createApiZaloAnnouncementRepository({ request });
  greetingRepository ||= createApiZaloGreetingRepository({ request });
  paymentClient ||= createPaymentClient({ request });
  const rawClient =
    client ||
    createZaloBotClient({
      token: requireEnvironmentValue(env, 'ZALO_BOT_TOKEN'),
      fetcher: (url, options = {}) =>
        fetch(url, {
          ...options,
          redirect: 'error',
          signal: AbortSignal.any([
            AbortSignal.timeout(10000),
            ...(options.signal ? [options.signal] : []),
          ]),
        }),
      onError,
    });

  const runtime = startZaloBotRuntime({
    client: rawClient,
    env,
    subscriptionRepository,
    greetingRepository,
    stateRepository:
      stateRepository ||
      createApiStateRepository({
        read: options =>
          request('/api/bot-storage', {
            method: 'GET',
            signal: options?.signal,
          }),
        write: body => request('/api/bot-storage', { method: 'POST', body }),
      }),
    permissionPolicy: permissionPolicy || createZaloPermissionPolicy({ env }),
    definitions:
      definitions ||
      createZaloCommandDefinitions({
        subscriptionRepository,
        paymentClient,
        env,
      }),
    listenForClientEvents: false,
    mode: 'webhook',
    commandGate,
    onError,
    naturalLanguage,
    allowedSlashCommands,
  });
  const handleWebhook = createZaloWebhookHandler({
    adapter: runtime.adapter,
    secretToken:
      secretToken || requireEnvironmentValue(env, 'ZALO_WEBHOOK_SECRET'),
    eventRepository:
      eventRepository || createApiWebhookEventRepository({ request }),
  });

  return Object.freeze({
    client: rawClient,
    runtime,
    handleWebhook,
    stop: () => runtime.stop(),
  });
}

module.exports = {
  createZaloWebhookApplication,
  requireEnvironmentValue,
};

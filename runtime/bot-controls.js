const { resolveInternalApiToken } = require('../config/internal-auth');

const DEFAULT_TIMEOUT_MS = 2500;

function resolveBotControlsTimeoutMs(env = process.env) {
  const raw = String(env?.BOT_CONTROLS_TIMEOUT_MS ?? '').trim();

  if (!/^\d+$/.test(raw)) {
    return DEFAULT_TIMEOUT_MS;
  }

  const timeoutMs = Number(raw);

  return Number.isSafeInteger(timeoutMs) && timeoutMs > 0
    ? timeoutMs
    : DEFAULT_TIMEOUT_MS;
}

function getBaseUrl(env = process.env) {
  let value = String(
    env.BOT_API_BASE_URL ||
      env.API_INTERNAL_URL ||
      env.API_BASE_URL ||
      env.API_URL ||
      `http://127.0.0.1:${env.API_PORT || env.UI_API_PORT || 8787}`
  )
    .trim()
    .replace(/\/$/, '');
  if (!/^https?:\/\//i.test(value)) value = `http://${value}`;
  return value.replace(/\/api$/i, '');
}

function createBotControlsClient({
  platform,
  mode,
  env = process.env,
  fetchImpl = globalThis.fetch,
  timeoutMs,
  logger = console,
} = {}) {
  if (!['telegram', 'zalo'].includes(platform))
    throw new TypeError('Invalid bot controls platform.');
  if (!['polling', 'webhook'].includes(mode))
    throw new TypeError('Invalid bot controls mode.');
  if (typeof fetchImpl !== 'function')
    throw new TypeError('Bot controls requires fetch.');
  const activeTimeoutMs =
    timeoutMs === undefined ? resolveBotControlsTimeoutMs(env) : timeoutMs;
  if (!Number.isSafeInteger(activeTimeoutMs) || activeTimeoutMs <= 0) {
    throw new TypeError('Bot controls timeout must be a positive integer.');
  }
  let sawSuccessfulContract = false;
  let warnedLegacy = false;

  async function check(command) {
    const token = resolveInternalApiToken(env) || '';
    if (!token) {
      return {
        available: false,
        commandsEnabled: false,
        reason: 'missing-auth',
      };
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), activeTimeoutMs);
    try {
      const response = await fetchImpl(
        `${getBaseUrl(env)}/api/bot-controls/${platform}/check`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-internal-api-auth': token,
          },
          body: JSON.stringify({ mode }),
          cache: 'no-store',
          redirect: 'error',
          signal: controller.signal,
        }
      );
      if (
        response.status === 404 &&
        !sawSuccessfulContract &&
        env.BOT_CONTROLS_LEGACY_API === 'true'
      ) {
        if (!warnedLegacy) {
          warnedLegacy = true;
          logger.warn?.(
            'Bot controls API is unavailable; using legacy enabled behavior.'
          );
        }
        return { available: true, commandsEnabled: true, legacy: true };
      }
      if (!response.ok)
        return {
          available: false,
          commandsEnabled: false,
          reason: `http-${response.status}`,
        };
      const body = await response.json();
      if (
        !body ||
        body.platform !== platform ||
        typeof body.commandsEnabled !== 'boolean' ||
        body.mode !== mode ||
        (body.lastCommandAt !== null &&
          typeof body.lastCommandAt !== 'string') ||
        (body.updatedAt !== null && typeof body.updatedAt !== 'string')
      ) {
        return {
          available: false,
          commandsEnabled: false,
          reason: 'invalid-response',
        };
      }
      sawSuccessfulContract = true;
      return {
        available: true,
        commandsEnabled: body.commandsEnabled,
        details: body,
      };
    } catch (error) {
      return {
        available: false,
        commandsEnabled: false,
        reason: 'request-failed',
      };
    } finally {
      clearTimeout(timer);
    }
  }

  return Object.freeze({ check, platform, mode });
}

function createPermissiveBotControlsGate() {
  return Object.freeze({
    async check() {
      return { available: true, commandsEnabled: true };
    },
  });
}

function createBotControlsGate({ client, platform } = {}) {
  if (!client || typeof client.check !== 'function')
    throw new TypeError('Bot controls gate requires a client.');
  return Object.freeze({
    async check(context) {
      const result = await client.check(context?.command);
      if (platform === 'zalo' && context?.command === 'unsubscribe')
        return { available: true, commandsEnabled: true, bypass: true };
      return result;
    },
  });
}

module.exports = {
  DEFAULT_TIMEOUT_MS,
  createBotControlsClient,
  createBotControlsGate,
  createPermissiveBotControlsGate,
  resolveBotControlsTimeoutMs,
};

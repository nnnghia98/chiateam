const JEV_DEFAULTS = Object.freeze({
  telegram: false,
  zalo: false,
});

function parseJevToggle(value, defaultValue) {
  const normalized = String(value ?? '')
    .trim()
    .toLowerCase();

  if (normalized === 'true') return true;
  if (normalized === 'false') return false;
  return defaultValue;
}

function isJevEnabled(platform, env = process.env) {
  if (!String(env?.TYPESAFE_API_KEY ?? '').trim()) {
    return false;
  }

  if (platform === 'telegram') {
    return parseJevToggle(env?.TELEGRAM_JEV_ENABLED, JEV_DEFAULTS.telegram);
  }

  if (platform === 'zalo') {
    return parseJevToggle(env?.ZALO_JEV_ENABLED, JEV_DEFAULTS.zalo);
  }

  throw new RangeError(`Unknown Jev platform: ${platform}`);
}

function isTelegramJevEnabled(env = process.env) {
  return isJevEnabled('telegram', env);
}

function isZaloJevEnabled(env = process.env) {
  return isJevEnabled('zalo', env);
}

module.exports = {
  JEV_DEFAULTS,
  isJevEnabled,
  isTelegramJevEnabled,
  isZaloJevEnabled,
};

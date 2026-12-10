const {
  readBotStorage,
  writeBotStorage,
} = require('../../bot/utils/api-client');
const { createStateRepository } = require('../../core/ports/state-repository');

function pickState(state, keys) {
  if (keys.includes('*')) {
    return { ...state };
  }

  return keys.reduce((selected, key) => {
    selected[key] = state[key];
    return selected;
  }, {});
}

function createApiStateRepository({
  read = readBotStorage,
  write = writeBotStorage,
  afterSave,
} = {}) {
  if (typeof read !== 'function' || typeof write !== 'function') {
    throw new TypeError(
      'API state repository requires read and write functions.'
    );
  }

  if (afterSave != null && typeof afterSave !== 'function') {
    throw new TypeError('API state repository afterSave must be a function.');
  }

  return createStateRepository({
    async load(keys, options) {
      const state = await read({ signal: options?.signal });

      if (!state || typeof state !== 'object' || Array.isArray(state)) {
        throw new TypeError('Bot storage API returned invalid state.');
      }

      return pickState(state, keys);
    },
    async save(changes, options) {
      const currentState = await read();

      if (
        !currentState ||
        typeof currentState !== 'object' ||
        Array.isArray(currentState)
      ) {
        throw new TypeError('Bot storage API returned invalid state.');
      }

      if (
        options?.expectedActiveVoteId != null &&
        String(currentState.activeVote?.id ?? '') !==
          String(options.expectedActiveVoteId)
      ) {
        throw Object.assign(new Error('Bot storage changed.'), {
          code: 'STATE_CONFLICT',
        });
      }

      const body = { ...currentState, ...changes };
      const clearPaymentSession =
        Object.hasOwn(changes, 'paymentSession') &&
        changes.paymentSession == null;
      delete body.paymentSession;
      if (clearPaymentSession) {
        body.clearPaymentSession = true;
      }
      if (options?.expectedActiveVoteId != null) {
        body.expectedActiveVoteId = options.expectedActiveVoteId;
      }
      if (options?.vote) {
        body.vote = options.vote;
      }
      if (options?.question != null) {
        body.question = options.question;
      }

      let saved;
      try {
        saved = await write(body);
      } catch (error) {
        if (error?.statusCode === 409) {
          throw Object.assign(new Error('Bot storage changed.'), {
            code: 'STATE_CONFLICT',
            cause: error,
          });
        }
        throw error;
      }

      if (afterSave) {
        await afterSave(saved);
      }

      return saved;
    },
  });
}

module.exports = {
  createApiStateRepository,
};

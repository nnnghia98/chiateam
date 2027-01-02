const {
  createCommandContext,
} = require('../../core/contracts/command-context');
const { createTextResult } = require('../../core/contracts/command-result');
const { extractZaloMessage } = require('./client');
const { formatZaloMessage, splitZaloText } = require('./formatter');
const { createZaloGreetingResult } = require('./responses');

const DEFAULT_INTERACTION_TTL_MS = 10 * 60 * 1000;
const DEFAULT_EVENT_TTL_MS = 60 * 60 * 1000;
const OPT_OUT_PHRASES = new Set([
  'ngừng nhận thông báo',
  'hủy nhận thông báo',
  'huỷ nhận thông báo',
  'tắt thông báo',
  'unsubscribe',
]);
const MATCH_WORD_COMMANDS = new Map([
  ['help', { command: 'start', args: [], rawArgs: '' }],
  ['hướng dẫn', { command: 'start', args: [], rawArgs: '' }],
  ['poll', { command: 'poll', args: [], rawArgs: '' }],
  ['xem bình chọn', { command: 'poll', args: [], rawArgs: '' }],
  ['1', { command: 'vote', args: ['1'], rawArgs: '1' }],
  ['đá', { command: 'vote', args: ['1'], rawArgs: '1' }],
  ['0', { command: 'vote', args: ['0'], rawArgs: '0' }],
  ['không đá', { command: 'vote', args: ['0'], rawArgs: '0' }],
  ['dempoll', { command: 'dempoll', args: [], rawArgs: '' }],
  ['kết quả', { command: 'dempoll', args: [], rawArgs: '' }],
  ['kết quả bình chọn', { command: 'dempoll', args: [], rawArgs: '' }],
  ['bench', { command: 'bench', args: [], rawArgs: '' }],
  ['danh sách', { command: 'bench', args: [], rawArgs: '' }],
  ['xem danh sách', { command: 'bench', args: [], rawArgs: '' }],
  ['team', { command: 'team', args: [], rawArgs: '' }],
  ['xem đội hình', { command: 'team', args: [], rawArgs: '' }],
  ['team 3', { command: 'team', args: ['3'], rawArgs: '3' }],
  ['team3', { command: 'team', args: ['3'], rawArgs: '3' }],
  ['xem đội hình 3 đội', { command: 'team', args: ['3'], rawArgs: '3' }],
  ['qr', { command: 'qr', args: [], rawArgs: '' }],
  ['lấy mã qr', { command: 'qr', args: [], rawArgs: '' }],
  ['subscribe', { command: 'subscribe', args: [], rawArgs: '' }],
  ['đăng ký nhận thông báo', { command: 'subscribe', args: [], rawArgs: '' }],
  ['bật thông báo', { command: 'subscribe', args: [], rawArgs: '' }],
]);

function normalizeMatchWord(text) {
  return String(text ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

const ZALO_CAPABILITIES = Object.freeze({
  buttons: false,
  messageEditing: false,
  nativePolls: false,
  threads: false,
});

function parseZaloCommandText(text) {
  if (typeof text !== 'string') {
    return null;
  }

  const parts = text.trim().split(/\s+/);
  const token = parts.shift();

  if (!token || !/^\/[a-z0-9_-]+$/i.test(token)) {
    return null;
  }

  return {
    command: token.slice(1),
    args: parts,
    rawArgs: text.trim().slice(token.length).trim(),
  };
}

function createZaloAdapter({
  client,
  router,
  formatter = formatZaloMessage,
  interactionTtlMs = DEFAULT_INTERACTION_TTL_MS,
  eventTtlMs = DEFAULT_EVENT_TTL_MS,
  now = Date.now,
  onPrivateMessage,
  greetingRepository,
  greetingResult = createZaloGreetingResult,
  greetingEnabled = process.env.ZALO_GREETING_ENABLED !== 'false',
  errorMessage = 'Chưa xử lý được yêu cầu.\nVui lòng gửi lại lệnh sau ít phút.',
  onError = error => console.error('❌ [zalo.adapter]', error),
  commandGate,
  naturalLanguage,
  allowedSlashCommands = null,
} = {}) {
  if (
    !client ||
    typeof client.on !== 'function' ||
    typeof client.sendMessage !== 'function'
  ) {
    throw new TypeError('Zalo adapter requires a bot client.');
  }

  if (!router || typeof router.run !== 'function') {
    throw new TypeError('Zalo adapter requires a command router.');
  }

  if (
    !Number.isFinite(interactionTtlMs) ||
    interactionTtlMs <= 0 ||
    !Number.isFinite(eventTtlMs) ||
    eventTtlMs <= 0
  ) {
    throw new TypeError('Zalo TTL values must be positive numbers.');
  }

  if (typeof now !== 'function' || typeof onError !== 'function') {
    throw new TypeError('Zalo adapter callbacks must be functions.');
  }
  if (commandGate != null && typeof commandGate.check !== 'function') {
    throw new TypeError('Zalo command gate must expose check.');
  }
  if (allowedSlashCommands != null && !Array.isArray(allowedSlashCommands)) {
    throw new TypeError('Allowed Zalo slash commands must be an array.');
  }
  const allowedSlashCommandNames =
    allowedSlashCommands == null
      ? null
      : new Set(
          allowedSlashCommands.map(command =>
            String(command).replace(/^\//, '').toLowerCase()
          )
        );
  if (onPrivateMessage != null && typeof onPrivateMessage !== 'function') {
    throw new TypeError('Zalo private message callback must be a function.');
  }
  if (
    naturalLanguage != null &&
    (typeof naturalLanguage.accepts !== 'function' ||
      typeof naturalLanguage.classify !== 'function')
  ) {
    throw new TypeError(
      'Zalo natural language router requires accepts and classify.'
    );
  }
  if (
    greetingRepository != null &&
    typeof greetingRepository.claim !== 'function'
  ) {
    throw new TypeError('Zalo greeting repository requires claim.');
  }

  let started = false;
  let nextPendingInputId = 0;
  const MAX_FAILED_PENDING_EVENTS = 1000;
  const pendingInputs = new Map();
  const failedPendingEvents = new Map();
  const processedEvents = new Map();
  const inFlightEvents = new Map();

  function getEventId(message) {
    const messageId = String(message?.message_id ?? '').trim();
    return messageId && message?.chat?.id != null
      ? `${message.chat.id}:${messageId}`
      : '';
  }

  function pruneFailedPendingEvents() {
    const currentTime = now();
    for (const [eventId, entry] of failedPendingEvents) {
      if (entry.expiresAt <= currentTime) {
        failedPendingEvents.delete(eventId);
      }
    }
  }

  function rememberFailedPendingEvent(eventId, entry) {
    if (!eventId || !entry) return;
    pruneFailedPendingEvents();
    failedPendingEvents.delete(eventId);
    failedPendingEvents.set(eventId, {
      key: entry.key,
      promptId: entry.pending.id,
      expiresAt: Math.max(entry.pending.expiresAt, now() + eventTtlMs),
    });
    while (failedPendingEvents.size > MAX_FAILED_PENDING_EVENTS) {
      const oldestKey = failedPendingEvents.keys().next().value;
      failedPendingEvents.delete(oldestKey);
    }
  }

  function createContext(event, parsed) {
    const message = extractZaloMessage(event, { textOnly: false });

    if (!parsed || !message) {
      return null;
    }

    return createCommandContext({
      ...parsed,
      actor: {
        platform: 'zalo',
        externalId: message.from.id,
        displayName: message.from.display_name,
        username: null,
      },
      conversation: {
        externalId: message.chat.id,
        threadId: null,
        type: message.chat.chat_type,
      },
    });
  }

  function toCommandContext(event) {
    const message = extractZaloMessage(event);
    const parsed = parseZaloCommandText(message?.text);
    if (
      !parsed ||
      (allowedSlashCommandNames &&
        !allowedSlashCommandNames.has(parsed.command.toLowerCase()))
    ) {
      return null;
    }
    return createContext(message, parsed);
  }

  function getInteractionKey({ actor, conversation }) {
    return [actor.externalId, conversation.externalId].join(':');
  }

  function rememberInput(context, input) {
    if (!input) return;

    nextPendingInputId += 1;
    pendingInputs.set(getInteractionKey(context), {
      id: nextPendingInputId,
      command: input.command,
      args: input.args,
      expiresAt: now() + interactionTtlMs,
    });
  }

  function clearInput(context) {
    pendingInputs.delete(getInteractionKey(context));
  }

  function restoreInput(entry) {
    if (
      entry &&
      !pendingInputs.has(entry.key) &&
      entry.pending.expiresAt > now()
    ) {
      pendingInputs.set(entry.key, entry.pending);
    }
  }

  function takeInput(event) {
    const message = extractZaloMessage(event);
    const text = String(message?.text ?? '').trim();

    if (!text || text.startsWith('/') || message.from?.is_bot === true) {
      return null;
    }

    const baseContext = createContext(message, {
      command: 'pending',
      args: [],
    });

    if (!baseContext) {
      return null;
    }

    const key = getInteractionKey(baseContext);
    const pending = pendingInputs.get(key);

    if (!pending) {
      return null;
    }

    pendingInputs.delete(key);

    if (pending.expiresAt <= now()) {
      return null;
    }

    return {
      context: createContext(message, {
        command: pending.command,
        args: [...pending.args, text],
      }),
      key,
      pending,
    };
  }

  async function sendResult(context, result) {
    for (const message of result.messages) {
      const rendered = formatter(message);
      const chunks = splitZaloText(rendered.text);
      const canSendPhoto =
        message.photoUrl &&
        typeof client.sendPhoto === 'function' &&
        (() => {
          try {
            const photo = new URL(message.photoUrl);
            return (
              photo.protocol === 'https:' && !photo.username && !photo.password
            );
          } catch {
            return false;
          }
        })();

      if (canSendPhoto) {
        try {
          await client.sendPhoto(
            context.conversation.externalId,
            message.photoUrl,
            { caption: chunks[0] }
          );
          for (const chunk of chunks.slice(1)) {
            await client.sendMessage(
              context.conversation.externalId,
              chunk,
              rendered.options
            );
          }
          rememberInput(context, message.input);
          continue;
        } catch {
          // Fall through to the plain text payment details.
        }
      }

      for (const chunk of chunks) {
        await client.sendMessage(
          context.conversation.externalId,
          chunk,
          rendered.options
        );
      }

      rememberInput(context, message.input);
    }
  }

  async function sendDirectMessage(chatId, text, options = {}) {
    const target = typeof chatId === 'string' ? chatId.trim() : '';

    if (!target) {
      throw new TypeError('Zalo direct message requires a chat ID.');
    }

    const message = String(text ?? '');
    if (!message.trim()) {
      throw new TypeError('Zalo direct message text is required.');
    }

    const results = [];
    for (const chunk of splitZaloText(message)) {
      results.push(await client.sendMessage(target, chunk, options || {}));
    }
    return results;
  }

  async function handleEvent(event) {
    const message = extractZaloMessage(event, { textOnly: false });
    const choice = extractZaloMessage(event)?.text?.trim();
    const normalized = normalizeMatchWord(choice);
    const explicitContext = toCommandContext(event);
    const privateUserMessage =
      String(message?.chat?.chat_type).toLowerCase() === 'private' &&
      message.from?.is_bot !== true;
    const disallowedSlash =
      !explicitContext && Boolean(choice?.startsWith('/'));
    if (disallowedSlash && (!privateUserMessage || naturalLanguage)) {
      return false;
    }
    // Opting out must not depend on a pending prompt, bot controls or Jev.
    const optOut = privateUserMessage && OPT_OUT_PHRASES.has(normalized);
    let context = optOut
      ? createContext(event, { command: 'unsubscribe', args: [], rawArgs: '' })
      : explicitContext;
    if (context) clearInput(context);
    if (
      onPrivateMessage &&
      privateUserMessage &&
      typeof message.from?.display_name === 'string' &&
      message.from.display_name.trim()
    ) {
      try {
        await onPrivateMessage({
          userId: String(message.from.id),
          chatId: String(message.chat.id),
          chatType: 'private',
          displayName: message.from.display_name,
        });
      } catch {
        // Profile refresh is optional; never stop a command or log user data.
        try {
          onError(new Error('Zalo subscriber name refresh failed.'));
        } catch {
          /* Diagnostics must not prevent command handling. */
        }
      }
    }
    const eventId = getEventId(message);
    pruneFailedPendingEvents();
    const failedPending = eventId ? failedPendingEvents.get(eventId) : null;
    if (failedPending) {
      const activePending = pendingInputs.get(failedPending.key);
      if (
        !activePending ||
        activePending.id !== failedPending.promptId ||
        activePending.expiresAt <= now()
      ) {
        return false;
      }
    }

    const pending = context || disallowedSlash ? null : takeInput(event);
    if (failedPending && !pending) {
      return false;
    }
    context ||= pending?.context;
    if (!context && privateUserMessage && (choice === '1' || choice === '0')) {
      context = createContext(event, {
        command: 'vote',
        args: [choice],
        rawArgs: choice,
      });
    }
    if (!context && privateUserMessage && !naturalLanguage) {
      const matched =
        disallowedSlash || !choice ? null : MATCH_WORD_COMMANDS.get(normalized);
      context = createContext(
        event,
        matched || { command: 'start', args: [], rawArgs: '' }
      );
    }

    let clarification;
    if (
      !context &&
      privateUserMessage &&
      choice &&
      naturalLanguage?.accepts(event)
    ) {
      const jevContext = createContext(event, {
        command: 'start',
        args: [],
        rawArgs: '',
      });

      if (!jevContext) {
        return false;
      }

      // Paused and unmatched messages still qualify for a first greeting.
      const control = await commandGate?.check(jevContext);
      if (!commandGate || (control?.available && control.commandsEnabled)) {
        const parsed = await naturalLanguage.classify(event);
        if (parsed && !parsed.ignored) {
          clarification = parsed.message;
          context = clarification ? jevContext : createContext(event, parsed);
        }
      }
    }

    let greeted = false;
    if (greetingEnabled && greetingRepository && privateUserMessage) {
      try {
        const claimed = await greetingRepository.claim({
          userId: String(message.from.id),
          chatId: String(message.chat.id),
          chatType: 'private',
        });
        // Help already includes the greeting, including when routed by Jev.
        if (claimed && (clarification || context?.command !== 'start')) {
          const greetingContext =
            context || createContext(event, { command: 'start', args: [] });
          await sendResult(
            greetingContext,
            greetingResult(greetingContext.actor)
          );
          greeted = true;
        }
      } catch {
        try {
          onError(new Error('Zalo greeting failed.'));
        } catch {
          /* Greeting failures must not prevent commands or expose user data. */
        }
      }
    }

    if (!context) {
      return greeted;
    }

    try {
      if (commandGate && !optOut) {
        const control = await commandGate.check(context);
        if (!control?.available || !control.commandsEnabled) {
          await reportControl(context, control);
          return true;
        }
      }

      if (clarification) {
        await sendResult(
          context,
          createTextResult(clarification, [], { channel: 'source' })
        );
        return true;
      }

      const routed = await router.run(context);

      if (!routed.handled) {
        restoreInput(pending);
        rememberFailedPendingEvent(eventId, pending);
        return greeted;
      }

      await sendResult(context, routed.result);
      if (eventId) {
        failedPendingEvents.delete(eventId);
      }
      return true;
    } catch (error) {
      restoreInput(pending);
      rememberFailedPendingEvent(eventId, pending);
      throw error;
    }
  }

  function removeExpiredEvents() {
    const currentTime = now();
    for (const [eventId, expiresAt] of processedEvents) {
      if (expiresAt <= currentTime) processedEvents.delete(eventId);
    }
  }

  async function handleUpdate(update) {
    const message = extractZaloMessage(update, { textOnly: false });

    if (!message) {
      return false;
    }

    const messageId = String(message.message_id ?? '').trim();
    const eventId = messageId ? `${message.chat.id}:${messageId}` : '';

    if (!eventId) {
      return handleEvent(update);
    }

    removeExpiredEvents();

    if (processedEvents.has(eventId)) {
      return true;
    }

    if (inFlightEvents.has(eventId)) {
      return inFlightEvents.get(eventId);
    }

    const task = handleEvent(update)
      .then(handled => {
        processedEvents.set(eventId, now() + eventTtlMs);
        return handled;
      })
      .finally(() => {
        inFlightEvents.delete(eventId);
      });

    inFlightEvents.set(eventId, task);
    return task;
  }

  async function reportError(event, error) {
    onError(error);
    const context = toCommandContext(event);

    if (!context) {
      return;
    }

    try {
      await client.sendMessage(context.conversation.externalId, errorMessage);
    } catch (sendError) {
      onError(sendError);
    }
  }

  async function reportControl(context, control) {
    const text =
      control?.available === false
        ? 'Bot đang tạm thời không nhận lệnh.\nVui lòng thử lại sau.'
        : 'Bot đang tạm dừng nhận lệnh.\nVui lòng thử lại sau.';
    try {
      await client.sendMessage(context.conversation.externalId, text);
    } catch (error) {
      onError(error);
    }
  }

  const eventHandler = event => {
    void handleUpdate(event).catch(error => reportError(event, error));
  };

  function start() {
    if (!started) {
      client.on('message', eventHandler);
      started = true;
    }

    return adapter;
  }

  function stop() {
    if (!started) {
      return;
    }

    if (typeof client.removeListener === 'function') {
      client.removeListener('message', eventHandler);
    }

    pendingInputs.clear();
    processedEvents.clear();
    inFlightEvents.clear();
    naturalLanguage?.stop?.();
    started = false;
  }

  const adapter = Object.freeze({
    capabilities: ZALO_CAPABILITIES,
    toCommandContext,
    sendResult,
    sendDirectMessage,
    handleEvent,
    handleUpdate,
    start,
    stop,
  });

  return adapter;
}

module.exports = {
  DEFAULT_EVENT_TTL_MS,
  DEFAULT_INTERACTION_TTL_MS,
  ZALO_CAPABILITIES,
  createZaloAdapter,
  parseZaloCommandText,
};

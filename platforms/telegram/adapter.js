const {
  createCommandContext,
} = require('../../core/contracts/command-context');
const {
  TELEGRAM_COMMAND_ACTION_PREFIX,
  formatTelegramMessage,
} = require('./formatter');
const {
  createReplyKeyboard,
  getReplyKeyboardAction,
} = require('./reply-keyboard');

const DEFAULT_INTERACTION_TTL_MS = 10 * 60 * 1000;
const { createTextResult } = require('../../core/contracts/command-result');

const TELEGRAM_CAPABILITIES = Object.freeze({
  buttons: true,
  messageEditing: true,
  nativePolls: true,
  threads: true,
});

const STALE_PROMPT_MESSAGE =
  '⚠️ Tin nhắn này đang trả lời một câu hỏi cũ. Vui lòng nhập lại theo tin nhắn mới nhất của bot.';

const {
  createTelegramChannelConfig,
  resolveTelegramDestination,
} = require('./channel-routing');

function isSameDestination(destination, target) {
  return (
    destination.chatId != null &&
    target.chatId != null &&
    String(destination.chatId) === String(target.chatId) &&
    String(destination.threadId ?? '') === String(target.threadId ?? '')
  );
}

function getDisplayName(from) {
  return [from.first_name, from.last_name].filter(Boolean).join(' ') || null;
}

function parseCommandText(text) {
  if (typeof text !== 'string') {
    return null;
  }

  const parts = text.trim().split(/\s+/);
  const token = parts.shift();

  if (!token || !/^\/[a-z0-9_-]+(?:@[a-z0-9_]+)?$/i.test(token)) {
    return null;
  }

  return {
    command: token.slice(1).split('@')[0],
    args: parts,
    rawArgs: text.trim().slice(token.length).trim(),
  };
}

function parseInternalActionText(text) {
  if (typeof text !== 'string') {
    return null;
  }

  const parts = text.trim().split(/\s+/);
  const token = parts.shift();

  if (!token || !/^[a-z0-9_-]+$/i.test(token)) {
    return null;
  }

  return {
    command: token,
    args: parts,
    rawArgs: text.trim().slice(token.length).trim(),
  };
}

function parseTelegramCommandAction(data) {
  if (
    typeof data !== 'string' ||
    !data.startsWith(TELEGRAM_COMMAND_ACTION_PREFIX)
  ) {
    return null;
  }

  const actionText = data
    .slice(TELEGRAM_COMMAND_ACTION_PREFIX.length)
    .replace(/^\//, '');

  return parseInternalActionText(actionText);
}

function createTelegramAdapter({
  bot,
  router,
  formatter = formatTelegramMessage,
  channelConfig = createTelegramChannelConfig(),
  registerActionHandler,
  interactionTtlMs = DEFAULT_INTERACTION_TTL_MS,
  now = Date.now,
  allowedSlashCommands = null,
  errorMessage = '❌ Có lỗi xảy ra. Vui lòng thử lại.',
  onError = error => console.error('❌ [telegram.adapter]', error),
  commandGate,
  naturalLanguage,
} = {}) {
  if (
    !bot ||
    typeof bot.on !== 'function' ||
    typeof bot.sendMessage !== 'function'
  ) {
    throw new TypeError('Telegram adapter requires a bot client.');
  }

  if (!router || typeof router.run !== 'function') {
    throw new TypeError('Telegram adapter requires a command router.');
  }

  if (
    registerActionHandler != null &&
    typeof registerActionHandler !== 'function'
  ) {
    throw new TypeError('Telegram action registrar must be a function.');
  }

  if (!Number.isFinite(interactionTtlMs) || interactionTtlMs <= 0) {
    throw new TypeError('Telegram interaction TTL must be a positive number.');
  }

  if (typeof now !== 'function') {
    throw new TypeError('Telegram adapter clock must be a function.');
  }
  if (allowedSlashCommands != null && !Array.isArray(allowedSlashCommands)) {
    throw new TypeError('Allowed Telegram slash commands must be an array.');
  }
  const allowedSlashCommandNames =
    allowedSlashCommands == null
      ? null
      : new Set(
          allowedSlashCommands.map(command =>
            String(command).replace(/^\//, '').toLowerCase()
          )
        );
  if (commandGate != null && typeof commandGate.check !== 'function') {
    throw new TypeError('Telegram command gate must expose check.');
  }

  let started = false;
  let unregisterActionHandler = null;
  let usesDirectActionListener = false;
  const pendingInputs = new Map();
  const interactionVersions = new Map();

  function createContext(event, parsed) {
    if (!parsed || event?.from?.id == null || event?.chat?.id == null) {
      return null;
    }

    return createCommandContext({
      ...parsed,
      actor: {
        platform: 'telegram',
        externalId: event.from.id,
        displayName: getDisplayName(event.from),
        username: event.from.username,
      },
      conversation: {
        externalId: event.chat.id,
        threadId: event.message_thread_id,
        ...(event.chat.type ? { type: event.chat.type } : {}),
      },
    });
  }

  function toCommandContext(event) {
    const keyboardAction = getReplyKeyboardAction(event?.text);

    if (keyboardAction) {
      return createContext(event, {
        command: keyboardAction.command,
        args: [...keyboardAction.args],
        rawArgs: keyboardAction.args.join(' '),
      });
    }

    const command = parseCommandText(event?.text);
    if (
      !command ||
      (allowedSlashCommandNames &&
        !allowedSlashCommandNames.has(command.command.toLowerCase()))
    ) {
      return null;
    }

    return createContext(event, command);
  }

  function getInteractionKey({ actor, conversation }) {
    return [
      actor.externalId,
      conversation.externalId,
      conversation.threadId ?? '',
    ].join(':');
  }

  function buildInputContext(context, chatId, threadId) {
    return channelConfig.routing
      ? {
          ...context,
          conversation: {
            ...context.conversation,
            externalId: String(chatId),
            threadId: threadId == null ? null : String(threadId),
          },
        }
      : context;
  }

  // A topic fallback moves the prompt to the chat's main thread, so the next
  // typed reply arrives there and the pending input must be keyed to it.
  function buildDeliveredInputContext(context, chatId) {
    return {
      ...context,
      conversation: {
        ...context.conversation,
        externalId: String(chatId),
        threadId: null,
      },
    };
  }

  function rememberInput(context, input, prompt) {
    if (!input) {
      return;
    }

    const promptMessageId = Number(prompt?.messageId);

    pendingInputs.set(getInteractionKey(context), {
      command: input.command,
      args: input.args,
      kind: input.kind,
      expiresAt: now() + interactionTtlMs,
      ...(Number.isSafeInteger(promptMessageId) && promptMessageId > 0
        ? { prompt: { ...prompt, messageId: promptMessageId } }
        : {}),
    });
  }

  function dropInput(context) {
    pendingInputs.delete(getInteractionKey(context));
  }

  // Claiming bumps the interaction version without touching the pending answer,
  // so a tap that stalls or is blocked never discards the user's pending reply.
  function claimInteraction(context) {
    const key = getInteractionKey(context);
    const version = Symbol();
    interactionVersions.set(key, version);
    return version;
  }

  function clearInput(context) {
    dropInput(context);
    claimInteraction(context);
  }

  function currentVersion(context) {
    return interactionVersions.get(getInteractionKey(context));
  }

  function composeVersion(context) {
    return ['zalosay', 'say'].includes(context.command) &&
      !['confirm', 'cancel', 'status', 'subscribers'].includes(context.args[0])
      ? currentVersion(context)
      : undefined;
  }

  function isCurrent(context, version) {
    return (
      version === undefined ||
      interactionVersions.get(getInteractionKey(context)) === version
    );
  }

  function takeInput(event) {
    const text = String(event?.text ?? '').trim();

    if (text.startsWith('/')) {
      return null;
    }

    const baseContext = createContext(event, {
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

    // An explicit reply to an older bot prompt must not feed the active prompt.
    const replyTo = event.reply_to_message;
    if (
      replyTo?.from?.is_bot === true &&
      pending.prompt?.messageId != null &&
      Number(replyTo.message_id) !== pending.prompt.messageId
    ) {
      return { context: baseContext, stalePrompt: true };
    }

    if (!text && !pending.kind) return null;
    const photo = Array.isArray(event.photo)
      ? event.photo.reduce(
          (largest, candidate) =>
            !largest ||
            candidate.width * candidate.height > largest.width * largest.height
              ? candidate
              : largest,
          null
        )
      : null;
    if (!text && !photo && !event.document && !event.video && !event.sticker)
      return null;

    pendingInputs.delete(key);

    if (pending.expiresAt <= now()) {
      return null;
    }

    return {
      context: createContext(event, {
        command: pending.command,
        args: [...pending.args, text],
        ...(pending.kind
          ? {
              inputValue:
                pending.kind === 'image'
                  ? String(event.caption ?? '').trim()
                  : text,
              ...(photo && pending.kind === 'image'
                ? {
                    attachment: {
                      type: 'image',
                      fileId: photo.file_id,
                      fileSize: photo.file_size,
                      grouped: event.media_group_id != null,
                    },
                  }
                : {}),
            }
          : {}),
      }),
      key,
      pending,
    };
  }

  async function sendResult(context, result, version) {
    let replyKeyboardAttached = false;
    for (const message of result.messages) {
      if (!isCurrent(context, version)) return;
      const rendered = formatter(message);
      const options = { ...rendered.options };
      const isStartCommand = context.command.toLowerCase() === 'start';
      if (
        isStartCommand &&
        !replyKeyboardAttached &&
        !message.input &&
        !Object.prototype.hasOwnProperty.call(options, 'reply_markup')
      ) {
        options.reply_markup = createReplyKeyboard();
        replyKeyboardAttached = true;
      }
      const { chatId, threadId } = resolveTelegramDestination(
        channelConfig,
        context,
        message.channel
      );
      delete options.message_thread_id;
      if (threadId != null) options.message_thread_id = threadId;

      if (message.photoUrl) {
        await bot.sendPhoto(
          chatId,
          message.photoUrl,
          threadId == null ? {} : { message_thread_id: threadId }
        );
        if (!isCurrent(context, version)) return;
      }

      let sent;
      let inputContext = buildInputContext(context, chatId, threadId);
      let promptThreadId = threadId;
      try {
        sent = await bot.sendMessage(chatId, rendered.text, options);
      } catch (error) {
        const shouldRetryWithoutThread =
          !channelConfig.routing &&
          threadId != null &&
          (error.message?.includes('message thread not found') ||
            error.message?.includes('TOPIC_CLOSED'));

        if (!shouldRetryWithoutThread) {
          throw error;
        }

        const fallbackOptions = { ...options };
        delete fallbackOptions.message_thread_id;
        sent = await bot.sendMessage(chatId, rendered.text, fallbackOptions);
        inputContext = buildDeliveredInputContext(context, chatId);
        promptThreadId = null;
      }

      if (isCurrent(context, version))
        rememberInput(inputContext, message.input, {
          chatId,
          threadId: promptThreadId,
          messageId: sent?.message_id,
        });
    }
  }

  function needsReplyKeyboard(context, message) {
    return (
      context.command.toLowerCase() === 'start' &&
      !message.input &&
      message.actions.length === 0
    );
  }

  function createEditOptions(rendered, chatId, messageId) {
    return {
      chat_id: String(chatId),
      message_id: messageId,
      ...(rendered.options.parse_mode
        ? { parse_mode: rendered.options.parse_mode }
        : {}),
      reply_markup: rendered.options.reply_markup ?? { inline_keyboard: [] },
    };
  }

  function isUnmodifiedEditError(error) {
    const errorCode =
      error?.response?.body?.error_code ?? error?.response?.statusCode;
    const description = String(
      error?.response?.body?.description ?? error?.message ?? ''
    );

    return errorCode === 400 && /message is not modified/i.test(description);
  }

  async function editMessageInPlace(rendered, chatId, messageId) {
    if (typeof bot.editMessageText !== 'function') {
      return false;
    }

    try {
      await bot.editMessageText(
        rendered.text,
        createEditOptions(rendered, chatId, messageId)
      );
      return true;
    } catch (error) {
      // A double tap repeats the same content; Telegram rejects it as unchanged.
      if (isUnmodifiedEditError(error)) {
        return true;
      }

      const errorCode =
        error?.response?.body?.error_code ?? error?.response?.statusCode;
      onError(
        new Error(
          `Telegram message edit failed${errorCode ? ` (${errorCode})` : ''}.`
        )
      );

      return false;
    }
  }

  function canEditTappedMessage(context, message) {
    if (context.conversation.type === 'private') {
      return true;
    }

    // A group menu is shared by everyone in the chat, so only menu navigation
    // may replace it. Prompts, confirmations and errors stay separate messages.
    return message.actions.length > 0 && message.input == null;
  }

  async function editSingleMessage(
    context,
    message,
    destination,
    messageId,
    version
  ) {
    if (message.photoUrl || needsReplyKeyboard(context, message)) {
      return false;
    }

    if (!isCurrent(context, version)) {
      return false;
    }

    const rendered = formatter(message);
    const edited = await editMessageInPlace(
      rendered,
      destination.chatId,
      messageId
    );

    if (edited && isCurrent(context, version)) {
      rememberInput(
        buildInputContext(context, destination.chatId, destination.threadId),
        message.input,
        { ...destination, messageId }
      );
    }

    return edited;
  }

  function usesComposeDelivery(context) {
    return ['zalosay', 'say'].includes(context.command);
  }

  async function editTappedMessage(query, context, result, version) {
    const sourceMessage = query?.message;
    const messageId = Number(sourceMessage?.message_id);

    if (
      usesComposeDelivery(context) ||
      result.messages.length !== 1 ||
      !Number.isSafeInteger(messageId) ||
      messageId <= 0 ||
      sourceMessage.date === 0 ||
      sourceMessage.chat?.id == null
    ) {
      return false;
    }

    const [message] = result.messages;
    const destination = resolveTelegramDestination(
      channelConfig,
      context,
      message.channel
    );

    if (
      !isSameDestination(destination, {
        chatId: sourceMessage.chat.id,
        threadId: sourceMessage.message_thread_id,
      })
    ) {
      return false;
    }

    if (!canEditTappedMessage(context, message)) {
      return false;
    }

    return editSingleMessage(context, message, destination, messageId, version);
  }

  async function editPendingPrompt(pending, context, result, version) {
    const prompt = pending?.pending?.prompt;

    if (
      !prompt ||
      result.messages.length !== 1 ||
      usesComposeDelivery(context) ||
      context.conversation.type !== 'private' ||
      String(prompt.chatId) !== context.conversation.externalId
    ) {
      return false;
    }

    const [message] = result.messages;
    const destination = resolveTelegramDestination(
      channelConfig,
      context,
      message.channel
    );

    if (!isSameDestination(destination, prompt)) {
      return false;
    }

    return editSingleMessage(
      context,
      message,
      destination,
      prompt.messageId,
      version
    );
  }

  async function handleEvent(event) {
    const explicitContext = toCommandContext(event);
    const pending = explicitContext ? null : takeInput(event);

    if (pending?.stalePrompt) {
      await reportHint(pending.context, STALE_PROMPT_MESSAGE);
      return true;
    }

    let context = explicitContext || pending?.context;
    // A pending reply belongs to the tap that produced its prompt, so a newer
    // tap from the same actor must make this reply stale.
    const pendingVersion = pending ? currentVersion(context) : undefined;

    if (!context && naturalLanguage?.accepts(event)) {
      context = createContext(event, {
        command: 'start',
        args: [],
        rawArgs: '',
      });
      if (commandGate) {
        const control = await commandGate.check(context);
        if (!control?.available || !control.commandsEnabled) {
          await reportControl(context, control);
          return true;
        }
      }
      const inferenceVersion = interactionVersions.get(
        getInteractionKey(context)
      );
      const parsed = await naturalLanguage.classify(event);
      if (
        interactionVersions.get(getInteractionKey(context)) !== inferenceVersion
      )
        return true;
      if (parsed.ignored) return true;
      if (parsed.message) {
        await sendResult(
          context,
          createTextResult(parsed.message, [], { channel: 'source' })
        );
        return true;
      }
      context = createContext(event, parsed);
    }

    if (!context) {
      return false;
    }

    if (commandGate) {
      const control = await commandGate.check(context);
      if (!control?.available || !control.commandsEnabled) {
        if (explicitContext) clearInput(context);
        await reportControl(context, control);
        return true;
      }
    }

    if (pending && !isCurrent(context, pendingVersion)) {
      return true;
    }

    if (explicitContext) {
      clearInput(context);
    }
    const version = pending ? pendingVersion : composeVersion(context);
    const routed = await router.run(context);

    if (!isCurrent(context, version)) return true;

    if (!routed.handled) {
      if (pending) {
        pendingInputs.set(pending.key, pending.pending);
      }
      return false;
    }

    try {
      const edited =
        pending &&
        (await editPendingPrompt(pending, context, routed.result, version));
      if (!edited) {
        await sendResult(context, routed.result, version);
      }
    } catch (error) {
      if (!pending?.pending.kind) throw error;
      if (isCurrent(context, version)) {
        pendingInputs.set(pending.key, pending.pending);
        await reportError(
          event,
          new Error('Telegram compose preview failed.'),
          context
        );
      }
    }
    return true;
  }

  async function handleAction(query) {
    const parsed = parseTelegramCommandAction(query?.data);
    const context = createContext(
      {
        ...query?.message,
        text: query?.data?.slice(TELEGRAM_COMMAND_ACTION_PREFIX.length),
        from: query?.from,
      },
      parsed
    );

    if (!context) {
      return false;
    }

    // Claim the tap before any awaited work, so an older tap that stalls on the
    // acknowledgement or the command gate cannot win over a newer one.
    const claimedVersion = claimInteraction(context);
    // Compose taps keep their pre-existing versioning: their confirmations must
    // keep reporting even when another tap lands meanwhile.
    const version = usesComposeDelivery(context)
      ? composeVersion(context)
      : claimedVersion;

    // Acknowledge the Telegram click before permission or state API work.
    // This prevents the button from appearing frozen during a slow request.
    if (typeof bot.answerCallbackQuery === 'function' && query?.id != null) {
      try {
        await bot.answerCallbackQuery(query.id, {
          text: '',
          show_alert: false,
        });
      } catch (error) {
        onError(error);
      }
    }

    if (!isCurrent(context, version)) {
      return true;
    }

    if (commandGate) {
      const control = await commandGate.check(context);
      if (!isCurrent(context, version)) {
        return true;
      }
      if (!control?.available || !control.commandsEnabled) {
        await reportControl(context, control);
        return true;
      }
    }

    const routed = await router.run(context);

    if (!isCurrent(context, version)) {
      return true;
    }

    // The tap is going ahead, so any pending answer it replaces is dropped.
    dropInput(context);

    if (!routed.handled) {
      return false;
    }

    const edited = await editTappedMessage(
      query,
      context,
      routed.result,
      version
    );

    if (!edited) {
      await sendResult(context, routed.result, version);
    }

    return true;
  }

  async function reportError(event, error, knownContext) {
    onError(error);
    const context = knownContext || toCommandContext(event);

    if (!context) {
      return;
    }

    try {
      const { chatId, threadId } = resolveTelegramDestination(
        channelConfig,
        context,
        'source'
      );
      await bot.sendMessage(chatId, errorMessage, {
        ...(threadId != null ? { message_thread_id: threadId } : {}),
      });
    } catch (sendError) {
      onError(sendError);
    }
  }

  async function reportActionError(query, error) {
    onError(error);
    const sourceChatId = query?.message?.chat?.id;

    if (sourceChatId == null) {
      return;
    }

    try {
      const { chatId, threadId } = resolveTelegramDestination(
        channelConfig,
        {
          actor: { externalId: query.from?.id },
          conversation: {
            externalId: sourceChatId,
            threadId: query.message.message_thread_id,
            type: query.message.chat.type,
          },
          command: parseTelegramCommandAction(query.data)?.command,
        },
        'source'
      );
      await bot.sendMessage(chatId, errorMessage, {
        ...(threadId != null ? { message_thread_id: threadId } : {}),
      });
    } catch (sendError) {
      onError(sendError);
    }
  }

  async function reportHint(context, text) {
    try {
      const { chatId, threadId } = resolveTelegramDestination(
        channelConfig,
        context,
        'source'
      );
      await bot.sendMessage(chatId, text, {
        ...(threadId != null ? { message_thread_id: threadId } : {}),
      });
    } catch (error) {
      onError(error);
    }
  }

  async function reportControl(context, control) {
    const text =
      control?.available === false
        ? '⚠️ Bot commands are temporarily unavailable. Please try again later.'
        : '⏸️ Bot commands are currently paused.';
    try {
      const { chatId, threadId } = resolveTelegramDestination(
        channelConfig,
        context,
        'source'
      );
      await bot.sendMessage(chatId, text, {
        ...(threadId != null ? { message_thread_id: threadId } : {}),
      });
    } catch (error) {
      onError(error);
    }
  }

  const eventHandler = event => {
    void handleEvent(event).catch(error => reportError(event, error));
  };

  const registeredActionHandler = async query => {
    try {
      return await handleAction(query);
    } catch (error) {
      await reportActionError(query, error);
      return true;
    }
  };

  const actionEventHandler = query => {
    void registeredActionHandler(query);
  };

  function start() {
    if (!started) {
      if (registerActionHandler) {
        unregisterActionHandler =
          registerActionHandler(registeredActionHandler) || null;
      } else {
        bot.on('callback_query', actionEventHandler);
        usesDirectActionListener = true;
      }

      bot.on('message', eventHandler);
      started = true;
    }

    return adapter;
  }

  function stop() {
    if (!started) {
      return;
    }

    if (typeof bot.removeListener === 'function') {
      bot.removeListener('message', eventHandler);

      if (usesDirectActionListener) {
        bot.removeListener('callback_query', actionEventHandler);
      }
    }

    if (typeof unregisterActionHandler === 'function') {
      unregisterActionHandler();
    }

    pendingInputs.clear();
    naturalLanguage?.stop();
    interactionVersions.clear();
    unregisterActionHandler = null;
    usesDirectActionListener = false;
    started = false;
  }

  const adapter = Object.freeze({
    capabilities: TELEGRAM_CAPABILITIES,
    toCommandContext,
    sendResult,
    handleEvent,
    handleAction,
    start,
    stop,
  });

  return adapter;
}

module.exports = {
  TELEGRAM_CAPABILITIES,
  createTelegramChannelConfig,
  createTelegramAdapter,
  parseInternalActionText,
  parseCommandText,
  parseTelegramCommandAction,
};

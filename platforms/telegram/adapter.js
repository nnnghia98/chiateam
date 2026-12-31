const { randomBytes } = require('node:crypto');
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
  '⚠️ Câu hỏi này đã cũ. Vui lòng trả lời câu hỏi mới nhất của bot.';

const MAX_REMEMBERED_PROMPTS = 5;
const MAX_PROMPT_SESSIONS = 100;

const COMPOSE_COMMANDS = Object.freeze(['zalosay', 'say']);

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
  const promptMessages = new Map();
  const promptSessions = new Map();
  const menuOwners = new Map();
  const admittedTapSequences = new Map();
  const editChains = new Map();
  const messageButtons = new Map();
  let nextTapSequence = 0;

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

  function rememberPromptMessage(context, promptMessageId) {
    const key = getInteractionKey(context);
    const current = now();
    const prompts = (promptMessages.get(key) ?? []).filter(
      entry => entry.expiresAt > current
    );

    prompts.push({
      messageId: promptMessageId,
      expiresAt: current + interactionTtlMs,
    });
    promptMessages.set(key, prompts.slice(-MAX_REMEMBERED_PROMPTS));
  }

  function isRememberedPromptMessage(context, messageId) {
    const prompts = promptMessages.get(getInteractionKey(context));

    if (!prompts) {
      return false;
    }

    const current = now();

    return prompts.some(
      entry => entry.expiresAt > current && entry.messageId === messageId
    );
  }

  function menuKey(chatId, messageId) {
    return `${chatId}:${messageId}`;
  }

  function releaseMenuOwner(session, token) {
    if (!session) {
      return;
    }

    const key = menuKey(session.chatId, session.menuMessageId);
    if (menuOwners.get(key) === token) {
      menuOwners.delete(key);
    }
  }

  function normalizeInlineMarkup(markup) {
    const rows =
      markup && Array.isArray(markup.inline_keyboard)
        ? markup.inline_keyboard
        : [];

    return {
      // The adapter's own Back row is never part of the menu a prompt should
      // restore. Dropping it here prevents stacked `ib:` buttons when the user
      // opens another prompt from an already-armed menu.
      inline_keyboard: rows
        .filter(
          row => !row.some(button => isPromptBackData(button?.callback_data))
        )
        .map(row => row.map(button => ({ ...button }))),
    };
  }

  function createPromptToken() {
    let token;

    do {
      token = `ib:${randomBytes(6).toString('hex')}`;
    } while (promptSessions.has(token));

    return token;
  }

  function sweepPromptSessions() {
    const current = now();

    for (const [token, session] of promptSessions) {
      if (session.expiresAt <= current) {
        promptSessions.delete(token);
        releaseMenuOwner(session, token);
      }
    }

    while (promptSessions.size >= MAX_PROMPT_SESSIONS) {
      let oldestToken = null;
      let oldestExpiry = Infinity;

      for (const [token, session] of promptSessions) {
        if (session.expiresAt < oldestExpiry) {
          oldestExpiry = session.expiresAt;
          oldestToken = token;
        }
      }

      if (oldestToken == null) {
        break;
      }

      const session = promptSessions.get(oldestToken);
      promptSessions.delete(oldestToken);
      releaseMenuOwner(session, oldestToken);
    }
  }

  function withBackButton(markup, token) {
    return {
      inline_keyboard: [
        ...markup.inline_keyboard.map(row =>
          row.map(button => ({ ...button }))
        ),
        [{ text: '◀️ Quay lại', callback_data: token }],
      ],
    };
  }

  async function deleteMessageBestEffort(chatId, messageId) {
    const id = Number(messageId);

    if (
      typeof bot.deleteMessage !== 'function' ||
      chatId == null ||
      !Number.isSafeInteger(id) ||
      id <= 0
    ) {
      return false;
    }

    try {
      await bot.deleteMessage(chatId, id);
      return true;
    } catch {
      // The prompt may already be gone or too old to delete. The reply flow
      // must still finish, so cleanup stays best-effort.
      return false;
    }
  }

  async function setReplyMarkup(
    chatId,
    messageId,
    markup,
    fallbackText,
    { token = null, isFresh = null } = {}
  ) {
    const key = menuKey(chatId, messageId);
    const canApply = () =>
      (token == null || menuOwners.get(key) === token) &&
      (isFresh == null || isFresh());

    if (typeof bot.editMessageReplyMarkup === 'function') {
      try {
        const edited = await queueEdit(key, () =>
          canApply()
            ? bot.editMessageReplyMarkup(
                { inline_keyboard: markup.inline_keyboard },
                { chat_id: String(chatId), message_id: messageId }
              )
            : false
        );
        if (edited !== false) {
          return true;
        }
      } catch {
        // Older or restricted clients cannot edit markup alone; fall back to
        // rewriting the same text with the new markup when possible.
      }
    }

    if (
      typeof bot.editMessageText === 'function' &&
      typeof fallbackText === 'string'
    ) {
      try {
        const edited = await queueEdit(key, () =>
          canApply()
            ? bot.editMessageText(fallbackText, {
                chat_id: String(chatId),
                message_id: messageId,
                reply_markup: markup,
              })
            : false
        );
        return edited !== false;
      } catch {
        return false;
      }
    }

    return false;
  }

  async function dismissPromptArtifacts(pending) {
    const prompt = pending?.prompt;
    if (!prompt) {
      return;
    }

    const menu = prompt.menu;
    if (!menu || !menu.backToken) {
      if (String(prompt.messageId) !== String(menu?.messageId)) {
        await deleteMessageBestEffort(prompt.chatId, prompt.messageId);
      }
      return;
    }

    if (String(prompt.messageId) !== String(menu.messageId)) {
      await deleteMessageBestEffort(prompt.chatId, prompt.messageId);
    }

    const session = promptSessions.get(menu.backToken);
    promptSessions.delete(menu.backToken);

    if (session) {
      const restored = await setReplyMarkup(
        session.chatId,
        session.menuMessageId,
        session.originalMarkup,
        session.menuText,
        { token: menu.backToken }
      );
      if (restored) {
        releaseMenuOwner(session, menu.backToken);
      }
    }
  }

  function clearInputState(context) {
    const key = getInteractionKey(context);
    pendingInputs.delete(key);
    interactionVersions.set(key, Symbol());
  }

  async function dismissInput(context) {
    const key = getInteractionKey(context);
    const pending = pendingInputs.get(key);
    pendingInputs.delete(key);
    interactionVersions.set(key, Symbol());

    if (pending && COMPOSE_COMMANDS.includes(pending.command)) {
      return;
    }

    await dismissPromptArtifacts(pending);
  }

  function withoutPromptActions(result) {
    return {
      ...result,
      messages: result.messages.map(message =>
        message.input != null ? { ...message, actions: [] } : message
      ),
    };
  }

  // A typed-input step launched from an inline menu keeps that menu as the
  // context card and adds a Back button. The prompt itself is a second,
  // button-free message that can be deleted without losing the menu.
  async function armPromptMenu(query, context, isSuperseded = () => false) {
    if (isSuperseded()) {
      return null;
    }

    const source = query?.message;
    const menuMessageId = Number(source?.message_id);

    if (
      context.conversation.type !== 'private' ||
      !Number.isSafeInteger(menuMessageId) ||
      menuMessageId <= 0 ||
      source?.date === 0 ||
      source?.chat?.id == null
    ) {
      return null;
    }

    const originalMarkup = normalizeInlineMarkup(source.reply_markup);
    sweepPromptSessions();

    for (const [token, session] of promptSessions) {
      if (
        session.key === getInteractionKey(context) &&
        session.menuMessageId === menuMessageId
      ) {
        promptSessions.delete(token);
        releaseMenuOwner(session, token);
      }
    }

    const token = createPromptToken();
    const session = {
      key: getInteractionKey(context),
      actorId: String(context.actor.externalId),
      chatId: String(source.chat.id),
      threadId: source.message_thread_id ?? null,
      menuMessageId,
      menuText: source.text,
      originalMarkup,
      promptChatId: null,
      promptMessageId: null,
      expiresAt: now() + interactionTtlMs,
    };
    promptSessions.set(token, session);
    menuOwners.set(menuKey(session.chatId, menuMessageId), token);

    const edited = await setReplyMarkup(
      session.chatId,
      menuMessageId,
      withBackButton(originalMarkup, token),
      source.text,
      { token, isFresh: () => !isSuperseded() }
    );

    if (!edited) {
      promptSessions.delete(token);
      releaseMenuOwner(session, token);
      return null;
    }

    return {
      chatId: session.chatId,
      threadId: session.threadId,
      messageId: menuMessageId,
      backToken: token,
      originalMarkup,
    };
  }

  async function handlePromptBack(query) {
    const token = String(query?.data ?? '');
    const session = promptSessions.get(token);

    if (!session) {
      return true;
    }

    const matchesOwner =
      String(session.actorId) === String(query?.from?.id) &&
      String(session.chatId) === String(query?.message?.chat?.id) &&
      String(session.threadId ?? '') ===
        String(query?.message?.message_thread_id ?? '') &&
      Number(session.menuMessageId) === Number(query?.message?.message_id);

    if (!matchesOwner) {
      return true;
    }

    if (session.expiresAt <= now()) {
      promptSessions.delete(token);
      releaseMenuOwner(session, token);
      return true;
    }

    const pending = pendingInputs.get(session.key);
    if (pending?.prompt?.menu?.backToken === token) {
      pendingInputs.delete(session.key);
      interactionVersions.set(session.key, Symbol());
    }
    await deleteMessageBestEffort(
      session.promptChatId,
      session.promptMessageId
    );
    const restored = await setReplyMarkup(
      session.chatId,
      session.menuMessageId,
      session.originalMarkup,
      session.menuText,
      { token }
    );
    promptSessions.delete(token);

    if (restored) {
      releaseMenuOwner(session, token);
    }

    return true;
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

    if (Number.isSafeInteger(promptMessageId) && promptMessageId > 0) {
      rememberPromptMessage(context, promptMessageId);

      const menu = prompt?.menu;
      const session = menu?.backToken
        ? promptSessions.get(menu.backToken)
        : null;
      if (session) {
        session.promptChatId = prompt.chatId;
        session.promptMessageId = promptMessageId;
        session.expiresAt = now() + interactionTtlMs;
      }
    }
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

  function claimTap() {
    nextTapSequence += 1;
    return nextTapSequence;
  }

  function admitTap(context, tapSeq) {
    const key = getInteractionKey(context);
    const latest = admittedTapSequences.get(key);

    if (latest != null && tapSeq < latest) {
      return false;
    }

    admittedTapSequences.set(key, tapSeq);
    return true;
  }

  function isTapAdmitted(context, tapSeq) {
    return (
      tapSeq == null ||
      admittedTapSequences.get(getInteractionKey(context)) === tapSeq
    );
  }

  function recordMessageButtons(chatId, messageId, hasButtons) {
    if (messageId == null) {
      return;
    }

    messageButtons.set(`${chatId}:${messageId}`, hasButtons);
  }

  // A confirmation or prompt that already replaced a menu must not be replaced
  // again by a tap from the old menu. Unknown messages keep today's behaviour.
  function canReplaceMessage(chatId, messageId, requireButtons) {
    if (!requireButtons) {
      return true;
    }

    const hasButtons = messageButtons.get(`${chatId}:${messageId}`);

    return hasButtons == null || hasButtons === true;
  }

  function queueEdit(key, task) {
    const previous = editChains.get(key) ?? Promise.resolve();
    const next = previous.then(task, task);
    editChains.set(key, next);
    const release = () => {
      if (editChains.get(key) === next) {
        editChains.delete(key);
      }
    };
    void next.then(release, release);

    return next;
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

    // An expired interaction is discarded before any reply handling.
    if (pending.expiresAt <= now()) {
      pendingInputs.delete(key);
      return null;
    }

    // An explicit reply to a prompt this adapter issued earlier must not feed
    // the active prompt. Compose prompts keep their pre-existing behaviour and
    // other replies keep today's behaviour.
    const replyTo = event.reply_to_message;
    const replyMessageId = Number(replyTo?.message_id);
    if (
      !COMPOSE_COMMANDS.includes(pending.command) &&
      replyTo?.from?.is_bot === true &&
      Number.isSafeInteger(replyMessageId) &&
      replyMessageId !== pending.prompt?.messageId &&
      isRememberedPromptMessage(baseContext, replyMessageId)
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

  function resolveMessageDestination(
    context,
    channel,
    { preserveSource = false } = {}
  ) {
    if (preserveSource && channel === 'source') {
      return {
        chatId: context.conversation.externalId,
        threadId: context.conversation.threadId ?? null,
      };
    }

    return resolveTelegramDestination(channelConfig, context, channel);
  }

  async function sendResult(
    context,
    result,
    version,
    isSuperseded = () => false,
    promptMenu = null,
    { preserveSource = false } = {}
  ) {
    let replyKeyboardAttached = false;
    for (const message of result.messages) {
      if (!isCurrent(context, version)) return;
      // A superseded interaction only delivers plain messages; prompts and
      // menus belong to an interaction the person has already moved past.
      if (
        isSuperseded() &&
        (message.actions.length > 0 || message.input != null)
      ) {
        continue;
      }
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
      const { chatId, threadId } = resolveMessageDestination(
        context,
        message.channel,
        { preserveSource }
      );
      delete options.message_thread_id;
      if (threadId != null) options.message_thread_id = threadId;

      let photoFailed = false;
      if (message.photoBuffer || message.photoUrl) {
        const photoOptions =
          threadId == null ? {} : { message_thread_id: threadId };
        const photoFileOptions = message.photoBuffer
          ? {
              filename: message.photoFilename || 'vietqr.png',
              contentType: message.photoContentType || 'image/png',
            }
          : {};
        try {
          await bot.sendPhoto(
            chatId,
            message.photoBuffer || message.photoUrl,
            photoOptions,
            photoFileOptions
          );
        } catch (error) {
          if (!message.photoFallback) throw error;
          photoFailed = true;
          console.error('[telegram] Could not send photo:', error.message);
        }
        if (!isCurrent(context, version)) return;
        if (photoFailed) {
          rendered.text = `⚠️ Không gửi được ảnh QR. Thông tin chuyển khoản:\n\n${rendered.text}`;
        }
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

      recordMessageButtons(
        chatId,
        sent?.message_id,
        message.actions.length > 0
      );

      // A prompt sent as a new message is the newest prompt on screen once the
      // send completes, unless a newer interaction or Back already dismissed it.
      const superseded = isSuperseded();
      if (promptMenu?.backToken && !promptSessions.has(promptMenu.backToken)) {
        await deleteMessageBestEffort(chatId, sent?.message_id);
        continue;
      }

      if (isCurrent(context, version) && !superseded)
        rememberInput(inputContext, message.input, {
          chatId,
          threadId: promptThreadId,
          messageId: sent?.message_id,
          ...(promptMenu ? { menu: promptMenu } : {}),
        });
      else if (message.input != null) {
        // The prompt landed after its interaction was superseded. Remember it
        // so a reply to this bubble gets the stale-prompt warning instead of
        // being applied to the newer prompt.
        const promptId = Number(sent?.message_id);
        if (Number.isSafeInteger(promptId) && promptId > 0) {
          rememberPromptMessage(inputContext, promptId);
        }
      }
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

    if (message.input != null) {
      return false;
    }

    if (
      message.replaceSource === true ||
      context.command === 'dempoll' ||
      context.command === 'demvote'
    ) {
      return true;
    }

    // Group menus are shared; unmarked plain replies stay separate.
    return message.actions.length > 0;
  }

  async function editSingleMessage(
    context,
    message,
    destination,
    messageId,
    version,
    isSuperseded = () => false,
    requireButtons = false,
    menuToken = null
  ) {
    if (
      message.photoBuffer ||
      message.photoUrl ||
      needsReplyKeyboard(context, message)
    ) {
      return false;
    }

    const ownsMenu = () =>
      menuToken == null ||
      menuOwners.get(menuKey(destination.chatId, messageId)) === menuToken;

    if (
      !isCurrent(context, version) ||
      isSuperseded() ||
      !ownsMenu() ||
      !canReplaceMessage(destination.chatId, messageId, requireButtons)
    ) {
      return false;
    }

    const rendered = formatter(message);
    const edited = await queueEdit(`${destination.chatId}:${messageId}`, () => {
      // The edit may have waited behind another one; a newer interaction means
      // this message now belongs to something the person has moved past, and a
      // confirmation that replaced the menu must stay readable. A newer prompt
      // may also have taken ownership of the same menu while this edit waited.
      if (
        isSuperseded() ||
        !ownsMenu() ||
        !canReplaceMessage(destination.chatId, messageId, requireButtons)
      ) {
        return false;
      }

      return editMessageInPlace(rendered, destination.chatId, messageId);
    });

    if (!edited) {
      return false;
    }

    recordMessageButtons(
      destination.chatId,
      messageId,
      message.actions.length > 0
    );

    if (isSuperseded()) {
      // The edit was already in flight when the interaction was superseded. The
      // prompt is on screen but not armed, so a reply to it gets the stale
      // warning while plain typing still reaches the newer prompt.
      if (message.input != null) {
        rememberPromptMessage(context, messageId);
      }

      return true;
    }

    if (isCurrent(context, version)) {
      rememberInput(
        buildInputContext(context, destination.chatId, destination.threadId),
        message.input,
        { ...destination, messageId }
      );
    }

    return true;
  }

  function usesComposeDelivery(context) {
    return COMPOSE_COMMANDS.includes(context.command);
  }

  async function editTappedMessage(
    query,
    context,
    result,
    version,
    isSuperseded
  ) {
    const sourceMessage = query?.message;
    const messageId = Number(sourceMessage?.message_id);

    const isComposeMenuStep =
      result.messages.length === 1 &&
      result.messages[0]?.input == null &&
      result.messages[0]?.actions?.length > 0;

    if (
      (usesComposeDelivery(context) && !isComposeMenuStep) ||
      result.messages.length !== 1 ||
      !Number.isSafeInteger(messageId) ||
      messageId <= 0 ||
      sourceMessage.date === 0 ||
      sourceMessage.chat?.id == null
    ) {
      return false;
    }

    const [message] = result.messages;
    const destination = resolveMessageDestination(context, message.channel, {
      preserveSource: true,
    });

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

    return editSingleMessage(
      context,
      message,
      destination,
      messageId,
      version,
      isSuperseded,
      true
    );
  }

  async function replaceCrossThreadTappedMessage(
    query,
    context,
    result,
    version,
    isSuperseded
  ) {
    const sourceMessage = query?.message;
    const messageId = Number(sourceMessage?.message_id);

    const isComposeMenuStep =
      result.messages.length === 1 &&
      result.messages[0]?.input == null &&
      result.messages[0]?.actions?.length > 0;

    if (
      (usesComposeDelivery(context) && !isComposeMenuStep) ||
      result.messages.length !== 1 ||
      !Number.isSafeInteger(messageId) ||
      messageId <= 0 ||
      sourceMessage.date === 0 ||
      sourceMessage.chat?.id == null
    ) {
      return false;
    }

    const [message] = result.messages;

    if (
      message.replaceSource !== true ||
      message.input != null ||
      (message.channel === 'private' && context.conversation.type !== 'private')
    ) {
      return false;
    }

    const source = {
      chatId: String(sourceMessage.chat.id),
      threadId:
        sourceMessage.message_thread_id == null
          ? null
          : String(sourceMessage.message_thread_id),
    };
    const destination = resolveMessageDestination(context, message.channel, {
      preserveSource: true,
    });

    if (
      String(destination.chatId) !== String(source.chatId) ||
      isSameDestination(destination, source)
    ) {
      return false;
    }

    return editSingleMessage(
      context,
      message,
      source,
      messageId,
      version,
      isSuperseded,
      true
    );
  }

  async function editPendingPrompt(
    pending,
    context,
    result,
    version,
    isSuperseded
  ) {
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
      version,
      isSuperseded
    );
  }

  async function editLinkedMenu(
    pending,
    context,
    result,
    version,
    isSuperseded
  ) {
    const menu = pending?.pending?.prompt?.menu;

    if (
      !menu ||
      result.messages.length !== 1 ||
      result.messages[0]?.input != null ||
      usesComposeDelivery(context) ||
      context.conversation.type !== 'private'
    ) {
      return false;
    }

    const [message] = result.messages;
    const destination = resolveTelegramDestination(
      channelConfig,
      context,
      message.channel
    );

    if (!isSameDestination(destination, menu)) {
      return false;
    }

    const edited = await editSingleMessage(
      context,
      message,
      destination,
      menu.messageId,
      version,
      isSuperseded,
      true,
      menu.backToken ?? null
    );

    if (edited && menu.backToken) {
      promptSessions.delete(menu.backToken);
      const key = menuKey(menu.chatId, menu.messageId);
      if (menuOwners.get(key) === menu.backToken) {
        menuOwners.delete(key);
      }
    }

    return edited;
  }

  function isPromptBackData(data) {
    return typeof data === 'string' && data.startsWith('ib:');
  }

  async function deliverTappedInputPrompt(
    query,
    context,
    result,
    version,
    isSuperseded
  ) {
    if (!isCurrent(context, version) || isSuperseded()) {
      return;
    }

    const [message] = result.messages;
    const destination = resolveMessageDestination(context, message.channel, {
      preserveSource: true,
    });
    const source = query?.message;
    const sameDestination =
      source?.chat?.id != null &&
      isSameDestination(destination, {
        chatId: source.chat.id,
        threadId: source.message_thread_id,
      });

    const menu = sameDestination
      ? await armPromptMenu(query, context, isSuperseded)
      : null;

    await sendResult(
      context,
      withoutPromptActions(result),
      version,
      isSuperseded,
      menu,
      { preserveSource: true }
    );

    if (!menu) {
      return;
    }

    const stored = pendingInputs.get(getInteractionKey(context));
    const armed = stored?.prompt?.menu?.backToken === menu.backToken;

    if (!armed) {
      const session = promptSessions.get(menu.backToken);
      promptSessions.delete(menu.backToken);
      const restored = await setReplyMarkup(
        menu.chatId,
        menu.messageId,
        menu.originalMarkup,
        source?.text,
        { token: menu.backToken }
      );
      if (restored) {
        releaseMenuOwner(session, menu.backToken);
      }
    }
  }

  async function handleEvent(event) {
    const explicitContext = toCommandContext(event);
    const pending = explicitContext ? null : takeInput(event);

    if (pending?.stalePrompt) {
      await reportHint(pending.context, STALE_PROMPT_MESSAGE);
      return true;
    }

    let context = explicitContext || pending?.context;
    // Captured in the same tick as takeInput: a tap or typed command admitted
    // since then bumps the version and supersedes this reply.
    const replyVersion = pending ? currentVersion(context) : undefined;
    const isSuperseded = () =>
      pending != null &&
      // Cross-platform compose replies keep their pre-existing behaviour.
      !COMPOSE_COMMANDS.includes(pending.pending.command) &&
      currentVersion(context) !== replyVersion;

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
        if (explicitContext) clearInputState(context);
        await reportControl(context, control);
        return true;
      }
    }

    if (explicitContext) {
      if (usesComposeDelivery(context)) {
        clearInputState(context);
      } else {
        await dismissInput(context);
      }
    }
    const version = composeVersion(context);
    const routed = await router.run(context);

    if (!isCurrent(context, version)) return true;

    if (!routed.handled) {
      if (pending) {
        pendingInputs.set(pending.key, pending.pending);
      }
      return false;
    }

    try {
      let edited = false;

      if (pending && COMPOSE_COMMANDS.includes(pending.pending.command)) {
        // The zalosay compose flow keeps its original preview behaviour.
        edited = await editPendingPrompt(
          pending,
          context,
          routed.result,
          version,
          isSuperseded
        );
      } else if (pending) {
        const prompt = pending.pending.prompt;
        if (prompt) {
          await deleteMessageBestEffort(prompt.chatId, prompt.messageId);
        }

        const reprompt = routed.result.messages.some(
          message => message.input != null
        );

        if (reprompt) {
          await sendResult(
            context,
            withoutPromptActions(routed.result),
            version,
            isSuperseded,
            prompt?.menu ?? null
          );
          return true;
        }

        edited = await editLinkedMenu(
          pending,
          context,
          routed.result,
          version,
          isSuperseded
        );

        if (
          !edited &&
          prompt?.menu &&
          !isSuperseded() &&
          canReplaceMessage(prompt.menu.chatId, prompt.menu.messageId, true)
        ) {
          const session = promptSessions.get(prompt.menu.backToken);
          promptSessions.delete(prompt.menu.backToken);
          const restored = await setReplyMarkup(
            prompt.menu.chatId,
            prompt.menu.messageId,
            prompt.menu.originalMarkup,
            undefined,
            { token: prompt.menu.backToken }
          );
          if (restored) {
            releaseMenuOwner(session, prompt.menu.backToken);
          }
        }
      }

      if (!edited) {
        await sendResult(context, routed.result, version, isSuperseded);
        if (
          pending &&
          COMPOSE_COMMANDS.includes(pending.pending.command) &&
          pending.pending.prompt
        ) {
          await deleteMessageBestEffort(
            pending.pending.prompt.chatId,
            pending.pending.prompt.messageId
          );
        }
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

  async function acknowledgeCallback(query) {
    if (typeof bot.answerCallbackQuery !== 'function' || query?.id == null) {
      return;
    }

    try {
      await bot.answerCallbackQuery(query.id, {
        text: '',
        show_alert: false,
      });
    } catch (error) {
      onError(error);
    }
  }

  async function handleAction(query) {
    if (isPromptBackData(query?.data)) {
      await acknowledgeCallback(query);
      const backContext = createContext(
        {
          ...query?.message,
          text: '',
          from: query?.from,
        },
        { command: 'input-back', args: [], rawArgs: '' }
      );

      if (!backContext) {
        return true;
      }

      if (commandGate) {
        const control = await commandGate.check(backContext);
        if (!control?.available || !control.commandsEnabled) {
          await reportControl(backContext, control);
          return true;
        }
      }

      return handlePromptBack(query);
    }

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

    // Compose taps stay out of the tap-ordering bookkeeping entirely.
    const tapSeq = usesComposeDelivery(context) ? null : claimTap();
    const isSuperseded = () =>
      tapSeq != null && !isTapAdmitted(context, tapSeq);

    // Acknowledge the Telegram click before permission or state API work.
    // This prevents the button from appearing frozen during a slow request.
    await acknowledgeCallback(query);

    if (commandGate) {
      const control = await commandGate.check(context);
      if (!control?.available || !control.commandsEnabled) {
        await reportControl(context, control);
        return true;
      }
    }

    // A tap is admitted only after the gate, so a blocked tap supersedes
    // nothing, and a tap older than an admitted one is dropped here.
    if (tapSeq != null && !admitTap(context, tapSeq)) {
      return true;
    }

    const activeComposePrompt = usesComposeDelivery(context)
      ? (pendingInputs.get(getInteractionKey(context))?.prompt ?? null)
      : null;

    if (usesComposeDelivery(context)) {
      clearInputState(context);
    } else {
      await dismissInput(context);
    }
    const version = composeVersion(context);
    const routed = await router.run(context);

    if (!isCurrent(context, version)) return true;

    if (!routed.handled) {
      return false;
    }

    const tappedInput =
      !usesComposeDelivery(context) &&
      routed.result.messages.length === 1 &&
      routed.result.messages[0]?.input != null;

    if (tappedInput) {
      await deliverTappedInputPrompt(
        query,
        context,
        routed.result,
        version,
        isSuperseded
      );
      return true;
    }

    const edited = await editTappedMessage(
      query,
      context,
      routed.result,
      version,
      isSuperseded
    );

    if (!edited) {
      await sendResult(context, routed.result, version, isSuperseded, null, {
        preserveSource: true,
      });
      const replaced = await replaceCrossThreadTappedMessage(
        query,
        context,
        routed.result,
        version,
        isSuperseded
      );
      const shouldDismissSource = routed.result.messages.some(
        message => message.dismissSource === true
      );
      if (
        !replaced &&
        query?.message?.chat?.id != null &&
        query?.message?.message_id != null
      ) {
        let shouldDeleteTapped = shouldDismissSource;

        if (!shouldDeleteTapped && usesComposeDelivery(context)) {
          const tappedNewPrompt = routed.result.messages.some(
            message => message.input != null
          );
          const tappedOwnComposePrompt =
            activeComposePrompt != null &&
            String(activeComposePrompt.chatId) ===
              String(query.message.chat.id) &&
            Number(activeComposePrompt.messageId) ===
              Number(query.message.message_id);

          shouldDeleteTapped = tappedNewPrompt || tappedOwnComposePrompt;
        }

        if (shouldDeleteTapped) {
          await deleteMessageBestEffort(
            query.message.chat.id,
            query.message.message_id
          );
        }
      }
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
    promptSessions.clear();
    menuOwners.clear();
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

const {
  buildQrRosterFromState,
  enrichPlayerRows,
  hasThreeTeamEntries,
  isCompletedPaymentRoster,
  isPaymentSessionCurrent,
  matchPaymentToPlayer,
  normalizeText,
  parseRosterIdentity,
  zaloTokenForPlayer,
} = require('../../core/use-cases/management/payment-session');
const {
  createVietQrPayload,
  normalizeText: normalizeTransferNote,
} = require('./payment-providers/vietqr');
const QRCode = require('qrcode');
const { defaultPaymentRepository } = require('../routes/payments');

const TRANSFER_NOTE_LIMIT = 25;
const QR_UPLOAD_WARNING_CODES = new Set([
  'STORAGE_NOT_CONFIGURED',
  'STORAGE_BUCKET_UNAVAILABLE',
  'QR_BUCKET_NOT_PRIVATE',
  'IMAGE_UPLOAD_FAILED',
  'SIGNED_URL_UNAVAILABLE',
  'SIGNED_URL_INVALID',
  'INVALID_IMAGE_DATA',
  'INVALID_IMAGE_TYPE',
  'IMAGE_TOO_LARGE',
]);

function qrUploadWarningCode(error) {
  const code = String(error?.code || '');
  return QR_UPLOAD_WARNING_CODES.has(code) ? code : 'QR_UPLOAD_FAILED';
}

function buildCaption({ player, amount, bank, note, partial }) {
  const displayName = parseRosterIdentity(player.dbName || player.name).name;
  return [
    `${player.team === 'HOME' ? '⚪' : '⚫'} ${displayName} • ${player.team}`,
    `${partial ? 'Còn phải đóng' : 'Số tiền'}: ${Number(amount).toLocaleString(
      'vi-VN'
    )} VND`,
    `Ngân hàng: ${bank.bankName || bank.bankBin}`,
    `Chủ tài khoản: ${bank.accountName}`,
    `Số tài khoản: ${bank.accountNumber}`,
    `Nội dung CK: ${note}`,
  ].join('\n');
}

function isCompletedForStorage(storage) {
  return isCompletedPaymentRoster(
    storage?.paymentSession?.active === false
      ? { ...storage, paymentSession: null }
      : storage
  );
}

function createPaymentQrService({
  readBotStorage,
  paymentSessions = null,
  getAllPlayers = async () => [],
  getZaloUsers = async () => [],
  linkPlayerZaloUserId = null,
  zaloImageStorageService = null,
  findActiveAccount = () => defaultPaymentRepository.findActiveAccount(),
  env = process.env,
  logger = console,
} = {}) {
  if (typeof readBotStorage !== 'function') {
    throw new TypeError('Payment QR service requires readBotStorage.');
  }

  async function loadPlayers() {
    try {
      const players = await getAllPlayers();
      return Array.isArray(players) ? players : [];
    } catch (error) {
      logger.warn('[payments] Could not load players for QR:', error.message);
      return [];
    }
  }

  async function loadZaloUsers() {
    try {
      const users = await getZaloUsers();
      return Array.isArray(users) ? users : [];
    } catch (error) {
      logger.warn(
        '[payments] Could not load Zalo users for QR:',
        error.message
      );
      return [];
    }
  }

  async function resolveBank() {
    let account = null;

    try {
      account = await findActiveAccount();
    } catch (error) {
      const expectedFallback =
        error?.code === '42P01' ||
        error?.code === 'DATABASE_NOT_CONFIGURED' ||
        /relation .* does not exist/i.test(String(error?.message || ''));
      if (!expectedFallback) {
        logger.warn(
          '[payments] Could not read payment accounts:',
          error.message
        );
      }
    }

    if (account) {
      return {
        bankBin: account.bankBin,
        bankName: account.bankName,
        accountNumber: account.accountNumber,
        accountName: account.accountName,
        source: 'database',
      };
    }

    return {
      bankBin: env.PAYMENT_BANK_BIN,
      accountNumber: env.PAYMENT_ACCOUNT_NUMBER,
      accountName: env.PAYMENT_ACCOUNT_NAME,
      source: 'env',
    };
  }

  function noteMatches(note, roster, player) {
    const result = matchPaymentToPlayer(
      {
        players: roster.players.map(entry => ({
          ...entry,
          status: entry.status === 'paid' ? 'unpaid' : entry.status,
        })),
      },
      { memo: note }
    );
    return result.status === 'matched' && result.player.key === player.key;
  }

  function createTransferNote(roster, player) {
    const dbIdentity = parseRosterIdentity(player.dbName || player.name);
    const zaloIdentity = parseRosterIdentity(
      player.zaloDisplayName || player.name
    );
    const dbName = normalizeTransferNote(dbIdentity.name, TRANSFER_NOTE_LIMIT);
    const zaloName = normalizeTransferNote(
      zaloIdentity.name,
      TRANSFER_NOTE_LIMIT
    );
    const zaloToken = player.zaloUserId
      ? zaloTokenForPlayer(player, roster)
      : null;
    const displayName = player.playerId != null ? dbName : zaloName;

    if (player.paymentCode) {
      const code = String(player.paymentCode).trim().toUpperCase();
      const codeCandidates = [
        `CHIATEAM ${code} ${displayName}`.trim(),
        `CHIATEAM ${code}`,
      ];
      for (const raw of codeCandidates) {
        const note = normalizeTransferNote(raw, TRANSFER_NOTE_LIMIT);
        if (!note) continue;
        if (note.length > TRANSFER_NOTE_LIMIT) continue;
        if (noteMatches(note, roster, player)) return note;
      }
    }

    const prefix =
      player.playerId != null
        ? `CHIATEAM ${player.playerId}`
        : zaloToken
          ? `CHIATEAM ${zaloToken}`
          : 'CHIATEAM';
    const rawCandidates = [`${prefix} ${displayName}`.trim(), prefix];

    for (const raw of rawCandidates) {
      const note = normalizeTransferNote(raw, TRANSFER_NOTE_LIMIT);
      if (!note) continue;
      if (note.length > TRANSFER_NOTE_LIMIT) continue;
      if (noteMatches(note, roster, player)) return note;
    }

    return null;
  }

  async function resolveQrTarget({
    rosterFingerprint,
    playerKey,
    sessionId = null,
  } = {}) {
    const initialStorage = await readBotStorage();
    const dbPlayers = await loadPlayers();
    const zaloUsers = await loadZaloUsers();

    if (hasThreeTeamEntries(initialStorage)) {
      return { ok: false, code: 'THREE_TEAM_UNSUPPORTED' };
    }
    if (
      (!initialStorage.paymentSession ||
        initialStorage.paymentSession.active === false) &&
      isCompletedForStorage(initialStorage)
    ) {
      return { ok: false, code: 'SESSION_COMPLETED' };
    }

    const initialRoster = buildQrRosterFromState(initialStorage);
    const initialPlayer = initialRoster.players.find(
      entry => entry.key === playerKey
    );

    if (initialRoster.fingerprint !== rosterFingerprint) {
      return { ok: false, code: 'STALE_ROSTER' };
    }
    if (
      sessionId &&
      initialRoster.sessionId &&
      initialRoster.sessionId !== sessionId
    ) {
      return { ok: false, code: 'STALE_ROSTER' };
    }

    if (initialPlayer && initialPlayer.remaining <= 0) {
      return {
        ok: false,
        code: 'ALREADY_PAID',
        player: initialPlayer,
      };
    }

    const bank = await resolveBank();
    const bankBin = String(bank.bankBin ?? '').trim();
    const accountNumber = String(bank.accountNumber ?? '').trim();
    const accountName = String(bank.accountName ?? '').trim();

    if (!bankBin || !accountNumber || !accountName) {
      return {
        ok: false,
        code:
          bank.source === 'database'
            ? 'BANK_CONFIG_INVALID'
            : 'BANK_CONFIG_MISSING',
      };
    }

    // Re-read after the awaited account lookup so a payment that landed while
    // we waited cannot produce a stale QR.
    const storage = await readBotStorage();

    if (hasThreeTeamEntries(storage)) {
      return { ok: false, code: 'THREE_TEAM_UNSUPPORTED' };
    }

    let currentSession = storage.paymentSession;
    const isInactiveReviewSession =
      !currentSession || currentSession.active === false;

    if (isInactiveReviewSession && isCompletedForStorage(storage)) {
      return { ok: false, code: 'SESSION_COMPLETED' };
    }
    if (
      !isInactiveReviewSession &&
      !isPaymentSessionCurrent(currentSession, storage)
    ) {
      return { ok: false, code: 'SESSION_OUTDATED' };
    }

    let roster;
    let player;

    if (!isInactiveReviewSession && dbPlayers.length > 0) {
      currentSession = {
        ...currentSession,
        players: enrichPlayerRows(currentSession.players, dbPlayers, {
          zaloUsers,
          activeVote: storage.activeVote,
        }),
      };
    }

    if (isInactiveReviewSession) {
      if (
        initialRoster.fingerprint !== rosterFingerprint ||
        buildQrRosterFromState(storage).fingerprint !== rosterFingerprint
      ) {
        return { ok: false, code: 'STALE_ROSTER' };
      }
      if (!initialPlayer) {
        return { ok: false, code: 'PLAYER_NOT_FOUND' };
      }
      if (
        !paymentSessions ||
        typeof paymentSessions.ensureSessionForQr !== 'function'
      ) {
        return { ok: false, code: 'SESSION_OUTDATED' };
      }

      const ensured = await paymentSessions.ensureSessionForQr();
      if (!ensured?.ok) {
        return { ok: false, code: ensured?.code || 'NO_FEE_ROWS' };
      }

      currentSession = ensured.session;
      const nextStorage = { ...storage, paymentSession: currentSession };
      if (!isPaymentSessionCurrent(currentSession, nextStorage)) {
        return { ok: false, code: 'SESSION_OUTDATED' };
      }

      roster = buildQrRosterFromState(nextStorage);
      const initialIndex = initialRoster.players.findIndex(
        entry => entry.key === initialPlayer.key
      );
      player =
        roster.players.find(
          entry =>
            normalizeText(entry.name) === normalizeText(initialPlayer.name) &&
            entry.team === initialPlayer.team
        ) || roster.players[initialIndex];
    } else {
      roster = buildQrRosterFromState({
        ...storage,
        paymentSession: currentSession,
      });
      if (roster.fingerprint !== rosterFingerprint) {
        return { ok: false, code: 'STALE_ROSTER' };
      }
      if (sessionId && roster.sessionId !== sessionId) {
        return { ok: false, code: 'STALE_ROSTER' };
      }
      player = roster.players.find(entry => entry.key === playerKey);
    }

    if (!player) {
      return { ok: false, code: 'PLAYER_NOT_FOUND' };
    }

    if (player.remaining <= 0) {
      return {
        ok: false,
        code: 'ALREADY_PAID',
        player,
      };
    }

    const note = createTransferNote(roster, player);
    if (!note) {
      return { ok: false, code: 'TRANSFER_NOTE_UNRESOLVED' };
    }

    let qrPayload;
    try {
      qrPayload = createVietQrPayload({
        bankBin,
        accountNumber,
        accountName,
        amount: player.remaining,
        transferNote: note,
      });
    } catch (error) {
      return { ok: false, code: 'BANK_CONFIG_INVALID' };
    }

    let png;
    try {
      png = await QRCode.toBuffer(qrPayload, {
        type: 'png',
        width: 512,
        margin: 2,
        errorCorrectionLevel: 'M',
      });
    } catch (error) {
      return { ok: false, code: 'QR_IMAGE_FAILED' };
    }

    return {
      ok: true,
      player,
      amount: player.remaining,
      partial: player.paidAmount > 0,
      bank: {
        bankBin,
        bankName: bank.bankName || null,
        accountNumber,
        accountName,
      },
      transferNote: note,
      qrPayload,
      qrImageBase64: png.toString('base64'),
      qrImageDataUrl: `data:image/png;base64,${png.toString('base64')}`,
      filename: 'vietqr.png',
      contentType: 'image/png',
      caption: buildCaption({
        player,
        amount: player.remaining,
        bank,
        note,
        partial: player.paidAmount > 0,
      }),
    };
  }

  function buildZaloCaption({ player, amount, bank, note }) {
    const displayName = parseRosterIdentity(
      player.zaloDisplayName || player.name
    ).name;
    return [
      `${displayName} • ${player.team}`,
      `Số tiền: ${Number(amount).toLocaleString('vi-VN')} VND`,
      `Ngân hàng: ${bank.bankName || bank.bankBin}`,
      `Chủ tài khoản: ${bank.accountName}`,
      `Số tài khoản: ${bank.accountNumber}`,
      `Nội dung CK: ${note}`,
    ].join('\n');
  }

  function playerNameCandidates(entry) {
    const rawNames = [entry.name, entry.dbName, entry.zaloDisplayName];
    const normalized = new Set();
    for (const raw of rawNames) {
      if (!raw) continue;
      const value = normalizeText(parseRosterIdentity(raw).name);
      if (value) normalized.add(value);
    }
    return [...normalized];
  }

  function toRosterSummary(roster, entry) {
    return {
      slot: roster.players.indexOf(entry) + 1,
      key: entry.key,
      name: parseRosterIdentity(entry.dbName || entry.name).name,
      team: entry.team,
      remaining: entry.remaining,
    };
  }

  function buildUnpaidSummaries(roster) {
    return roster.players
      .map(entry => toRosterSummary(roster, entry))
      .filter(entry => entry.remaining > 0);
  }

  async function resolveZaloQr({
    zaloUserId,
    zaloDisplayName = null,
    target = null,
    uploadPhoto = false,
  } = {}) {
    const userId = String(zaloUserId ?? '').trim();

    if (!userId) {
      return { ok: false, code: 'ZALO_NOT_LINKED' };
    }

    const initialStorage = await readBotStorage();

    if (hasThreeTeamEntries(initialStorage)) {
      return { ok: false, code: 'THREE_TEAM_UNSUPPORTED' };
    }

    const dbPlayers = await loadPlayers();
    const zaloUsers = await loadZaloUsers();
    let session = initialStorage.paymentSession;
    const isInactiveReviewSession = !session || session.active === false;

    if (isInactiveReviewSession && isCompletedForStorage(initialStorage)) {
      return { ok: false, code: 'SESSION_COMPLETED' };
    }
    if (
      !isInactiveReviewSession &&
      !isPaymentSessionCurrent(session, initialStorage)
    ) {
      return { ok: false, code: 'SESSION_OUTDATED' };
    }

    if (isInactiveReviewSession) {
      if (
        !paymentSessions ||
        typeof paymentSessions.ensureSessionForQr !== 'function'
      ) {
        return { ok: false, code: 'SESSION_OUTDATED' };
      }
      const ensured = await paymentSessions.ensureSessionForQr();
      if (!ensured?.ok) {
        return { ok: false, code: ensured?.code || 'NO_FEE_ROWS' };
      }
      session = ensured.session;
    } else {
      session = {
        ...session,
        players: enrichPlayerRows(session.players, dbPlayers, {
          zaloUsers,
          activeVote: initialStorage.activeVote,
        }),
      };
    }

    const effectiveStorage = {
      ...initialStorage,
      paymentSession: session,
    };

    if (hasThreeTeamEntries(effectiveStorage)) {
      return { ok: false, code: 'THREE_TEAM_UNSUPPORTED' };
    }

    let roster = buildQrRosterFromState(effectiveStorage);
    const trimmedTarget = String(target ?? '').trim();
    let player = null;
    let matchedBy = null;

    if (trimmedTarget) {
      if (/^\d+$/.test(trimmedTarget)) {
        const slotIndex = Number(trimmedTarget) - 1;
        if (slotIndex >= 0 && slotIndex < roster.players.length) {
          player = roster.players[slotIndex];
          matchedBy = 'target-slot';
        } else {
          return {
            ok: false,
            code: 'PLAYER_NOT_FOUND',
            data: { unpaid: buildUnpaidSummaries(roster) },
          };
        }
      } else {
        const query = normalizeText(trimmedTarget);
        const exact = query
          ? roster.players.filter(entry =>
              playerNameCandidates(entry).includes(query)
            )
          : [];
        const matches =
          exact.length > 0
            ? exact
            : query
              ? roster.players.filter(entry =>
                  playerNameCandidates(entry).some(name => name.includes(query))
                )
              : [];

        if (matches.length > 1) {
          return {
            ok: false,
            code: 'ZALO_AMBIGUOUS',
            data: {
              matches: matches.map(entry => toRosterSummary(roster, entry)),
            },
          };
        }
        if (matches.length === 0) {
          return {
            ok: false,
            code: 'PLAYER_NOT_FOUND',
            data: { unpaid: buildUnpaidSummaries(roster) },
          };
        }
        player = matches[0];
        matchedBy = 'target-name';
      }
    } else {
      const idMatches = roster.players.filter(
        entry => String(entry.zaloUserId || '') === userId
      );

      if (idMatches.length > 1) {
        return {
          ok: false,
          code: 'ZALO_AMBIGUOUS',
          data: {
            matches: idMatches.map(entry => toRosterSummary(roster, entry)),
          },
        };
      }
      if (idMatches.length === 1) {
        player = idMatches[0];
        matchedBy = 'zalo-id';
      }

      if (!player) {
        return {
          ok: false,
          code: 'PLAYER_NOT_FOUND',
          data: { unpaid: buildUnpaidSummaries(roster) },
        };
      }
    }

    if (
      matchedBy === 'zalo-id' &&
      player.playerId != null &&
      typeof linkPlayerZaloUserId === 'function'
    ) {
      const dbPlayer = dbPlayers.find(
        entry => Number(entry?.id) === Number(player.playerId)
      );
      if (dbPlayer && !dbPlayer.zalo_user_id) {
        try {
          await linkPlayerZaloUserId(player.playerId, userId);
        } catch (error) {
          logger.warn(
            '[payments] Could not link Zalo user ID to player:',
            error.message
          );
        }
      }
    }

    if (player.remaining <= 0) {
      return { ok: false, code: 'ALREADY_PAID', player };
    }

    const bank = await resolveBank();
    const bankBin = String(bank.bankBin ?? '').trim();
    const accountNumber = String(bank.accountNumber ?? '').trim();
    const accountName = String(bank.accountName ?? '').trim();

    if (!bankBin || !accountNumber || !accountName) {
      return {
        ok: false,
        code:
          bank.source === 'database'
            ? 'BANK_CONFIG_INVALID'
            : 'BANK_CONFIG_MISSING',
      };
    }

    // Revalidate after the awaited bank lookup: a payment, reset, fee change
    // or three-team split during the lookup must not leave a payable QR.
    const freshStorage = await readBotStorage();

    if (hasThreeTeamEntries(freshStorage)) {
      return { ok: false, code: 'THREE_TEAM_UNSUPPORTED' };
    }

    const freshSession = freshStorage.paymentSession;
    if (!freshSession && isCompletedPaymentRoster(freshStorage)) {
      return { ok: false, code: 'SESSION_COMPLETED' };
    }
    if (!freshSession || !isPaymentSessionCurrent(freshSession, freshStorage)) {
      return { ok: false, code: 'SESSION_OUTDATED' };
    }

    const freshPlayers = enrichPlayerRows(freshSession.players, dbPlayers, {
      zaloUsers,
      activeVote: freshStorage.activeVote,
    });
    const freshRoster = buildQrRosterFromState({
      ...freshStorage,
      paymentSession: { ...freshSession, players: freshPlayers },
    });
    const freshPlayer = freshRoster.players.find(
      entry => entry.key === player.key
    );

    if (!freshPlayer) {
      return { ok: false, code: 'PLAYER_NOT_FOUND' };
    }
    if (freshPlayer.remaining <= 0) {
      return { ok: false, code: 'ALREADY_PAID', player: freshPlayer };
    }

    roster = freshRoster;
    player = freshPlayer;

    const note = createTransferNote(roster, player);
    if (!note) {
      return { ok: false, code: 'TRANSFER_NOTE_UNRESOLVED' };
    }

    let qrPayload;
    try {
      qrPayload = createVietQrPayload({
        bankBin,
        accountNumber,
        accountName,
        amount: player.remaining,
        transferNote: note,
      });
    } catch (error) {
      return { ok: false, code: 'BANK_CONFIG_INVALID' };
    }

    let png;
    try {
      png = await QRCode.toBuffer(qrPayload, {
        type: 'png',
        width: 512,
        margin: 2,
        errorCorrectionLevel: 'M',
      });
    } catch (error) {
      return { ok: false, code: 'QR_IMAGE_FAILED' };
    }

    let photoUrl = null;
    if (
      uploadPhoto &&
      typeof zaloImageStorageService?.uploadPrivateImage === 'function'
    ) {
      try {
        const uploaded = await zaloImageStorageService.uploadPrivateImage(
          {
            dataBase64: png.toString('base64'),
            contentType: 'image/png',
          },
          { prefix: `qr/${player.key}`, expiresIn: 300 }
        );
        photoUrl =
          typeof uploaded?.photoUrl === 'string' ? uploaded.photoUrl : null;
      } catch (error) {
        logger.warn(
          '[payments] Could not upload Zalo QR image:',
          qrUploadWarningCode(error)
        );
        photoUrl = null;
      }
    }

    const bankDetails = {
      bankBin,
      bankName: bank.bankName || null,
      accountNumber,
      accountName,
    };

    return {
      ok: true,
      player,
      amount: player.remaining,
      partial: player.paidAmount > 0,
      bank: bankDetails,
      transferNote: note,
      note,
      qrPayload,
      qrImageBase64: png.toString('base64'),
      qrImageDataUrl: `data:image/png;base64,${png.toString('base64')}`,
      filename: 'vietqr.png',
      contentType: 'image/png',
      caption: buildZaloCaption({
        player,
        amount: player.remaining,
        bank: bankDetails,
        note,
      }),
      photoUrl,
    };
  }

  return {
    buildCaption,
    buildRoster: state => buildQrRosterFromState(state),
    createTransferNote,
    resolveQrTarget,
    resolveZaloQr,
  };
}

module.exports = {
  buildCaption,
  createPaymentQrService,
};

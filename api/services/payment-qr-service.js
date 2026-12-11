const {
  buildQrRosterFromState,
  enrichPlayerRows,
  hasThreeTeamEntries,
  isPaymentSessionCurrent,
  matchPaymentToPlayer,
  normalizeText,
  parseRosterIdentity,
} = require('../../core/use-cases/management/payment-session');
const {
  createVietQrPayload,
  normalizeText: normalizeTransferNote,
} = require('./payment-providers/vietqr');
const QRCode = require('qrcode');
const { defaultPaymentRepository } = require('../routes/payments');

const TRANSFER_NOTE_LIMIT = 25;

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

function createPaymentQrService({
  readBotStorage,
  paymentSessions = null,
  getAllPlayers = async () => [],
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
    const identity = parseRosterIdentity(player.dbName || player.name);
    const cleanName = normalizeTransferNote(identity.name, TRANSFER_NOTE_LIMIT);
    const prefix =
      player.playerId != null ? `CHIATEAM ${player.playerId}` : 'CHIATEAM';
    const rawCandidates = [`${prefix} ${cleanName}`.trim(), prefix];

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

    if (hasThreeTeamEntries(initialStorage)) {
      return { ok: false, code: 'THREE_TEAM_UNSUPPORTED' };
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

    if (currentSession && !isPaymentSessionCurrent(currentSession, storage)) {
      return { ok: false, code: 'SESSION_OUTDATED' };
    }

    let roster;
    let player;

    if (currentSession && dbPlayers.length > 0) {
      currentSession = {
        ...currentSession,
        players: enrichPlayerRows(currentSession.players, dbPlayers),
      };
    }

    if (!currentSession) {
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

  return {
    buildCaption,
    buildRoster: state => buildQrRosterFromState(state),
    createTransferNote,
    resolveQrTarget,
  };
}

module.exports = {
  buildCaption,
  createPaymentQrService,
};

const {
  createCommandDefinition,
} = require('../../contracts/command-definition');
const {
  createRichTextResult,
  createTextResult,
} = require('../../contracts/command-result');
const { getMemberIdentity } = require('../teams/team-assignment');
const { normalizeAttendanceVote } = require('./attendance-vote');

const SYNC_MESSAGES = Object.freeze({
  usage: '⚠️ Dùng /sync [keep|replace|cancel].',
  permissionDenied: '⛔ Chỉ admin mới có quyền đồng bộ vote.',
  noVote: '📭 Không có vote nào đang hoạt động để đồng bộ.',
  cancelled: '❌ Đã hủy đồng bộ bench.',
  loadError: '❌ Không thể tải vote và bench hiện tại từ API.',
  saveError: '❌ Không thể lưu bench đã đồng bộ. Vui lòng thử lại.',
});

const SYNC_MODES = new Set(['keep', 'replace', 'cancel']);
const MAX_PREVIEW_NAMES = 12;

function getVotePlatform(activeVote) {
  return (
    String(activeVote?.platform ?? 'telegram')
      .trim()
      .toLowerCase() || 'telegram'
  );
}

function createVoterEntry(voter, platform) {
  const externalId = String(voter.id);
  const identity = { platform, externalId };

  if (platform === 'telegram' && /^\d+$/.test(externalId)) {
    const userId = Number(externalId);

    if (Number.isSafeInteger(userId)) {
      return [userId, { name: voter.name, userId, identity }];
    }
  }

  return [`${platform}:${externalId}`, { name: voter.name, identity }];
}

function createVoteGuestEntry(voter, platform, index) {
  const memberId = `vote-guest:${platform}:${voter.id}:${index}`;

  return [memberId, { name: `${voter.name} ${index}`, memberId }];
}

function syncVoteToBench(activeVote, bench, { mode = 'keep' } = {}) {
  const vote = normalizeAttendanceVote(activeVote);

  if (!vote || !Array.isArray(bench)) {
    return null;
  }

  const validBench = bench.every(
    entry => Array.isArray(entry) && entry.length >= 2
  );

  if (!validBench) {
    return null;
  }

  const platform = getVotePlatform(activeVote);
  const replaceBench = mode === 'replace';
  const nextBench = replaceBench
    ? []
    : bench.map(([key, member]) => [key, member]);
  const usedKeys = new Set(nextBench.map(([key]) => String(key)));
  const usedIdentities = new Set(
    nextBench.map(([, member]) => getMemberIdentity(member))
  );
  const addedNames = [];
  const skippedNames = [];
  const comingVoters = vote.voters.filter(voter => voter.partySize > 0);

  comingVoters.forEach(voter => {
    const voterPlatform = voter.platform || platform;
    const voterEntry = createVoterEntry(voter, voterPlatform);
    const voterKey = String(voterEntry[0]);
    const voterIdentity = getMemberIdentity(voterEntry[1]);

    if (usedKeys.has(voterKey) || usedIdentities.has(voterIdentity)) {
      skippedNames.push(voter.name);
    } else {
      nextBench.push(voterEntry);
      usedKeys.add(voterKey);
      usedIdentities.add(voterIdentity);
      addedNames.push(voter.name);
    }

    for (let index = 1; index < voter.partySize; index += 1) {
      const guestEntry = createVoteGuestEntry(voter, voterPlatform, index);
      const guestKey = String(guestEntry[0]);

      if (usedKeys.has(guestKey)) {
        skippedNames.push(guestEntry[1].name);
      } else {
        nextBench.push(guestEntry);
        usedKeys.add(guestKey);
        usedIdentities.add(getMemberIdentity(guestEntry[1]));
        addedNames.push(guestEntry[1].name);
      }
    }
  });

  return Object.freeze({
    mode: replaceBench ? 'replace' : 'keep',
    replacedCount: replaceBench ? bench.length : 0,
    question: vote.question,
    totalVoters: comingVoters.length,
    bench: nextBench,
    addedNames: Object.freeze(addedNames),
    skippedNames: Object.freeze(skippedNames),
  });
}

function buildConfirmPrompt(bench) {
  const names = bench.map(([, member], index) => {
    const label = String(member?.name ?? '').trim() || `Member ${index + 1}`;
    return `${index + 1}. ${label}`;
  });
  const preview = names.slice(0, MAX_PREVIEW_NAMES);

  if (names.length > MAX_PREVIEW_NAMES) {
    preview.push(`... và ${names.length - MAX_PREVIEW_NAMES} người nữa`);
  }

  return (
    `⚠️ Bench hiện đang có ${bench.length} người:\n` +
    `${preview.join('\n')}\n\n` +
    'Bạn muốn giữ những người đang có trên bench hay ghi đè bằng danh sách poll?'
  );
}

function createConfirmActions() {
  return [
    {
      id: 'sync_keep',
      label: '✅ Giữ người trên bench',
      command: '/sync keep',
      row: 'a',
    },
    {
      id: 'sync_replace',
      label: '🔄 Ghi đè từ poll',
      command: '/sync replace',
      row: 'b',
    },
    {
      id: 'sync_cancel',
      label: '❌ Hủy',
      command: '/sync cancel',
      row: 'c',
    },
    {
      id: 'sync_back',
      label: '◀️ Quay lại',
      command: '/hub bench',
      row: 'd',
    },
  ];
}

function buildSyncSegments(result) {
  const segments = [
    { text: '🔄 ĐÃ ĐỒNG BỘ TỪ VOTE', bold: true },
    { text: `\n\n📊 Vote: "${result.question}"` },
    { text: `\n👥 Tổng số người vote: ${result.totalVoters}\n` },
  ];

  if (result.mode === 'replace' && result.replacedCount > 0) {
    segments.push({
      text: `🧹 Đã thay thế ${result.replacedCount} người cũ trên bench.\n`,
    });
  }

  if (result.addedNames.length > 0) {
    segments.push(
      {
        text: `\n✅ Đã thêm vào bench (${result.addedNames.length}):\n`,
        bold: true,
      },
      {
        text: result.addedNames
          .map((name, index) => `${index + 1}. ${name}`)
          .join('\n'),
      },
      { text: '\n' }
    );
  }

  if (result.skippedNames.length > 0) {
    segments.push(
      {
        text: `\n⏭️ Đã có trong bench (${result.skippedNames.length}):\n`,
        bold: true,
      },
      {
        text: result.skippedNames
          .map((name, index) => `${index + 1}. ${name}`)
          .join('\n'),
      }
    );
  }

  if (result.addedNames.length === 0 && result.skippedNames.length === 0) {
    segments.push({ text: '\nKhông có người tham gia để đồng bộ.' });
  }

  return segments;
}

const createDefaultResult = text =>
  createTextResult(text, [], { channel: 'default' });

function createSyncCommand() {
  return createCommandDefinition({
    name: 'sync',
    aliases: [],
    instruction: {
      usage: '/sync [keep|replace|cancel]',
      description: 'Atomically sync attending voters to the bench',
      permission: 'admin',
    },
    stateKeys: ['activeVote', 'bench'],
    condition: async (context, state) => {
      if (context.args.length > 1) {
        return { ok: false, code: 'INVALID_ARGUMENTS' };
      }

      const mode =
        context.args.length === 1
          ? String(context.args[0]).trim().toLowerCase()
          : null;

      if (mode != null && !SYNC_MODES.has(mode)) {
        return { ok: false, code: 'INVALID_ARGUMENTS' };
      }

      if (mode === 'cancel') {
        return { ok: true, mode: 'cancel' };
      }

      if (state.activeVote == null) {
        return { ok: false, code: 'NO_ACTIVE_VOTE' };
      }

      const result = syncVoteToBench(state.activeVote, state.bench, {
        mode: mode === 'replace' ? 'replace' : 'keep',
      });

      if (!result) {
        return { ok: false, code: 'INVALID_SYNC_STATE' };
      }

      if (mode == null && state.bench.length > 0) {
        return { ok: true, mode: 'confirm', bench: state.bench };
      }

      return {
        ok: true,
        mode: result.mode,
        fromConfirmation: mode === 'keep' || mode === 'replace',
        result,
      };
    },
    action: async (context, state, condition) => {
      if (condition.mode === 'cancel') {
        return { changed: false, code: 'SYNC_CANCELLED' };
      }

      if (condition.mode === 'confirm') {
        return {
          changed: false,
          code: 'SYNC_CONFIRM_REQUIRED',
          bench: condition.bench,
        };
      }

      const shouldSave =
        condition.result.mode === 'replace'
          ? condition.result.replacedCount > 0 ||
            condition.result.addedNames.length > 0
          : condition.result.addedNames.length > 0;

      return {
        changed: shouldSave,
        code: 'VOTE_SYNCED',
        fromConfirmation: condition.fromConfirmation === true,
        ...(shouldSave ? { changes: { bench: condition.result.bench } } : {}),
        result: condition.result,
      };
    },
    reply: async outcome => {
      if (outcome.code === 'PERMISSION_DENIED') {
        return createDefaultResult(SYNC_MESSAGES.permissionDenied);
      }

      if (outcome.code === 'INVALID_ARGUMENTS') {
        return createDefaultResult(SYNC_MESSAGES.usage);
      }

      if (outcome.code === 'SYNC_CANCELLED') {
        return createTextResult(SYNC_MESSAGES.cancelled, [], {
          dismissSource: true,
          replaceSource: true,
        });
      }

      if (outcome.code === 'SYNC_CONFIRM_REQUIRED') {
        return createTextResult(
          buildConfirmPrompt(outcome.bench),
          createConfirmActions()
        );
      }

      if (outcome.code === 'NO_ACTIVE_VOTE') {
        return createDefaultResult(SYNC_MESSAGES.noVote);
      }

      if (
        outcome.code === 'STATE_LOAD_FAILED' ||
        outcome.code === 'INVALID_SYNC_STATE'
      ) {
        return createDefaultResult(SYNC_MESSAGES.loadError);
      }

      if (outcome.code === 'STATE_SAVE_FAILED') {
        return createDefaultResult(SYNC_MESSAGES.saveError);
      }

      return createRichTextResult(buildSyncSegments(outcome.result), [], {
        channel: 'announcement',
        replaceSource: true,
        dismissSource: outcome.fromConfirmation === true,
      });
    },
  });
}

module.exports = {
  SYNC_MESSAGES,
  buildSyncSegments,
  createSyncCommand,
  createVoteGuestEntry,
  createVoterEntry,
  syncVoteToBench,
};

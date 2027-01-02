const {
  createCommandDefinition,
} = require('../../contracts/command-definition');
const {
  createRichTextResult,
  createTextResult,
} = require('../../contracts/command-result');
const { assertMatchRepository } = require('../../ports/match-repository');
const {
  assertMatchSummaryGenerator,
} = require('../../ports/match-summary-generator');
const { assertPlayerRepository } = require('../../ports/player-repository');
function parsePositiveInteger(value) {
  const text = String(value ?? '').trim();
  const number = Number(text);
  return /^\d+$/.test(text) && Number.isSafeInteger(number) && number > 0
    ? number
    : null;
}
const {
  formatDisplayDate,
  getThursdayDate,
  parseDisplayDate,
} = require('./match-date');
const { buildMatchLineups, resolveMatchTeams } = require('./match-lineup');

const MATCH_SAVE_STATE_KEYS = Object.freeze([
  'san',
  'tiensan',
  'teamA',
  'teamB',
  'team3A',
  'team3B',
  'team3C',
]);
const MATCH_WRITE_ACTIONS = new Set([
  'save',
  'sync',
  'score',
  'winner',
  'loser',
  'goal',
  'assist',
  'mvp',
  'delete',
  '--score',
  '--prompt-score',
  '--winner-menu',
]);

const MATCH_MESSAGES = Object.freeze({
  usage:
    '📋 Cách dùng /match:\n' +
    '• /match view [dd/mm/yyyy]\n' +
    '• /match save [dd/mm/yyyy] (admin)\n' +
    '• /match sync [dd/mm/yyyy] (admin)\n' +
    '• /match score HOME-AWAY [dd/mm/yyyy] (admin)\n' +
    '• /match winner HOME|AWAY [dd/mm/yyyy] (admin)\n' +
    '• /match loser HOME|AWAY [dd/mm/yyyy] (admin)\n' +
    '• /match goal NUMBER COUNT [dd/mm/yyyy] (admin)\n' +
    '• /match assist NUMBER COUNT [dd/mm/yyyy] (admin)\n' +
    '• /match mvp NUMBER [dd/mm/yyyy] (admin)\n' +
    '• /match delete dd/mm/yyyy (admin)',
  permissionDenied: '⛔ Chỉ admin mới có quyền thay đổi trận đấu.',
  invalidDate: '⚠️ Ngày không hợp lệ. Dùng định dạng dd/mm/yyyy.',
  invalidScore: '⚠️ Tỷ số không hợp lệ. Ví dụ: 3-1.',
  invalidSide: '⚠️ Team phải là HOME hoặc AWAY.',
  invalidPlayer: '⚠️ Số áo không hợp lệ hoặc chưa đăng ký.',
  invalidCount: '⚠️ Số bàn hoặc kiến tạo phải là số nguyên dương.',
  noMatch: '📭 Chưa có trận đấu cho ngày này.',
  noDataToSave:
    '⚠️ Cần có team và ít nhất sân hoặc tiền sân trước khi lưu trận.',
  playerNotInMatch: '⚠️ Cầu thủ số {number} không có trong trận đấu này.',
  saved: '✅ Đã lưu trận đấu!',
  syncUpdated: '✅ Đã đồng bộ {linked} cầu thủ với bảng cầu thủ.',
  syncUnchanged: 'ℹ️ Tất cả cầu thủ trong trận đã liên kết với bảng cầu thủ.',
  syncNoLink: '⚠️ Chưa tìm thấy cầu thủ mới để liên kết.',
  syncUnmatched: '• Thiếu user_id hoặc chưa đăng ký: {unmatched}',
  syncAmbiguous: '• Trùng user_id hoặc trùng liên kết: {ambiguous}',
  syncResultUpdated: '📊 Đã đồng bộ kết quả trận đấu cho các cầu thủ.',
  syncResultPartial:
    '⚠️ Đã liên kết cầu thủ nhưng chưa đồng bộ được kết quả trận đấu.',
  scoreUpdated: '✅ Đã cập nhật tỷ số!',
  scorePrompt: '⚽ Nhập tỷ số trận đấu, ví dụ: 3-1',
  winnerPrompt: '🏆 Chọn team thắng:',
  resultUpdated:
    '✅ Đã cập nhật kết quả: {winner} thắng, {loser} thua.\n' +
    '📊 Đã ghi nhận {wins} cầu thủ thắng, {losses} cầu thủ thua trong trận.',
  resultUnchanged:
    'ℹ️ Kết quả đã là {winner} thắng, {loser} thua. Không có thay đổi.',
  resultScoreConflict:
    '⚠️ Team thắng không khớp với tỷ số đã lưu. Hãy cập nhật tỷ số trước.',
  resultScoreDraw:
    '⚠️ Tỷ số đã lưu là hòa nên không thể chọn team thắng hoặc thua.',
  noRegisteredPlayers:
    '⚠️ Trận đấu không có cầu thủ đã đăng ký để ghi nhận kết quả.',
  goalUpdated: '✅ Đã cập nhật bàn thắng!',
  assistUpdated: '✅ Đã cập nhật kiến tạo!',
  mvpUpdated: '✅ Đã cập nhật MVP!',
  deleteSuccess: '✅ Đã xóa trận đấu.',
  deleteMissing: '📭 Không có trận đấu cho ngày này để xóa.',
  loadStateError: '❌ Không thể tải dữ liệu trận kế tiếp từ API.',
  error: '❌ Có lỗi khi xử lý trận đấu. Vui lòng thử lại.',
});

function parseScore(value) {
  const match = String(value ?? '').match(/^(\d+)-(\d+)$/);

  if (!match) {
    return null;
  }

  const home = Number(match[1]);
  const away = Number(match[2]);

  return Number.isSafeInteger(home) && Number.isSafeInteger(away)
    ? { home, away }
    : null;
}

function resolveRequestDate(value, now) {
  if (value == null) {
    return { date: getThursdayDate(now()) };
  }

  const date = parseDisplayDate(value);

  return date ? { date } : { error: 'INVALID_DATE' };
}

function getOppositeSide(side) {
  return side === 'HOME' ? 'AWAY' : 'HOME';
}

function getScoreWinner(match) {
  if (match?.home_score == null || match?.away_score == null) {
    return null;
  }

  const homeScore = Number(match.home_score);
  const awayScore = Number(match.away_score);

  if (!Number.isFinite(homeScore) || !Number.isFinite(awayScore)) {
    return null;
  }

  if (homeScore === awayScore) return 'DRAW';
  return homeScore > awayScore ? 'HOME' : 'AWAY';
}

function parseMatchRequest(args, now = () => new Date()) {
  if (!Array.isArray(args)) {
    return { error: 'INVALID_ARGUMENTS' };
  }

  if (args.length === 0) {
    return { kind: 'view', date: getThursdayDate(now()) };
  }

  const action = String(args[0]).trim().toLowerCase();

  if (action === '--prompt-score') {
    if (args.length > 2) {
      return { error: 'INVALID_ARGUMENTS' };
    }

    const resolved = resolveRequestDate(args[1], now);
    return resolved.error
      ? resolved
      : { kind: 'score-prompt', date: resolved.date };
  }

  if (action === '--winner-menu') {
    if (args.length > 2) {
      return { error: 'INVALID_ARGUMENTS' };
    }

    const resolved = resolveRequestDate(args[1], now);
    return resolved.error
      ? resolved
      : { kind: 'winner-menu', date: resolved.date };
  }

  if (action === '--score') {
    if (args.length < 2 || args.length > 3) {
      return { error: 'INVALID_ARGUMENTS' };
    }

    const dateValue = args.length === 3 ? args[1] : null;
    const scoreValue = args.length === 3 ? args[2] : args[1];
    const resolved = resolveRequestDate(dateValue, now);
    if (resolved.error) return resolved;

    const score = parseScore(scoreValue);
    return score
      ? { kind: 'score', date: resolved.date, score }
      : { error: 'INVALID_SCORE' };
  }

  if (action === 'view' || action === 'save' || action === 'sync') {
    if (args.length > 2) return { error: 'INVALID_ARGUMENTS' };
    const resolved = resolveRequestDate(args[1], now);
    return resolved.error ? resolved : { kind: action, date: resolved.date };
  }

  if (action === 'score') {
    if (args.length < 2 || args.length > 3) {
      return { error: 'INVALID_ARGUMENTS' };
    }
    const score = parseScore(args[1]);
    if (!score) return { error: 'INVALID_SCORE' };
    const resolved = resolveRequestDate(args[2], now);
    return resolved.error
      ? resolved
      : { kind: 'score', date: resolved.date, score };
  }

  if (action === 'winner' || action === 'loser') {
    if (args.length < 2 || args.length > 3) {
      return { error: 'INVALID_ARGUMENTS' };
    }

    const selectedSide = String(args[1]).trim().toUpperCase();
    if (!['HOME', 'AWAY'].includes(selectedSide)) {
      return { error: 'INVALID_SIDE' };
    }

    const resolved = resolveRequestDate(args[2], now);
    if (resolved.error) return resolved;

    const winner =
      action === 'winner' ? selectedSide : getOppositeSide(selectedSide);

    return {
      kind: 'result',
      action,
      date: resolved.date,
      winner,
      loser: getOppositeSide(winner),
    };
  }

  if (action === 'goal' || action === 'assist') {
    if (args.length < 3 || args.length > 4) {
      return { error: 'INVALID_ARGUMENTS' };
    }
    const number = parsePositiveInteger(args[1]);
    const count = parsePositiveInteger(args[2]);
    if (number == null) return { error: 'INVALID_PLAYER' };
    if (count == null) return { error: 'INVALID_COUNT' };
    const resolved = resolveRequestDate(args[3], now);
    return resolved.error
      ? resolved
      : { kind: action, date: resolved.date, number, count };
  }

  if (action === 'mvp') {
    if (args.length < 2 || args.length > 3) {
      return { error: 'INVALID_ARGUMENTS' };
    }
    const number = parsePositiveInteger(args[1]);
    if (number == null) return { error: 'INVALID_PLAYER' };
    const resolved = resolveRequestDate(args[2], now);
    return resolved.error
      ? resolved
      : { kind: 'mvp', date: resolved.date, number };
  }

  if (action === 'delete') {
    if (args.length !== 2) return { error: 'INVALID_ARGUMENTS' };
    const date = parseDisplayDate(args[1]);
    return date ? { kind: 'delete', date } : { error: 'INVALID_DATE' };
  }

  return { error: 'INVALID_ARGUMENTS' };
}

function normalizeSaveState(state) {
  const teamsValid = ['teamA', 'teamB', 'team3A', 'team3B', 'team3C'].every(
    key => Array.isArray(state[key])
  );
  const san =
    typeof state.san === 'string'
      ? state.san.trim() || null
      : (state.san ?? null);
  const tiensan = Number(state.tiensan ?? 0);

  if (
    !teamsValid ||
    (san != null && typeof san !== 'string') ||
    !Number.isSafeInteger(tiensan) ||
    tiensan < 0
  ) {
    return null;
  }

  return {
    san,
    tiensan,
    teamA: state.teamA,
    teamB: state.teamB,
    team3A: state.team3A,
    team3B: state.team3B,
    team3C: state.team3C,
  };
}

function hasSaveData(state) {
  const teams = resolveMatchTeams(state);
  const hasTeams = teams
    ? teams.reduce((total, team) => total + team.length, 0)
    : 0;
  return hasTeams > 0 && Boolean(state.san || state.tiensan > 0);
}

async function getOptionalSummary(generator, match) {
  if (match?.home_score == null || match?.away_score == null) {
    return null;
  }

  try {
    return await generator.generate(match);
  } catch (error) {
    return null;
  }
}

function formatMoney(value) {
  return new Intl.NumberFormat('vi-VN').format(Number(value) || 0);
}

function buildMatchSyncMessage(outcome) {
  const linked = Number(outcome.linked) || 0;
  const unmatched = Number(outcome.unmatched) || 0;
  const ambiguous = Number(outcome.ambiguous) || 0;
  const lines = [];

  if (linked > 0) {
    lines.push(MATCH_MESSAGES.syncUpdated.replace('{linked}', String(linked)));
  } else if (unmatched + ambiguous === 0) {
    lines.push(MATCH_MESSAGES.syncUnchanged);
  } else {
    lines.push(MATCH_MESSAGES.syncNoLink);
  }

  if (unmatched > 0) {
    lines.push(
      MATCH_MESSAGES.syncUnmatched.replace('{unmatched}', String(unmatched))
    );
  }
  if (ambiguous > 0) {
    lines.push(
      MATCH_MESSAGES.syncAmbiguous.replace('{ambiguous}', String(ambiguous))
    );
  }
  if (outcome.resultSynced) {
    lines.push(MATCH_MESSAGES.syncResultUpdated);
  } else if (outcome.resultSyncFailed) {
    lines.push(MATCH_MESSAGES.syncResultPartial);
  }

  return lines.join('\n');
}

function buildMatchSegments(match, date, summary = null, prefix = null) {
  const segments = [];

  if (prefix) {
    segments.push({ text: prefix, bold: true }, { text: '\n\n' });
  }

  segments.push({
    text: `⚽ Trận đấu ${formatDisplayDate(date)} ⚽`,
    bold: true,
  });

  if (match.san) segments.push({ text: `\n\n📍 Sân: ${match.san}` });
  if (match.tiensan) {
    segments.push({ text: `\n💸 Tiền sân: ${formatMoney(match.tiensan)} VND` });
  }
  if (match.home_score != null && match.away_score != null) {
    segments.push({
      text: `\n\n📊 Kết quả: ${match.home_score} - ${match.away_score}`,
    });
  }
  if (['HOME', 'AWAY'].includes(match.winner_side)) {
    segments.push({ text: `\n🏆 Team thắng: ${match.winner_side}` });
  }

  const addTeam = (label, players) => {
    segments.push({ text: `\n\n${label}:`, bold: true });

    if (!Array.isArray(players) || players.length === 0) {
      segments.push({ text: '\n• (trống)' });
      return;
    }

    players.forEach(player => {
      const details = [];
      if (player.isMvp) details.push('⭐');
      if (player.goals) details.push(`${player.goals}⚽`);
      if (player.assists) details.push(`${player.assists}🎯`);
      segments.push({
        text: `\n• ${player.label || player.displayName || player.name || '?'}${
          details.length > 0 ? ` (${details.join(' ')})` : ''
        }`,
      });
    });
  };

  addTeam('⚪ HOME', match.homePlayers);
  addTeam('⚫ AWAY', match.awayPlayers);
  if (Array.isArray(match.extraPlayers) && match.extraPlayers.length > 0) {
    addTeam('🟠 EXTRA', match.extraPlayers);
  }

  if (summary) {
    segments.push(
      { text: '\n\n🤖 Bình luận AI:', bold: true },
      { text: `\n${summary}` }
    );
  }

  return segments;
}

function createMatchCommand({
  matchRepository,
  playerRepository,
  summaryGenerator,
  now = () => new Date(),
} = {}) {
  const matches = assertMatchRepository(matchRepository);
  const players = assertPlayerRepository(playerRepository);
  const summaries = assertMatchSummaryGenerator(summaryGenerator);

  if (typeof now !== 'function') {
    throw new TypeError('Match clock must be a function.');
  }

  return createCommandDefinition({
    name: 'match',
    aliases: [],
    instruction: {
      usage: '/match ACTION [ARGS]',
      description: 'View or manage one match with explicit actions',
      permission: 'player',
    },
    needsAdminFlag: true,
    resolvePermission: context =>
      MATCH_WRITE_ACTIONS.has(String(context.args[0] ?? '').toLowerCase())
        ? 'admin'
        : 'player',
    stateKeys: [],
    resolveStateKeys: context =>
      String(context.args[0] ?? '').toLowerCase() === 'save'
        ? MATCH_SAVE_STATE_KEYS
        : [],
    condition: async (context, state) => {
      const request = parseMatchRequest(context.args, now);

      if (request.error) {
        return { ok: false, code: request.error };
      }

      if (request.kind === 'save') {
        const saveState = normalizeSaveState(state);

        if (!saveState) {
          return { ok: false, code: 'INVALID_SAVE_STATE' };
        }

        if (!hasSaveData(saveState)) {
          return { ok: false, code: 'NO_DATA_TO_SAVE' };
        }

        return { ok: true, request, saveState };
      }

      return { ok: true, request };
    },
    action: async (context, state, condition) => {
      const { request } = condition;

      if (request.kind === 'help') {
        return { changed: false, code: 'MATCH_HELP' };
      }

      if (request.kind === 'score-prompt') {
        return {
          changed: false,
          code: 'MATCH_SCORE_PROMPT',
          date: request.date,
        };
      }

      if (request.kind === 'winner-menu') {
        return {
          changed: false,
          code: 'MATCH_WINNER_MENU',
          date: request.date,
        };
      }

      try {
        if (request.kind === 'view') {
          const match = await matches.findWithPlayers(request.date);

          if (!match) {
            return {
              changed: false,
              code: 'MATCH_MISSING',
              date: request.date,
            };
          }

          return {
            changed: false,
            code: 'MATCH_VIEW',
            match,
            date: request.date,
            summary: await getOptionalSummary(summaries, match),
          };
        }

        if (request.kind === 'save') {
          const lineups = await buildMatchLineups(condition.saveState, players);

          if (!lineups) {
            return { changed: false, code: 'MATCH_ACTION_FAILED' };
          }

          const match = await matches.save({
            matchDate: request.date,
            san: condition.saveState.san,
            tiensan: condition.saveState.tiensan || null,
            ...lineups,
          });

          return {
            changed: false,
            code: 'MATCH_SAVED',
            match,
            date: request.date,
          };
        }

        if (request.kind === 'sync') {
          const sync = await matches.syncPlayerLinks(request.date);

          if (!sync) {
            return {
              changed: false,
              code: 'MATCH_MISSING',
              date: request.date,
            };
          }

          let resultSynced = false;
          let resultSyncFailed = false;
          if (sync.linked > 0 && ['HOME', 'AWAY'].includes(sync.winnerSide)) {
            try {
              const result = await matches.applyResult(
                request.date,
                sync.winnerSide
              );
              resultSynced = result.noRegisteredPlayers !== true;
            } catch {
              resultSyncFailed = true;
            }
          }

          return {
            changed: false,
            code: 'MATCH_SYNCED',
            ...sync,
            resultSynced,
            resultSyncFailed,
          };
        }

        if (request.kind === 'score') {
          if (!(await matches.findByDate(request.date))) {
            return {
              changed: false,
              code: 'MATCH_MISSING',
              date: request.date,
            };
          }

          const match = await matches.updateScore(
            request.date,
            request.score.home,
            request.score.away
          );

          return {
            changed: false,
            code: 'MATCH_SCORE_UPDATED',
            match,
            date: request.date,
            summary: await getOptionalSummary(summaries, match),
          };
        }

        if (request.kind === 'result') {
          const match = await matches.findWithPlayers(request.date);

          if (!match) {
            return {
              changed: false,
              code: 'MATCH_MISSING',
              date: request.date,
            };
          }

          const scoreWinner = getScoreWinner(match);
          if (scoreWinner === 'DRAW') {
            return { changed: false, code: 'MATCH_RESULT_SCORE_DRAW' };
          }
          if (scoreWinner && scoreWinner !== request.winner) {
            return { changed: false, code: 'MATCH_RESULT_SCORE_CONFLICT' };
          }

          const result = await matches.applyResult(
            request.date,
            request.winner
          );

          if (result.noRegisteredPlayers) {
            return { changed: false, code: 'MATCH_RESULT_NO_PLAYERS' };
          }

          return {
            changed: false,
            code: result.unchanged
              ? 'MATCH_RESULT_UNCHANGED'
              : 'MATCH_RESULT_UPDATED',
            winner: request.winner,
            loser: request.loser,
            wins: result.winners,
            losses: result.losers,
          };
        }

        if (request.kind === 'delete') {
          const deleted = await matches.deleteByDate(request.date);

          return {
            changed: false,
            code: deleted ? 'MATCH_DELETED' : 'MATCH_DELETE_MISSING',
          };
        }

        const player = await players.findByNumber(request.number);

        if (!player?.id) {
          return { changed: false, code: 'INVALID_PLAYER' };
        }

        const match = await matches.findByDate(request.date);

        if (!match) {
          return {
            changed: false,
            code: 'MATCH_MISSING',
            date: request.date,
          };
        }

        if (!(await matches.containsPlayer(match.id, player.id))) {
          return {
            changed: false,
            code: 'PLAYER_NOT_IN_MATCH',
            number: request.number,
          };
        }

        if (request.kind === 'mvp') {
          await matches.setMvp(match.id, player.id);
          return { changed: false, code: 'MATCH_MVP_UPDATED' };
        }

        const stat = request.kind === 'goal' ? 'goals' : 'assists';
        await matches.addPlayerStat(match.id, player.id, stat, request.count);
        return {
          changed: false,
          code:
            request.kind === 'goal'
              ? 'MATCH_GOAL_UPDATED'
              : 'MATCH_ASSIST_UPDATED',
        };
      } catch (error) {
        return { changed: false, code: 'MATCH_ACTION_FAILED', error };
      }
    },
    reply: async (outcome, context, state, authorization = {}) => {
      const isAdmin = authorization.isAdmin === true;
      const displayDate = outcome.date ? formatDisplayDate(outcome.date) : null;
      const datedCommand = command =>
        displayDate ? `${command} ${displayDate}` : command;
      const adminActions = [
        {
          id: 'match_save',
          label: '💾 Lưu trận',
          command: datedCommand('/match save'),
          row: 'a',
        },
        {
          id: 'match_score',
          label: '⚽ Cập nhật tỷ số',
          command: datedCommand('/match --prompt-score'),
          row: 'a',
        },
        {
          id: 'match_winner',
          label: '🏆 Team thắng',
          command: datedCommand('/match --winner-menu'),
          row: 'b',
        },
        {
          id: 'match_sync',
          label: '🔄 Đồng bộ cầu thủ',
          command: datedCommand('/match sync'),
          row: 'b',
        },
      ];
      const matchesAction = {
        id: 'match_history',
        label: '🗂️ Các trận gần đây',
        command: '/matches',
        row: 'c',
      };

      if (outcome.code === 'PERMISSION_DENIED') {
        return createTextResult(MATCH_MESSAGES.permissionDenied);
      }

      if (
        outcome.code === 'MATCH_HELP' ||
        outcome.code === 'INVALID_ARGUMENTS'
      ) {
        return createTextResult(MATCH_MESSAGES.usage);
      }

      if (outcome.code === 'INVALID_DATE') {
        return createTextResult(MATCH_MESSAGES.invalidDate);
      }

      if (outcome.code === 'INVALID_SCORE') {
        return createTextResult(MATCH_MESSAGES.invalidScore);
      }

      if (outcome.code === 'INVALID_SIDE') {
        return createTextResult(MATCH_MESSAGES.invalidSide);
      }

      if (outcome.code === 'INVALID_PLAYER') {
        return createTextResult(MATCH_MESSAGES.invalidPlayer);
      }

      if (outcome.code === 'INVALID_COUNT') {
        return createTextResult(MATCH_MESSAGES.invalidCount);
      }

      if (outcome.code === 'MATCH_SCORE_PROMPT') {
        return createTextResult(MATCH_MESSAGES.scorePrompt, [], {
          input: {
            command: 'match',
            args: ['--score', ...(displayDate ? [displayDate] : [])],
          },
        });
      }

      if (outcome.code === 'MATCH_WINNER_MENU') {
        return createTextResult(MATCH_MESSAGES.winnerPrompt, [
          {
            id: 'match_home',
            label: '⚪ HOME',
            command: datedCommand('/match winner HOME'),
            row: 'side',
          },
          {
            id: 'match_away',
            label: '⚫ AWAY',
            command: datedCommand('/match winner AWAY'),
            row: 'side',
          },
          {
            id: 'match_winner_back',
            label: '◀️ Quay lại',
            command: datedCommand('/match view'),
          },
        ]);
      }

      if (outcome.code === 'MATCH_MISSING') {
        return createTextResult(
          MATCH_MESSAGES.noMatch,
          isAdmin ? [...adminActions, matchesAction] : [matchesAction]
        );
      }

      if (outcome.code === 'NO_DATA_TO_SAVE') {
        return createTextResult(MATCH_MESSAGES.noDataToSave);
      }

      if (
        outcome.code === 'STATE_LOAD_FAILED' ||
        outcome.code === 'INVALID_SAVE_STATE'
      ) {
        return createTextResult(MATCH_MESSAGES.loadStateError);
      }

      if (outcome.code === 'PLAYER_NOT_IN_MATCH') {
        return createTextResult(
          MATCH_MESSAGES.playerNotInMatch.replace('{number}', outcome.number)
        );
      }

      if (outcome.code === 'MATCH_GOAL_UPDATED') {
        return createTextResult(MATCH_MESSAGES.goalUpdated);
      }

      if (outcome.code === 'MATCH_ASSIST_UPDATED') {
        return createTextResult(MATCH_MESSAGES.assistUpdated);
      }

      if (outcome.code === 'MATCH_MVP_UPDATED') {
        return createTextResult(MATCH_MESSAGES.mvpUpdated);
      }

      if (outcome.code === 'MATCH_SYNCED') {
        return createTextResult(buildMatchSyncMessage(outcome), [], {
          channel: outcome.resultSynced ? 'statistics' : 'source',
          replaceSource: true,
        });
      }

      if (outcome.code === 'MATCH_RESULT_SCORE_CONFLICT') {
        return createTextResult(MATCH_MESSAGES.resultScoreConflict);
      }

      if (outcome.code === 'MATCH_RESULT_SCORE_DRAW') {
        return createTextResult(MATCH_MESSAGES.resultScoreDraw);
      }

      if (outcome.code === 'MATCH_RESULT_NO_PLAYERS') {
        return createTextResult(MATCH_MESSAGES.noRegisteredPlayers);
      }

      if (outcome.code === 'MATCH_RESULT_UPDATED') {
        return createTextResult(
          MATCH_MESSAGES.resultUpdated
            .replace('{winner}', outcome.winner)
            .replace('{loser}', outcome.loser)
            .replace('{wins}', outcome.wins)
            .replace('{losses}', outcome.losses),
          [],
          { channel: 'statistics', replaceSource: true }
        );
      }

      if (outcome.code === 'MATCH_RESULT_UNCHANGED') {
        return createTextResult(
          MATCH_MESSAGES.resultUnchanged
            .replace('{winner}', outcome.winner)
            .replace('{loser}', outcome.loser),
          [],
          { replaceSource: true }
        );
      }

      if (outcome.code === 'MATCH_DELETED') {
        return createTextResult(MATCH_MESSAGES.deleteSuccess);
      }

      if (outcome.code === 'MATCH_DELETE_MISSING') {
        return createTextResult(MATCH_MESSAGES.deleteMissing);
      }

      if (outcome.code === 'MATCH_ACTION_FAILED') {
        return createTextResult(MATCH_MESSAGES.error);
      }

      if (outcome.code === 'MATCH_SAVED') {
        return createRichTextResult(
          buildMatchSegments(
            outcome.match,
            outcome.date,
            null,
            MATCH_MESSAGES.saved
          ),
          [],
          { channel: 'announcement', replaceSource: true }
        );
      }

      if (outcome.code === 'MATCH_VIEW') {
        return createRichTextResult(
          buildMatchSegments(outcome.match, outcome.date, outcome.summary),
          isAdmin ? [...adminActions, matchesAction] : [matchesAction]
        );
      }

      if (outcome.code === 'MATCH_SCORE_UPDATED') {
        return createRichTextResult(
          buildMatchSegments(
            outcome.match,
            outcome.date,
            outcome.summary,
            MATCH_MESSAGES.scoreUpdated
          )
        );
      }

      return createRichTextResult(
        buildMatchSegments(outcome.match, outcome.date, outcome.summary)
      );
    },
  });
}

module.exports = {
  MATCH_MESSAGES,
  MATCH_SAVE_STATE_KEYS,
  MATCH_WRITE_ACTIONS,
  buildMatchSegments,
  buildMatchSyncMessage,
  createMatchCommand,
  hasSaveData,
  normalizeSaveState,
  getOppositeSide,
  getScoreWinner,
  parseMatchRequest,
  parseScore,
};

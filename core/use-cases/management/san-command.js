const {
  createCommandDefinition,
} = require('../../contracts/command-definition');
const { createTextResult } = require('../../contracts/command-result');

const SAN_MESSAGES = Object.freeze({
  usage: '⚠️ Dùng /san để xem sân hoặc /san [tên sân] để lưu.',
  permissionDenied: '⛔ Chỉ admin mới có quyền thay đổi sân.',
  noSan: '⚠️ Chưa lưu sân nào.',
  current: 'Sân: {value}',
  adminMissing: '🏟️ Chưa lưu sân nào.\n\nNhập tên sân để lưu:',
  adminCurrent: '🏟️ Sân hiện tại: {value}',
  venuePrompt: '✏️ Nhập tên sân mới:',
  success: '✅ Đã lưu sân: {value}',
  loadError: '❌ Không thể tải sân hiện tại từ API.',
  saveError: '❌ Không thể lưu sân. Vui lòng thử lại.',
});

function parseSanRequest(args) {
  if (!Array.isArray(args)) {
    return null;
  }

  if (args.length === 0) {
    return { kind: 'read' };
  }

  if (args.length === 1 && args[0] === '--prompt') {
    return { kind: 'prompt' };
  }

  const venue = args.join(' ').trim().replace(/\s+/g, ' ');

  return venue ? { kind: 'write', venue } : null;
}

function normalizeStoredSan(value) {
  if (value == null || value === '') {
    return null;
  }

  if (typeof value !== 'string') {
    return undefined;
  }

  return value.trim() || null;
}

const createDefaultResult = text =>
  createTextResult(text, [], { channel: 'default' });
const createAnnouncementResult = text =>
  createTextResult(text, [], { channel: 'announcement' });

function createSanCommand() {
  return createCommandDefinition({
    name: 'san',
    aliases: [],
    instruction: {
      usage: '/san [NAME]',
      description: 'Read or update the current venue',
      permission: 'player',
    },
    needsAdminFlag: true,
    resolvePermission: context =>
      context.args.length > 0 ? 'admin' : 'player',
    stateKeys: ['san'],
    condition: async (context, state) => {
      const request = parseSanRequest(context.args);

      if (!request) {
        return { ok: false, code: 'INVALID_REQUEST' };
      }

      const currentSan = normalizeStoredSan(state.san);

      if (currentSan === undefined) {
        return { ok: false, code: 'INVALID_SAN_STATE' };
      }

      return { ok: true, request, currentSan };
    },
    action: async (context, state, condition) => {
      if (condition.request.kind === 'prompt') {
        return { changed: false, code: 'SAN_PROMPT' };
      }

      if (condition.request.kind === 'write') {
        return {
          changed: true,
          code: 'SAN_SAVED',
          changes: { san: condition.request.venue },
          venue: condition.request.venue,
        };
      }

      return condition.currentSan
        ? {
            changed: false,
            code: 'SAN_CURRENT',
            venue: condition.currentSan,
          }
        : { changed: false, code: 'SAN_MISSING' };
    },
    reply: async (outcome, context, state, authorization = {}) => {
      const isAdmin = authorization.isAdmin === true;

      if (outcome.code === 'PERMISSION_DENIED') {
        return createDefaultResult(SAN_MESSAGES.permissionDenied);
      }

      if (outcome.code === 'INVALID_REQUEST') {
        return createDefaultResult(SAN_MESSAGES.usage);
      }

      if (
        outcome.code === 'STATE_LOAD_FAILED' ||
        outcome.code === 'INVALID_SAN_STATE'
      ) {
        return createDefaultResult(SAN_MESSAGES.loadError);
      }

      if (outcome.code === 'STATE_SAVE_FAILED') {
        return createDefaultResult(SAN_MESSAGES.saveError);
      }

      if (outcome.code === 'SAN_PROMPT') {
        return createTextResult(SAN_MESSAGES.venuePrompt, [], {
          input: { command: 'san' },
        });
      }

      if (outcome.code === 'SAN_MISSING') {
        return isAdmin
          ? createTextResult(SAN_MESSAGES.adminMissing, [], {
              input: { command: 'san' },
            })
          : createDefaultResult(SAN_MESSAGES.noSan);
      }

      if (outcome.code === 'SAN_CURRENT') {
        if (!isAdmin) {
          return createAnnouncementResult(
            SAN_MESSAGES.current.replace('{value}', outcome.venue)
          );
        }

        return createTextResult(
          SAN_MESSAGES.adminCurrent.replace('{value}', outcome.venue),
          [
            {
              id: 'san_edit',
              label: '✏️ Đổi sân',
              command: '/san --prompt',
            },
            {
              id: 'san_back',
              label: '◀️ Quay lại',
              command: '/hub venue',
            },
          ]
        );
      }

      return createDefaultResult(
        SAN_MESSAGES.success.replace('{value}', outcome.venue)
      );
    },
  });
}

module.exports = {
  SAN_MESSAGES,
  createSanCommand,
  normalizeStoredSan,
  parseSanRequest,
};

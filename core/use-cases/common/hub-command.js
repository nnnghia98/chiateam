const {
  createCommandDefinition,
} = require('../../contracts/command-definition');
const { createTextResult } = require('../../contracts/command-result');
const { paymentProgress } = require('../management/payment-session');

const HUB_CATEGORIES = Object.freeze([
  'vote',
  'bench',
  'team',
  'venue',
  'admin',
]);

const HUB_STATE_KEYS = Object.freeze({
  vote: Object.freeze(['activeVote']),
  bench: Object.freeze(['bench']),
  team: Object.freeze([
    'teamA',
    'teamB',
    'team3A',
    'team3B',
    'team3C',
    'manifest',
  ]),
  venue: Object.freeze([
    'san',
    'tiensan',
    'tiennuoc',
    'teamThua',
    'paymentSession',
  ]),
  admin: Object.freeze([]),
});

const HUB_MESSAGES = Object.freeze({
  invalid: '⚠️ Menu không hợp lệ. Dùng /start để mở lại menu.',
  adminDenied: '⛔ Chỉ admin mới có quyền mở quản trị.',
  loadError: '❌ Không thể tải dữ liệu menu. Vui lòng thử lại.',
});

function formatMoney(value) {
  return new Intl.NumberFormat('vi-VN').format(Number(value) || 0);
}

function countComingVotes(votes) {
  return Object.values(votes || {}).filter(voter => {
    const selected = Array.isArray(voter?.options)
      ? voter.options[0]
      : voter?.optionIndex;
    return Number.isInteger(selected) && selected >= 1 && selected <= 4;
  }).length;
}

function voteSummary(activeVote) {
  if (!activeVote) {
    return 'Chưa có poll nào đang mở.';
  }

  const votes = activeVote.votes || {};

  return [
    `Câu hỏi: ${activeVote.question}`,
    `Người tham gia: ${Object.keys(votes).length}`,
    `Đá: ${countComingVotes(votes)}`,
  ].join('\n');
}

function benchSummary(bench) {
  const count = Array.isArray(bench) ? bench.length : 0;
  return count > 0 ? `Số người trong bench: ${count}` : 'Bench đang trống.';
}

function teamSummary(state) {
  const home = Array.isArray(state.teamA) ? state.teamA.length : 0;
  const away = Array.isArray(state.teamB) ? state.teamB.length : 0;
  const threeTeams = ['team3A', 'team3B', 'team3C'].map(key =>
    Array.isArray(state[key]) ? state[key].length : 0
  );
  const extra = threeTeams.reduce((total, count) => total + count, 0);
  const manifestCount = Array.isArray(state.manifest)
    ? state.manifest.length
    : 0;
  const lines = [];

  if (home + away + extra === 0) {
    lines.push('Chưa chia team.');
  } else if (extra > 0) {
    lines.push(`Team: ${threeTeams.join(' / ')} người`);
  } else {
    lines.push(`Team: HOME ${home} • AWAY ${away}`);
  }

  lines.push(`Điều kiện chia team: ${manifestCount}`);
  return lines.join('\n');
}

function venueSummary(state) {
  const winner =
    state.teamThua === 'HOME'
      ? 'AWAY'
      : state.teamThua === 'AWAY'
        ? 'HOME'
        : null;

  const progress = paymentProgress(state.paymentSession);
  const lines = [
    `Sân: ${state.san || 'Chưa lưu'}`,
    `Tiền sân: ${formatMoney(state.tiensan)} VND`,
    `Tiền nước: ${formatMoney(state.tiennuoc)} VND`,
    `Team thắng: ${winner || 'Chưa chọn'}`,
  ];

  if (progress.total > 0) {
    lines.push(`Thanh toán: ${progress.paid}/${progress.total} đã đóng`);
  }

  return lines.join(' • ');
}

function createHubActions(category, isAdmin) {
  if (!HUB_CATEGORIES.includes(category)) {
    return [];
  }

  if (category === 'vote') {
    return [
      { id: 'hub_vote_now', label: '🗳️ Vote ngay', command: '/vote', row: 'a' },
      {
        id: 'hub_vote_results',
        label: '📊 Kết quả poll',
        command: '/dempoll',
        row: 'a',
      },
      ...(isAdmin
        ? [
            {
              id: 'hub_vote_manage',
              label: '🗳️ Quản lý poll',
              command: '/editpoll',
              row: 'b',
            },
            {
              id: 'hub_vote_sync',
              label: '🔄 Đồng bộ bench',
              command: '/sync',
              row: 'b',
            },
          ]
        : []),
    ];
  }

  if (category === 'bench') {
    return [
      {
        id: 'hub_bench_view',
        label: '📋 Xem bench',
        command: '/bench',
        row: 'a',
      },
      {
        id: 'hub_bench_addme',
        label: '➕ Thêm mình',
        command: '/addme',
        row: 'a',
      },
      {
        id: 'hub_bench_add',
        label: '👤 Thêm người',
        command: '/add',
        row: 'b',
      },
      ...(isAdmin
        ? [
            {
              id: 'hub_bench_edit',
              label: '✏️ Sửa bench',
              command: '/editbench',
              row: 'c',
            },
            {
              id: 'hub_bench_clear',
              label: '🗑️ Xóa khỏi bench',
              command: '/clearbench',
              row: 'c',
            },
            {
              id: 'hub_bench_sync',
              label: '🔄 Đồng bộ bench',
              command: '/sync',
              row: 'd',
            },
          ]
        : []),
    ];
  }

  if (category === 'team') {
    return [
      {
        id: 'hub_team_view',
        label: '⚽ Xem team',
        command: '/team',
        row: 'a',
      },
      {
        id: 'hub_team_manifest',
        label: '🧩 Điều kiện',
        command: '/manifest',
        row: 'a',
      },
      {
        id: 'hub_team_manifests',
        label: '📑 DS điều kiện',
        command: '/manifests',
        row: 'b',
      },
      {
        id: 'hub_team_remove_manifest',
        label: '❌ Xóa điều kiện',
        command: '/removemanifest',
        row: 'b',
      },
      ...(isAdmin
        ? [
            {
              id: 'hub_team_two',
              label: '🎲 Chia 2 team',
              command: '/chiateam 2',
              row: 'c',
            },
            {
              id: 'hub_team_three',
              label: '🎲 Chia 3 team',
              command: '/chiateam 3',
              row: 'c',
            },
            {
              id: 'hub_team_add',
              label: '➕ Thêm vào team',
              command: '/addtoteam',
              row: 'd',
            },
            {
              id: 'hub_team_remove',
              label: '🗑️ Xóa khỏi team',
              command: '/clearteam',
              row: 'd',
            },
            {
              id: 'hub_team_clear_manifests',
              label: '🧹 Xóa mọi ĐK',
              command: '/clearmanifests',
              row: 'e',
            },
          ]
        : []),
    ];
  }

  if (category === 'venue') {
    return [
      {
        id: 'hub_venue_payment',
        label: '💳 Ghi nhận thanh toán',
        command: '/thanhtoan',
        row: 'a',
      },
      {
        id: 'hub_venue_split',
        label: '🧾 Chia tiền',
        command: '/chiatien',
        row: 'a',
      },
      {
        id: 'hub_venue_qr',
        label: '📲 Lấy QR đóng tiền',
        command: '/thanhtoan qr',
        row: 'b',
      },
      ...(isAdmin
        ? [
            {
              id: 'hub_venue_edit',
              label: '✏️ Đổi sân',
              command: '/san --prompt',
              row: 'c',
            },
            {
              id: 'hub_venue_clear',
              label: '🚫 Xóa sân',
              command: '/clearsan',
              row: 'c',
            },
            {
              id: 'hub_venue_fee',
              label: '💰 Tiền sân',
              command: '/tiensan',
              row: 'd',
            },
            {
              id: 'hub_venue_water',
              label: '💧 Tiền nước',
              command: '/tiennuoc',
              row: 'd',
            },
            {
              id: 'hub_venue_winner',
              label: '🏆 Team thắng',
              command: '/winner',
              row: 'e',
            },
          ]
        : []),
    ];
  }

  return [
    {
      id: 'hub_admin_poll',
      label: '🗳️ Quản lý poll',
      command: '/editpoll',
      row: 'a',
    },
    {
      id: 'hub_admin_manifest',
      label: '🧩 Điều kiện',
      command: '/manifest',
      row: 'a',
    },
    {
      id: 'hub_admin_zalo',
      label: '📣 Gửi Zalo',
      command: '/zalosay',
      row: 'b',
    },
    {
      id: 'hub_admin_reset',
      label: '♻️ Reset trận',
      command: '/reset',
      row: 'b',
    },
  ];
}

function createHubReply(category, state, isAdmin) {
  if (!HUB_CATEGORIES.includes(category)) {
    return createTextResult(HUB_MESSAGES.invalid);
  }

  const headings = {
    vote: '🗳️ BÌNH CHỌN',
    bench: '📋 BENCH',
    team: '⚽ CHIA TEAM',
    venue: '🏟️ SÂN & CHI PHÍ',
    admin: '⚙️ QUẢN TRỊ',
  };
  const summaries = {
    vote: () => voteSummary(state.activeVote),
    bench: () => benchSummary(state.bench),
    team: () => teamSummary(state),
    venue: () => venueSummary(state),
    admin: () => 'Quản trị poll, điều kiện, Zalo và reset trận.',
  };
  const text = [
    headings[category],
    '',
    summaries[category](),
    '',
    'Chọn thao tác bên dưới.',
  ].join('\n');

  return createTextResult(text, createHubActions(category, isAdmin));
}

function createHubCommand() {
  return createCommandDefinition({
    name: 'hub',
    aliases: [],
    instruction: {
      usage: '/hub',
      description: 'Open a Telegram hub menu',
      permission: 'player',
    },
    needsAdminFlag: true,
    resolvePermission: context =>
      String(context.args[0] ?? '').toLowerCase() === 'admin'
        ? 'admin'
        : 'player',
    stateKeys: [],
    resolveStateKeys: context => {
      const category = String(context.args[0] ?? '').toLowerCase();
      return Object.hasOwn(HUB_STATE_KEYS, category)
        ? HUB_STATE_KEYS[category]
        : [];
    },
    condition: async context => {
      const category = String(context.args[0] ?? '').toLowerCase();
      return HUB_CATEGORIES.includes(category)
        ? { ok: true, category }
        : { ok: false, code: 'INVALID_CATEGORY' };
    },
    action: async (context, state, condition) => ({
      changed: false,
      code: 'HUB_MENU',
      category: condition.category,
    }),
    reply: async (outcome, context, state, authorization = {}) => {
      if (outcome.code === 'PERMISSION_DENIED') {
        return createTextResult(HUB_MESSAGES.adminDenied);
      }

      if (outcome.code === 'INVALID_CATEGORY') {
        return createTextResult(HUB_MESSAGES.invalid);
      }

      if (
        outcome.code === 'STATE_LOAD_FAILED' ||
        outcome.code === 'STATE_SAVE_FAILED'
      ) {
        return createTextResult(HUB_MESSAGES.loadError);
      }

      return createHubReply(
        outcome.category,
        state,
        authorization.isAdmin === true
      );
    },
  });
}

module.exports = {
  HUB_CATEGORIES,
  HUB_MESSAGES,
  HUB_STATE_KEYS,
  createHubActions,
  createHubCommand,
  createHubReply,
};

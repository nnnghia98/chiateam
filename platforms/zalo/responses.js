const { createTextResult } = require('../../core/contracts/command-result');
const {
  buildZaloGreeting,
} = require('../../core/use-cases/common/zalo-greeting');

const numbered = names =>
  names.map((name, index) => `${index + 1}. ${name}`).join('\n');
const selection = choice => (choice === '1' ? 'tham gia' : 'không tham gia');
const voteInstructions =
  'Tham gia: trả lời "Đá" hoặc gửi 1\nKhông tham gia: trả lời "Không đá" hoặc gửi 0';

function greeting(actor, env) {
  if (String(env.ZALO_GREETING_TEXT || '').trim())
    return buildZaloGreeting(actor, env);
  const name =
    String(actor?.displayName || 'bạn')
      .replace(/[\p{Cc}\s]+/gu, ' ')
      .trim()
      .slice(0, 100) || 'bạn';
  return `Chào ${name}, đây là bot chiateam.`;
}

function createZaloGreetingResult(actor, env = process.env) {
  return createTextResult(
    `${greeting(actor, env)}\n\nBạn có thể xem bình chọn, đội hình, lấy mã QR và nhận thông báo của đội bằng tin nhắn tự nhiên.\n\nNhắn "Xem bình chọn" để xem bình chọn đang mở.\nNhắn "Hướng dẫn" để xem các cách dùng.`
  );
}

const helpGroups = [
  [
    'Bình chọn',
    [
      ['poll', '"Xem bình chọn" — Xem bình chọn đang mở'],
      ['vote', '"Đá" / "Không đá" (hoặc 1 / 0) — Trả lời tham gia'],
      ['dempoll', '"Kết quả bình chọn" — Xem kết quả bình chọn'],
    ],
  ],
  [
    'Danh sách và đội hình',
    [
      ['bench', '"Xem danh sách" — Xem danh sách cầu thủ'],
      [
        'team',
        '"Xem đội hình" — Xem đội hình 2 đội\n"Xem đội hình 3 đội" — Xem đội hình 3 đội',
      ],
    ],
  ],
  ['Thanh toán', [['qr', '"Lấy mã QR" — Lấy mã QR đóng tiền của bạn']]],
  [
    'Thông báo',
    [
      ['subscribe', '"Đăng ký nhận thông báo" — Đăng ký nhận thông báo'],
      ['unsubscribe', '"Ngừng nhận thông báo" — Ngừng nhận thông báo'],
    ],
  ],
];

const errors = {
  poll: {
    INVALID_ARGUMENTS: 'Nhắn "Xem bình chọn" để xem bình chọn đang mở.',
    NO_ACTIVE_VOTE:
      'Chưa có bình chọn đang mở.\nNhắn "Xem bình chọn" để kiểm tra lại sau.',
    STATE_LOAD_FAILED:
      'Chưa tải được bình chọn.\nVui lòng nhắn "Xem bình chọn" lại sau ít phút.',
    INVALID_VOTE_STATE:
      'Chưa tải được bình chọn.\nVui lòng nhắn "Xem bình chọn" lại sau ít phút.',
  },
  vote: {
    INVALID_ARGUMENTS:
      'Trả lời "Đá" (hoặc 1) để tham gia, "Không đá" (hoặc 0) để không tham gia.',
    NO_ACTIVE_VOTE:
      'Chưa có bình chọn đang mở.\nNhắn "Xem bình chọn" để kiểm tra lại sau.',
    VOTE_CHANGED: 'Bình chọn vừa thay đổi. Bạn trả lời lại giúp mình nhé.',
    STATE_CONFLICT: 'Bình chọn vừa thay đổi. Bạn trả lời lại giúp mình nhé.',
    STATE_LOAD_FAILED:
      'Chưa tải được bình chọn.\nVui lòng trả lời lại sau ít phút.',
    INVALID_VOTE_STATE:
      'Chưa tải được bình chọn.\nVui lòng trả lời lại sau ít phút.',
    STATE_SAVE_FAILED: 'Chưa lưu được lựa chọn của bạn.\nVui lòng thử lại nhé.',
  },
  dempoll: {
    INVALID_ARGUMENTS: 'Nhắn "Kết quả bình chọn" để xem kết quả hiện tại.',
    NO_ACTIVE_VOTE:
      'Chưa có bình chọn đang mở.\nNhắn "Xem bình chọn" để kiểm tra lại sau.',
    STATE_LOAD_FAILED:
      'Chưa tải được kết quả bình chọn.\nVui lòng nhắn "Kết quả bình chọn" lại sau ít phút.',
    INVALID_VOTE_STATE:
      'Chưa tải được kết quả bình chọn.\nVui lòng nhắn "Kết quả bình chọn" lại sau ít phút.',
  },
  bench: {
    EMPTY_BENCH: 'Danh sách cầu thủ đang trống.',
    STATE_LOAD_FAILED:
      'Chưa tải được danh sách cầu thủ.\nVui lòng nhắn "Xem danh sách" lại sau ít phút.',
    INVALID_BENCH_STATE:
      'Chưa tải được danh sách cầu thủ.\nVui lòng nhắn "Xem danh sách" lại sau ít phút.',
  },
  team: {
    INVALID_MODE:
      'Nhắn "Xem đội hình" để xem 2 đội hoặc "Xem đội hình 3 đội" để xem 3 đội.',
    STATE_LOAD_FAILED: 'Chưa tải được đội hình.\nVui lòng thử lại sau ít phút.',
    INVALID_TEAM_STATE:
      'Chưa tải được đội hình.\nVui lòng thử lại sau ít phút.',
  },
  zalosay: {
    MISSING_ANNOUNCEMENT: 'Nhắn "Thông báo: <nội dung>" để gửi thông báo.',
    INVALID_ANNOUNCEMENT: 'Nội dung tin nhắn cần có từ 1 đến 2000 ký tự.',
    PERMISSION_DENIED: 'Chỉ admin mới có quyền gửi thông báo.',
  },
};

function withZaloResponses(definition, { env, commandRules }) {
  const naturalPollReplies =
    Boolean(env?.TYPESAFE_API_KEY) && env?.ZALO_JEV_ENABLED !== 'false';

  return Object.freeze({
    ...definition,
    async reply(outcome, context) {
      const name = definition.name;
      const code = outcome.code;
      const original = await definition.reply(outcome, context);
      const respond = text =>
        createTextResult(text, [], { channel: original.messages[0].channel });
      if (name === 'zalosay' && code === 'ANNOUNCEMENT_READY') return original;
      if (errors[name]?.[code]) return respond(errors[name][code]);
      if (code === 'PERMISSION_DENIED')
        return respond('Bạn không có quyền thực hiện yêu cầu này.');
      if (name === 'start') {
        const sections = helpGroups
          .map(([title, rows]) => {
            const visible = rows.filter(
              ([command]) =>
                commandRules(context, { name: command }).enabled !== false
            );
            return visible.length
              ? `${title}\n${visible.map(([command, text]) => `${text}${commandRules(context, { name: command }).permission === 'admin' ? ' (admin)' : ''}`).join('\n')}`
              : '';
          })
          .filter(Boolean);
        return respond(
          `${greeting(context.actor, env)}\n\nHướng dẫn chiateam\n\nNhắn tự nhiên theo các gợi ý bên dưới.\n\n${sections.join('\n\n') || 'Hiện chưa có tính năng nào khả dụng.'}\n\nNhắn "Hướng dẫn" để xem lại.`
        );
      }
      if (name === 'subscribe' || name === 'unsubscribe') {
        const phrase =
          name === 'subscribe'
            ? 'Đăng ký nhận thông báo'
            : 'Ngừng nhận thông báo';
        if (code === 'PRIVATE_CHAT_REQUIRED')
          return respond(`Mở chat riêng với bot và nhắn "${phrase}".`);
        if (code !== 'SAVED')
          return respond(
            `Chưa lưu được lựa chọn nhận thông báo.\nVui lòng nhắn "${phrase}" lại.`
          );
        return respond(
          name === 'subscribe'
            ? 'Đã bật thông báo của đội.\n\nNhắn "Ngừng nhận thông báo" để tắt.'
            : 'Đã tắt thông báo của đội.\n\nNhắn "Đăng ký nhận thông báo" để bật lại.'
        );
      }
      if (name === 'poll')
        return respond(
          `Bình chọn tham gia\n\n${outcome.vote.question}\n\n${naturalPollReplies ? 'Trả lời "Đá" (hoặc 1) nếu bạn tham gia.\nTrả lời "Không đá" (hoặc 0) nếu bạn không tham gia.' : 'Gửi 1 nếu bạn tham gia.\nGửi 0 nếu bạn không tham gia.'}\n\nBạn có thể gửi lại để đổi lựa chọn.`
        );
      if (name === 'vote') {
        if (code === 'VOTE_PROMPTED')
          return respond(
            `Bạn có tham gia không?\n\n${outcome.vote.question}\n\n${naturalPollReplies ? voteInstructions : 'Tham gia: gửi 1\nKhông tham gia: gửi 0'}`
          );
        return respond(
          code === 'VOTE_UNCHANGED'
            ? `Lựa chọn của bạn vẫn là: ${selection(outcome.choice)}.`
            : `Đã ghi nhận: ${outcome.name} ${selection(outcome.choice)}.`
        );
      }
      if (name === 'dempoll') {
        const groups = [...outcome.summary.choices]
          .reverse()
          .map(
            choice =>
              `${choice.value === '1' ? 'Tham gia' : 'Không tham gia'}: ${choice.count} người\n${numbered(choice.voterNames) || 'Chưa có ai.'}`
          );
        return respond(
          `Kết quả bình chọn\n\n${outcome.summary.question}\n\n${groups.join('\n\n')}\n\nTrả lời "Đá" (hoặc 1) để tham gia, "Không đá" (hoặc 0) để không tham gia.`
        );
      }
      if (name === 'bench')
        return respond(
          `Danh sách cầu thủ\nTổng: ${outcome.names.length} người\n\n${numbered(outcome.names)}`
        );
      if (name === 'team') {
        if (code === 'EMPTY_TEAMS')
          return respond(
            `Chưa có đội hình ${outcome.mode} đội.\nĐội hình sẽ hiển thị sau khi admin chia đội.`
          );
        const teams = [
          ['HOME', outcome.teams.home],
          ['AWAY', outcome.teams.away],
          ...(outcome.mode === 3 ? [['EXT', outcome.teams.extra]] : []),
        ];
        return respond(
          `Đội hình hiện tại\n\n${teams.map(([label, names]) => `${label} — ${names.length} người\n${numbered(names) || 'Chưa có cầu thủ.'}`).join('\n\n')}`
        );
      }
      return original;
    },
  });
}

module.exports = { createZaloGreetingResult, withZaloResponses };

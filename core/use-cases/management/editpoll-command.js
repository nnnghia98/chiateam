const { createHash, randomUUID } = require('node:crypto');
const {
  createCommandDefinition,
} = require('../../contracts/command-definition');
const { createTextResult } = require('../../contracts/command-result');
const { ATTENDANCE_VOTE_LABELS } = require('./attendance-vote');
const { MAX_VOTE_QUESTION_LENGTH } = require('./taovote-command');

const EDITPOLL_PAGE_SIZE = 8;
const MAX_VOTER_NAME_LENGTH = 100;

const EDITPOLL_MESSAGES = Object.freeze({
  permissionDenied: '⛔ Chỉ admin mới có quyền quản lý poll.',
  noVote: '📭 Chưa có poll nào đang mở.\n\nTạo poll mới để bắt đầu.',
  invalidVote:
    '⚠️ Poll hiện tại thiếu mã định danh. Hãy tạo poll mới trước khi quản lý.',
  invalidRequest:
    '⚠️ Lệnh không hợp lệ. Dùng /editpoll để mở menu quản lý poll.',
  loadError: '❌ Không thể tải poll hiện tại từ API.',
  saveError: '❌ Không thể lưu thay đổi poll. Vui lòng thử lại.',
  pollChanged: '⚠️ Poll đã thay đổi. Vui lòng mở lại quản lý poll và chọn lại.',
  questionPrompt:
    '✏️ Nhập câu hỏi mới cho poll (1–300 ký tự).\n\nTelegram không cho sửa nội dung poll gốc; câu hỏi mới áp dụng cho kết quả bot, Zalo và dữ liệu lưu.',
  questionInvalid: '⚠️ Câu hỏi phải có từ 1 đến 300 ký tự. Vui lòng nhập lại.',
  questionUpdated: '✅ Đã cập nhật câu hỏi poll.',
  addChoicePrompt: '👤 Chọn lựa chọn cho người cần thêm:',
  addNamePrompt: '✏️ Nhập tên người cần thêm.',
  nameInvalid: '⚠️ Tên phải có từ 1 đến 100 ký tự. Vui lòng nhập lại.',
  voterAdded: '✅ Đã thêm {name} — {choice}.',
  voterListEmpty: 'Poll chưa có người tham gia.',
  voterNotFound:
    '⚠️ Không tìm thấy người này trong poll. Mở danh sách và chọn lại.',
  voterAmbiguous:
    '⚠️ Có nhiều người cùng tên. Hãy chọn bằng nút trong danh sách.',
  voterMenu: '✏️ SỬA NGƯỜI',
  setSuccess: '✅ Đã đổi {name} — {choice}.',
  renamePrompt: '✏️ Nhập tên mới cho {name}.',
  renamed: '✅ Đã đổi tên: {oldName} → {newName}.',
  removeConfirm: '⚠️ Xóa {name} khỏi poll?',
  removed: '🗑️ Đã xóa {name} khỏi poll.',
  keyFailed: '❌ Không tạo được mã người mới. Vui lòng thử lại.',
});

function shortToken(value) {
  return createHash('sha256').update(String(value)).digest('hex').slice(0, 12);
}

function getPollId(activeVote) {
  return activeVote?.id == null ? null : String(activeVote.id);
}

function getPollToken(activeVote) {
  const id = getPollId(activeVote);
  return id == null ? null : shortToken(`poll:${id}`);
}

function getVoterToken(key) {
  return shortToken(`voter:${key}`);
}

function isPollToken(activeVote, token) {
  return token != null && String(token) === getPollToken(activeVote);
}

function getVotes(activeVote) {
  const votes = activeVote?.votes;
  return votes && typeof votes === 'object' && !Array.isArray(votes)
    ? votes
    : {};
}

function normalizeName(value) {
  return String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim();
}

function isValidVoterName(name) {
  return (
    typeof name === 'string' &&
    name.length >= 1 &&
    name.length <= MAX_VOTER_NAME_LENGTH &&
    !/[\p{Cc}]/u.test(name)
  );
}

function normalizeQuestion(value) {
  return String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim();
}

function isValidQuestion(question) {
  return (
    typeof question === 'string' &&
    question.length >= 1 &&
    question.length <= MAX_VOTE_QUESTION_LENGTH &&
    !/[\p{Cc}]/u.test(question)
  );
}

function parseChoice(value) {
  const choice = String(value ?? '').trim();
  return choice === '0' || choice === '1' ? choice : null;
}

function getChoiceLabel(choice) {
  return ATTENDANCE_VOTE_LABELS[choice] || choice;
}

function countComingVotes(votes) {
  return Object.values(votes || {}).filter(voter => {
    const selected = Array.isArray(voter?.options)
      ? voter.options[0]
      : voter?.optionIndex;
    return Number.isInteger(selected) && selected >= 1 && selected <= 4;
  }).length;
}

function createNextVote(activeVote, votes) {
  return {
    ...activeVote,
    votes,
    totalVoters: countComingVotes(votes),
  };
}

function createManualVoter(key, name, choice) {
  const optionIndex = Number(choice);

  return {
    id: key,
    platform: 'manual',
    name,
    choice,
    optionIndex,
    options: [optionIndex],
  };
}

function updateVoterChoice(voter, choice) {
  const optionIndex = Number(choice);

  return {
    ...voter,
    choice,
    optionIndex,
    options: [optionIndex],
  };
}

function createUniqueVoterKey(votes, createVoterKey) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const raw = String(createVoterKey() ?? '').trim();

    if (!raw) {
      continue;
    }

    const key = raw.startsWith('manual:') ? raw : `manual:${raw}`;

    if (!Object.hasOwn(votes, key)) {
      return key;
    }
  }

  return null;
}

function resolveVoter(votes, target, { tokenOnly = false } = {}) {
  const text = String(target ?? '').trim();
  const keys = Object.keys(votes);

  if (!text) {
    return { error: 'VOTER_NOT_FOUND' };
  }

  const tokenMatches = keys.filter(key => getVoterToken(key) === text);
  if (tokenMatches.length === 1) {
    return { key: tokenMatches[0] };
  }
  if (tokenMatches.length > 1) {
    return { error: 'VOTER_AMBIGUOUS' };
  }

  if (tokenOnly) {
    return { error: 'VOTER_NOT_FOUND' };
  }

  if (Object.hasOwn(votes, text)) {
    return { key: text };
  }

  const normalized = normalizeName(text).toLowerCase();
  const nameMatches = keys.filter(
    key => normalizeName(votes[key]?.name).toLowerCase() === normalized
  );

  if (nameMatches.length === 1) {
    return { key: nameMatches[0] };
  }
  if (nameMatches.length > 1) {
    return { error: 'VOTER_AMBIGUOUS' };
  }

  return { error: 'VOTER_NOT_FOUND' };
}

function parsePage(value) {
  if (value == null || value === '') {
    return 0;
  }

  if (!/^\d+$/.test(String(value))) {
    return null;
  }

  const page = Number(value);
  return Number.isSafeInteger(page) && page > 0 ? page - 1 : null;
}

function normalizePage(page, total) {
  const maxPage = Math.max(0, Math.ceil(total / EDITPOLL_PAGE_SIZE) - 1);
  return Math.min(Math.max(page, 0), maxPage);
}

function parseEditpollRequest(args) {
  const parts = Array.isArray(args) ? args.map(value => String(value)) : [];
  const [subcommand, ...rest] = parts;
  const name = String(subcommand ?? '').toLowerCase();

  if (!name) {
    return { kind: 'menu' };
  }

  if (name === 'question') {
    const text = normalizeQuestion(rest.join(' '));
    return text ? { kind: 'question', text } : { kind: 'question-prompt' };
  }

  if (name === 'question-for') {
    const pollToken = rest[0];
    const text = normalizeQuestion(rest.slice(1).join(' '));

    return text
      ? { kind: 'question', pollToken, text }
      : { kind: 'question-prompt', pollToken };
  }

  if (name === 'add') {
    if (rest.length === 0) {
      return { kind: 'add-choice-prompt' };
    }

    const firstChoice = parseChoice(rest[0]);

    if (firstChoice) {
      const voterName = normalizeName(rest.slice(1).join(' '));

      return rest.length === 1
        ? { kind: 'add-name-prompt', choice: firstChoice }
        : { kind: 'add', choice: firstChoice, name: voterName };
    }

    const secondChoice = parseChoice(rest[1]);

    if (secondChoice) {
      const voterName = normalizeName(rest.slice(2).join(' '));

      return rest.length === 2
        ? {
            kind: 'add-name-prompt',
            pollToken: rest[0],
            choice: secondChoice,
          }
        : {
            kind: 'add',
            pollToken: rest[0],
            choice: secondChoice,
            name: voterName,
          };
    }

    return { kind: 'invalid' };
  }

  if (name === 'add-choice') {
    const choice = parseChoice(rest[1]);

    return choice
      ? { kind: 'add-name-prompt', pollToken: rest[0], choice }
      : { kind: 'invalid' };
  }

  if (name === 'add-for') {
    const choice = parseChoice(rest[1]);

    return choice
      ? {
          kind: 'add',
          pollToken: rest[0],
          choice,
          name: normalizeName(rest.slice(2).join(' ')),
        }
      : { kind: 'invalid' };
  }

  if (name === 'voters' || name === 'remove-list') {
    if (rest.length > 1) {
      return { kind: 'invalid' };
    }

    const page = parsePage(rest[0]);

    return page == null
      ? { kind: 'invalid' }
      : { kind: name === 'voters' ? 'voters' : 'remove-list', page };
  }

  if (name === 'edit') {
    if (rest.length === 1) {
      return { kind: 'edit', target: rest[0] };
    }
    if (rest.length === 2) {
      return {
        kind: 'edit',
        pollToken: rest[0],
        target: rest[1],
        tokenOnly: true,
      };
    }
    return { kind: 'invalid' };
  }

  if (name === 'set') {
    if (rest.length === 2) {
      return {
        kind: 'set',
        target: rest[0],
        choice: parseChoice(rest[1]),
      };
    }
    if (rest.length === 3) {
      return {
        kind: 'set',
        pollToken: rest[0],
        target: rest[1],
        choice: parseChoice(rest[2]),
        tokenOnly: true,
      };
    }
    return { kind: 'invalid' };
  }

  if (name === 'rename') {
    if (rest.length === 1) {
      return { kind: 'rename-prompt', target: rest[0] };
    }
    if (rest.length >= 2) {
      return {
        kind: 'rename',
        target: rest[0],
        name: normalizeName(rest.slice(1).join(' ')),
      };
    }
    return { kind: 'invalid' };
  }

  if (name === 'rename-for') {
    if (rest.length < 2) {
      return { kind: 'invalid' };
    }

    const pollToken = rest[0];
    const target = rest[1];
    const newName = normalizeName(rest.slice(2).join(' '));

    return newName
      ? { kind: 'rename', pollToken, target, name: newName, tokenOnly: true }
      : { kind: 'rename-prompt', pollToken, target, tokenOnly: true };
  }

  if (name === 'remove') {
    if (rest.length === 1) {
      return { kind: 'remove-confirm', target: rest[0] };
    }
    if (rest.length === 2) {
      return {
        kind: 'remove-confirm',
        pollToken: rest[0],
        target: rest[1],
        tokenOnly: true,
      };
    }
    return { kind: 'invalid' };
  }

  if (name === 'remove-do') {
    return rest.length === 2
      ? {
          kind: 'remove',
          pollToken: rest[0],
          target: rest[1],
          tokenOnly: true,
        }
      : { kind: 'invalid' };
  }

  return { kind: 'invalid' };
}

function createMenuActions(activeVote) {
  const actions = [
    { id: 'editpoll_create', label: '➕ Tạo poll', command: '/taopoll' },
  ];

  if (activeVote) {
    actions.push(
      {
        id: 'editpoll_question',
        label: '✏️ Sửa câu hỏi',
        command: '/editpoll question',
      },
      {
        id: 'editpoll_add',
        label: '👤 Thêm người',
        command: '/editpoll add',
      },
      {
        id: 'editpoll_voters',
        label: '✏️ Sửa người',
        command: '/editpoll voters',
      },
      {
        id: 'editpoll_remove_list',
        label: '🗑️ Xóa người',
        command: '/editpoll remove-list',
      },
      {
        id: 'editpoll_clear',
        label: '🗑️ Xóa poll',
        command: '/clearpoll',
      }
    );
  }

  actions.push({
    id: 'editpoll_hub_back',
    label: '◀️ Quay lại',
    command: '/hub admin',
  });

  return actions;
}

function createChoiceActions(pollToken) {
  return [
    ...['1', '0'].map(choice => ({
      id: `editpoll_add_${choice}`,
      label: getChoiceLabel(choice),
      command: `/editpoll add-choice ${pollToken} ${choice}`,
    })),
    {
      id: 'editpoll_back_menu',
      label: '◀️ Quay lại',
      command: '/editpoll',
    },
  ];
}

function createVoterListActions(votes, page, pollToken, mode) {
  const keys = Object.keys(votes).sort();
  const start = page * EDITPOLL_PAGE_SIZE;
  const actions = keys.slice(start, start + EDITPOLL_PAGE_SIZE).map(key => {
    const voter = votes[key];
    const token = getVoterToken(key);

    return {
      id: `editpoll_voter_${token}`,
      label: `${voter?.name || key} — ${getChoiceLabel(voter?.choice)}`,
      command:
        mode === 'remove-list'
          ? `/editpoll remove ${pollToken} ${token}`
          : `/editpoll edit ${pollToken} ${token}`,
    };
  });
  const totalPages = Math.ceil(keys.length / EDITPOLL_PAGE_SIZE);

  if (page > 0) {
    actions.push({
      id: 'editpoll_prev',
      label: '⬅️ Trước',
      command: `/editpoll ${mode} ${page}`,
      row: 'page',
    });
  }

  if (page + 1 < totalPages) {
    actions.push({
      id: 'editpoll_next',
      label: 'Tiếp ➡️',
      command: `/editpoll ${mode} ${page + 2}`,
      row: 'page',
    });
  }

  actions.push({
    id: 'editpoll_back_menu',
    label: '◀️ Quay lại',
    command: '/editpoll',
  });

  return actions;
}

function createVoterMenuActions(pollToken, key) {
  const token = getVoterToken(key);

  return [
    {
      id: 'editpoll_set_yes',
      label: getChoiceLabel('1'),
      command: `/editpoll set ${pollToken} ${token} 1`,
    },
    {
      id: 'editpoll_set_no',
      label: getChoiceLabel('0'),
      command: `/editpoll set ${pollToken} ${token} 0`,
    },
    {
      id: 'editpoll_rename',
      label: '✏️ Đổi tên',
      command: `/editpoll rename-for ${pollToken} ${token}`,
    },
    {
      id: 'editpoll_remove',
      label: '🗑️ Xóa',
      command: `/editpoll remove ${pollToken} ${token}`,
    },
    {
      id: 'editpoll_back',
      label: '◀️ Quay lại',
      command: '/editpoll voters',
    },
  ];
}

function createRemoveConfirmActions(pollToken, key) {
  const token = getVoterToken(key);

  return [
    {
      id: 'editpoll_remove_confirm',
      label: '✅ Xác nhận xóa',
      command: `/editpoll remove-do ${pollToken} ${token}`,
      row: 'confirm',
    },
    {
      id: 'editpoll_remove_cancel',
      label: '❌ Hủy',
      command: '/editpoll remove-list',
      row: 'confirm',
    },
  ];
}

function renderMenu(activeVote) {
  if (!activeVote) {
    return createTextResult(EDITPOLL_MESSAGES.noVote, createMenuActions(null));
  }

  const votes = getVotes(activeVote);
  const text = [
    '🗳️ QUẢN LÝ POLL',
    '',
    `Câu hỏi: ${activeVote.question}`,
    `Người tham gia: ${Object.keys(votes).length}`,
    `Đá: ${countComingVotes(votes)}`,
    '',
    'Chọn thao tác bên dưới.',
  ].join('\n');

  return createTextResult(text, createMenuActions(activeVote));
}

function renderVoterList(outcome) {
  const votes = getVotes(outcome.activeVote);
  const keys = Object.keys(votes).sort();
  const pollToken = getPollToken(outcome.activeVote);

  if (keys.length === 0) {
    return createTextResult(
      `${EDITPOLL_MESSAGES.voterListEmpty}\n\nCâu hỏi: ${outcome.activeVote.question}`,
      createMenuActions(outcome.activeVote)
    );
  }

  const page = normalizePage(outcome.page, keys.length);
  const totalPages = Math.ceil(keys.length / EDITPOLL_PAGE_SIZE);
  const mode = outcome.code === 'REMOVE_LIST' ? 'remove-list' : 'voters';
  const actionText = mode === 'remove-list' ? 'xóa' : 'sửa';
  const text = [
    mode === 'remove-list' ? '🗑️ XÓA NGƯỜI' : '👥 NGƯỜI TRONG POLL',
    '',
    `Câu hỏi: ${outcome.activeVote.question}`,
    `Trang ${page + 1}/${totalPages}`,
    '',
    `Chọn người cần ${actionText}.`,
  ].join('\n');

  return createTextResult(
    text,
    createVoterListActions(votes, page, pollToken, mode)
  );
}

function renderVoterMenu(outcome) {
  const voter = outcome.voter;
  const text = [
    EDITPOLL_MESSAGES.voterMenu,
    '',
    voter.name,
    `Lựa chọn hiện tại: ${getChoiceLabel(voter.choice)}`,
    '',
    'Chọn thao tác bên dưới.',
  ].join('\n');

  return createTextResult(
    text,
    createVoterMenuActions(getPollToken(outcome.activeVote), outcome.key)
  );
}

function renderQuestionPrompt(outcome, prefix) {
  const pollToken = getPollToken(outcome.activeVote);

  if (!pollToken) {
    return createTextResult(EDITPOLL_MESSAGES.invalidVote);
  }

  const text = prefix
    ? `${prefix}\n\n${EDITPOLL_MESSAGES.questionPrompt}`
    : EDITPOLL_MESSAGES.questionPrompt;

  return createTextResult(text, [], {
    input: { command: 'editpoll', args: ['question-for', pollToken] },
  });
}

function renderChoicePrompt(outcome) {
  const pollToken = getPollToken(outcome.activeVote);

  if (!pollToken) {
    return createTextResult(EDITPOLL_MESSAGES.invalidVote);
  }

  return createTextResult(
    `${EDITPOLL_MESSAGES.addChoicePrompt}\n\nCâu hỏi: ${outcome.activeVote.question}`,
    createChoiceActions(pollToken)
  );
}

function renderAddNamePrompt(outcome, prefix) {
  const pollToken = getPollToken(outcome.activeVote);
  const choice = outcome.choice || outcome.request?.choice;

  if (!pollToken || !choice) {
    return createTextResult(EDITPOLL_MESSAGES.invalidVote);
  }

  const text = prefix
    ? `${prefix}\n\n${EDITPOLL_MESSAGES.addNamePrompt}`
    : EDITPOLL_MESSAGES.addNamePrompt;

  return createTextResult(text, [], {
    input: {
      command: 'editpoll',
      args: ['add-for', pollToken, choice],
    },
  });
}

function renderRenamePrompt(outcome, prefix) {
  const pollToken = getPollToken(outcome.activeVote);

  if (!pollToken || !outcome.voter) {
    return createTextResult(EDITPOLL_MESSAGES.invalidVote);
  }

  const text = EDITPOLL_MESSAGES.renamePrompt.replace(
    '{name}',
    outcome.voter.name
  );

  return createTextResult(prefix ? `${prefix}\n\n${text}` : text, [], {
    input: {
      command: 'editpoll',
      args: ['rename-for', pollToken, getVoterToken(outcome.key)],
    },
  });
}

function renderRemoveConfirm(outcome) {
  return createTextResult(
    EDITPOLL_MESSAGES.removeConfirm.replace('{name}', outcome.voter.name),
    createRemoveConfirmActions(getPollToken(outcome.activeVote), outcome.key)
  );
}

function renderSuccess(text) {
  return createTextResult(text, [
    {
      id: 'editpoll_back',
      label: '🗳️ Quản lý poll',
      command: '/editpoll',
    },
  ]);
}

function createEditpollCommand({ createVoterKey = () => randomUUID() } = {}) {
  if (typeof createVoterKey !== 'function') {
    throw new TypeError('Editpoll voter key factory must be a function.');
  }

  return createCommandDefinition({
    name: 'editpoll',
    aliases: [],
    instruction: {
      usage: '/editpoll',
      description: 'Manage the active poll and its voters',
      permission: 'admin',
    },
    resolvePermission: () => 'admin',
    stateKeys: ['activeVote'],
    condition: async (context, state) => {
      const request = parseEditpollRequest(context.args);

      if (request.kind === 'invalid') {
        return { ok: false, code: 'INVALID_REQUEST' };
      }

      const rawVote = state?.activeVote;
      const activeVote =
        rawVote && typeof rawVote === 'object' && !Array.isArray(rawVote)
          ? rawVote
          : null;

      if (request.kind === 'menu') {
        return { ok: true, request, activeVote };
      }

      if (!activeVote) {
        return {
          ok: false,
          code: rawVote == null ? 'NO_ACTIVE_VOTE' : 'INVALID_VOTE_STATE',
        };
      }

      const pollId = getPollId(activeVote);
      if (!pollId) {
        return { ok: false, code: 'INVALID_VOTE_STATE', activeVote };
      }

      if (request.pollToken && !isPollToken(activeVote, request.pollToken)) {
        return { ok: false, code: 'POLL_CHANGED', activeVote };
      }

      if (
        request.kind === 'question-prompt' ||
        request.kind === 'add-choice-prompt'
      ) {
        return { ok: true, request, activeVote, pollId };
      }

      if (request.kind === 'question') {
        if (!isValidQuestion(request.text)) {
          return { ok: false, code: 'INVALID_QUESTION', activeVote, pollId };
        }
        return { ok: true, request, activeVote, pollId };
      }

      if (request.kind === 'add-name-prompt') {
        return { ok: true, request, activeVote, pollId };
      }

      if (request.kind === 'add') {
        if (!request.choice) {
          return { ok: false, code: 'INVALID_REQUEST', activeVote };
        }
        if (!isValidVoterName(request.name)) {
          return {
            ok: false,
            code: 'INVALID_NAME',
            activeVote,
            pollId,
            request,
          };
        }
        return { ok: true, request, activeVote, pollId };
      }

      if (request.kind === 'voters' || request.kind === 'remove-list') {
        const votes = getVotes(activeVote);
        const total = Object.keys(votes).length;
        const page = normalizePage(request.page, total);

        return {
          ok: true,
          request,
          activeVote,
          pollId,
          votes,
          total,
          page,
        };
      }

      if (
        request.kind === 'edit' ||
        request.kind === 'set' ||
        request.kind === 'rename-prompt' ||
        request.kind === 'rename' ||
        request.kind === 'remove-confirm' ||
        request.kind === 'remove'
      ) {
        const votes = getVotes(activeVote);
        const resolved = resolveVoter(votes, request.target, {
          tokenOnly: request.tokenOnly === true,
        });

        if (resolved.error) {
          return { ok: false, code: resolved.error, activeVote, pollId };
        }

        const key = resolved.key;
        const voter = votes[key];

        if (request.kind === 'set' && !request.choice) {
          return { ok: false, code: 'INVALID_REQUEST', activeVote, pollId };
        }

        if (request.kind === 'rename') {
          if (!isValidVoterName(request.name)) {
            return {
              ok: false,
              code: 'INVALID_NAME',
              activeVote,
              pollId,
              key,
              voter,
              request,
            };
          }
          return { ok: true, request, activeVote, pollId, key, voter };
        }

        return { ok: true, request, activeVote, pollId, key, voter };
      }

      return { ok: false, code: 'INVALID_REQUEST' };
    },
    action: async (context, state, condition) => {
      const { request, activeVote, pollId } = condition;

      if (condition.code) {
        return { changed: false, code: condition.code };
      }

      if (request.kind === 'menu') {
        return { changed: false, code: 'MENU', activeVote };
      }

      if (request.kind === 'question-prompt') {
        return { changed: false, code: 'QUESTION_PROMPT', activeVote, pollId };
      }

      if (request.kind === 'question') {
        return {
          changed: true,
          code: 'QUESTION_UPDATED',
          changes: { activeVote: { ...activeVote, question: request.text } },
          guard: {
            expectedActiveVoteId: pollId,
            question: request.text,
          },
          question: request.text,
        };
      }

      if (request.kind === 'add-choice-prompt') {
        return {
          changed: false,
          code: 'ADD_CHOICE_PROMPT',
          activeVote,
          pollId,
        };
      }

      if (request.kind === 'add-name-prompt') {
        return {
          changed: false,
          code: 'ADD_NAME_PROMPT',
          activeVote,
          pollId,
          choice: request.choice,
        };
      }

      if (request.kind === 'add') {
        const votes = getVotes(activeVote);
        const key = createUniqueVoterKey(votes, createVoterKey);

        if (!key) {
          return { changed: false, code: 'VOTER_KEY_FAILED' };
        }

        const voter = createManualVoter(key, request.name, request.choice);
        const nextVotes = { ...votes, [key]: voter };

        return {
          changed: true,
          code: 'VOTER_ADDED',
          changes: { activeVote: createNextVote(activeVote, nextVotes) },
          guard: {
            expectedActiveVoteId: pollId,
            vote: { key, value: voter },
          },
          name: voter.name,
          choice: voter.choice,
          voter,
          key,
        };
      }

      if (request.kind === 'voters' || request.kind === 'remove-list') {
        return {
          changed: false,
          code: request.kind === 'voters' ? 'VOTER_LIST' : 'REMOVE_LIST',
          activeVote,
          pollId,
          page: condition.page,
        };
      }

      if (request.kind === 'edit') {
        return {
          changed: false,
          code: 'VOTER_MENU',
          activeVote,
          pollId,
          key: condition.key,
          voter: condition.voter,
        };
      }

      if (request.kind === 'set') {
        const voter = updateVoterChoice(condition.voter, request.choice);
        const votes = { ...getVotes(activeVote), [condition.key]: voter };

        return {
          changed: true,
          code: 'VOTER_UPDATED',
          changes: { activeVote: createNextVote(activeVote, votes) },
          guard: {
            expectedActiveVoteId: pollId,
            vote: {
              key: condition.key,
              patch: {
                choice: request.choice,
                optionIndex: Number(request.choice),
                options: [Number(request.choice)],
              },
            },
          },
          voter,
          key: condition.key,
          request,
        };
      }

      if (request.kind === 'rename-prompt') {
        return {
          changed: false,
          code: 'RENAME_PROMPT',
          activeVote,
          pollId,
          key: condition.key,
          voter: condition.voter,
        };
      }

      if (request.kind === 'rename') {
        const voter = { ...condition.voter, name: request.name };
        const votes = { ...getVotes(activeVote), [condition.key]: voter };

        return {
          changed: true,
          code: 'RENAMED',
          changes: { activeVote: createNextVote(activeVote, votes) },
          guard: {
            expectedActiveVoteId: pollId,
            vote: {
              key: condition.key,
              patch: { name: request.name },
            },
          },
          voter,
          key: condition.key,
          request,
        };
      }

      if (request.kind === 'remove-confirm') {
        return {
          changed: false,
          code: 'REMOVE_CONFIRM',
          activeVote,
          pollId,
          key: condition.key,
          voter: condition.voter,
        };
      }

      if (request.kind === 'remove') {
        const votes = { ...getVotes(activeVote) };
        delete votes[condition.key];

        return {
          changed: true,
          code: 'VOTER_REMOVED',
          changes: { activeVote: createNextVote(activeVote, votes) },
          guard: {
            expectedActiveVoteId: pollId,
            vote: { key: condition.key, value: null },
          },
          voter: condition.voter,
          key: condition.key,
        };
      }

      return { changed: false, code: 'INVALID_REQUEST' };
    },
    reply: async outcome => {
      if (outcome.code === 'PERMISSION_DENIED') {
        return createTextResult(EDITPOLL_MESSAGES.permissionDenied);
      }

      if (outcome.code === 'MENU') {
        return renderMenu(outcome.activeVote);
      }

      if (outcome.code === 'NO_ACTIVE_VOTE') {
        return renderMenu(null);
      }

      if (outcome.code === 'INVALID_VOTE_STATE') {
        return createTextResult(EDITPOLL_MESSAGES.invalidVote);
      }

      if (
        outcome.code === 'POLL_CHANGED' ||
        outcome.code === 'STATE_CONFLICT'
      ) {
        return createTextResult(EDITPOLL_MESSAGES.pollChanged, [
          {
            id: 'editpoll_reopen',
            label: '🔄 Mở lại',
            command: '/editpoll',
          },
        ]);
      }

      if (
        outcome.code === 'STATE_LOAD_FAILED' ||
        outcome.code === 'STATE_SAVE_FAILED'
      ) {
        return createTextResult(
          outcome.code === 'STATE_LOAD_FAILED'
            ? EDITPOLL_MESSAGES.loadError
            : EDITPOLL_MESSAGES.saveError
        );
      }

      if (outcome.code === 'INVALID_REQUEST') {
        return createTextResult(
          EDITPOLL_MESSAGES.invalidRequest,
          createMenuActions(outcome.activeVote)
        );
      }

      if (
        outcome.code === 'VOTER_NOT_FOUND' ||
        outcome.code === 'VOTER_AMBIGUOUS'
      ) {
        return createTextResult(
          outcome.code === 'VOTER_NOT_FOUND'
            ? EDITPOLL_MESSAGES.voterNotFound
            : EDITPOLL_MESSAGES.voterAmbiguous,
          [
            {
              id: 'editpoll_voter_list',
              label: '👥 Danh sách người',
              command: '/editpoll voters',
            },
          ]
        );
      }

      if (outcome.code === 'INVALID_QUESTION') {
        return renderQuestionPrompt(outcome, EDITPOLL_MESSAGES.questionInvalid);
      }

      if (outcome.code === 'INVALID_NAME') {
        if (outcome.request?.kind === 'add') {
          return renderAddNamePrompt(outcome, EDITPOLL_MESSAGES.nameInvalid);
        }
        return renderRenamePrompt(outcome, EDITPOLL_MESSAGES.nameInvalid);
      }

      if (outcome.code === 'VOTER_KEY_FAILED') {
        return createTextResult(EDITPOLL_MESSAGES.keyFailed);
      }

      if (outcome.code === 'QUESTION_PROMPT') {
        return renderQuestionPrompt(outcome);
      }

      if (outcome.code === 'QUESTION_UPDATED') {
        return renderSuccess(EDITPOLL_MESSAGES.questionUpdated);
      }

      if (outcome.code === 'ADD_CHOICE_PROMPT') {
        return renderChoicePrompt(outcome);
      }

      if (outcome.code === 'ADD_NAME_PROMPT') {
        return renderAddNamePrompt(outcome);
      }

      if (outcome.code === 'VOTER_ADDED') {
        return renderSuccess(
          EDITPOLL_MESSAGES.voterAdded
            .replace('{name}', outcome.voter.name)
            .replace('{choice}', getChoiceLabel(outcome.voter.choice))
        );
      }

      if (outcome.code === 'VOTER_LIST' || outcome.code === 'REMOVE_LIST') {
        return renderVoterList(outcome);
      }

      if (outcome.code === 'VOTER_MENU') {
        return renderVoterMenu(outcome);
      }

      if (outcome.code === 'VOTER_UPDATED') {
        return renderSuccess(
          EDITPOLL_MESSAGES.setSuccess
            .replace('{name}', outcome.voter.name)
            .replace('{choice}', getChoiceLabel(outcome.voter.choice))
        );
      }

      if (outcome.code === 'RENAME_PROMPT') {
        return renderRenamePrompt(outcome);
      }

      if (outcome.code === 'RENAMED') {
        return renderSuccess(
          EDITPOLL_MESSAGES.renamed
            .replace(
              '{oldName}',
              outcome.condition?.voter?.name ?? outcome.voter.name
            )
            .replace('{newName}', outcome.request.name)
        );
      }

      if (outcome.code === 'REMOVE_CONFIRM') {
        return renderRemoveConfirm(outcome);
      }

      if (outcome.code === 'VOTER_REMOVED') {
        return renderSuccess(
          EDITPOLL_MESSAGES.removed.replace('{name}', outcome.voter.name)
        );
      }

      return createTextResult(
        EDITPOLL_MESSAGES.invalidRequest,
        createMenuActions(outcome.activeVote)
      );
    },
  });
}

module.exports = {
  EDITPOLL_MESSAGES,
  EDITPOLL_PAGE_SIZE,
  createEditpollCommand,
  getPollToken,
  getVoterToken,
  parseEditpollRequest,
};

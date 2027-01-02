const crypto = require('node:crypto');
const {
  createCommandDefinition,
} = require('../../contracts/command-definition');
const { createTextResult } = require('../../contracts/command-result');
const {
  createMemberToken,
  describeCustomFees,
  listRoster,
  normalizeCustomFees,
} = require('./custom-fees');
const { parseMoneyAmount } = require('./money');

const PAGE_SIZE = 8;
const MAX_FEES = 5;
const MAX_TITLE_LENGTH = 40;
const MAX_AMOUNT = 1_000_000_000;
const PHIKHAC_STATE_KEYS = Object.freeze([
  'customFees',
  'teamA',
  'teamB',
  'team3A',
  'team3B',
  'team3C',
]);

const PHIKHAC_MESSAGES = Object.freeze({
  usage: '⚠️ Thao tác không hợp lệ. Mở lại ➕ Phí khác trong Sân & Chi phí.',
  permissionDenied: '⛔ Chỉ admin mới có quyền quản lý phí khác.',
  loadError: '❌ Không thể tải phí khác hiện tại từ API.',
  saveError: '❌ Không thể lưu phí khác. Vui lòng thử lại.',
  empty: 'Chưa có phí nào.',
  noTeam: '⚠️ Chưa chia team. Hãy chia 2 team trước khi thêm phí.',
  threeTeams: '⚠️ Chưa hỗ trợ phí khác cho 3 team. Hãy dùng 2 team.',
  tooMany: `⚠️ Chỉ thêm được tối đa ${MAX_FEES} phí. Hãy xóa bớt trước.`,
  stale: '⚠️ Khoản phí này đã thay đổi. Hãy mở lại và thử lại.',
  nobody: '⚠️ Hãy chọn ít nhất một người.',
  titlePrompt: `📝 Nhập tên khoản phí (tối đa ${MAX_TITLE_LENGTH} ký tự), ví dụ: Nước tăng lực`,
  titleInvalid: `⚠️ Tên phí phải có từ 1 đến ${MAX_TITLE_LENGTH} ký tự. Nhập lại tên:`,
  amountInvalid:
    '⚠️ Số tiền phải là số nguyên lớn hơn 0. Nhập lại, ví dụ 60000:',
  splitPrompt: '➗ Nhập TỔNG số tiền (VND) để chia đều, ví dụ 200000:',
  eachPrompt: '👤 Nhập số tiền MỖI NGƯỜI phải trả (VND), ví dụ 20000:',
  saved: '✅ Đã lưu khoản phí.',
  deleted: '🗑️ Đã xóa khoản phí.',
  cancelled: '✅ Đã hủy khoản phí đang tạo.',
  updateHint:
    'Nếu đã có danh sách thanh toán, mở 💳 rồi bấm 🔄 Cập nhật từ phí mới.',
});

const DRAFT_ACTIONS = Object.freeze([
  'open',
  'all',
  'pick',
  'side',
  'done',
  'split',
  'each',
  'groups',
  'amount',
  'cancel',
]);
const AMOUNT_ACTIONS = Object.freeze(['split', 'each', 'amount']);

function parsePage(value) {
  if (value === undefined) return 1;
  return /^[1-9]\d{0,2}$/.test(value) ? Number(value) : null;
}

function parsePhikhacRequest(args) {
  if (!Array.isArray(args)) return null;
  const [rawKind, id, ...rest] = args.map(arg => String(arg));
  if (rawKind === undefined) return { kind: 'list' };
  const kind = rawKind.toLowerCase();

  if (kind === 'new') return args.length === 1 ? { kind } : null;
  if (kind === 'title') {
    return { kind, text: [id ?? '', ...rest].join(' ') };
  }
  if (!/^[0-9a-f]{6}$/.test(id ?? '')) return null;
  if (kind === 'delete') return rest.length === 0 ? { kind, id } : null;

  if (kind === 'toggle') {
    const page = parsePage(rest[1]);
    return rest.length <= 2 && /^[0-9a-f]{10}$/.test(rest[0] ?? '') && page
      ? { kind, id, token: rest[0], page }
      : null;
  }
  if (!DRAFT_ACTIONS.includes(kind)) return null;
  if (AMOUNT_ACTIONS.includes(kind)) {
    return { kind, id, text: rest.length > 0 ? rest.join(' ') : null };
  }
  if (kind === 'side') {
    return rest.length === 1 && ['HOME', 'AWAY', 'ALL'].includes(rest[0])
      ? { kind, id, side: rest[0] }
      : null;
  }
  if (kind === 'pick') {
    const page = parsePage(rest[0]);
    return rest.length <= 1 && page ? { kind, id, page } : null;
  }
  return rest.length === 0 ? { kind, id } : null;
}

function normalizeDraft(draft) {
  return draft &&
    typeof draft.id === 'string' &&
    typeof draft.title === 'string' &&
    ['payers', 'amount', 'groups'].includes(draft.stage) &&
    (draft.members === null || Array.isArray(draft.members)) &&
    Array.isArray(draft.picked) &&
    Array.isArray(draft.groups)
    ? draft
    : null;
}

function getPayers(draft, roster) {
  if (draft.members === null) return roster;
  const keys = new Set(draft.members.map(member => member.key));
  return roster.filter(entry => keys.has(entry.key));
}

// People who can be ticked now: the whole roster while choosing payers, then
// only the payers who do not have a group amount yet.
function getPool(draft, roster) {
  if (draft.stage !== 'groups') return roster;
  const grouped = new Set(
    draft.groups.flatMap(group => group.members.map(member => member.key))
  );
  return getPayers(draft, roster).filter(entry => !grouped.has(entry.key));
}

function getPicked(draft, roster) {
  const picked = new Set(draft.picked);
  return getPool(draft, roster).filter(entry => picked.has(entry.key));
}

const toMembers = entries => entries.map(({ key, name }) => ({ key, name }));
const createId = () => crypto.randomBytes(3).toString('hex');

function parseFeeAmount(text) {
  const amount = parseMoneyAmount(text);
  return amount > 0 && amount <= MAX_AMOUNT ? amount : null;
}

function runRequest(request, fees, roster) {
  const { items } = fees;
  const draft = normalizeDraft(fees.draft);
  const show = (code, extra = {}) => ({
    changed: false,
    code,
    draft,
    items,
    roster,
    ...extra,
  });
  const save = (code, nextDraft, nextItems = items, extra = {}) => ({
    ...show(code, extra),
    changed: true,
    draft: nextDraft,
    items: nextItems,
    changes: { customFees: { draft: nextDraft, items: nextItems } },
  });

  if (request.kind === 'list') return show('FEE_LIST');
  if (request.kind === 'delete') {
    return items.some(fee => fee.id === request.id)
      ? save(
          'FEE_LIST',
          draft,
          items.filter(fee => fee.id !== request.id),
          { notice: PHIKHAC_MESSAGES.deleted }
        )
      : show('FEE_LIST', { notice: PHIKHAC_MESSAGES.stale });
  }

  if (request.kind === 'new' || request.kind === 'title') {
    if (items.length >= MAX_FEES) {
      return show('FEE_LIST', { notice: PHIKHAC_MESSAGES.tooMany });
    }
    if (request.kind === 'new') return show('TITLE_PROMPT');

    const title = request.text.replace(/\s+/g, ' ').trim();
    if (!title || title.length > MAX_TITLE_LENGTH) {
      return show('TITLE_PROMPT', { invalid: true });
    }
    return save('DRAFT', {
      id: createId(),
      title,
      stage: 'payers',
      members: null,
      picked: [],
      groups: [],
    });
  }

  if (!draft || draft.id !== request.id) {
    return show('FEE_LIST', { notice: PHIKHAC_MESSAGES.stale });
  }

  const finish = groups =>
    items.length >= MAX_FEES
      ? show('FEE_LIST', { notice: PHIKHAC_MESSAGES.tooMany })
      : save(
          'FEE_LIST',
          null,
          [...items, { id: draft.id, title: draft.title, groups }],
          { notice: PHIKHAC_MESSAGES.saved, saved: true }
        );

  switch (request.kind) {
    case 'open':
      return show('DRAFT');
    case 'cancel':
      return save('FEE_LIST', null, items, {
        notice: PHIKHAC_MESSAGES.cancelled,
      });
    case 'all':
      return save('DRAFT', {
        ...draft,
        stage: 'amount',
        members: null,
        picked: [],
        groups: [],
      });
    case 'groups':
      return draft.stage === 'amount'
        ? save('PICKER', { ...draft, stage: 'groups', picked: [], groups: [] })
        : show('DRAFT');
    default:
  }

  if (['pick', 'toggle', 'side', 'done'].includes(request.kind)) {
    if (draft.stage === 'amount') return show('DRAFT');
    const pool = getPool(draft, roster);

    if (request.kind === 'pick') return show('PICKER', { page: request.page });
    if (request.kind === 'toggle') {
      const entry = pool.find(
        candidate => createMemberToken(candidate.key) === request.token
      );
      if (!entry) return show('PICKER', { notice: PHIKHAC_MESSAGES.stale });
      const picked = draft.picked.includes(entry.key)
        ? draft.picked.filter(key => key !== entry.key)
        : [...draft.picked, entry.key];
      return save('PICKER', { ...draft, picked }, items, {
        page: request.page,
      });
    }
    if (request.kind === 'side') {
      const keys = pool
        .filter(entry => request.side === 'ALL' || entry.team === request.side)
        .map(entry => entry.key);
      const allPicked = keys.every(key => draft.picked.includes(key));
      const picked = allPicked
        ? draft.picked.filter(key => !keys.includes(key))
        : [...new Set([...draft.picked, ...keys])];
      return save('PICKER', { ...draft, picked });
    }

    const picked = getPicked(draft, roster);
    if (picked.length === 0) {
      return show('PICKER', { notice: PHIKHAC_MESSAGES.nobody });
    }
    return draft.stage === 'groups'
      ? show('AMOUNT_PROMPT', { amountKind: 'amount', people: picked })
      : save('DRAFT', {
          ...draft,
          stage: 'amount',
          members: toMembers(picked),
          picked: [],
        });
  }

  // split, each and amount: ask for the number first, then save it.
  const isGroup = request.kind === 'amount';
  if (draft.stage !== (isGroup ? 'groups' : 'amount')) return show('DRAFT');
  const people = isGroup ? getPicked(draft, roster) : getPayers(draft, roster);
  if (people.length === 0) {
    return show(isGroup ? 'PICKER' : 'DRAFT', {
      notice: PHIKHAC_MESSAGES.nobody,
    });
  }
  const prompt = { amountKind: request.kind, people };
  if (request.text === null) return show('AMOUNT_PROMPT', prompt);
  const amount = parseFeeAmount(request.text);
  if (amount === null) {
    return show('AMOUNT_PROMPT', { ...prompt, invalid: true });
  }
  if (!isGroup) {
    return finish([
      { members: draft.members, split: request.kind === 'split', amount },
    ]);
  }

  const groups = [
    ...draft.groups,
    { members: toMembers(people), split: false, amount },
  ];
  const next = { ...draft, picked: [], groups };
  return getPool(next, roster).length === 0
    ? finish(groups)
    : save('PICKER', next);
}

const command = (kind, draft, ...rest) =>
  ['/phikhac', kind, draft.id, ...rest].join(' ');
const cancelAction = draft => ({
  id: 'phikhac_cancel',
  label: '❌ Hủy khoản này',
  command: command('cancel', draft),
  row: 'end',
});
const withNotice = (notice, text) => (notice ? `${notice}\n\n${text}` : text);

function createListReply({ items, draft, notice, saved }, state) {
  const lines = describeCustomFees(items, state);
  const text = [
    '➕ PHÍ KHÁC',
    '',
    ...(lines.length > 0
      ? lines.map((line, index) => `${index + 1}. ${line}`)
      : [PHIKHAC_MESSAGES.empty]),
    ...(draft ? ['', `✏️ Đang tạo dở: ${draft.title}`] : []),
    ...(saved ? ['', PHIKHAC_MESSAGES.updateHint] : []),
  ].join('\n');

  return createTextResult(withNotice(notice, text), [
    ...(draft
      ? [
          {
            id: 'phikhac_open',
            label: '▶️ Tiếp tục tạo',
            command: command('open', draft),
            row: 'draft',
          },
          { ...cancelAction(draft), row: 'draft' },
        ]
      : []),
    ...(items.length < MAX_FEES
      ? [{ id: 'phikhac_new', label: '➕ Thêm phí', command: '/phikhac new' }]
      : []),
    ...items.map((fee, index) => ({
      id: `phikhac_delete_${fee.id}`,
      label: `🗑️ Xóa ${index + 1}. ${fee.title}`,
      command: `/phikhac delete ${fee.id}`,
    })),
    {
      id: 'phikhac_split',
      label: '🧾 Chia tiền',
      command: '/chiatien',
      row: 'next',
    },
    {
      id: 'phikhac_payment',
      label: '💳 Thanh toán',
      command: '/thanhtoan',
      row: 'next',
    },
    {
      id: 'phikhac_back',
      label: '◀️ Quay lại',
      command: '/hub venue',
    },
  ]);
}

function createPickerReply({ draft, roster, notice, page = 1 }) {
  const pool = getPool(draft, roster);
  const picked = new Set(getPicked(draft, roster).map(entry => entry.key));
  const totalPages = Math.max(1, Math.ceil(pool.length / PAGE_SIZE));
  const currentPage = Math.min(page, totalPages);
  const text = [
    `➕ ${draft.title}`,
    draft.stage === 'groups'
      ? `👥 Nhóm ${draft.groups.length + 1}: chọn những người trả cùng một số tiền.`
      : '👥 Chọn những người phải trả khoản này.',
    `Đã chọn: ${picked.size}/${pool.length}`,
  ].join('\n');
  const actions = pool
    .slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE)
    .map((entry, index) => ({
      id: `phikhac_toggle_${createMemberToken(entry.key)}`,
      label: `${picked.has(entry.key) ? '✅' : '⬜'} ${
        entry.team === 'HOME' ? '⚪' : '⚫'
      } ${entry.name}`,
      command: command(
        'toggle',
        draft,
        createMemberToken(entry.key),
        currentPage
      ),
      row: `people-${Math.floor(index / 2)}`,
    }));

  if (currentPage > 1) {
    actions.push({
      id: 'phikhac_prev',
      label: '⬅️ Trước',
      command: command('pick', draft, currentPage - 1),
      row: 'page',
    });
  }
  if (currentPage < totalPages) {
    actions.push({
      id: 'phikhac_next',
      label: 'Tiếp ➡️',
      command: command('pick', draft, currentPage + 1),
      row: 'page',
    });
  }
  for (const [side, label] of [
    ['HOME', '⚪ HOME'],
    ['AWAY', '⚫ AWAY'],
    ['ALL', draft.stage === 'groups' ? '👥 Còn lại' : '👥 Tất cả'],
  ]) {
    if (side === 'ALL' || pool.some(entry => entry.team === side)) {
      actions.push({
        id: `phikhac_side_${side}`,
        label,
        command: command('side', draft, side),
        row: 'side',
      });
    }
  }
  actions.push(
    {
      id: 'phikhac_done',
      label: '✅ Xong',
      command: command('done', draft),
      row: 'end',
    },
    cancelAction(draft)
  );
  return createTextResult(withNotice(notice, text), actions);
}

function createDraftReply(outcome) {
  const { draft, roster, notice } = outcome;
  if (draft.stage === 'groups') return createPickerReply(outcome);

  if (draft.stage === 'payers') {
    return createTextResult(
      withNotice(notice, `➕ ${draft.title}\n\nAi phải trả khoản này?`),
      [
        {
          id: 'phikhac_all',
          label: `👥 Tất cả (${roster.length} người)`,
          command: command('all', draft),
        },
        {
          id: 'phikhac_pick',
          label: '☑️ Chọn từng người',
          command: command('pick', draft),
        },
        cancelAction(draft),
      ]
    );
  }

  const payers = getPayers(draft, roster);
  const names =
    draft.members === null ? '' : `: ${payers.map(p => p.name).join(', ')}`;
  return createTextResult(
    withNotice(
      notice,
      `➕ ${draft.title}\n👥 ${payers.length} người${names}\n\nTính tiền theo cách nào?`
    ),
    [
      {
        id: 'phikhac_split_total',
        label: '➗ Chia đều một tổng tiền',
        command: command('split', draft),
      },
      {
        id: 'phikhac_each',
        label: '👤 Mỗi người cùng một số tiền',
        command: command('each', draft),
      },
      {
        id: 'phikhac_groups',
        label: '👥 Mỗi nhóm một số tiền',
        command: command('groups', draft),
      },
      cancelAction(draft),
    ]
  );
}

function createPhikhacReply(outcome, state) {
  switch (outcome.code) {
    case 'PERMISSION_DENIED':
      return createTextResult(PHIKHAC_MESSAGES.permissionDenied);
    case 'INVALID_REQUEST':
      return createTextResult(PHIKHAC_MESSAGES.usage);
    case 'STATE_SAVE_FAILED':
      // Two quick taps can conflict; the saved draft is still there.
      return createTextResult(PHIKHAC_MESSAGES.saveError, [
        { id: 'phikhac_reload', label: '🔄 Mở lại', command: '/phikhac' },
      ]);
    case 'STATE_LOAD_FAILED':
    case 'INVALID_FEE_STATE':
      return createTextResult(PHIKHAC_MESSAGES.loadError);
    case 'NO_TEAM':
      return createTextResult(PHIKHAC_MESSAGES.noTeam);
    case 'THREE_TEAMS':
      return createTextResult(PHIKHAC_MESSAGES.threeTeams);
    case 'TITLE_PROMPT':
      return createTextResult(
        outcome.invalid
          ? PHIKHAC_MESSAGES.titleInvalid
          : PHIKHAC_MESSAGES.titlePrompt,
        [],
        { input: { command: 'phikhac', args: ['title'] } }
      );
    case 'AMOUNT_PROMPT':
      return createTextResult(
        outcome.invalid
          ? PHIKHAC_MESSAGES.amountInvalid
          : [
              `➕ ${outcome.draft.title}`,
              `👥 ${outcome.people.map(entry => entry.name).join(', ')}`,
              '',
              outcome.amountKind === 'split'
                ? PHIKHAC_MESSAGES.splitPrompt
                : PHIKHAC_MESSAGES.eachPrompt,
            ].join('\n'),
        [],
        {
          input: {
            command: 'phikhac',
            args: [outcome.amountKind, outcome.draft.id],
          },
        }
      );
    case 'PICKER':
      return createPickerReply(outcome);
    case 'DRAFT':
      return createDraftReply(outcome);
    default:
      return createListReply(outcome, state);
  }
}

function createPhikhacCommand() {
  return createCommandDefinition({
    name: 'phikhac',
    aliases: [],
    instruction: {
      usage: '/phikhac',
      description: 'Manage extra fees with a custom title, payers and amounts',
      permission: 'admin',
    },
    stateKeys: PHIKHAC_STATE_KEYS,
    condition: async (context, state) => {
      const request = parsePhikhacRequest(context.args);
      if (!request) return { ok: false, code: 'INVALID_REQUEST' };

      const fees = normalizeCustomFees(state.customFees);
      if (!fees) return { ok: false, code: 'INVALID_FEE_STATE' };

      const roster = listRoster(state);
      // Looking, deleting and cancelling must work without teams.
      if (!['list', 'delete', 'cancel'].includes(request.kind)) {
        if (
          ['team3A', 'team3B', 'team3C'].some(key => state[key]?.length > 0)
        ) {
          return { ok: false, code: 'THREE_TEAMS' };
        }
        if (roster.length === 0) return { ok: false, code: 'NO_TEAM' };
      }

      return { ok: true, request, fees, roster };
    },
    action: async (context, state, { request, fees, roster }) =>
      runRequest(request, fees, roster),
    reply: async (outcome, context, state) =>
      createPhikhacReply(outcome, state),
  });
}

module.exports = {
  MAX_FEES,
  PHIKHAC_MESSAGES,
  createPhikhacCommand,
  parsePhikhacRequest,
};

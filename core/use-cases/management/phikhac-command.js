const crypto = require('node:crypto');
const {
  createCommandDefinition,
} = require('../../contracts/command-definition');
const { createTextResult } = require('../../contracts/command-result');
const {
  createMemberToken,
  describeFee,
  listRoster,
  normalizeCustomFees,
} = require('./custom-fees');
const { formatMoney, parseMoneyAmount } = require('./money');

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
// except: everyone but the picked people, only: just the picked people,
// groups: several picked groups that each pay their own total.
const PICK_MODES = Object.freeze(['except', 'only', 'groups']);

const PHIKHAC_MESSAGES = Object.freeze({
  usage: '⚠️ Thao tác không hợp lệ. Mở lại ➕ Phụ phí trong Sân & Chi phí.',
  permissionDenied: '⛔ Chỉ admin mới có quyền quản lý phụ phí.',
  loadError: '❌ Không thể tải phụ phí hiện tại từ API.',
  saveError: '❌ Không thể lưu phụ phí. Vui lòng thử lại.',
  empty: 'Chưa có phụ phí nào.',
  noTeam: '⚠️ Chưa chia team. Hãy chia 2 team trước khi thêm phụ phí.',
  threeTeams: '⚠️ Chưa hỗ trợ phụ phí cho 3 team. Hãy dùng 2 team.',
  tooMany: `⚠️ Chỉ thêm được tối đa ${MAX_FEES} phụ phí. Hãy xóa bớt trước.`,
  stale: '⚠️ Khoản này đã thay đổi. Hãy xem lại và thử lại.',
  nobody: '⚠️ Hãy chọn ít nhất một người.',
  nobodyPays: '⚠️ Phải còn ít nhất một người trả.',
  titlePrompt: '📝 Nhập tên phụ phí, ví dụ: Nước tăng lực',
  titleInvalid: `⚠️ Tên phải có từ 1 đến ${MAX_TITLE_LENGTH} ký tự. Nhập lại tên:`,
  amountPrompt: '💰 Nhập TỔNG số tiền (VND), ví dụ 200000:',
  amountInvalid:
    '⚠️ Số tiền phải là số nguyên lớn hơn 0. Nhập lại, ví dụ 200000:',
  saved: '✅ Đã thêm vào chia tiền.',
  deleted: '🗑️ Đã xóa phụ phí.',
  cancelled: '✅ Đã hủy phụ phí đang tạo.',
  updateHint:
    'Nếu đã có danh sách thanh toán, mở 💳 rồi bấm 🔄 Cập nhật từ phí mới.',
});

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
  if (kind === 'amount' || kind === 'group') {
    return { kind, id, text: rest.length > 0 ? rest.join(' ') : null };
  }
  if (kind === 'toggle') {
    return rest.length === 1 && /^[0-9a-f]{10}$/.test(rest[0])
      ? { kind, id, token: rest[0] }
      : null;
  }
  const simpleKinds = [
    'on',
    'off',
    'delete',
    'open',
    'cancel',
    'who',
    'all',
    'done',
    'rest',
    ...PICK_MODES,
  ];
  return simpleKinds.includes(kind) && rest.length === 0 ? { kind, id } : null;
}

// Drafts from an older flow are ignored; the admin simply starts again.
function normalizeDraft(draft) {
  return draft &&
    typeof draft.id === 'string' &&
    typeof draft.title === 'string' &&
    (draft.amount === null || Number.isSafeInteger(draft.amount)) &&
    (draft.mode === null || PICK_MODES.includes(draft.mode)) &&
    Array.isArray(draft.picked) &&
    Array.isArray(draft.groups)
    ? draft
    : null;
}

const groupedMembers = draft => draft.groups.flatMap(group => group.members);
const getLeft = draft =>
  draft.groups.reduce((left, group) => left - group.amount, draft.amount);

// People who can still be picked: nobody can be in two groups.
function getPool(draft, roster) {
  const grouped = new Set(groupedMembers(draft).map(member => member.key));
  return roster.filter(entry => !grouped.has(entry.key));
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
  if (['on', 'off', 'delete'].includes(request.kind)) {
    if (!items.some(fee => fee.id === request.id)) {
      return show('FEE_LIST', { notice: PHIKHAC_MESSAGES.stale });
    }
    return request.kind === 'delete'
      ? save(
          'FEE_LIST',
          draft,
          items.filter(fee => fee.id !== request.id),
          { notice: PHIKHAC_MESSAGES.deleted, updated: true }
        )
      : save(
          'FEE_LIST',
          draft,
          items.map(fee =>
            fee.id === request.id
              ? { ...fee, enabled: request.kind === 'on' }
              : fee
          ),
          { updated: true }
        );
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
    return save('AMOUNT_PROMPT', {
      id: createId(),
      title,
      amount: null,
      mode: null,
      picked: [],
      groups: [],
    });
  }

  if (!draft || draft.id !== request.id) {
    return show('FEE_LIST', { notice: PHIKHAC_MESSAGES.stale });
  }
  if (request.kind === 'cancel') {
    return save('FEE_LIST', null, items, {
      notice: PHIKHAC_MESSAGES.cancelled,
    });
  }
  if (request.kind === 'amount') {
    if (request.text === null) return show('AMOUNT_PROMPT');
    const amount = parseFeeAmount(request.text);
    return amount === null
      ? show('AMOUNT_PROMPT', { invalid: true })
      : save('WHO', { ...draft, amount, mode: null, picked: [], groups: [] });
  }
  if (draft.amount === null) return show('AMOUNT_PROMPT');

  const showDraft = extra => show(draft.mode ? 'PICKER' : 'WHO', extra);
  const finish = groups =>
    items.length >= MAX_FEES
      ? show('FEE_LIST', { notice: PHIKHAC_MESSAGES.tooMany })
      : save(
          'FEE_LIST',
          null,
          [
            ...items,
            {
              id: draft.id,
              title: draft.title,
              enabled: true,
              groups: groups.map(group => ({ ...group, split: true })),
            },
          ],
          { notice: PHIKHAC_MESSAGES.saved, updated: true }
        );

  if (request.kind === 'open') return showDraft();
  if (request.kind === 'all') {
    return finish([{ members: null, amount: draft.amount }]);
  }
  if (request.kind === 'who' || PICK_MODES.includes(request.kind)) {
    const mode = request.kind === 'who' ? null : request.kind;
    return save(mode ? 'PICKER' : 'WHO', {
      ...draft,
      mode,
      picked: [],
      groups: [],
    });
  }
  // The remaining steps belong to the list of names.
  if (!draft.mode) return show('WHO', { notice: PHIKHAC_MESSAGES.stale });

  const pool = getPool(draft, roster);
  const picked = getPicked(draft, roster);

  if (request.kind === 'toggle') {
    const entry = pool.find(
      candidate => createMemberToken(candidate.key) === request.token
    );
    if (!entry) return showDraft({ notice: PHIKHAC_MESSAGES.stale });
    return save('PICKER', {
      ...draft,
      picked: draft.picked.includes(entry.key)
        ? draft.picked.filter(key => key !== entry.key)
        : [...draft.picked, entry.key],
    });
  }

  if (request.kind === 'rest') {
    return draft.mode === 'groups' && pool.length > 0 && getLeft(draft) > 0
      ? finish([
          ...draft.groups,
          {
            members: null,
            except: groupedMembers(draft),
            amount: getLeft(draft),
          },
        ])
      : showDraft({ notice: PHIKHAC_MESSAGES.stale });
  }

  if (picked.length === 0) {
    return showDraft({ notice: PHIKHAC_MESSAGES.nobody });
  }
  if (request.kind === 'done' && draft.mode === 'except') {
    return picked.length === pool.length
      ? showDraft({ notice: PHIKHAC_MESSAGES.nobodyPays })
      : finish([
          { members: null, except: toMembers(picked), amount: draft.amount },
        ]);
  }
  if (request.kind === 'done' && draft.mode === 'only') {
    return finish([{ members: toMembers(picked), amount: draft.amount }]);
  }
  if (draft.mode !== 'groups') {
    return showDraft({ notice: PHIKHAC_MESSAGES.stale });
  }

  // done asks for the group's total; group receives the typed number.
  const left = getLeft(draft);
  const isLastGroup = picked.length === pool.length;
  const prompt = { people: picked, left, isLastGroup };
  if (request.kind === 'done' || request.text === null) {
    return show('GROUP_PROMPT', prompt);
  }
  const amount = parseFeeAmount(request.text);
  if (amount === null || amount > left || (isLastGroup && amount !== left)) {
    return show('GROUP_PROMPT', { ...prompt, invalid: true });
  }
  const groups = [...draft.groups, { members: toMembers(picked), amount }];
  return amount === left
    ? finish(groups)
    : save('PICKER', { ...draft, picked: [], groups });
}

const command = (kind, draft, ...rest) =>
  ['/phikhac', kind, draft.id, ...rest].join(' ');
const cancelAction = draft => ({
  id: 'phikhac_cancel',
  label: '❌ Hủy',
  command: command('cancel', draft),
  row: 'end',
});
const withNotice = (notice, text) => (notice ? `${notice}\n\n${text}` : text);
const draftTitle = draft =>
  `➕ ${draft.title}: ${formatMoney(draft.amount)} VND`;
const perPerson = (amount, count) =>
  `${count} người trả, khoảng ${formatMoney(Math.ceil(amount / count))} VND/người`;

function createListReply({ items, draft, notice, updated }, state) {
  const text = [
    '➕ PHỤ PHÍ',
    '',
    ...(items.length > 0
      ? items.map(
          (fee, index) =>
            `${index + 1}. ${fee.enabled === false ? '⏸️ ĐANG TẮT' : '🟢'} ${describeFee(
              fee,
              state
            )}`
        )
      : [PHIKHAC_MESSAGES.empty]),
    ...(draft ? ['', `✏️ Đang tạo dở: ${draft.title}`] : []),
    ...(updated ? ['', PHIKHAC_MESSAGES.updateHint] : []),
  ].join('\n');

  return createTextResult(withNotice(notice, text), [
    ...(draft
      ? [
          {
            id: 'phikhac_open',
            label: '▶️ Tiếp tục tạo',
            command: command('open', draft),
            row: 'end',
          },
          cancelAction(draft),
        ]
      : []),
    ...(items.length < MAX_FEES
      ? [
          {
            id: 'phikhac_new',
            label: '➕ Thêm phụ phí',
            command: '/phikhac new',
          },
        ]
      : []),
    ...items.flatMap((fee, index) => [
      {
        id: `phikhac_switch_${fee.id}`,
        label: `${fee.enabled === false ? '🟢 Bật' : '⏸️ Tắt'} ${index + 1}`,
        command: command(fee.enabled === false ? 'on' : 'off', fee),
        row: `fee-${index}`,
      },
      {
        id: `phikhac_delete_${fee.id}`,
        label: `🗑️ Xóa ${index + 1}`,
        command: command('delete', fee),
        row: `fee-${index}`,
      },
    ]),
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

function createWhoReply({ draft, roster, notice }) {
  const option = (kind, label) => ({
    id: `phikhac_${kind}`,
    label,
    command: command(kind, draft),
  });
  return createTextResult(
    withNotice(notice, `${draftTitle(draft)}\n\nAi tham gia khoản này?`),
    [
      option('all', `👥 Tất cả (${roster.length} người)`),
      option('except', '➖ Tất cả, trừ…'),
      option('only', '☑️ Chỉ những người này'),
      option('groups', '🧩 Nhóm khác nhau'),
      cancelAction(draft),
    ]
  );
}

function createPickerReply({ draft, roster, notice }) {
  const pool = getPool(draft, roster);
  const picked = new Set(getPicked(draft, roster).map(entry => entry.key));
  const isGroups = draft.mode === 'groups';
  const isExcept = draft.mode === 'except';
  const payers = isExcept ? pool.length - picked.size : picked.size;
  const lines = [draftTitle(draft), ''];

  if (isGroups) {
    draft.groups.forEach((group, index) =>
      lines.push(
        `Nhóm ${index + 1}: ${formatMoney(group.amount)} VND (${group.members
          .map(member => member.name)
          .join(', ')})`
      )
    );
    lines.push(
      `Còn lại: ${formatMoney(getLeft(draft))} VND`,
      '',
      `Chạm vào những người trong nhóm ${draft.groups.length + 1}, rồi bấm Xong.`
    );
  } else {
    lines.push(
      isExcept
        ? 'Chạm vào người KHÔNG tham gia, rồi bấm Xong.'
        : 'Chạm vào người tham gia, rồi bấm Xong.'
    );
    if (payers > 0) lines.push(perPerson(draft.amount, payers));
  }

  const icon = key => {
    if (isExcept) return picked.has(key) ? '🚫' : '✅';
    return picked.has(key) ? '✅' : '⬜';
  };
  return createTextResult(withNotice(notice, lines.join('\n')), [
    ...pool.map((entry, index) => ({
      id: `phikhac_toggle_${createMemberToken(entry.key)}`,
      label: `${icon(entry.key)} ${entry.name}`,
      command: command('toggle', draft, createMemberToken(entry.key)),
      row: `people-${Math.floor(index / 2)}`,
    })),
    {
      id: 'phikhac_done',
      label: `✔️ Xong (${picked.size})`,
      command: command('done', draft),
    },
    ...(isGroups && draft.groups.length > 0 && pool.length > 0
      ? [
          {
            id: 'phikhac_rest',
            label: '👥 Những người còn lại trả phần còn lại',
            command: command('rest', draft),
          },
        ]
      : []),
    {
      id: 'phikhac_who',
      label: '◀️ Chọn lại',
      command: command('who', draft),
      row: 'end',
    },
    cancelAction(draft),
  ]);
}

function createGroupPrompt({ draft, people, left, isLastGroup, invalid }) {
  const limit = isLastGroup
    ? `Đây là nhóm cuối, nên phải nhập đúng ${formatMoney(left)}.`
    : `Nhập TỔNG của nhóm này (VND), tối đa ${formatMoney(left)}:`;
  return createTextResult(
    [
      `➕ ${draft.title} • Nhóm ${draft.groups.length + 1}`,
      `👥 ${people.map(entry => entry.name).join(', ')}`,
      '',
      invalid ? `⚠️ Số tiền chưa đúng. ${limit}` : limit,
    ].join('\n'),
    [],
    { input: { command: 'phikhac', args: ['group', draft.id] } }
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
          : `➕ ${outcome.draft.title}\n\n${PHIKHAC_MESSAGES.amountPrompt}`,
        [],
        { input: { command: 'phikhac', args: ['amount', outcome.draft.id] } }
      );
    case 'GROUP_PROMPT':
      return createGroupPrompt(outcome);
    case 'PICKER':
      return createPickerReply(outcome);
    case 'WHO':
      return createWhoReply(outcome);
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
      // Managing saved fees must work without teams.
      if (!['list', 'on', 'off', 'delete', 'cancel'].includes(request.kind)) {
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

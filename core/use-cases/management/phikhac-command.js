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
const DRAFT_STAGES = Object.freeze([
  'amount',
  'who',
  'pick',
  'split',
  'custom',
  'each',
  'preview',
]);
const WHO_MODES = Object.freeze(['all', 'except', 'only']);
const SPLIT_MODES = Object.freeze(['equal', 'custom', 'each']);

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
  mismatch: '⚠️ Tổng số tiền đã nhập chưa khớp tổng hóa đơn. Hãy chỉnh lại.',
  titlePrompt: '📝 Nhập tên phụ phí, ví dụ: Nhậu',
  titleInvalid: `⚠️ Tên phải có từ 1 đến ${MAX_TITLE_LENGTH} ký tự. Nhập lại tên:`,
  amountPrompt: '💰 Nhập TỔNG số tiền (VND), ví dụ 200000:',
  amountInvalid:
    '⚠️ Số tiền phải là số nguyên lớn hơn 0. Nhập lại, ví dụ 200000:',
  saved: '✅ Đã thêm vào chia tiền.',
  deleted: '🗑️ Đã xóa phụ phí.',
  cancelled: '✅ Đã hủy phụ phí đang tạo.',
  updateHint:
    'Nếu đã có danh sách thanh toán, mở 💳 rồi bấm 💰 Cập nhật tiền mới.',
});

const TOKEN_KINDS = Object.freeze(['toggle', 'set', 'unset', 'fill']);
const SIMPLE_KINDS = Object.freeze([
  'on',
  'off',
  'delete',
  'open',
  'cancel',
  'who',
  'all',
  'except',
  'only',
  'done',
  'split',
  'equal',
  'custom',
  'each',
  'edit',
  'preview',
  'save',
]);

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
  if (kind === 'amount') {
    return { kind, id, text: rest.length > 0 ? rest.join(' ') : null };
  }
  if (kind === 'value') {
    const [token, ...textParts] = rest;
    return /^[0-9a-f]{10}$/.test(token ?? '')
      ? {
          kind,
          id,
          token,
          text: textParts.length > 0 ? textParts.join(' ') : null,
        }
      : null;
  }
  if (TOKEN_KINDS.includes(kind)) {
    return rest.length === 1 && /^[0-9a-f]{10}$/.test(rest[0])
      ? { kind, id, token: rest[0] }
      : null;
  }
  return SIMPLE_KINDS.includes(kind) && rest.length === 0 ? { kind, id } : null;
}

function isCustomMap(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  return Object.values(value).every(
    amount =>
      Number.isSafeInteger(amount) && amount >= 0 && amount <= MAX_AMOUNT
  );
}

// Drafts from an older flow are ignored; the admin simply starts again.
function normalizeDraft(draft) {
  return draft &&
    typeof draft.id === 'string' &&
    typeof draft.title === 'string' &&
    DRAFT_STAGES.includes(draft.stage) &&
    (draft.amount === null || Number.isSafeInteger(draft.amount)) &&
    (draft.whoMode === null || WHO_MODES.includes(draft.whoMode)) &&
    Array.isArray(draft.picked) &&
    Array.isArray(draft.whoMembers) &&
    (draft.splitMode === null || SPLIT_MODES.includes(draft.splitMode)) &&
    isCustomMap(draft.custom)
    ? draft
    : null;
}

const toMembers = entries => entries.map(({ key, name }) => ({ key, name }));
const createId = () => crypto.randomBytes(3).toString('hex');

function parsePositiveAmount(text) {
  const amount = parseMoneyAmount(text);
  return amount > 0 && amount <= MAX_AMOUNT ? amount : null;
}

function parseNonNegativeAmount(text) {
  const amount = parseMoneyAmount(text);
  return amount !== null && amount >= 0 && amount <= MAX_AMOUNT ? amount : null;
}

function getParticipants(draft, roster) {
  if (draft.whoMode === 'all') return roster;
  const keys = new Set(draft.whoMembers.map(member => member.key));
  if (draft.whoMode === 'except') {
    return roster.filter(entry => !keys.has(entry.key));
  }
  if (draft.whoMode === 'only') {
    return roster.filter(entry => keys.has(entry.key));
  }
  return [];
}

function getPicked(draft, roster) {
  const picked = new Set(draft.picked);
  return roster.filter(entry => picked.has(entry.key));
}

function filterCustom(custom, participants) {
  const filtered = {};
  for (const entry of participants) {
    if (Object.hasOwn(custom, entry.key)) {
      filtered[entry.key] = custom[entry.key];
    }
  }
  return filtered;
}

function sumValues(custom) {
  return Object.values(custom).reduce((total, value) => total + value, 0);
}

// Builds both the preview rows and the final saved groups from one place so
// what the admin reviews is identical to what joins /chiatien.
function buildDraftPlan(draft, roster) {
  const participants = getParticipants(draft, roster);
  if (participants.length === 0) return { ok: false, code: 'NO_PAYERS' };

  if (draft.splitMode === 'equal') {
    const share = draft.amount / participants.length;
    const group =
      draft.whoMode === 'all'
        ? { members: null, split: true, amount: draft.amount }
        : draft.whoMode === 'except'
          ? {
              members: null,
              except: draft.whoMembers,
              split: true,
              amount: draft.amount,
            }
          : {
              members: toMembers(participants),
              split: true,
              amount: draft.amount,
            };
    return {
      ok: true,
      participants,
      groups: [group],
      rows: participants.map(entry => ({
        name: entry.name,
        amount: share,
        fixed: false,
      })),
    };
  }

  const custom = filterCustom(draft.custom, participants);

  if (draft.splitMode === 'custom') {
    const fixedEntries = participants.filter(entry =>
      Object.hasOwn(custom, entry.key)
    );
    const equalEntries = participants.filter(
      entry => !Object.hasOwn(custom, entry.key)
    );
    const left = draft.amount - sumValues(custom);
    if (left < 0 || (equalEntries.length === 0 && left !== 0)) {
      return { ok: false, code: 'MISMATCH', left };
    }

    const groups = fixedEntries
      .filter(entry => custom[entry.key] > 0)
      .map(entry => ({
        members: [{ key: entry.key, name: entry.name }],
        split: false,
        amount: custom[entry.key],
      }));
    if (equalEntries.length > 0 && left > 0) {
      if (draft.whoMode === 'all' || draft.whoMode === 'except') {
        const except = [
          ...(draft.whoMode === 'except' ? draft.whoMembers : []),
          ...toMembers(fixedEntries),
        ];
        groups.push({
          members: null,
          ...(except.length > 0 ? { except } : {}),
          split: true,
          amount: left,
        });
      } else {
        groups.push({
          members: toMembers(equalEntries),
          split: true,
          amount: left,
        });
      }
    }

    const equalShare = equalEntries.length > 0 ? left / equalEntries.length : 0;
    const rows = [
      ...fixedEntries.map(entry => ({
        name: entry.name,
        amount: custom[entry.key],
        fixed: true,
      })),
      ...equalEntries.map(entry => ({
        name: entry.name,
        amount: equalShare,
        fixed: false,
      })),
    ];
    return { ok: true, participants, groups, rows };
  }

  if (draft.splitMode === 'each') {
    const left = draft.amount - sumValues(custom);
    if (left !== 0) return { ok: false, code: 'MISMATCH', left };

    const groups = participants
      .filter(entry => (custom[entry.key] ?? 0) > 0)
      .map(entry => ({
        members: [{ key: entry.key, name: entry.name }],
        split: false,
        amount: custom[entry.key],
      }));
    const rows = participants.map(entry => ({
      name: entry.name,
      amount: custom[entry.key] ?? 0,
      fixed: true,
    }));
    return { ok: true, participants, groups, rows };
  }

  return { ok: false, code: 'NO_SPLIT' };
}

function stageToCode(stage) {
  switch (stage) {
    case 'amount':
      return 'AMOUNT_PROMPT';
    case 'who':
      return 'WHO';
    case 'pick':
      return 'PICKER';
    case 'split':
      return 'SPLIT';
    case 'custom':
      return 'CUSTOM';
    case 'each':
      return 'EACH';
    case 'preview':
      return 'PREVIEW';
    default:
      return 'FEE_LIST';
  }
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
      stage: 'amount',
      whoMode: null,
      picked: [],
      whoMembers: [],
      splitMode: null,
      custom: {},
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
    const amount = parsePositiveAmount(request.text);
    return amount === null
      ? show('AMOUNT_PROMPT', { invalid: true })
      : save('WHO', {
          ...draft,
          amount,
          stage: 'who',
          whoMode: null,
          picked: [],
          whoMembers: [],
          splitMode: null,
          custom: {},
        });
  }
  if (draft.amount === null) return show('AMOUNT_PROMPT');

  const reopen = (extra = {}) => {
    if (draft.stage === 'preview') {
      const plan = buildDraftPlan(draft, roster);
      if (plan.ok) return show('PREVIEW', { plan, ...extra });
      const fallback =
        plan.code === 'NO_PAYERS'
          ? 'WHO'
          : draft.splitMode === 'custom' || draft.splitMode === 'each'
            ? stageToCode(draft.splitMode)
            : 'SPLIT';
      return show(fallback, {
        notice:
          plan.code === 'NO_PAYERS'
            ? PHIKHAC_MESSAGES.nobodyPays
            : PHIKHAC_MESSAGES.mismatch,
        ...extra,
      });
    }
    return show(stageToCode(draft.stage), extra);
  };

  if (request.kind === 'open') return reopen();

  if (request.kind === 'who') {
    return save('WHO', {
      ...draft,
      stage: 'who',
      whoMode: null,
      picked: [],
      whoMembers: [],
      splitMode: null,
      custom: {},
    });
  }
  if (request.kind === 'all') {
    return save('SPLIT', {
      ...draft,
      stage: 'split',
      whoMode: 'all',
      picked: [],
      whoMembers: [],
      splitMode: null,
      custom: {},
    });
  }
  if (request.kind === 'except' || request.kind === 'only') {
    return save('PICKER', {
      ...draft,
      stage: 'pick',
      whoMode: request.kind,
      picked: [],
      whoMembers: [],
      splitMode: null,
      custom: {},
    });
  }

  if (request.kind === 'toggle' || request.kind === 'done') {
    if (draft.stage !== 'pick' || !['except', 'only'].includes(draft.whoMode)) {
      return reopen({ notice: PHIKHAC_MESSAGES.stale });
    }
    if (request.kind === 'toggle') {
      const entry = roster.find(
        candidate => createMemberToken(candidate.key) === request.token
      );
      if (!entry) return show('PICKER', { notice: PHIKHAC_MESSAGES.stale });
      return save('PICKER', {
        ...draft,
        picked: draft.picked.includes(entry.key)
          ? draft.picked.filter(key => key !== entry.key)
          : [...draft.picked, entry.key],
      });
    }

    const picked = getPicked(draft, roster);
    if (picked.length === 0) {
      return show('PICKER', { notice: PHIKHAC_MESSAGES.nobody });
    }
    if (draft.whoMode === 'except' && picked.length === roster.length) {
      return show('PICKER', { notice: PHIKHAC_MESSAGES.nobodyPays });
    }
    return save('SPLIT', {
      ...draft,
      stage: 'split',
      whoMembers: toMembers(picked),
      splitMode: null,
      custom: {},
    });
  }

  // From here on, participants must have been chosen.
  const participants = getParticipants(draft, roster);
  if (participants.length === 0) {
    return save('WHO', { ...draft, stage: 'who', whoMode: null }, items, {
      notice: PHIKHAC_MESSAGES.nobodyPays,
    });
  }

  if (request.kind === 'split') {
    return save('SPLIT', {
      ...draft,
      stage: 'split',
      splitMode: null,
      custom: {},
    });
  }

  if (request.kind === 'equal') {
    const next = { ...draft, stage: 'preview', splitMode: 'equal', custom: {} };
    return save('PREVIEW', next, items, {
      plan: buildDraftPlan(next, roster),
    });
  }

  if (request.kind === 'custom' || request.kind === 'each') {
    return save(stageToCode(request.kind), {
      ...draft,
      stage: request.kind,
      splitMode: request.kind,
      custom: {},
    });
  }

  if (request.kind === 'edit') {
    if (draft.splitMode !== 'custom' && draft.splitMode !== 'each') {
      return save('SPLIT', { ...draft, stage: 'split', splitMode: null });
    }
    return save(stageToCode(draft.splitMode), {
      ...draft,
      stage: draft.splitMode,
    });
  }

  if (['set', 'unset', 'fill', 'value'].includes(request.kind)) {
    if (draft.stage !== 'custom' && draft.stage !== 'each') {
      return reopen({ notice: PHIKHAC_MESSAGES.stale });
    }
    const target = participants.find(
      entry => createMemberToken(entry.key) === request.token
    );
    if (!target) {
      return show(stageToCode(draft.stage), { notice: PHIKHAC_MESSAGES.stale });
    }

    const custom = filterCustom(draft.custom, participants);

    if (request.kind === 'unset') {
      if (draft.stage !== 'custom') {
        return show(stageToCode(draft.stage), {
          notice: PHIKHAC_MESSAGES.stale,
        });
      }
      const nextCustom = { ...custom };
      delete nextCustom[target.key];
      return save('CUSTOM', { ...draft, custom: nextCustom });
    }

    const otherTotal = participants
      .filter(entry => entry.key !== target.key)
      .reduce((total, entry) => total + (custom[entry.key] ?? 0), 0);
    const available = draft.amount - otherTotal;
    const allOthersSet = participants.every(
      entry => entry.key === target.key || Object.hasOwn(custom, entry.key)
    );

    if (request.kind === 'fill') {
      if (draft.stage !== 'each' || !allOthersSet || available <= 0) {
        return show('EACH', { notice: PHIKHAC_MESSAGES.stale });
      }
      const next = {
        ...draft,
        stage: 'preview',
        custom: { ...custom, [target.key]: available },
      };
      return save('PREVIEW', next, items, {
        plan: buildDraftPlan(next, roster),
      });
    }

    const prompt = {
      target,
      available,
      mustMatchExact: allOthersSet,
    };
    if (request.kind === 'set' || request.text === null) {
      return show('PERSON_PROMPT', prompt);
    }

    const amount = parseNonNegativeAmount(request.text);
    const invalid =
      amount === null ||
      amount > available ||
      (allOthersSet && amount !== available);
    if (invalid) {
      return show('PERSON_PROMPT', { ...prompt, invalid: true });
    }

    const nextCustom = { ...custom, [target.key]: amount };
    const nextLeft = draft.amount - sumValues(nextCustom);
    if (
      draft.stage === 'each' &&
      nextLeft === 0 &&
      participants.every(entry => Object.hasOwn(nextCustom, entry.key))
    ) {
      const next = { ...draft, stage: 'preview', custom: nextCustom };
      return save('PREVIEW', next, items, {
        plan: buildDraftPlan(next, roster),
      });
    }
    return save(stageToCode(draft.stage), { ...draft, custom: nextCustom });
  }

  if (request.kind === 'preview') {
    const plan = buildDraftPlan(draft, roster);
    if (!plan.ok) {
      return show(stageToCode(draft.stage), {
        notice: PHIKHAC_MESSAGES.mismatch,
      });
    }
    return save('PREVIEW', { ...draft, stage: 'preview' }, items, { plan });
  }

  if (request.kind === 'save') {
    if (items.length >= MAX_FEES) {
      return show('FEE_LIST', { notice: PHIKHAC_MESSAGES.tooMany });
    }
    const plan = buildDraftPlan(draft, roster);
    if (!plan.ok) {
      return reopen({ notice: PHIKHAC_MESSAGES.mismatch });
    }
    return save(
      'FEE_LIST',
      null,
      [
        ...items,
        {
          id: draft.id,
          title: draft.title,
          enabled: true,
          groups: plan.groups,
        },
      ],
      { notice: PHIKHAC_MESSAGES.saved, updated: true }
    );
  }

  return reopen();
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

function compactAmount(amount) {
  if (amount >= 1000 && amount % 1000 === 0) return `${amount / 1000}k`;
  return formatMoney(amount);
}

function formatShare(amount) {
  return Number.isInteger(amount)
    ? `${formatMoney(amount)} VND`
    : `~${formatMoney(Math.ceil(amount))} VND`;
}

function createListReply({ items, draft, notice, updated }, state) {
  const text = [
    '➕ PHỤ PHÍ',
    '',
    ...(items.length > 0
      ? items.map(
          (fee, index) =>
            `${index + 1}. ${
              fee.enabled === false ? '⏸️ ĐANG TẮT' : '🟢'
            } ${describeFee(fee, state)}`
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
      cancelAction(draft),
    ]
  );
}

function createPickerReply({ draft, roster, notice }) {
  const picked = new Set(getPicked(draft, roster).map(entry => entry.key));
  const isExcept = draft.whoMode === 'except';
  const payers = isExcept ? roster.length - picked.size : picked.size;
  const lines = [
    draftTitle(draft),
    '',
    isExcept
      ? 'Chạm vào người KHÔNG tham gia, rồi bấm Xong.'
      : 'Chạm vào người tham gia, rồi bấm Xong.',
    isExcept
      ? `Tham gia: ${payers}/${roster.length} người`
      : `Đã chọn: ${picked.size}/${roster.length} người`,
  ];

  const icon = key => {
    if (isExcept) return picked.has(key) ? '🚫' : '✅';
    return picked.has(key) ? '✅' : '⬜';
  };
  return createTextResult(withNotice(notice, lines.join('\n')), [
    ...roster.map((entry, index) => ({
      id: `phikhac_toggle_${createMemberToken(entry.key)}`,
      label: `${icon(entry.key)} ${entry.name}`,
      command: command('toggle', draft, createMemberToken(entry.key)),
      row: `people-${Math.floor(index / 2)}`,
    })),
    {
      id: 'phikhac_done',
      label: `✔️ Xong (${payers} người)`,
      command: command('done', draft),
    },
    {
      id: 'phikhac_who',
      label: '◀️ Chọn lại',
      command: command('who', draft),
      row: 'end',
    },
    cancelAction(draft),
  ]);
}

function createSplitReply({ draft, roster, notice }) {
  const participants = getParticipants(draft, roster);
  const whoText =
    draft.whoMode === 'all'
      ? `Tất cả ${participants.length} người`
      : `${participants.length} người: ${participants
          .map(entry => entry.name)
          .join(', ')}`;
  const equalShare = formatShare(draft.amount / participants.length);
  const actions = [
    {
      id: 'phikhac_equal',
      label: `➗ Chia đều (${equalShare}/người)`,
      command: command('equal', draft),
    },
  ];
  if (participants.length >= 2) {
    actions.push(
      {
        id: 'phikhac_custom',
        label: '👤 Vài người trả riêng, còn lại chia đều',
        command: command('custom', draft),
      },
      {
        id: 'phikhac_each',
        label: '📝 Nhập số tiền riêng cho từng người',
        command: command('each', draft),
      }
    );
  }
  actions.push(
    {
      id: 'phikhac_who',
      label: '◀️ Chọn lại người',
      command: command('who', draft),
      row: 'end',
    },
    cancelAction(draft)
  );
  return createTextResult(
    withNotice(
      notice,
      `${draftTitle(draft)}\n👥 ${whoText}\n\nChia khoản này theo cách nào?`
    ),
    actions
  );
}

function createCustomReply({ draft, roster, notice }) {
  const participants = getParticipants(draft, roster);
  const custom = filterCustom(draft.custom, participants);
  const fixedEntries = participants.filter(entry =>
    Object.hasOwn(custom, entry.key)
  );
  const equalEntries = participants.filter(
    entry => !Object.hasOwn(custom, entry.key)
  );
  const left = draft.amount - sumValues(custom);
  const lines = [
    draftTitle(draft),
    '👤 Vài người trả riêng, còn lại chia đều',
    '',
  ];
  fixedEntries.forEach(entry =>
    lines.push(`• ${entry.name}: ${formatMoney(custom[entry.key])} VND (riêng)`)
  );
  if (equalEntries.length > 0) {
    const share = formatShare(left / equalEntries.length);
    lines.push(
      `Còn lại: ${formatMoney(left)} VND chia đều ${
        equalEntries.length
      } người (${share}/người)`
    );
  } else if (left === 0) {
    lines.push('Đã nhập đủ tổng số tiền cho tất cả mọi người.');
  } else {
    lines.push(
      `⚠️ Còn lệch ${formatMoney(left)} VND — chạm một người để bỏ số riêng.`
    );
  }
  lines.push(
    '',
    'Chạm tên để nhập số riêng (chạm lại để bỏ số riêng), rồi bấm Xem trước.'
  );

  const actions = participants.map((entry, index) => {
    const hasCustom = Object.hasOwn(custom, entry.key);
    const token = createMemberToken(entry.key);
    return {
      id: `phikhac_person_${token}`,
      label: hasCustom
        ? `✅ ${entry.name} (${compactAmount(custom[entry.key])})`
        : `⬜ ${entry.name}`,
      command: command(hasCustom ? 'unset' : 'set', draft, token),
      row: `people-${Math.floor(index / 2)}`,
    };
  });
  if (equalEntries.length > 0 || left === 0) {
    actions.push({
      id: 'phikhac_preview',
      label: '👀 Xem trước',
      command: command('preview', draft),
    });
  }
  actions.push(
    {
      id: 'phikhac_split_back',
      label: '◀️ Đổi cách chia',
      command: command('split', draft),
      row: 'end',
    },
    cancelAction(draft)
  );
  return createTextResult(withNotice(notice, lines.join('\n')), actions);
}

function createEachReply({ draft, roster, notice }) {
  const participants = getParticipants(draft, roster);
  const custom = filterCustom(draft.custom, participants);
  const assignedCount = Object.keys(custom).length;
  const unsetEntries = participants.filter(
    entry => !Object.hasOwn(custom, entry.key)
  );
  const assignedTotal = sumValues(custom);
  const left = draft.amount - assignedTotal;
  const lines = [
    draftTitle(draft),
    '📝 Nhập số tiền riêng cho từng người',
    '',
    `Đã nhập: ${assignedCount}/${participants.length} người (${formatMoney(
      assignedTotal
    )} / ${formatMoney(draft.amount)} VND)`,
    `Còn lại: ${formatMoney(left)} VND`,
  ];
  if (left === 0 && unsetEntries.length > 0) {
    lines.push('Những người chưa nhập sẽ trả 0 VND.');
  }
  lines.push('', 'Chạm từng người để nhập (hoặc sửa) số tiền:');

  const actions = participants.map((entry, index) => {
    const hasCustom = Object.hasOwn(custom, entry.key);
    const token = createMemberToken(entry.key);
    return {
      id: `phikhac_person_${token}`,
      label: hasCustom
        ? `✅ ${entry.name} (${compactAmount(custom[entry.key])})`
        : `⬜ ${entry.name}`,
      command: command('set', draft, token),
      row: `people-${Math.floor(index / 2)}`,
    };
  });
  if (unsetEntries.length === 1 && left > 0) {
    const last = unsetEntries[0];
    actions.push({
      id: 'phikhac_fill_last',
      label: `⚡ ${last.name} trả phần còn lại (${formatMoney(left)})`,
      command: command('fill', draft, createMemberToken(last.key)),
    });
  }
  if (left === 0) {
    actions.push({
      id: 'phikhac_preview',
      label: '👀 Xem trước',
      command: command('preview', draft),
    });
  }
  actions.push(
    {
      id: 'phikhac_split_back',
      label: '◀️ Đổi cách chia',
      command: command('split', draft),
      row: 'end',
    },
    cancelAction(draft)
  );
  return createTextResult(withNotice(notice, lines.join('\n')), actions);
}

function createPersonPrompt({
  draft,
  target,
  available,
  mustMatchExact,
  invalid,
}) {
  const token = createMemberToken(target.key);
  const prompt = mustMatchExact
    ? `Đây là người cuối cùng, cần nhập đúng ${formatMoney(available)} VND:`
    : `💰 Nhập số tiền cho ${target.name} (VND), từ 0 đến ${formatMoney(
        available
      )}:`;
  return createTextResult(
    [
      `➕ ${draft.title} • ${target.name}`,
      '',
      invalid ? `⚠️ Số tiền chưa hợp lệ. ${prompt}` : prompt,
    ].join('\n'),
    [],
    { input: { command: 'phikhac', args: ['value', draft.id, token] } }
  );
}

const SPLIT_MODE_LABELS = Object.freeze({
  equal: 'Chia đều',
  custom: 'Vài người trả riêng, còn lại chia đều',
  each: 'Nhập số tiền riêng cho từng người',
});

function createPreviewReply({ draft, plan, notice }) {
  const lines = [
    '👀 XEM TRƯỚC PHỤ PHÍ',
    draftTitle(draft),
    `Cách chia: ${SPLIT_MODE_LABELS[draft.splitMode]}`,
    '',
    ...plan.rows.map(
      row =>
        `• ${row.name}: ${formatShare(row.amount)}${
          draft.splitMode === 'custom' && row.fixed ? ' (riêng)' : ''
        }`
    ),
    '',
    '(Khi cộng vào /chiatien, tổng mỗi người sẽ làm tròn lên 500 VND.)',
  ];
  const actions = [
    {
      id: 'phikhac_save',
      label: '✅ Thêm vào chia tiền',
      command: command('save', draft),
    },
  ];
  if (draft.splitMode === 'custom' || draft.splitMode === 'each') {
    actions.push({
      id: 'phikhac_edit',
      label: '✏️ Sửa số tiền',
      command: command('edit', draft),
      row: 'back',
    });
  }
  actions.push(
    {
      id: 'phikhac_split_back',
      label: '◀️ Đổi cách chia',
      command: command('split', draft),
      row: 'back',
    },
    cancelAction(draft)
  );
  return createTextResult(withNotice(notice, lines.join('\n')), actions);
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
    case 'PERSON_PROMPT':
      return createPersonPrompt(outcome);
    case 'WHO':
      return createWhoReply(outcome);
    case 'PICKER':
      return createPickerReply(outcome);
    case 'SPLIT':
      return createSplitReply(outcome);
    case 'CUSTOM':
      return createCustomReply(outcome);
    case 'EACH':
      return createEachReply(outcome);
    case 'PREVIEW':
      return createPreviewReply(outcome);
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

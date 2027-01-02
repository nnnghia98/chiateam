const test = require('node:test');
const assert = require('node:assert/strict');

const { createCommandRegistry } = require('../../commands/command-registry');
const { createCommandRouter } = require('../../commands/command-router');
const { createPermissionPolicy } = require('../../ports/permission-policy');
const { createStateRepository } = require('../../ports/state-repository');
const { getCallbackData } = require('../../../platforms/telegram/formatter');
const {
  EDITPOLL_MESSAGES,
  EDITPOLL_PAGE_SIZE,
  createEditpollCommand,
  getPollToken,
  getVoterToken,
} = require('./editpoll-command');

function createContext(args = [], actorId = 'admin-1') {
  return {
    command: 'editpoll',
    args,
    actor: {
      platform: 'telegram',
      externalId: actorId,
      displayName: 'Nghia',
    },
    conversation: { externalId: 'chat-1', threadId: null, type: 'private' },
  };
}

function createPoll(overrides = {}) {
  return {
    id: 'poll-1',
    platform: 'telegram',
    question: 'Đá không?',
    options: ['0', '1'],
    totalVoters: 0,
    votes: {},
    ...overrides,
  };
}

function createVoter(name, choice = '1', key = name) {
  const optionIndex = Number(choice);

  return {
    id: key,
    platform: 'telegram',
    name,
    choice,
    optionIndex,
    options: [optionIndex],
  };
}

function countComing(votes) {
  return Object.values(votes).filter(voter => {
    const selected = voter?.options?.[0] ?? voter?.optionIndex;
    return Number.isInteger(selected) && selected >= 1;
  }).length;
}

function createEditpollRouter({
  state = { activeVote: createPoll() },
  isAdmin = true,
  createVoterKey,
  swapBeforeSave = false,
  saveError,
} = {}) {
  const saves = [];
  const router = createCommandRouter({
    registry: createCommandRegistry([
      createEditpollCommand({ createVoterKey }),
    ]),
    permissionPolicy: createPermissionPolicy({
      isAllowed: async (_context, permission) =>
        permission !== 'admin' || isAdmin,
    }),
    stateRepository: createStateRepository({
      async load(keys) {
        assert.deepEqual(keys, ['activeVote']);
        return structuredClone(state);
      },
      async save(changes, options) {
        if (saveError) throw saveError;
        if (swapBeforeSave) {
          state.activeVote = { ...state.activeVote, id: 'poll-2' };
        }

        if (
          options?.expectedActiveVoteId != null &&
          String(state.activeVote?.id ?? '') !==
            String(options.expectedActiveVoteId)
        ) {
          throw Object.assign(new Error('conflict'), {
            code: 'STATE_CONFLICT',
          });
        }

        saves.push({ changes, options });
        const current = state.activeVote;
        const next = {
          ...current,
          ...(changes.activeVote || {}),
          votes: { ...(current.votes || {}) },
        };

        if (options?.question != null) {
          next.question = options.question;
        }

        if (options?.vote) {
          if (Object.hasOwn(options.vote, 'patch')) {
            next.votes[options.vote.key] = {
              ...next.votes[options.vote.key],
              ...options.vote.patch,
            };
          } else if (options.vote.value == null) {
            delete next.votes[options.vote.key];
          } else {
            next.votes[options.vote.key] = options.vote.value;
          }
        }

        next.totalVoters = countComing(next.votes);
        state.activeVote = next;
        return state;
      },
    }),
  });

  return { router, saves, state };
}

function actionsOf(routed) {
  return routed.result.messages[0].actions;
}

function textOf(routed) {
  return routed.result.messages[0].text;
}

function assertCallbackDataFits(actions) {
  for (const action of actions) {
    if (action.command) {
      assert.ok(
        Buffer.byteLength(getCallbackData(action), 'utf8') <= 64,
        `callback too long: ${action.command}`
      );
    }
  }
}

test('poll management denies every action for non-admins', async () => {
  const { router, saves } = createEditpollRouter({ isAdmin: false });
  const cases = [
    [],
    ['question', 'New question'],
    ['add', '1', 'Guest'],
    ['voters'],
    ['edit', '123'],
    ['set', '123', '0'],
    ['rename', '123', 'New name'],
    ['remove', '123'],
  ];

  for (const args of cases) {
    const routed = await router.run(createContext(args));
    assert.equal(textOf(routed), EDITPOLL_MESSAGES.permissionDenied);
  }

  assert.equal(saves.length, 0);
});

test('poll management menu works with and without an active poll', async () => {
  const empty = createEditpollRouter({ state: { activeVote: null } });
  const emptyRouted = await empty.router.run(createContext());
  assert.match(textOf(emptyRouted), /Chưa có poll/);
  assert.deepEqual(
    actionsOf(emptyRouted).map(action => action.command),
    ['/taopoll', '/hub admin']
  );

  const { router } = createEditpollRouter({
    state: {
      activeVote: createPoll({
        votes: { 123: createVoter('Lan', '1', '123') },
      }),
    },
  });
  const routed = await router.run(createContext());
  const commands = actionsOf(routed).map(action => action.command);

  assert.match(textOf(routed), /Đá không\?/);
  assert.ok(commands.includes('/editpoll question'));
  assert.ok(commands.includes('/editpoll add'));
  assert.ok(commands.includes('/editpoll voters'));
  assert.ok(commands.includes('/editpoll remove-list'));
  assert.ok(commands.includes('/clearpoll'));
  assertCallbackDataFits(actionsOf(routed));
});

test('editing the poll question uses the guarded question patch', async () => {
  const { router, saves, state } = createEditpollRouter();

  const routed = await router.run(
    createContext(['question', 'Sân B', 'lúc', '19h'])
  );

  assert.match(textOf(routed), /Đã cập nhật câu hỏi/);
  assert.equal(saves.length, 1);
  assert.deepEqual(saves[0].options, {
    expectedActiveVoteId: 'poll-1',
    question: 'Sân B lúc 19h',
  });
  assert.equal(state.activeVote.question, 'Sân B lúc 19h');
});

test('editing the poll question prompts, validates length, and blocks swapped polls', async () => {
  const { router, saves, state } = createEditpollRouter();
  const prompt = await router.run(createContext(['question']));
  const pollToken = getPollToken(state.activeVote);

  assert.equal(prompt.result.messages[0].input.command, 'editpoll');
  assert.deepEqual(prompt.result.messages[0].input.args, [
    'question-for',
    pollToken,
  ]);

  const invalid = await router.run(
    createContext(['question', 'x'.repeat(301)])
  );
  assert.match(textOf(invalid), /1 đến 300/);
  assert.deepEqual(invalid.result.messages[0].input.args, [
    'question-for',
    pollToken,
  ]);
  assert.equal(saves.length, 0);

  const swapped = createEditpollRouter({ swapBeforeSave: true });
  const conflict = await swapped.router.run(
    createContext(['question', 'New question'])
  );
  assert.match(textOf(conflict), /Poll đã thay đổi/);
  assert.equal(swapped.saves.length, 0);
});

test('poll management requires an active poll for mutations', async () => {
  for (const args of [
    ['question', 'New question'],
    ['add', '1', 'Guest'],
    ['voters'],
  ]) {
    const { router, saves } = createEditpollRouter({
      state: { activeVote: null },
    });
    const routed = await router.run(createContext(args));
    assert.match(textOf(routed), /Chưa có poll/);
    assert.equal(saves.length, 0);
  }
});

test('add voter supports the interactive flow and stores a collision-safe key', async () => {
  const { router, saves, state } = createEditpollRouter({
    state: {
      activeVote: createPoll({
        votes: { 123: createVoter('Lan', '1', '123') },
      }),
    },
    createVoterKey: () => 'test-key',
  });

  const menu = await router.run(createContext(['add']));
  assert.deepEqual(
    actionsOf(menu).map(action => action.label),
    ['⚽️ Đá', '🫷 Thôi', '◀️ Quay lại']
  );
  assertCallbackDataFits(actionsOf(menu));

  const pollToken = getPollToken(state.activeVote);
  const prompt = await router.run(
    createContext(['add-choice', pollToken, '1'])
  );
  assert.deepEqual(prompt.result.messages[0].input.args, [
    'add-for',
    pollToken,
    '1',
  ]);

  const routed = await router.run(
    createContext(['add-for', pollToken, '1', 'Khách'])
  );

  assert.match(textOf(routed), /Đã thêm Khách/);
  assert.equal(saves.length, 1);
  assert.equal(saves[0].options.expectedActiveVoteId, 'poll-1');
  assert.deepEqual(saves[0].options.vote.key, 'manual:test-key');
  assert.equal(saves[0].options.vote.value.name, 'Khách');
  assert.equal(saves[0].options.vote.value.choice, '1');
  assert.equal(state.activeVote.votes['manual:test-key'].name, 'Khách');
  assert.equal(state.activeVote.totalVoters, 2);
  assert.equal(state.activeVote.votes['123'].name, 'Lan');
});

test('add voter supports direct args and avoids clobbering an existing key', async () => {
  const keys = ['manual:taken', 'manual:fresh'];
  const { router, saves, state } = createEditpollRouter({
    state: {
      activeVote: createPoll({
        votes: {
          'manual:taken': createVoter('Existing', '1', 'manual:taken'),
        },
      }),
    },
    createVoterKey: () => keys.shift(),
  });

  const routed = await router.run(createContext(['add', '0', 'Guest']));

  assert.match(textOf(routed), /Đã thêm Guest/);
  assert.equal(saves[0].options.vote.key, 'manual:fresh');
  assert.equal(saves[0].options.vote.value.choice, '0');
  assert.equal(state.activeVote.votes['manual:taken'].name, 'Existing');
  assert.equal(state.activeVote.totalVoters, 1);
});

test('voter list uses stable tokens and paginates without array indexes', async () => {
  const votes = {};
  for (let index = 0; index < 13; index += 1) {
    votes[`manual:${index}`] = createVoter(
      `Player ${index}`,
      index % 2 === 0 ? '1' : '0',
      `manual:${index}`
    );
  }
  const { router, state } = createEditpollRouter({
    state: { activeVote: createPoll({ votes }) },
  });

  const first = await router.run(createContext(['voters']));
  const firstActions = actionsOf(first);
  assert.equal(
    firstActions.filter(action => action.command.includes(' edit ')).length,
    EDITPOLL_PAGE_SIZE
  );
  assert.ok(
    firstActions.some(action => action.command === '/editpoll voters 2')
  );
  assertCallbackDataFits(firstActions);

  for (const action of firstActions) {
    if (action.command.includes(' edit ')) {
      const [, , pollToken, voterToken] = action.command.split(' ');
      assert.equal(pollToken, getPollToken(state.activeVote));
      assert.match(voterToken, /^[a-f0-9]{12}$/);
      assert.ok(!action.command.includes('manual:'));
    }
  }

  const second = await router.run(createContext(['voters', '2']));
  const secondActions = actionsOf(second);
  assert.equal(
    secondActions.filter(action => action.command.includes(' edit ')).length,
    5
  );
  assert.ok(
    secondActions.some(action => action.command === '/editpoll voters 1')
  );
});

test('edit voter sets a choice and renames by stable key', async () => {
  const longKey = 'telegram:12345678901234567890';
  const { router, saves, state } = createEditpollRouter({
    state: {
      activeVote: createPoll({
        votes: {
          [longKey]: createVoter('Lan', '1', longKey),
          'zalo:user-2': createVoter('Minh', '0', 'zalo:user-2'),
        },
      }),
    },
  });
  const pollToken = getPollToken(state.activeVote);
  const voterToken = getVoterToken(longKey);

  const menu = await router.run(createContext(['edit', pollToken, voterToken]));
  assert.match(textOf(menu), /Lan/);
  assertCallbackDataFits(actionsOf(menu));

  const set = await router.run(
    createContext(['set', pollToken, voterToken, '0'])
  );
  assert.match(textOf(set), /Đã đổi Lan/);
  assert.equal(saves[0].options.vote.key, longKey);
  assert.deepEqual(saves[0].options.vote.patch, {
    choice: '0',
    optionIndex: 0,
    options: [0],
  });
  assert.equal(state.activeVote.totalVoters, 0);

  const renamed = await router.run(
    createContext(['rename-for', pollToken, voterToken, 'Lan', 'Mới'])
  );
  assert.match(textOf(renamed), /Lan → Lan Mới/);
  assert.equal(saves[1].options.vote.key, longKey);
  assert.deepEqual(saves[1].options.vote.patch, { name: 'Lan Mới' });
  assert.equal(state.activeVote.votes[longKey].choice, '0');
});

test('edit voter reports missing and ambiguous targets without saving', async () => {
  const { router, saves, state } = createEditpollRouter({
    state: {
      activeVote: createPoll({
        votes: {
          'telegram:1': createVoter('Lan', '1', 'telegram:1'),
          'telegram:2': createVoter('Lan', '0', 'telegram:2'),
        },
      }),
    },
  });
  const pollToken = getPollToken(state.activeVote);

  const missing = await router.run(
    createContext(['edit', pollToken, 'ffffffffffff'])
  );
  assert.match(textOf(missing), /Không tìm thấy/);

  const ambiguous = await router.run(createContext(['edit', 'Lan']));
  assert.match(textOf(ambiguous), /nhiều người cùng tên/);
  assert.equal(saves.length, 0);
});

test('remove voter confirms, then removes by stable key and recomputes total', async () => {
  const key = 'telegram:12345678901234567890';
  const { router, saves, state } = createEditpollRouter({
    state: {
      activeVote: createPoll({
        votes: {
          [key]: createVoter('Lan', '1', key),
          'zalo:user-2': createVoter('Minh', '1', 'zalo:user-2'),
        },
      }),
    },
  });
  const pollToken = getPollToken(state.activeVote);
  const voterToken = getVoterToken(key);

  const list = await router.run(createContext(['remove-list']));
  assert.ok(
    actionsOf(list).some(action =>
      action.command.includes(`remove ${pollToken} ${voterToken}`)
    )
  );

  const confirm = await router.run(
    createContext(['remove', pollToken, voterToken])
  );
  assert.equal(
    textOf(confirm),
    EDITPOLL_MESSAGES.removeConfirm.replace('{name}', 'Lan')
  );
  assertCallbackDataFits(actionsOf(confirm));
  assert.equal(saves.length, 0);

  const removed = await router.run(
    createContext(['remove-do', pollToken, voterToken])
  );
  assert.match(textOf(removed), /Đã xóa Lan/);
  assert.equal(saves[0].options.vote.key, key);
  assert.equal(saves[0].options.vote.value, null);
  assert.equal(state.activeVote.votes[key], undefined);
  assert.equal(state.activeVote.totalVoters, 1);
});

test('direct rename and remove prompts use stable tokens in input', async () => {
  const { router, state } = createEditpollRouter({
    state: {
      activeVote: createPoll({
        votes: { 'telegram:1': createVoter('Lan', '1', 'telegram:1') },
      }),
    },
  });
  const pollToken = getPollToken(state.activeVote);
  const voterToken = getVoterToken('telegram:1');

  const rename = await router.run(createContext(['rename', 'Lan']));
  assert.deepEqual(rename.result.messages[0].input.args, [
    'rename-for',
    pollToken,
    voterToken,
  ]);

  const remove = await router.run(createContext(['remove', 'Lan']));
  assert.deepEqual(
    actionsOf(remove).map(action => action.command),
    [`/editpoll remove-do ${pollToken} ${voterToken}`, '/editpoll remove-list']
  );
});

test('direct voter set and rename target the full stable key', async () => {
  const key = 'zalo:user-1234567890';
  const { router, saves, state } = createEditpollRouter({
    state: {
      activeVote: createPoll({
        votes: { [key]: createVoter('Lan', '1', key) },
      }),
    },
  });

  const set = await router.run(createContext(['set', key, '0']));
  assert.match(textOf(set), /Đã đổi Lan/);
  assert.equal(saves[0].options.vote.key, key);
  assert.equal(saves[0].options.vote.patch.choice, '0');
  assert.equal(state.activeVote.totalVoters, 0);

  const renamed = await router.run(
    createContext(['rename', key, 'Lan', 'Mới'])
  );
  assert.match(textOf(renamed), /Lan → Lan Mới/);
  assert.equal(saves[1].options.vote.key, key);
  assert.equal(saves[1].options.vote.patch.name, 'Lan Mới');
  assert.equal(state.activeVote.votes[key].name, 'Lan Mới');
  assert.equal(state.activeVote.votes[key].choice, '0');
});

test('invalid voter names re-prompt with a warning', async () => {
  const key = 'telegram:1';
  const { router, saves, state } = createEditpollRouter({
    state: {
      activeVote: createPoll({
        votes: { [key]: createVoter('Lan', '1', key) },
      }),
    },
  });
  const pollToken = getPollToken(state.activeVote);
  const voterToken = getVoterToken(key);

  const add = await router.run(createContext(['add', '1', '   ']));
  assert.match(textOf(add), /1 đến 100/);
  assert.deepEqual(add.result.messages[0].input.args, [
    'add-for',
    pollToken,
    '1',
  ]);

  const rename = await router.run(
    createContext(['rename-for', pollToken, voterToken, 'x'.repeat(101)])
  );
  assert.match(textOf(rename), /1 đến 100/);
  assert.deepEqual(rename.result.messages[0].input.args, [
    'rename-for',
    pollToken,
    voterToken,
  ]);
  assert.equal(saves.length, 0);
});

test('voter mutations reject a poll swap at save time', async () => {
  const key = 'telegram:1';
  const { router, saves, state } = createEditpollRouter({
    swapBeforeSave: true,
    state: {
      activeVote: createPoll({
        votes: { [key]: createVoter('Lan', '1', key) },
      }),
    },
  });
  const pollToken = getPollToken(state.activeVote);
  const voterToken = getVoterToken(key);

  const routed = await router.run(
    createContext(['set', pollToken, voterToken, '0'])
  );

  assert.match(textOf(routed), /Poll đã thay đổi/);
  assert.equal(saves.length, 0);
});

test('generated tokens never fall through to a voter named after the token', async () => {
  const tokenLikeName = 'deadbeefcafe';
  const key = 'telegram:1';
  const { router, saves, state } = createEditpollRouter({
    state: {
      activeVote: createPoll({
        votes: {
          [key]: createVoter(tokenLikeName, '1', key),
        },
      }),
    },
  });
  const pollToken = getPollToken(state.activeVote);

  const callback = await router.run(
    createContext(['edit', pollToken, tokenLikeName])
  );
  assert.match(textOf(callback), /Không tìm thấy/);

  const prompt = await router.run(
    createContext(['rename-for', pollToken, tokenLikeName, 'New name'])
  );
  assert.match(textOf(prompt), /Không tìm thấy/);
  assert.equal(saves.length, 0);

  const direct = await router.run(createContext(['edit', tokenLikeName]));
  assert.match(textOf(direct), /SỬA NGƯỜI/);
});

const test = require('node:test');
const assert = require('node:assert/strict');
const { createCommandRegistry } = require('../../commands/command-registry');
const { createCommandRouter } = require('../../commands/command-router');
const { createPlayerRepository } = require('../../ports/player-repository');
const { createStateRepository } = require('../../ports/state-repository');
const { createPermissionPolicy } = require('../../ports/permission-policy');
const { createMeCommand } = require('./me-command');
const {
  createRegisterCommand,
  parseRegisterRequest,
} = require('./register-command');

function context(command, args = []) {
  return {
    command,
    args,
    actor: {
      platform: 'telegram',
      externalId: '123',
      displayName: 'Nghia Nguyen',
      username: 'nghia',
    },
    conversation: { externalId: '456', threadId: null },
  };
}
function router(definitions, { isAdmin = false } = {}) {
  return createCommandRouter({
    registry: createCommandRegistry(definitions),
    permissionPolicy: createPermissionPolicy({
      isAllowed: async (_context, permission) =>
        permission === 'admin' ? isAdmin : true,
    }),
    stateRepository: createStateRepository({
      async load() {
        return {};
      },
      async save() {},
    }),
  });
}
function playersWith(overrides = {}) {
  return createPlayerRepository({
    async registerActor() {},
    async registerGuest() {},
    async deleteByNumber() {},
    async findByActor() {
      return null;
    },
    async findByNumber() {
      return null;
    },
    async list() {
      return [];
    },
    ...overrides,
  });
}

test('/register parser accepts player registration actions', () => {
  assert.deepEqual(parseRegisterRequest(['10']), { kind: 'self', number: 10 });
  assert.deepEqual(parseRegisterRequest(['add', 'Minh', '11']), {
    kind: 'add',
    name: 'Minh',
    number: 11,
  });
  assert.equal(parseRegisterRequest(['bad']), null);
  assert.deepEqual(parseRegisterRequest(['--self', '10']), {
    kind: 'self',
    number: 10,
  });
  assert.deepEqual(parseRegisterRequest(['--add', 'Nam 12']), {
    kind: 'add',
    name: 'Nam',
    number: 12,
  });
  assert.deepEqual(parseRegisterRequest(['--delete', '10']), {
    kind: 'delete',
    number: 10,
  });
});

test('/register asks a player for their number and an admin for an action', async () => {
  const players = playersWith();
  const command = createRegisterCommand({ playerRepository: players });

  const player = await router([command]).run(context('register'));
  const admin = await router([command], { isAdmin: true }).run(
    context('register')
  );

  assert.match(player.result.messages[0].text, /Nhập số áo của bạn/);
  assert.deepEqual(player.result.messages[0].input, {
    command: 'register',
    args: [],
  });
  assert.match(admin.result.messages[0].text, /Quản lý cầu thủ/);
  assert.deepEqual(
    admin.result.messages[0].actions.map(action => action.command),
    [
      '/register --prompt-self',
      '/register --prompt-add',
      '/register --prompt-delete',
      '/me',
    ]
  );
});

test('/register prompt actions open the matching input steps', async () => {
  const players = playersWith();
  const command = createRegisterCommand({ playerRepository: players });
  const admin = router([command], { isAdmin: true });

  const add = await admin.run(context('register', ['--prompt-add']));
  const remove = await admin.run(context('register', ['--prompt-delete']));

  assert.deepEqual(add.result.messages[0].input, {
    command: 'register',
    args: ['--add'],
  });
  assert.deepEqual(remove.result.messages[0].input, {
    command: 'register',
    args: ['--delete'],
  });
});

test('/register add prompt accepts a combined name and number', async () => {
  const calls = [];
  const players = playersWith({
    async registerGuest(name, number) {
      calls.push([name, number]);
      return { ok: true, player: { name, number } };
    },
  });
  const command = createRegisterCommand({ playerRepository: players });

  const routed = await router([command], { isAdmin: true }).run(
    context('register', ['--add', 'Nam 12'])
  );

  assert.deepEqual(calls, [['Nam', 12]]);
  assert.match(routed.result.messages[0].text, /Đã tạo slot cầu thủ: Nam/);
});
test('/me returns identity and shirt number without aggregate statistics', async () => {
  const players = playersWith({
    async findByActor() {
      return { name: 'Nghia', number: 10 };
    },
  });
  const result = await router([
    createMeCommand({ playerRepository: players }),
  ]).run(context('me'));
  assert.match(result.result.messages[0].text, /Số áo: 10/);
  assert.doesNotMatch(
    result.result.messages[0].text,
    /Bàn thắng|Kiến tạo|Tỷ lệ thắng/
  );
});
test('/register keeps self registration available', async () => {
  const players = playersWith({
    async registerActor(_actor, number) {
      return { ok: true, player: { name: 'Nghia', number } };
    },
  });
  const result = await router([
    createRegisterCommand({ playerRepository: players }),
  ]).run(context('register', ['10']));
  assert.match(result.result.messages[0].text, /Đăng ký thành công/);
});

test('/register admin prompts stay admin-only', async () => {
  const calls = [];
  const players = playersWith({
    async registerGuest() {
      calls.push('guest');
      return { ok: true };
    },
  });
  const command = createRegisterCommand({ playerRepository: players });

  const routed = await router([command]).run(
    context('register', ['--prompt-add'])
  );

  assert.match(routed.result.messages[0].text, /Chỉ admin/);
  assert.deepEqual(calls, []);
});

const test = require('node:test');
const assert = require('node:assert/strict');

const { createCommandRegistry } = require('../../commands/command-registry');
const { createCommandRouter } = require('../../commands/command-router');
const { createPermissionPolicy } = require('../../ports/permission-policy');
const { createStateRepository } = require('../../ports/state-repository');
const { getCallbackData } = require('../../../platforms/telegram/formatter');
const { createChiatienCommand } = require('./chiatien-command');
const { buildFeeRowsFromState } = require('./payment-session');
const {
  MAX_FEES,
  PHIKHAC_MESSAGES,
  createPhikhacCommand,
} = require('./phikhac-command');

function createHarness({ isAdmin = true, ...overrides } = {}) {
  const state = {
    tiensan: 400000,
    tiennuoc: 0,
    teamThua: null,
    customFees: null,
    teamA: [
      [1, { name: 'An' }],
      ['guest:b', { name: 'Bình' }],
    ],
    teamB: [
      [3, { name: 'Cường' }],
      [4, { name: 'Dũng' }],
    ],
    team3A: [],
    team3B: [],
    team3C: [],
    ...overrides,
  };
  let saveError = null;
  const router = createCommandRouter({
    registry: createCommandRegistry([
      createPhikhacCommand(),
      createChiatienCommand(),
    ]),
    permissionPolicy: createPermissionPolicy({
      isAllowed: async (_context, permission) =>
        permission !== 'admin' || isAdmin,
    }),
    stateRepository: createStateRepository({
      load: async keys =>
        structuredClone(Object.fromEntries(keys.map(k => [k, state[k]]))),
      save: async (changes, options) => {
        if (saveError) throw saveError;
        assert.ok('customFees' in options.expectedState);
        Object.assign(state, JSON.parse(JSON.stringify(changes)));
      },
    }),
  });
  let last;

  async function run(command, args = []) {
    const routed = await router.run({
      command,
      args,
      actor: { platform: 'telegram', externalId: '1', displayName: 'Admin' },
      conversation: { externalId: '2', threadId: null },
    });
    last = routed.result.messages[0];
    // Telegram rejects longer callback data.
    last.actions.forEach(action => getCallbackData(action));
    return last;
  }

  return {
    state,
    run,
    failSaves: error => {
      saveError = error;
    },
    tap(label) {
      const action = last.actions.find(entry => entry.label.includes(label));
      assert.ok(action, `missing button ${label} in: ${last.text}`);
      const [command, ...args] = action.command.slice(1).split(' ');
      return run(command, args);
    },
    type(text) {
      assert.ok(last.input, `no prompt in: ${last.text}`);
      return run(last.input.command, [...last.input.args, text]);
    },
    amounts: () =>
      Object.fromEntries(
        buildFeeRowsFromState(state).map(row => [row.name, row.expectedAmount])
      ),
  };
}

async function startFee(harness, title) {
  await harness.run('phikhac');
  await harness.tap('Thêm phí');
  return harness.type(title);
}

test('/phikhac splits one total between everyone under the typed title', async () => {
  const harness = createHarness();
  await startFee(harness, '  Nước   tăng lực ');
  await harness.tap('Tất cả');
  await harness.tap('Chia đều');
  const saved = await harness.type('80.000');

  assert.match(
    saved.text,
    /Nước tăng lực: 80\.000 VND chia đều \(tất cả 4 người\)/
  );
  assert.deepEqual(harness.amounts(), {
    An: 120000,
    Bình: 120000,
    Cường: 120000,
    Dũng: 120000,
  });

  const preview = await harness.run('chiatien');
  assert.match(preview.text, /➕ Nước tăng lực: 80\.000 VND/);
  assert.match(preview.text, /• An: 120\.000 VND/);
});

test('/phikhac charges only the chosen players the same amount', async () => {
  const harness = createHarness();
  await startFee(harness, 'Áo');
  await harness.tap('Chọn từng người');
  await harness.tap('An');
  await harness.tap('Dũng');
  await harness.tap('Cường');
  const unticked = await harness.tap('Cường');
  assert.match(unticked.text, /Đã chọn: 2\/4/);
  await harness.tap('Xong');
  await harness.tap('Mỗi người');
  await harness.type('50000');

  assert.deepEqual(harness.amounts(), {
    An: 150000,
    Bình: 100000,
    Cường: 100000,
    Dũng: 150000,
  });
});

test('/phikhac sets a different amount for each group', async () => {
  const harness = createHarness();
  await startFee(harness, 'Ăn uống');
  await harness.tap('Tất cả');
  await harness.tap('Mỗi nhóm');
  await harness.tap('HOME');
  await harness.tap('Xong');
  const second = await harness.type('10000');
  assert.match(second.text, /Nhóm 2/);
  assert.equal(
    second.actions.some(action => action.label.includes('An')),
    false
  );
  await harness.tap('Còn lại');
  await harness.tap('Xong');
  await harness.type('25000');

  assert.equal(harness.state.customFees.draft, null);
  assert.deepEqual(harness.amounts(), {
    An: 110000,
    Bình: 110000,
    Cường: 125000,
    Dũng: 125000,
  });
});

test('/phikhac adds to water and rounds the final fee once', async () => {
  const harness = createHarness({
    tiensan: 100000,
    tiennuoc: 20000,
    teamThua: 'HOME',
    teamB: [[3, { name: 'Cường' }]],
  });
  await startFee(harness, 'Bóng');
  await harness.tap('Tất cả');
  await harness.tap('Chia đều');
  await harness.type('50000');

  // (100000 + 50000) / 3 is exactly 50000 despite both parts being fractions.
  assert.deepEqual(harness.amounts(), {
    Cường: 50000,
    An: 60000,
    Bình: 60000,
  });
});

test('/phikhac asks again for a bad title, a bad amount and an empty choice', async () => {
  const harness = createHarness();
  await startFee(harness, 'x'.repeat(41));
  assert.equal((await harness.type('   ')).text, PHIKHAC_MESSAGES.titleInvalid);
  await harness.type('Áo');
  await harness.tap('Chọn từng người');
  assert.match((await harness.tap('Xong')).text, /ít nhất một người/);
  await harness.tap('An');
  await harness.tap('Xong');
  await harness.tap('Chia đều');
  for (const bad of ['0', '-5', 'abc']) {
    assert.equal(
      (await harness.type(bad)).text,
      PHIKHAC_MESSAGES.amountInvalid
    );
  }
  await harness.type('5000');
  assert.equal(harness.state.customFees.items.length, 1);
});

test('/phikhac warns when a chosen player left the team and can delete the fee', async () => {
  const harness = createHarness();
  await startFee(harness, 'Áo');
  await harness.tap('Chọn từng người');
  await harness.tap('HOME');
  await harness.tap('Xong');
  await harness.tap('Chia đều');
  await harness.type('60000');

  harness.state.teamA = [[1, { name: 'An' }]];
  const list = await harness.run('phikhac');
  assert.match(list.text, /không còn trong team: Bình/);
  assert.equal(harness.amounts().An, 193500);

  await harness.tap('Xóa 1');
  assert.deepEqual(harness.state.customFees.items, []);
});

test('/phikhac rejects stale buttons and keeps a cancelled draft out of the fees', async () => {
  const harness = createHarness();
  await startFee(harness, 'Cũ');
  const oldId = harness.state.customFees.draft.id;
  await startFee(harness, 'Mới');
  const stale = await harness.run('phikhac', ['all', oldId]);
  assert.match(stale.text, /đã thay đổi/);
  assert.equal(harness.state.customFees.draft.stage, 'payers');

  await harness.tap('Hủy');
  assert.deepEqual(harness.state.customFees, { draft: null, items: [] });
});

test('/phikhac is admin only, needs two teams and limits the number of fees', async () => {
  const denied = await createHarness({ isAdmin: false }).run('phikhac');
  assert.equal(denied.text, PHIKHAC_MESSAGES.permissionDenied);

  const noTeam = createHarness({ teamA: [], teamB: [] });
  assert.equal(
    (await noTeam.run('phikhac', ['new'])).text,
    PHIKHAC_MESSAGES.noTeam
  );

  const threeTeams = createHarness({ team3A: [[9, { name: 'X' }]] });
  assert.equal(
    (await threeTeams.run('phikhac', ['new'])).text,
    PHIKHAC_MESSAGES.threeTeams
  );

  const full = createHarness({
    customFees: {
      draft: null,
      items: Array.from({ length: MAX_FEES }, (_, index) => ({
        id: `00000${index}`,
        title: 'Phí',
        groups: [{ members: null, split: true, amount: 1000 }],
      })),
    },
  });
  assert.match((await full.run('phikhac', ['new'])).text, /tối đa 5 phí/);
});

test('/phikhac offers a way back after a save conflict', async () => {
  const harness = createHarness();
  await startFee(harness, 'Áo');
  harness.failSaves(
    Object.assign(new Error('changed'), { code: 'STATE_CONFLICT' })
  );
  const failed = await harness.tap('Tất cả');
  assert.equal(failed.text, PHIKHAC_MESSAGES.saveError);
  assert.match((await harness.tap('Mở lại')).text, /Đang tạo dở: Áo/);
});

test('unreadable custom fees stop the fee calculation instead of undercharging', async () => {
  const harness = createHarness({ customFees: { items: [{ id: 'x' }] } });
  assert.equal((await harness.run('phikhac')).text, PHIKHAC_MESSAGES.loadError);
  assert.equal(buildFeeRowsFromState(harness.state), null);
});

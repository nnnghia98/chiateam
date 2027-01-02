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

async function startFee(harness, title, amount) {
  await harness.run('phikhac');
  await harness.tap('Thêm phụ phí');
  await harness.type(title);
  return harness.type(amount);
}

test('/phikhac splits the total between everyone and joins chiatien at once', async () => {
  const harness = createHarness();
  const who = await startFee(harness, '  Nước   tăng lực ', '80.000');
  assert.match(who.text, /Nước tăng lực: 80\.000 VND/);
  const saved = await harness.tap('Tất cả (4 người)');

  assert.match(saved.text, /🟢 Nước tăng lực: 80\.000 VND chia đều/);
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

test('/phikhac turns a fee off, on again, and deletes it', async () => {
  const harness = createHarness();
  await startFee(harness, 'Áo', '80000');
  await harness.tap('Tất cả (4 người)');

  const off = await harness.tap('Tắt 1');
  assert.match(off.text, /ĐANG TẮT Áo/);
  assert.equal(harness.amounts().An, 100000);
  assert.doesNotMatch((await harness.run('chiatien')).text, /Áo/);

  await harness.run('phikhac');
  await harness.tap('Bật 1');
  assert.equal(harness.amounts().An, 120000);

  await harness.tap('Xóa 1');
  assert.deepEqual(harness.state.customFees.items, []);
});

test('/phikhac charges everyone except the tapped names, including later joiners', async () => {
  const harness = createHarness();
  await startFee(harness, 'Bia', '90000');
  await harness.tap('trừ');
  const picker = await harness.tap('Dũng');
  assert.match(picker.text, /3 người trả, khoảng 30\.000 VND\/người/);
  assert.ok(picker.actions.some(action => action.label === '🚫 Dũng'));
  assert.ok(picker.actions.some(action => action.label === '✅ An'));
  await harness.tap('Xong');

  assert.deepEqual(harness.amounts(), {
    An: 130000,
    Bình: 130000,
    Cường: 130000,
    Dũng: 100000,
  });

  harness.state.teamB.push([5, { name: 'Em' }]);
  // 400000 / 5 + 90000 / 4
  assert.equal(harness.amounts().Em, 102500);
  assert.equal(harness.amounts().Dũng, 80000);
});

test('/phikhac charges only the tapped names and can untap one', async () => {
  const harness = createHarness();
  await startFee(harness, 'Áo', '100000');
  await harness.tap('Chỉ những người này');
  await harness.tap('An');
  await harness.tap('Dũng');
  await harness.tap('Cường');
  await harness.tap('Cường');
  await harness.tap('Xong');

  assert.deepEqual(harness.amounts(), {
    An: 150000,
    Bình: 100000,
    Cường: 100000,
    Dũng: 150000,
  });
});

test('/phikhac groups split their own totals and the others pay the rest', async () => {
  const harness = createHarness();
  await startFee(harness, 'Ăn uống', '200000');
  await harness.tap('Nhóm khác nhau');
  await harness.tap('An');
  await harness.tap('Bình');
  await harness.tap('Xong');
  const second = await harness.type('120000');
  assert.match(second.text, /Còn lại: 80\.000 VND/);
  assert.equal(
    second.actions.some(action => action.label.includes('An')),
    false
  );
  await harness.tap('còn lại trả');

  assert.equal(harness.state.customFees.draft, null);
  assert.deepEqual(harness.amounts(), {
    An: 160000,
    Bình: 160000,
    Cường: 140000,
    Dũng: 140000,
  });
});

test('/phikhac groups cannot lose or exceed the bill', async () => {
  const harness = createHarness();
  await startFee(harness, 'Ăn uống', '100000');
  await harness.tap('Nhóm khác nhau');
  await harness.tap('An');
  await harness.tap('Xong');
  assert.match((await harness.type('100001')).text, /tối đa 100\.000/);
  await harness.type('40000');

  for (const name of ['Bình', 'Cường', 'Dũng']) await harness.tap(name);
  assert.match((await harness.tap('Xong')).text, /nhập đúng 60\.000/);
  assert.match((await harness.type('50000')).text, /nhập đúng 60\.000/);
  await harness.type('60000');

  const extra = Object.values(harness.amounts()).map(value => value - 100000);
  assert.deepEqual(extra, [40000, 20000, 20000, 20000]);
});

test('/phikhac finishes when the groups cover the bill and leaves others out', async () => {
  const harness = createHarness();
  await startFee(harness, 'Áo', '50000');
  await harness.tap('Nhóm khác nhau');
  await harness.tap('An');
  await harness.tap('Xong');
  await harness.type('50000');

  assert.equal(harness.state.customFees.items.length, 1);
  assert.equal(harness.amounts().An, 150000);
  assert.equal(harness.amounts().Bình, 100000);
});

test('/phikhac adds to water and rounds the final fee once', async () => {
  const harness = createHarness({
    tiensan: 100000,
    tiennuoc: 20000,
    teamThua: 'HOME',
    teamB: [[3, { name: 'Cường' }]],
  });
  await startFee(harness, 'Bóng', '50000');
  await harness.tap('Tất cả (3 người)');

  // (100000 + 50000) / 3 is exactly 50000 despite both parts being fractions.
  assert.deepEqual(harness.amounts(), {
    Cường: 50000,
    An: 60000,
    Bình: 60000,
  });
});

test('/phikhac asks again for bad input and an empty or full choice', async () => {
  const harness = createHarness();
  await harness.run('phikhac', ['new']);
  for (const bad of ['x'.repeat(41), '   ']) {
    assert.equal((await harness.type(bad)).text, PHIKHAC_MESSAGES.titleInvalid);
  }
  await harness.type('Áo');
  for (const bad of ['0', '-5', 'abc']) {
    assert.equal(
      (await harness.type(bad)).text,
      PHIKHAC_MESSAGES.amountInvalid
    );
  }
  await harness.type('50000');
  await harness.tap('trừ');
  assert.match((await harness.tap('Xong')).text, /ít nhất một người/);
  for (const name of ['An', 'Bình', 'Cường', 'Dũng']) await harness.tap(name);
  assert.match((await harness.tap('Xong')).text, /ít nhất một người trả/);

  await harness.tap('Chọn lại');
  await harness.tap('Tất cả (4 người)');
  assert.equal(harness.state.customFees.items.length, 1);
});

test('/phikhac warns when a chosen player left the team', async () => {
  const harness = createHarness();
  await startFee(harness, 'Áo', '60000');
  await harness.tap('Chỉ những người này');
  await harness.tap('An');
  await harness.tap('Bình');
  await harness.tap('Xong');

  harness.state.teamA = [[1, { name: 'An' }]];
  assert.match(
    (await harness.run('phikhac')).text,
    /không còn trong team: Bình/
  );
  // 400000 / 3 + 60000, rounded up to the next 500
  assert.equal(harness.amounts().An, 193500);
});

test('/phikhac rejects stale buttons and keeps a cancelled draft out of the fees', async () => {
  const harness = createHarness();
  await startFee(harness, 'Cũ', '1000');
  const oldId = harness.state.customFees.draft.id;
  await startFee(harness, 'Mới', '2000');
  const stale = await harness.run('phikhac', ['all', oldId]);
  assert.match(stale.text, /đã thay đổi/);
  assert.equal(harness.state.customFees.draft.title, 'Mới');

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
  assert.match((await full.run('phikhac', ['new'])).text, /tối đa 5 phụ phí/);
});

test('/phikhac still reads a fee and an unfinished draft from the first version', async () => {
  const harness = createHarness({
    customFees: {
      draft: {
        id: 'aaaaaa',
        title: 'Cũ',
        stage: 'payers',
        members: null,
        picked: [],
        groups: [],
      },
      items: [
        {
          id: 'bbbbbb',
          title: 'Áo',
          groups: [
            {
              members: [{ key: '1', name: 'An' }],
              split: false,
              amount: 20000,
            },
          ],
        },
      ],
    },
  });
  const list = await harness.run('phikhac');
  assert.match(list.text, /🟢 Áo/);
  assert.doesNotMatch(list.text, /Đang tạo dở/);
  assert.equal(harness.amounts().An, 120000);
});

test('/phikhac offers a way back after a save conflict', async () => {
  const harness = createHarness();
  await startFee(harness, 'Áo', '5000');
  harness.failSaves(
    Object.assign(new Error('changed'), { code: 'STATE_CONFLICT' })
  );
  const failed = await harness.tap('Tất cả (4 người)');
  assert.equal(failed.text, PHIKHAC_MESSAGES.saveError);
  assert.match((await harness.tap('Mở lại')).text, /Đang tạo dở: Áo/);
});

test('unreadable custom fees stop the fee calculation instead of undercharging', async () => {
  const harness = createHarness({ customFees: { items: [{ id: 'x' }] } });
  assert.equal((await harness.run('phikhac')).text, PHIKHAC_MESSAGES.loadError);
  assert.equal(buildFeeRowsFromState(harness.state), null);
});

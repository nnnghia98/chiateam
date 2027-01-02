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

test('/phikhac asks who joins without groups, asks how to split, previews, then saves', async () => {
  const harness = createHarness();
  const who = await startFee(harness, '  Nước   tăng lực ', '80.000');
  assert.match(who.text, /Nước tăng lực: 80\.000 VND/);
  assert.equal(
    who.actions.some(action => action.label.includes('Nhóm')),
    false
  );

  const split = await harness.tap('Tất cả (4 người)');
  assert.match(split.text, /Chia khoản này theo cách nào/);

  const preview = await harness.tap('Chia đều');
  assert.match(preview.text, /XEM TRƯỚC PHỤ PHÍ/);
  assert.match(preview.text, /• An: 20\.000 VND/);
  // Must not join chiatien before confirming on the preview screen.
  assert.equal(harness.state.customFees.items.length, 0);
  assert.equal(harness.amounts().An, 100000);

  const saved = await harness.tap('Thêm vào chia tiền');
  assert.match(saved.text, /🟢 Nước tăng lực: 80\.000 VND chia đều/);
  assert.deepEqual(harness.amounts(), {
    An: 120000,
    Bình: 120000,
    Cường: 120000,
    Dũng: 120000,
  });

  const chiatien = await harness.run('chiatien');
  assert.match(chiatien.text, /➕ Nước tăng lực: 80\.000 VND/);
  assert.match(chiatien.text, /• An: 120\.000 VND/);
});

test('/phikhac turns a fee off, on again, and deletes it', async () => {
  const harness = createHarness();
  await startFee(harness, 'Áo', '80000');
  await harness.tap('Tất cả (4 người)');
  await harness.tap('Chia đều');
  await harness.tap('Thêm vào chia tiền');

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
  assert.match(picker.text, /Tham gia: 3\/4 người/);
  assert.ok(picker.actions.some(action => action.label === '🚫 Dũng'));
  assert.ok(picker.actions.some(action => action.label === '✅ An'));
  await harness.tap('Xong');
  await harness.tap('Chia đều');
  await harness.tap('Thêm vào chia tiền');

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
  await harness.tap('Chia đều');
  await harness.tap('Thêm vào chia tiền');

  assert.deepEqual(harness.amounts(), {
    An: 150000,
    Bình: 100000,
    Cường: 100000,
    Dũng: 150000,
  });
});

test('/phikhac custom split sets fixed amounts for some people and splits the rest equally', async () => {
  const harness = createHarness();
  await startFee(harness, 'Nhậu', '1000000');
  await harness.tap('Tất cả (4 người)');
  await harness.tap('Vài người trả riêng');

  await harness.tap('An');
  const afterAn = await harness.type('100000');
  assert.match(afterAn.text, /• An: 100\.000 VND \(riêng\)/);
  assert.match(afterAn.text, /Còn lại: 900\.000 VND chia đều 3 người/);
  // Tapping An again removes An's custom amount.
  const cleared = await harness.tap('An (100k)');
  assert.match(cleared.text, /Còn lại: 1\.000\.000 VND chia đều 4 người/);

  await harness.tap('An');
  await harness.type('100000');
  await harness.tap('Bình');
  await harness.type('0');
  const preview = await harness.tap('Xem trước');
  assert.match(preview.text, /• An: 100\.000 VND \(riêng\)/);
  assert.match(preview.text, /• Bình: 0 VND \(riêng\)/);
  assert.match(preview.text, /• Cường: 450\.000 VND/);

  // Can go back from preview to edit amounts without losing them.
  const edited = await harness.tap('Sửa số tiền');
  assert.match(edited.text, /• An: 100\.000 VND \(riêng\)/);
  await harness.tap('Xem trước');
  const saved = await harness.tap('Thêm vào chia tiền');
  assert.match(saved.text, /An: 100\.000 VND/);

  assert.deepEqual(harness.amounts(), {
    An: 200000,
    Bình: 100000,
    Cường: 550000,
    Dũng: 550000,
  });
});

test('/phikhac individual split supports typing each person and 1-tap fill for the last', async () => {
  const harness = createHarness();
  await startFee(harness, 'Nhậu', '1000000');
  await harness.tap('Chỉ những người này');
  await harness.tap('An');
  await harness.tap('Bình');
  await harness.tap('Cường');
  await harness.tap('Xong');
  await harness.tap('Nhập số tiền riêng');

  await harness.tap('An');
  assert.match((await harness.type('1000001')).text, /chưa hợp lệ/);
  await harness.type('200000');
  await harness.tap('Bình');
  const readyForLast = await harness.type('350000');
  assert.match(readyForLast.text, /Còn lại: 450\.000 VND/);

  const preview = await harness.tap('Cường trả phần còn lại');
  assert.match(preview.text, /XEM TRƯỚC PHỤ PHÍ/);
  assert.match(preview.text, /• Cường: 450\.000 VND/);
  await harness.tap('Thêm vào chia tiền');

  assert.deepEqual(harness.amounts(), {
    An: 300000,
    Bình: 450000,
    Cường: 550000,
    Dũng: 100000,
  });
});

test('/phikhac individual split enforces the exact total on the last person when typed', async () => {
  const harness = createHarness();
  await startFee(harness, 'Đồ ăn', '300000');
  await harness.tap('Chỉ những người này');
  await harness.tap('An');
  await harness.tap('Bình');
  await harness.tap('Xong');
  await harness.tap('Nhập số tiền riêng');

  await harness.tap('An');
  await harness.type('120000');
  await harness.tap('Bình');
  assert.match((await harness.type('100000')).text, /nhập đúng 180\.000/);
  const preview = await harness.type('180000');
  assert.match(preview.text, /XEM TRƯỚC PHỤ PHÍ/);
  await harness.tap('Thêm vào chia tiền');

  assert.deepEqual(harness.amounts(), {
    An: 220000,
    Bình: 280000,
    Cường: 100000,
    Dũng: 100000,
  });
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
  await harness.tap('Chia đều');
  await harness.tap('Thêm vào chia tiền');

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
  await harness.tap('Chia đều');
  await harness.tap('Thêm vào chia tiền');
  assert.equal(harness.state.customFees.items.length, 1);
});

test('/phikhac warns when a chosen player left the team', async () => {
  const harness = createHarness();
  await startFee(harness, 'Áo', '60000');
  await harness.tap('Chỉ những người này');
  await harness.tap('An');
  await harness.tap('Bình');
  await harness.tap('Xong');
  await harness.tap('Chia đều');
  await harness.tap('Thêm vào chia tiền');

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

test('/phikhac still reads a fee and ignores an unfinished draft from an earlier version', async () => {
  const harness = createHarness({
    customFees: {
      draft: {
        id: 'aaaaaa',
        title: 'Cũ',
        amount: 50000,
        mode: 'groups',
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
  assert.match(list.text, /🟢 Áo: An: 20\.000 VND/);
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

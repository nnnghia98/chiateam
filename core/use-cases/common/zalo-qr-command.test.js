const test = require('node:test');
const assert = require('node:assert/strict');

const { ZALO_QR_MESSAGES, createZaloQrCommand } = require('./zalo-qr-command');

function createContext(args = []) {
  return {
    command: 'qr',
    args,
    actor: {
      platform: 'zalo',
      externalId: 'zalo-user-1',
      displayName: 'Minh Tran',
    },
    conversation: { externalId: 'zalo-chat-1', type: 'private' },
  };
}

async function run(paymentClient, context = createContext()) {
  const definition = createZaloQrCommand({ paymentClient });
  const condition = await definition.condition(context);
  if (!condition.ok) return definition.reply(condition, context);
  const action = await definition.action(context, {}, condition);
  return definition.reply(action, context);
}

test('Zalo /qr requests only the caller and returns a photo when available', async () => {
  const calls = [];
  const result = await run({
    async zaloQr(payload) {
      calls.push(payload);
      return {
        ok: true,
        qr: {
          caption: 'Số tiền: 50.000 VND\nNội dung CK: CHIATEAM ZABC123 MINH',
          photoUrl: 'https://cdn.example/qr.png',
        },
      };
    },
  });

  assert.deepEqual(calls, [
    {
      zaloUserId: 'zalo-user-1',
      zaloDisplayName: 'Minh Tran',
      uploadPhoto: true,
    },
  ]);
  assert.equal(result.messages[0].photoUrl, 'https://cdn.example/qr.png');
  assert.match(result.messages[0].text, /Nội dung CK/);
});

test('Zalo /qr falls back to text and maps safe errors', async () => {
  const photoMissing = await run({
    async zaloQr() {
      return {
        ok: true,
        qr: { caption: 'Số tiền: 50.000 VND', photoUrl: null },
      };
    },
  });
  const notLinked = await run({
    async zaloQr() {
      return { ok: false, error: 'ZALO_NOT_LINKED' };
    },
  });
  const completed = await run({
    async zaloQr() {
      return { ok: false, error: 'SESSION_COMPLETED' };
    },
  });
  const paid = await run({
    async zaloQr() {
      return {
        ok: true,
        alreadyPaid: true,
        player: { expectedAmount: 50000 },
      };
    },
  });
  const privateChat = await run(
    {},
    {
      ...createContext(),
      conversation: { externalId: 'group', type: 'group' },
    }
  );

  assert.equal(photoMissing.messages[0].photoUrl, undefined);
  assert.match(photoMissing.messages[0].text, /Số tiền/);
  assert.equal(notLinked.messages[0].text, ZALO_QR_MESSAGES.notLinked);
  assert.equal(completed.messages[0].text, ZALO_QR_MESSAGES.completed);
  assert.match(paid.messages[0].text, /Bạn đã đóng đủ 50\.000đ/);
  assert.equal(privateChat.messages[0].text, ZALO_QR_MESSAGES.privateOnly);
});

test('Zalo /qr lists unpaid slots when unmatched and passes /qr <slot|name> target', async () => {
  const calls = [];
  const unmatched = await run({
    async zaloQr(payload) {
      calls.push(payload);
      return {
        ok: false,
        error: 'PLAYER_NOT_FOUND',
        data: {
          unpaid: [
            { slot: 2, name: 'Viet Tien', team: 'HOME', remaining: 46500 },
            { slot: 6, name: 'Kai', team: 'AWAY', remaining: 31500 },
          ],
        },
      };
    },
  });
  const byTarget = await run(
    {
      async zaloQr(payload) {
        calls.push(payload);
        return {
          ok: true,
          qr: { caption: 'Viet Tien • HOME\nSố tiền: 46.500 VND' },
        };
      },
    },
    createContext(['Viet', 'Tien'])
  );
  const ambiguous = await run(
    {
      async zaloQr() {
        return {
          ok: false,
          error: 'ZALO_AMBIGUOUS',
          data: {
            matches: [
              { slot: 2, name: 'Viet Tien', team: 'HOME', remaining: 46500 },
              { slot: 3, name: 'Tien', team: 'AWAY', remaining: 46500 },
            ],
          },
        };
      },
    },
    createContext(['ien'])
  );

  assert.match(
    unmatched.messages[0].text,
    /Trả lời số thứ tự hoặc tên của bạn trong danh sách:/
  );
  assert.doesNotMatch(unmatched.messages[0].text, /\/qr\b/);
  assert.deepEqual(unmatched.messages[0].input, { command: 'qr', args: [] });
  assert.match(unmatched.messages[0].text, /2\. Viet Tien \(HOME\) — 46\.500đ/);
  assert.equal(calls[1].target, 'Viet Tien');
  assert.match(byTarget.messages[0].text, /Viet Tien • HOME/);
  assert.match(ambiguous.messages[0].text, /Có nhiều người trùng tên/);
  assert.doesNotMatch(ambiguous.messages[0].text, /\/qr\b/);
  assert.deepEqual(ambiguous.messages[0].input, { command: 'qr', args: [] });
  assert.match(ambiguous.messages[0].text, /3\. Tien \(AWAY\)/);
});

test('Zalo QR player-facing messages contain no slash commands', () => {
  for (const text of Object.values(ZALO_QR_MESSAGES)) {
    assert.doesNotMatch(text, /\/(qr|thanhtoan|tiensan)\b/);
  }
});

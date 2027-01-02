const test = require('node:test');
const assert = require('node:assert/strict');

const {
  COMMAND_MANIFEST,
  listSupportedCommandNames,
} = require('../core/commands/command-manifest');
const {
  createAttendanceVoteController,
} = require('../core/ports/attendance-vote-controller');
const {
  createAttendanceVotePublisher,
} = require('../core/ports/attendance-vote-publisher');
const {
  createAnnouncementPublisher,
} = require('../core/ports/announcement-publisher');
const { createMatchRepository } = require('../core/ports/match-repository');
const {
  createMatchSummaryGenerator,
} = require('../core/ports/match-summary-generator');
const { createPlayerRepository } = require('../core/ports/player-repository');
const { createCommandDefinitions } = require('./create-command-definitions');

function createDependencies() {
  return {
    announcementPublisher: createAnnouncementPublisher({
      async publish() {},
    }),
    votePublisher: createAttendanceVotePublisher({
      async publish() {
        return { id: 'poll-1', platform: 'telegram' };
      },
    }),
    voteController: createAttendanceVoteController({
      async close() {
        return { closed: true };
      },
    }),
    playerRepository: createPlayerRepository({
      async registerActor() {},
      async registerGuest() {},
      async deleteByNumber() {},
      async findByActor() {},
      async findByNumber() {},
      async list() {},
    }),
    matchRepository: createMatchRepository({
      async findByDate() {},
      async findWithPlayers() {},
      async save() {},
      async updateScore() {},
      async applyResult() {},
      async syncPlayerLinks() {},
      async deleteByDate() {},
      async list() {},
      async containsPlayer() {},
      async addPlayerStat() {},
      async setMvp() {},
    }),
    matchSummaryGenerator: createMatchSummaryGenerator({
      async generate() {
        return null;
      },
    }),
  };
}

test('shared runtime definitions match the approved command manifest', () => {
  const definitions = createCommandDefinitions(createDependencies());
  const publicDefinitions = definitions.filter(
    definition => definition.name !== 'hub'
  );
  const canonicalNames = publicDefinitions.map(definition => definition.name);
  const supportedNames = publicDefinitions.flatMap(definition => [
    `/${definition.name}`,
    ...definition.aliases.map(alias => `/${alias}`),
  ]);

  assert.deepEqual(
    canonicalNames,
    COMMAND_MANIFEST.map(entry => entry.name)
  );
  assert.deepEqual(supportedNames.sort(), listSupportedCommandNames().sort());
  assert.equal(definitions.length, 36);
  publicDefinitions.forEach((definition, index) => {
    assert.equal(
      COMMAND_MANIFEST[index].usage,
      definition.instruction.usage,
      `Help usage must match /${definition.name}`
    );
  });
});

test('Telegram /start describes the bot without listing old slash commands', async () => {
  const definitions = createCommandDefinitions({
    ...createDependencies(),
    env: {
      TELEGRAM_COMMAND_RULES: JSON.stringify({
        bench: { enabled: false },
        zalosay: { enabled: false },
        team: { permission: 'admin' },
      }),
    },
  });
  const start = definitions.find(definition => definition.name === 'start');
  const result = await start.reply(
    { code: 'START_HELP' },
    { actor: { platform: 'telegram' }, args: [] }
  );
  const help = result.messages[0].text;

  assert.match(help, /Quản lý bình chọn, bench, chia team, sân & chi phí/);
  assert.match(help, /Chọn một nút trong menu/);
  assert.doesNotMatch(help, /\/bench\b|\/zalosay\b|\/team\b|\/addme\b/);
  assert.match(help, /\/start/);
  assert.equal(result.messages[0].channel, 'source');
});

test('production Telegram wiring uses subscriber broadcasts without an owner recipient', async () => {
  const dependencies = createDependencies();
  delete dependencies.announcementPublisher;
  const calls = [];
  const definitions = createCommandDefinitions({
    ...dependencies,
    broadcastService: {
      prepare: async message => {
        calls.push(message);
        return { id: 'draft', total: 2 };
      },
      confirm: async () => ({}),
      cancel: async () => true,
      status: async () => null,
    },
  });
  const command = definitions.find(d => d.name === 'zalosay');
  const ctx = { actor: { platform: 'telegram' }, args: ['Hello', 'team'] };
  const result = await command.action(
    ctx,
    {},
    await command.condition(ctx, {})
  );
  assert.deepEqual(calls, ['Hello team']);
  assert.equal(result.operation, 'prepare');
});

test('Telegram taopoll auto-posts and admin chiatien zalo posts through broadcastNow', async () => {
  const dependencies = createDependencies();
  delete dependencies.announcementPublisher;
  const broadcasts = [];
  const definitions = createCommandDefinitions({
    ...dependencies,
    env: { ZALO_JEV_ENABLED: 'true' },
    broadcastService: {
      prepare: async () => ({ id: 'draft', total: 2 }),
      confirm: async () => ({}),
      cancel: async () => true,
      status: async () => null,
      broadcastNow: async (message, context) => {
        broadcasts.push({ message, platform: context.actor.platform });
        return {
          code: 'FINISHED',
          stopReason: null,
          summary: {
            total: 2,
            sent: 2,
            failed: 0,
            uncertain: 0,
            pending: 0,
            skipped: 0,
          },
        };
      },
    },
  });

  const taopoll = definitions.find(d => d.name === 'taopoll');
  const chiatien = definitions.find(d => d.name === 'chiatien');
  const pollResult = await taopoll.reply(
    {
      code: 'VOTE_CREATED',
      question: 'Sân A 20h',
      changes: { activeVote: { id: 'poll-1' } },
    },
    { actor: { platform: 'telegram' } }
  );
  const feeResult = await chiatien.reply(
    {
      code: 'SIMPLE_SPLIT',
      tiensan: 300000,
      tiennuoc: 0,
      totalMembers: 2,
      feeRows: [
        { team: 'HOME', name: 'Alice', amount: 150000 },
        { team: 'AWAY', name: 'Bob', amount: 150000 },
      ],
    },
    { actor: { platform: 'telegram' }, args: ['zalo'] },
    {},
    { isAdmin: true }
  );

  assert.equal(broadcasts.length, 2);
  assert.match(broadcasts[0].message, /Bình chọn tham gia/);
  assert.match(broadcasts[0].message, /Sân A 20h/);
  assert.match(broadcasts[1].message, /Xem trước chia tiền/);
  assert.match(
    pollResult.messages[0].text,
    /📣 Zalo: đã tự động gửi đến 2\/2 người đăng ký\./
  );
  assert.match(
    feeResult.messages[0].text,
    /📣 Zalo: đã gửi đến 2\/2 người đăng ký\./
  );
});

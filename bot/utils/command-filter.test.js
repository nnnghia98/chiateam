const test = require('node:test');
const assert = require('node:assert/strict');

const {
  SUPPORTED_COMMANDS,
  normalizeCommandToken,
  isSupportedCommandText,
} = require('./command-filter');
const {
  listSupportedCommandNames,
} = require('../../core/commands/command-manifest');

test('supported commands mirror the commands registered by the bot', () => {
  assert.deepEqual(
    [...SUPPORTED_COMMANDS].sort(),
    [...listSupportedCommandNames()].sort()
  );
});

test('registered commands are accepted, including Telegram @mentions', () => {
  assert.equal(isSupportedCommandText('/start'), true);
  assert.equal(isSupportedCommandText('/start@chia_team_bot'), true);
  assert.equal(isSupportedCommandText('/mf'), true);
  assert.equal(isSupportedCommandText('/removemanifest'), true);
  assert.equal(isSupportedCommandText('/clearmanifests'), true);
  assert.equal(isSupportedCommandText('/match 42'), true);
});

test('unknown slash commands are ignored by the filter', () => {
  assert.equal(isSupportedCommandText('/unknown'), false);
  assert.equal(isSupportedCommandText('/players'), false);
  assert.equal(isSupportedCommandText('/clearmf'), false);
  assert.equal(isSupportedCommandText('hello team'), false);
});

test('command tokens normalize bot mentions correctly', () => {
  assert.equal(normalizeCommandToken('/me@chia_team_bot'), '/me');
});

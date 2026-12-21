const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const rules = fs
  .readFileSync(path.join(__dirname, '.vercelignore'), 'utf8')
  .split(/\r?\n/)
  .map(line => line.trim());

test('Vercel leaves shared source available for automatic file tracing', () => {
  assert.equal(
    rules.includes('/*'),
    false,
    'A root allowlist would hide future local dependencies'
  );
  for (const rule of [
    '/bot/*',
    '/config/*',
    '/core/*',
    '/platforms/*',
    '/runtime/*',
    '/shared/*',
  ]) {
    assert.equal(
      rules.includes(rule),
      false,
      `${rule} must not hide shared source files`
    );
  }

  for (const path of ['.env*', 'node_modules/', 'api/data/bot/*', 'docs/']) {
    assert.ok(
      rules.includes(path),
      `Missing private or unused ignore rule: ${path}`
    );
  }

  const apiIgnoreIndex = rules.indexOf('/api/*');
  assert.ok(apiIgnoreIndex >= 0);
  const webhookEntries = Object.keys(require('./vercel.json').functions).map(
    entry => `!/${entry}`
  );
  assert.deepEqual(
    new Set(rules.filter(rule => rule.startsWith('!/api/'))),
    new Set(webhookEntries)
  );
  for (const entry of webhookEntries) {
    assert.ok(rules.indexOf(entry) > apiIgnoreIndex, entry);
  }
});

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const test = require('node:test');

const { logFileFor, runWithLog } = require('./run-with-log');

function fakeChild() {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.signals = [];
  child.kill = signal => child.signals.push(signal);
  return child;
}

function fakeProcess() {
  const processModule = new EventEmitter();
  processModule.execPath = '/usr/bin/node';
  processModule.exitCode = 0;
  return processModule;
}

function tempCwd() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'run-with-log-'));
}

function readLog(cwd, name) {
  return fs.readFileSync(logFileFor(cwd, name), 'utf8');
}

test('log file sits under logs/<name>.log', () => {
  assert.equal(logFileFor('/app', 'api'), path.join('/app', 'logs', 'api.log'));
});

test('relays output to the terminal and the log, and passes a clean exit', async () => {
  const cwd = tempCwd();
  const child = fakeChild();
  const processModule = fakeProcess();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const printed = [];
  stdout.on('data', chunk => printed.push(chunk.toString()));

  const run = runWithLog({
    name: 'api',
    entry: 'api/index.js',
    cwd,
    spawnImpl: () => child,
    processModule,
    stdout,
    stderr,
  });

  child.stdout.write('listening\n');
  child.stderr.write('warning\n');
  child.emit('close', 0, null);

  assert.equal(await run, 0);
  assert.equal(processModule.exitCode, 0);
  assert.match(printed.join(''), /listening/);
  const log = readLog(cwd, 'api');
  assert.match(log, /=== api started /);
  assert.match(log, /listening/);
  assert.match(log, /warning/);
});

test('returns the child exit code', async () => {
  const cwd = tempCwd();
  const child = fakeChild();
  const processModule = fakeProcess();

  const run = runWithLog({
    name: 'bot',
    entry: 'bot/index.js',
    cwd,
    spawnImpl: () => child,
    processModule,
    stdout: new PassThrough(),
    stderr: new PassThrough(),
  });

  child.emit('close', 3, null);

  assert.equal(await run, 3);
  assert.equal(processModule.exitCode, 3);
});

test('treats death by signal as failure', async () => {
  const cwd = tempCwd();
  const child = fakeChild();
  const processModule = fakeProcess();

  const run = runWithLog({
    name: 'bot',
    entry: 'bot/index.js',
    cwd,
    spawnImpl: () => child,
    processModule,
    stdout: new PassThrough(),
    stderr: new PassThrough(),
  });

  child.emit('close', null, 'SIGKILL');

  assert.equal(await run, 1);
});

test('forwards SIGINT and SIGTERM to the child once', async () => {
  const cwd = tempCwd();
  const child = fakeChild();
  const processModule = fakeProcess();

  const run = runWithLog({
    name: 'api',
    entry: 'api/index.js',
    cwd,
    spawnImpl: () => child,
    processModule,
    stdout: new PassThrough(),
    stderr: new PassThrough(),
  });

  processModule.emit('SIGINT');
  processModule.emit('SIGINT');
  processModule.emit('SIGTERM');
  assert.deepEqual(child.signals, ['SIGINT']);

  child.emit('close', 0, null);
  await run;
  assert.equal(processModule.listenerCount('SIGINT'), 0);
  assert.equal(processModule.listenerCount('SIGTERM'), 0);
});

test('reports a spawn error and exits nonzero', async () => {
  const cwd = tempCwd();
  const child = fakeChild();
  const processModule = fakeProcess();
  const stderr = new PassThrough();
  let message = '';
  stderr.on('data', chunk => (message += chunk));

  const run = runWithLog({
    name: 'api',
    entry: 'api/index.js',
    cwd,
    spawnImpl: () => child,
    processModule,
    stdout: new PassThrough(),
    stderr,
  });

  child.emit('error', new Error('spawn failed'));

  assert.equal(await run, 1);
  assert.match(message, /Could not start api: spawn failed/);
});

test('requires a name and an entrypoint', () => {
  assert.throws(() => runWithLog({ name: 'api' }), /needs a service name/);
  assert.throws(
    () => runWithLog({ entry: 'api/index.js' }),
    /needs a service name/
  );
});

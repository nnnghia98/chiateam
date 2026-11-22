const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

function logFileFor(cwd, name) {
  return path.join(cwd, 'logs', `${name}.log`);
}

// Runs one service, printing its output and appending it to logs/<name>.log.
// The child's exit code (or 1 when it dies from a signal) becomes ours.
function runWithLog({
  name,
  entry,
  args = [],
  cwd = process.cwd(),
  env = process.env,
  spawnImpl = spawn,
  stdout = process.stdout,
  stderr = process.stderr,
  processModule = process,
  now = () => new Date(),
} = {}) {
  if (!name || !entry) {
    throw new Error('run-with-log needs a service name and an entrypoint');
  }

  const file = logFileFor(cwd, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const log = fs.createWriteStream(file, { flags: 'a' });
  log.write(`\n=== ${name} started ${now().toISOString()} ===\n`);

  const child = spawnImpl(processModule.execPath, [entry, ...args], {
    cwd,
    env,
    stdio: ['inherit', 'pipe', 'pipe'],
  });

  for (const [source, target] of [
    [child.stdout, stdout],
    [child.stderr, stderr],
  ]) {
    source.on('data', chunk => {
      target.write(chunk);
      log.write(chunk);
    });
  }

  let stopping = false;
  const forward = signal => {
    if (stopping) return;
    stopping = true;
    try {
      child.kill(signal);
    } catch {
      // The child may already have exited.
    }
  };
  const onSigint = () => forward('SIGINT');
  const onSigterm = () => forward('SIGTERM');
  processModule.on('SIGINT', onSigint);
  processModule.on('SIGTERM', onSigterm);

  return new Promise(resolve => {
    let finished = false;
    const finish = code => {
      if (finished) return;
      finished = true;
      processModule.removeListener('SIGINT', onSigint);
      processModule.removeListener('SIGTERM', onSigterm);
      processModule.exitCode = code;
      log.end(() => resolve(code));
    };

    child.on('error', error => {
      stderr.write(`Could not start ${name}: ${error.message}\n`);
      finish(1);
    });
    child.on('close', (code, signal) => finish(code ?? (signal ? 1 : 0)));
  });
}

if (require.main === module) {
  const [name, entry, ...args] = process.argv.slice(2);
  Promise.resolve()
    .then(() => runWithLog({ name, entry, args }))
    .catch(error => {
      console.error(`Could not start ${name || 'service'}: ${error.message}`);
      process.exitCode = 1;
    });
}

module.exports = { logFileFor, runWithLog };

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const runner = fileURLToPath(new URL('./side-by-side.mjs', import.meta.url));
const RULE = '='.repeat(72);
const SUBRULE = '-'.repeat(72);

function runRunner(input, args = [], env = {}) {
  return spawnSync(process.execPath, [runner, ...args], {
    input,
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
}

function runRunnerRaw(input, args = [], env = {}) {
  return spawnSync(process.execPath, [runner, ...args], {
    input,
    env: { ...process.env, ...env },
  });
}

function parseBlocks(stdout) {
  const parts = stdout.split(`${RULE}\n`);
  const blocks = [];
  for (let i = 1; i < parts.length; i++) {
    const part = parts[i];
    const subIdx = part.indexOf(`\n${SUBRULE}\n`);
    if (subIdx < 0) continue; // summary section
    const header = part.slice(0, subIdx);
    const body = part.slice(subIdx + SUBRULE.length + 2);
    const m = /^\[(PASS|FAIL)\] \((\d+\.\d+)s, ([^)]+)\) (.+)$/.exec(header);
    assert.ok(m, `unexpected block header: ${header}`);
    blocks.push({ tag: m[1], seconds: Number(m[2]), status: m[3], command: m[4], body });
  }
  return blocks;
}

function waitFor(predicate, timeoutMs = 15000, intervalMs = 10) {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + timeoutMs;
    const check = () => {
      if (predicate()) return resolve();
      if (Date.now() >= deadline) return reject(new Error(`timed out after ${timeoutMs}ms`));
      setTimeout(check, intervalMs);
    };
    check();
  });
}

function killGroup(child) {
  if (!child.pid) return;
  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch {
    try {
      child.kill('SIGKILL');
    } catch {
      // already exited
    }
  }
}

test('empty or comment-only stdin fails with an error', () => {
  for (const input of ['', '   \n\n', '# comment only\n  # another\n\n']) {
    const res = runRunner(input);
    assert.notEqual(res.status, 0, `expected non-zero exit for ${JSON.stringify(input)}`);
    assert.match(res.stderr, /no commands/i);
  }
});

test('invalid --max or unknown option fails', () => {
  for (const args of [['--max', '0'], ['--max', '-1'], ['--max', 'abc'], ['--max'], ['--bogus']]) {
    const res = runRunner('echo ok\n', args);
    assert.notEqual(res.status, 0, `expected non-zero exit for ${args.join(' ')}`);
  }
});

test('a failing command fails the run while siblings finish, blocks print on completion, and summary table lists failed last', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sbs-fail-'));
  const ready = join(dir, 'slow-ready');
  const go = join(dir, 'slow-go');
  const marker = join(dir, 'sibling-done');
  const slowWorker = [
    `const fs = require('node:fs');`,
    `fs.writeFileSync(${JSON.stringify(ready)}, 'ready');`,
    `const wait = () => {`,
    `  if (fs.existsSync(${JSON.stringify(go)})) {`,
    `    fs.writeFileSync(${JSON.stringify(marker)}, 'done');`,
    `    console.log('SLOW_OK');`,
    `    return;`,
    `  }`,
    `  setTimeout(wait, 10);`,
    `};`,
    `wait();`,
  ].join(' ');
  const child = spawn(process.execPath, [runner, '--max', '2'], {
    stdio: ['pipe', 'pipe', 'pipe'],
    detached: true,
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (c) => { stdout += c; });
  child.stderr.on('data', (c) => { stderr += c; });
  const closed = new Promise((resolve) => child.on('close', (code) => resolve(code)));
  try {
    child.stdin.end([
      '# comments and blank lines are ignored',
      '',
      'echo "FAIL_OUT"; echo "FAIL_ERR" >&2; exit 3',
      `${JSON.stringify(process.execPath)} -e ${JSON.stringify(slowWorker)}`,
      'echo "FAST_OK"',
    ].join('\n'));

    await waitFor(() => existsSync(ready));
    // Both diagnostic waits match whole output lines because the headers repeat the command text.
    await waitFor(() => stdout.includes('\nFAIL_OUT\nFAIL_ERR\n') && stdout.includes('\nFAST_OK\n'));
    writeFileSync(go, 'go');
    const code = await closed;

    assert.notEqual(code, 0);
    assert.equal(existsSync(marker), true, 'slower sibling must run to completion after an earlier failure');
    assert.equal(readFileSync(marker, 'utf8'), 'done');

    const blocks = parseBlocks(stdout);
    assert.equal(blocks.length, 3, stdout);
    const failBlock = blocks.find((b) => b.tag === 'FAIL');
    assert.ok(failBlock, stdout);
    assert.equal(failBlock.status, 'exit 3');
    assert.ok(failBlock.body.includes('FAIL_OUT\n'));
    assert.ok(failBlock.body.includes('FAIL_ERR\n'));
    assert.ok(blocks.some((b) => b.tag === 'PASS' && b.body.includes('SLOW_OK\n')));
    assert.ok(blocks.some((b) => b.tag === 'PASS' && b.body.includes('FAST_OK\n')));

    const summarySection = stdout.slice(stdout.lastIndexOf(`${RULE}\n`));
    const passRowIdx = summarySection.indexOf('PASS  ');
    const failRowIdx = summarySection.indexOf('FAIL  ');
    assert.ok(passRowIdx >= 0 && failRowIdx > passRowIdx, `summary must list passed before failed:\n${summarySection}`);
    assert.match(summarySection, /Summary: 2 passed, 1 failed/);
    assert.ok(stderr.includes('started: '), stderr);
  } finally {
    killGroup(child);
    await closed.catch(() => {});
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a failed command diagnostic is already in the log while a sibling is still running, and survives runner kill', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sbs-diag-'));
  const ready = join(dir, 'sibling-ready');
  const hold = `require('node:fs').writeFileSync(process.argv[1], 'ready'); setInterval(() => {}, 1000);`;
  const child = spawn(process.execPath, [runner, '--max', '2'], {
    stdio: ['pipe', 'pipe', 'pipe'],
    detached: true,
    env: { ...process.env, TMPDIR: dir }, // a killed runner leaves its output folder; it goes with this one
  });
  let stdout = '';
  child.stdout.on('data', (c) => { stdout += c; });
  const closed = new Promise((resolve) => child.on('close', (code, signal) => resolve({ code, signal })));
  try {
    child.stdin.end([
      'echo "DIAG_OUT_5083"; echo "DIAG_ERR_5083" >&2; exit 7',
      `exec ${JSON.stringify(process.execPath)} -e ${JSON.stringify(hold)} ${JSON.stringify(ready)}`,
    ].join('\n'));

    await waitFor(() => existsSync(ready));
    const sawDiagnostic = await waitFor(() => stdout.includes('\nDIAG_OUT_5083\nDIAG_ERR_5083\n'))
      .then(() => true, () => false);
    assert.equal(sawDiagnostic, true, `expected failed command diagnostic in stdout before sibling finished, got:\n${stdout}`);
    assert.equal(child.exitCode ?? child.signalCode, null, `expected runner to still be alive, got:\n${stdout}`);
    killGroup(child);
    const { signal } = await closed;
    assert.equal(signal, 'SIGKILL');
    const blocks = parseBlocks(`${stdout}${RULE}\n`);
    assert.equal(blocks.length, 1, stdout);
    assert.equal(blocks[0].tag, 'FAIL');
    assert.equal(blocks[0].status, 'exit 7');
    assert.ok(blocks[0].body.includes('DIAG_OUT_5083\n'));
    assert.ok(blocks[0].body.includes('DIAG_ERR_5083\n'));
  } finally {
    killGroup(child);
    await closed.catch(() => {});
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a shell killed while its background child still holds output is reported at once', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sbs-bg-'));
  const pidFile = join(dir, 'bg.pid');
  const child = spawn(process.execPath, [runner, '--max', '1'], {
    stdio: ['pipe', 'pipe', 'pipe'],
    detached: true,
  });
  let stdout = '';
  child.stdout.on('data', (c) => { stdout += c; });
  const closed = new Promise((resolve) => child.on('close', (code) => resolve(code)));
  try {
    const cmd = `sleep 30 & echo $! > ${JSON.stringify(pidFile)}; echo "BEFORE_KILL"; kill -KILL $$`;
    child.stdin.end(`${cmd}\n`);

    const outcome = await Promise.race([
      closed.then((code) => ({ done: true, code })),
      new Promise((resolve) => setTimeout(() => resolve({ done: false, code: null }), 15000)),
    ]);

    assert.equal(outcome.done, true, 'runner must report shell death at once without waiting for background child holding output');
    assert.notEqual(outcome.code, 0);
    const blocks = parseBlocks(stdout);
    assert.equal(blocks.length, 1, stdout);
    assert.equal(blocks[0].tag, 'FAIL');
    assert.equal(blocks[0].status, 'signal SIGKILL');
    assert.ok(blocks[0].body.includes('BEFORE_KILL\n'), stdout);
  } finally {
    if (existsSync(pidFile)) {
      const bgPid = Number(readFileSync(pidFile, 'utf8').trim());
      if (Number.isSafeInteger(bgPid) && bgPid > 0) {
        try { process.kill(bgPid, 'SIGKILL'); } catch { /* already gone */ }
      }
    }
    killGroup(child);
    await closed.catch(() => {});
    rmSync(dir, { recursive: true, force: true });
  }
});

test('signal death fails the run and reports the signal', () => {
  const input = [
    'kill -KILL $$',
    'echo "SURVIVOR_OK"',
  ].join('\n');
  const res = runRunner(input, ['--max', '2']);
  assert.notEqual(res.status, 0);
  const blocks = parseBlocks(res.stdout);
  assert.equal(blocks.length, 2, res.stdout);
  assert.ok(blocks.some((b) => b.tag === 'PASS' && b.body.includes('SURVIVOR_OK\n')));
  assert.ok(blocks.some((b) => b.tag === 'FAIL' && b.status === 'signal SIGKILL'));
  assert.match(res.stdout, /Summary: 1 passed, 1 failed/);
});

test('a missing program fails both via bash (exit 127) and when the shell itself cannot start', () => {
  const missingCmd = runRunner('definitely-no-such-program-5083\necho "SIBLING_OK"\n', ['--max', '2']);
  assert.notEqual(missingCmd.status, 0);
  const blocks = parseBlocks(missingCmd.stdout);
  assert.equal(blocks.length, 2, missingCmd.stdout);
  assert.ok(blocks.some((b) => b.tag === 'PASS' && b.body.includes('SIBLING_OK\n')));
  assert.ok(blocks.some((b) => b.tag === 'FAIL' && b.status === 'exit 127'));
  assert.match(missingCmd.stdout, /Summary: 1 passed, 1 failed/);

  const missingShell = runRunner('echo hi\n', ['--max', '1'], { SIDE_BY_SIDE_SHELL: '/no/such/shell/5083' });
  assert.notEqual(missingShell.status, 0);
  assert.match(missingShell.stdout, /ENOENT/);
  assert.match(missingShell.stdout, /Summary: 0 passed, 1 failed/);
});

test('a command whose output cannot be captured fails, while the others and the queue still run', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'sbs-spool-'));
  try {
    for (const [spoil, error] of [['', 'ENOENT'], ['; cd "$TMPDIR"/side-by-side-*; mkdir 0.log', 'EISDIR']]) {
      const res = runRunner(`rm "$TMPDIR"/side-by-side-*/0.log${spoil}\necho "SIBLING_OK"\necho "QUEUED_OK"\n`, ['--max', '1'], { TMPDIR: tmp });
      assert.equal(res.status, 1, res.stderr);
      const blocks = parseBlocks(res.stdout);
      assert.deepEqual(blocks.map((b) => [b.tag, b.status]), [['FAIL', `error ${error}`], ['PASS', 'exit 0'], ['PASS', 'exit 0']], res.stderr);
      assert.ok(blocks[1].body.includes('SIBLING_OK\n') && blocks[2].body.includes('QUEUED_OK\n'));
      assert.match(res.stdout, /Summary: 2 passed, 1 failed/);
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('split UTF-8 Korean character with stderr in between preserves raw bytes and whole Korean lines stay intact', () => {
  const script = [
    `const fs = require('node:fs');`,
    `const han = Buffer.from('한', 'utf8');`,
    `fs.writeSync(1, Buffer.from('한국어 표준출력 줄\\n', 'utf8'));`,
    `fs.writeSync(2, Buffer.from('한국어 오류출력 줄\\n', 'utf8'));`,
    `fs.writeSync(1, han.subarray(0, 1));`,
    `fs.writeSync(2, Buffer.from('diagnostic\\n', 'utf8'));`,
    `fs.writeSync(1, Buffer.concat([han.subarray(1), Buffer.from('\\n', 'utf8')]));`,
  ].join(' ');
  const res = runRunnerRaw(`${JSON.stringify(process.execPath)} -e ${JSON.stringify(script)}\n`, ['--max', '1']);
  assert.equal(res.status, 0, res.stderr.toString('utf8'));

  const han = Buffer.from('한', 'utf8');
  const expectedBytes = Buffer.concat([
    Buffer.from('한국어 표준출력 줄\n', 'utf8'),
    Buffer.from('한국어 오류출력 줄\n', 'utf8'),
    han.subarray(0, 1),
    Buffer.from('diagnostic\n', 'utf8'),
    han.subarray(1),
    Buffer.from('\n', 'utf8'),
  ]);
  assert.equal(
    res.stdout.includes(expectedBytes),
    true,
    `raw bytes must be preserved in write order without UTF-8 corruption; got:\n${res.stdout.toString('utf8')}`,
  );

  const blocks = parseBlocks(res.stdout.toString('utf8'));
  assert.equal(blocks.length, 1);
  assert.ok(blocks[0].body.includes('한국어 표준출력 줄\n'));
  assert.ok(blocks[0].body.includes('한국어 오류출력 줄\n'));
});

test('output blocks are not mixed and no output is lost under concurrency', () => {
  const tags = ['ALPHA', 'BRAVO', 'CHARLIE', 'DELTA'];
  const script = `const fs = require('node:fs'); const tag = process.argv[1]; for (let i = 1; i <= 15; i++) { fs.writeSync(1, tag + ':OUT:' + i + '\\n'); fs.writeSync(2, tag + ':ERR:' + i + '\\n'); }`;
  const input = tags.map((t) => `${JSON.stringify(process.execPath)} -e ${JSON.stringify(script)} ${t}`).join('\n');
  const res = runRunner(input, ['--max', '4']);
  assert.equal(res.status, 0, res.stderr + res.stdout);

  const blocks = parseBlocks(res.stdout);
  assert.equal(blocks.length, tags.length, res.stdout);
  for (const tag of tags) {
    const block = blocks.find((b) => b.command.endsWith(` ${tag}`));
    assert.ok(block, `missing block for ${tag}`);
    assert.equal(block.tag, 'PASS');
    for (let i = 1; i <= 15; i++) {
      assert.ok(block.body.includes(`${tag}:OUT:${i}\n`), `lost stdout ${tag}:${i}`);
      assert.ok(block.body.includes(`${tag}:ERR:${i}\n`), `lost stderr ${tag}:${i}`);
    }
    for (const other of tags) {
      if (other !== tag) {
        assert.equal(block.body.includes(`${other}:`), false, `output of ${other} mixed into ${tag} block`);
      }
    }
  }
});

test('concurrency cap holds and commands launch in input order', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sbs-cap-'));
  const eventsLog = join(dir, 'events.log');
  const worker = [
    `const fs = require('node:fs');`,
    `const [dir, log, id] = process.argv.slice(1);`,
    `fs.appendFileSync(log, 'START ' + id + '\\n');`,
    `fs.writeFileSync(dir + '/ready-' + id, '1');`,
    `const wait = () => {`,
    `  if (fs.existsSync(dir + '/go-' + id)) {`,
    `    fs.appendFileSync(log, 'END ' + id + '\\n');`,
    `    return;`,
    `  }`,
    `  setTimeout(wait, 10);`,
    `};`,
    `wait();`,
  ].join(' ');
  const commands = ['1', '2', '3', '4', '5'].map(
    (id) => `${JSON.stringify(process.execPath)} -e ${JSON.stringify(worker)} ${JSON.stringify(dir)} ${JSON.stringify(eventsLog)} ${id}`,
  );
  const child = spawn(process.execPath, [runner, '--max', '2'], {
    stdio: ['pipe', 'pipe', 'pipe'],
    detached: true,
  });
  let stderr = '';
  child.stderr.on('data', (c) => { stderr += c; });
  const closed = new Promise((resolve) => child.on('close', (code) => resolve(code)));
  try {
    child.stdin.end(`${commands.join('\n')}\n`);

    await waitFor(() => existsSync(join(dir, 'ready-1')) && existsSync(join(dir, 'ready-2')));
    assert.equal(existsSync(join(dir, 'ready-3')), false, '3rd command must not start while 2 slots are held');

    writeFileSync(join(dir, 'go-1'), '1');
    await waitFor(() => existsSync(join(dir, 'ready-3')));
    assert.equal(existsSync(join(dir, 'ready-4')), false, '4th command must not start while 2 slots are held');

    writeFileSync(join(dir, 'go-2'), '1');
    await waitFor(() => existsSync(join(dir, 'ready-4')));
    assert.equal(existsSync(join(dir, 'ready-5')), false, '5th command must not start while 2 slots are held');

    writeFileSync(join(dir, 'go-3'), '1');
    await waitFor(() => existsSync(join(dir, 'ready-5')));

    writeFileSync(join(dir, 'go-4'), '1');
    writeFileSync(join(dir, 'go-5'), '1');
    const code = await closed;
    assert.equal(code, 0, stderr);

    const lines = readFileSync(eventsLog, 'utf8').trim().split('\n');
    let active = 0;
    let peak = 0;
    for (const line of lines) {
      const [kind] = line.split(' ');
      if (kind === 'START') {
        active++;
        peak = Math.max(peak, active);
      } else if (kind === 'END') {
        active--;
      }
    }
    assert.equal(active, 0);
    assert.equal(peak, 2, `expected peak concurrency 2, got ${peak}`);

    const startedIds = stderr
      .split('\n')
      .filter((l) => l.startsWith('started: '))
      .map((l) => l.trim().split(' ').at(-1));
    assert.deepEqual(startedIds, ['1', '2', '3', '4', '5'], `launch order from started: lines was ${JSON.stringify(startedIds)}`);

    // With --max 1, commands run strictly in input order.
    const seqLog = join(dir, 'seq.log');
    const seqInput = ['a', 'b', 'c']
      .map((id) => `printf '%s\\n' ${id} >> ${JSON.stringify(seqLog)}`)
      .join('\n');
    const seqRes = runRunner(seqInput, ['--max', '1']);
    assert.equal(seqRes.status, 0, seqRes.stderr + seqRes.stdout);
    assert.deepEqual(readFileSync(seqLog, 'utf8').trim().split('\n'), ['a', 'b', 'c']);
  } finally {
    killGroup(child);
    await closed.catch(() => {});
    rmSync(dir, { recursive: true, force: true });
  }
});

test('quoting, globs, and environment variables behave as in bash', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sbs-glob-'));
  try {
    writeFileSync(join(dir, 'a.test.mjs'), '');
    writeFileSync(join(dir, 'b.test.mjs'), '');
    writeFileSync(join(dir, 'c.live.mjs'), '');
    const input = [
      `${JSON.stringify(process.execPath)} -e "console.log('LITERAL=' + process.argv[1])" '${dir}/*.test.mjs'`,
      `${JSON.stringify(process.execPath)} -e "console.log('EXPANDED=' + process.argv.slice(1).sort().join(','))" ${dir}/*.test.mjs`,
      'echo "ENV_VAL=$SBS_TEST_VAR"',
    ].join('\n');
    const res = runRunner(input, ['--max', '2'], { SBS_TEST_VAR: 'hello world' });
    assert.equal(res.status, 0, res.stderr + res.stdout);
    assert.ok(res.stdout.includes(`LITERAL=${dir}/*.test.mjs\n`), 'single-quoted glob must stay literal for node');
    assert.ok(res.stdout.includes(`EXPANDED=${join(dir, 'a.test.mjs')},${join(dir, 'b.test.mjs')}\n`), 'unquoted glob must expand in bash');
    assert.ok(res.stdout.includes('ENV_VAL=hello world\n'), 'double-quoted env var must expand');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a command that hangs is named in the log before the run ends', async () => {
  const child = spawn(process.execPath, [runner, '--max', '2'], {
    stdio: ['pipe', 'pipe', 'pipe'],
    detached: true,
  });
  let seenErr = '';
  let seenOut = '';
  const closed = new Promise((resolve) => child.on('close', () => resolve()));
  try {
    const named = new Promise((resolve) => {
      const check = () => {
        if (/^started: exec sleep 30$/m.test(seenErr) && /^\[PASS\] \(\d+\.\d+s, exit 0\) true$/m.test(seenOut)) {
          resolve('named');
        }
      };
      child.stderr.on('data', (chunk) => { seenErr += chunk; check(); });
      child.stdout.on('data', (chunk) => { seenOut += chunk; check(); });
      child.on('close', () => resolve('closed'));
    });
    child.stdin.end('exec sleep 30\ntrue\n');
    assert.equal(await named, 'named');
  } finally {
    killGroup(child);
    await closed.catch(() => {});
  }
});

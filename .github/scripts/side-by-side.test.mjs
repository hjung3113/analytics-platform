import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const runner = fileURLToPath(new URL('./side-by-side.mjs', import.meta.url));

function runRunner(input, args = [], env = {}) {
  return spawnSync(process.execPath, [runner, ...args], {
    input,
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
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

test('a failing command fails the run while siblings finish, failed blocks print last, and summary table follows', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sbs-fail-'));
  const marker = join(dir, 'sibling-done');
  try {
    const input = [
      '# comments and blank lines are ignored',
      '',
      'echo "FAIL_OUT"; echo "FAIL_ERR" >&2; exit 3',
      `node -e 'setTimeout(() => { require("node:fs").writeFileSync(process.argv[1], "done"); console.log("SLOW_OK"); }, 200)' ${JSON.stringify(marker)}`,
      'echo "FAST_OK"',
    ].join('\n');
    const res = runRunner(input, ['--max', '2']);
    assert.notEqual(res.status, 0);
    assert.equal(existsSync(marker), true, 'slower sibling must run to completion after an earlier failure');
    assert.equal(readFileSync(marker, 'utf8'), 'done');

    const slowIdx = res.stdout.indexOf('SLOW_OK');
    const fastIdx = res.stdout.indexOf('FAST_OK');
    const failOutIdx = res.stdout.indexOf('FAIL_OUT');
    const failErrIdx = res.stdout.indexOf('FAIL_ERR');
    const summaryIdx = res.stdout.indexOf('Summary:');

    assert.ok(slowIdx >= 0 && fastIdx >= 0 && failOutIdx >= 0 && failErrIdx >= 0, res.stdout);
    assert.ok(slowIdx < failOutIdx && fastIdx < failOutIdx, 'failed command block must print after passed blocks');
    assert.ok(failOutIdx < summaryIdx && failErrIdx < summaryIdx, 'summary table must print after all blocks');
    assert.match(res.stdout, /exit 3/);
    assert.match(res.stdout, /\d+\.\d+s/);
    assert.match(res.stdout, /Summary: 2 passed, 1 failed/);
  } finally {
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
  assert.match(res.stdout, /SURVIVOR_OK/);
  assert.match(res.stdout, /SIGKILL/);
  assert.match(res.stdout, /Summary: 1 passed, 1 failed/);
});

test('a missing program fails both via bash (exit 127) and when the shell itself cannot start', () => {
  const missingCmd = runRunner('definitely-no-such-program-5083\necho "SIBLING_OK"\n', ['--max', '2']);
  assert.notEqual(missingCmd.status, 0);
  assert.match(missingCmd.stdout, /SIBLING_OK/);
  assert.match(missingCmd.stdout, /exit 127/);
  assert.match(missingCmd.stdout, /Summary: 1 passed, 1 failed/);

  const missingShell = runRunner('echo hi\n', ['--max', '1'], { SIDE_BY_SIDE_SHELL: '/no/such/shell/5083' });
  assert.notEqual(missingShell.status, 0);
  assert.match(missingShell.stdout, /ENOENT/);
  assert.match(missingShell.stdout, /Summary: 0 passed, 1 failed/);
});

test('output blocks are not mixed and no output is lost under concurrency', () => {
  const tags = ['ALPHA', 'BRAVO', 'CHARLIE', 'DELTA'];
  const script = `const tag = process.argv[1]; let i = 0; const tick = () => { i++; console.log(tag + ':OUT:' + i); console.error(tag + ':ERR:' + i); if (i < 15) setTimeout(tick, 5); }; tick();`;
  const input = tags.map((t) => `${JSON.stringify(process.execPath)} -e ${JSON.stringify(script)} ${t}`).join('\n');
  const res = runRunner(input, ['--max', '4']);
  assert.equal(res.status, 0, res.stderr + res.stdout);

  for (const tag of tags) {
    const first = res.stdout.indexOf(`${tag}:OUT:1\n`);
    const last = res.stdout.indexOf(`${tag}:ERR:15\n`);
    assert.ok(first >= 0 && last > first, `missing output for ${tag}`);
    const slice = res.stdout.slice(first, last + `${tag}:ERR:15\n`.length);
    for (let i = 1; i <= 15; i++) {
      assert.ok(slice.includes(`${tag}:OUT:${i}\n`), `lost stdout ${tag}:${i}`);
      assert.ok(slice.includes(`${tag}:ERR:${i}\n`), `lost stderr ${tag}:${i}`);
    }
    for (const other of tags) {
      if (other !== tag) {
        assert.equal(slice.includes(`${other}:`), false, `output of ${other} mixed into ${tag} block`);
      }
    }
  }
});

test('concurrency cap holds and commands launch in input order', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sbs-cap-'));
  const eventsLog = join(dir, 'events.log');
  try {
    const worker = `const fs = require('node:fs'); const [log, id] = process.argv.slice(1); fs.appendFileSync(log, 'START ' + id + '\\n'); setTimeout(() => { fs.appendFileSync(log, 'END ' + id + '\\n'); }, 150);`;
    const input = ['1', '2', '3', '4', '5']
      .map((id) => `${JSON.stringify(process.execPath)} -e ${JSON.stringify(worker)} ${JSON.stringify(eventsLog)} ${id}`)
      .join('\n');
    const res = runRunner(input, ['--max', '2']);
    assert.equal(res.status, 0, res.stderr + res.stdout);

    const lines = readFileSync(eventsLog, 'utf8').trim().split('\n');
    let active = 0;
    let peak = 0;
    const starts = [];
    for (const line of lines) {
      const [kind, id] = line.split(' ');
      if (kind === 'START') {
        active++;
        peak = Math.max(peak, active);
        starts.push(id);
      } else if (kind === 'END') {
        active--;
      }
    }
    assert.equal(active, 0);
    assert.equal(peak, 2, `expected peak concurrency 2, got ${peak}`);
    // First two launched immediately; next two after those; 5th last.
    assert.deepEqual(new Set(starts.slice(0, 2)), new Set(['1', '2']));
    assert.deepEqual(new Set(starts.slice(2, 4)), new Set(['3', '4']));
    assert.equal(starts[4], '5');

    // With --max 1, commands run strictly in input order.
    const seqLog = join(dir, 'seq.log');
    const seqInput = ['a', 'b', 'c']
      .map((id) => `printf '%s\\n' ${id} >> ${JSON.stringify(seqLog)}`)
      .join('\n');
    const seqRes = runRunner(seqInput, ['--max', '1']);
    assert.equal(seqRes.status, 0, seqRes.stderr + seqRes.stdout);
    assert.deepEqual(readFileSync(seqLog, 'utf8').trim().split('\n'), ['a', 'b', 'c']);
  } finally {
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
  const child = spawn(process.execPath, [runner, '--max', '2'], { stdio: ['pipe', 'pipe', 'inherit'] });
  try {
    let seen = '';
    const named = new Promise((resolve) => {
      child.stdout.on('data', (chunk) => { seen += chunk; if (/^started: exec sleep 5$/m.test(seen) && /^finished: true \(exit 0, /m.test(seen)) resolve('named'); });
      child.on('close', () => resolve('closed'));
    });
    child.stdin.end('exec sleep 5\ntrue\n');
    assert.equal(await named, 'named');
  } finally {
    child.kill('SIGKILL');
  }
});

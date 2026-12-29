#!/usr/bin/env node
// Run independent bash command lines read from stdin side by side up to a concurrency cap.
// Node built-ins only. Each command writes stdout and stderr to one private temp file;
// its block is printed at once when its shell exits, followed by one summary table.
import { spawn } from 'node:child_process';
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import process from 'node:process';

const RULE = '='.repeat(72);
const SUBRULE = '-'.repeat(72);

function parseArgs(argv) {
  let max = Math.max(1, availableParallelism());
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const raw = arg === '--max' ? argv[++i] : arg.startsWith('--max=') ? arg.slice(6) : null;
    if (raw === null) throw new Error(`unknown argument: ${arg}`);
    if (raw === undefined) throw new Error('missing value for --max');
    if (!/^[1-9]\d*$/.test(raw)) throw new Error(`invalid --max value: ${raw}`);
    max = Number(raw);
  }
  return { max };
}

function parseCommands(text) {
  return text.split(/\r?\n/).map((line) => line.trim()).filter((line) => line.length > 0 && !line.startsWith('#'));
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  return Buffer.concat(chunks).toString('utf8');
}

function formatStatus(r) {
  if (r.error) return `error ${r.error}`;
  if (r.signal) return `signal ${r.signal}`;
  return `exit ${r.exitCode}`;
}

function runOne(command, file, shell) {
  return new Promise((resolve) => {
    const started = performance.now();
    const fd = openSync(file, 'w');
    let settled = false;
    const finish = (outcome) => {
      if (settled) return;
      settled = true;
      closeSync(fd);
      resolve({ command, seconds: (performance.now() - started) / 1000, ...outcome });
    };

    const child = spawn(shell, ['-e', '-o', 'pipefail', '-c', command], {
      stdio: ['ignore', fd, fd],
      env: process.env,
    });
    child.on('error', (err) => finish({ ok: false, exitCode: null, signal: null, error: err.code || err.message }));
    child.on('exit', (code, signal) => finish({ ok: code === 0 && signal === null, exitCode: code, signal, error: null }));
  });
}

function printBlock(r, raw) {
  const tag = r.ok ? 'PASS' : 'FAIL';
  process.stdout.write(`${RULE}\n[${tag}] (${r.seconds.toFixed(2)}s, ${formatStatus(r)}) ${r.command}\n${SUBRULE}\n`);
  if (raw.length > 0) {
    process.stdout.write(raw);
    if (raw[raw.length - 1] !== 0x0a) process.stdout.write('\n');
  }
}

function printSummary(results, wallSeconds, max) {
  const passed = results.filter((r) => r.ok);
  const failed = results.filter((r) => !r.ok);
  process.stdout.write(`${RULE}\n${'STATUS'.padEnd(6)}  ${'TIME'.padStart(7)}  ${'RESULT'.padEnd(14)}  COMMAND\n`);
  for (const r of [...passed, ...failed]) {
    const tag = r.ok ? 'PASS' : 'FAIL';
    process.stdout.write(`${tag.padEnd(6)}  ${`${r.seconds.toFixed(2)}s`.padStart(7)}  ${formatStatus(r).padEnd(14)}  ${r.command}\n`);
  }
  process.stdout.write(`Summary: ${passed.length} passed, ${failed.length} failed, wall ${wallSeconds.toFixed(2)}s (cap ${max})\n`);
}

async function main() {
  let max;
  try {
    ({ max } = parseArgs(process.argv.slice(2)));
  } catch (err) {
    process.stderr.write(`side-by-side: ${err.message}\n`);
    process.exitCode = 2;
    return;
  }

  const commands = parseCommands(await readStdin());
  if (commands.length === 0) {
    process.stderr.write('side-by-side: no commands provided on stdin\n');
    process.exitCode = 2;
    return;
  }

  const shell = process.env.SIDE_BY_SIDE_SHELL || 'bash';
  const dir = mkdtempSync(join(tmpdir(), 'side-by-side-'));
  const wallStart = performance.now();
  const results = new Array(commands.length);
  let next = 0;

  try {
    async function worker() {
      while (true) {
        const idx = next++;
        if (idx >= commands.length) return;
        const file = join(dir, `${idx}.log`);
        process.stderr.write(`started: ${commands[idx]}\n`);
        // Output that cannot be opened or read back fails its command, not the run: the others still finish.
        let result = { command: commands[idx], seconds: 0 };
        let output = Buffer.alloc(0);
        try {
          result = await runOne(commands[idx], file, shell);
          output = readFileSync(file);
        } catch (err) {
          result = { ...result, ok: false, error: err.code || err.message };
        }
        results[idx] = result;
        printBlock(result, output);
        rmSync(file, { force: true });
      }
    }

    await Promise.all(Array.from({ length: Math.min(max, commands.length) }, () => worker()));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  printSummary(results, (performance.now() - wallStart) / 1000, max);
  if (results.some((r) => !r.ok)) process.exitCode = 1;
}

await main();

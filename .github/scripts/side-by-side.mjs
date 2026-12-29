#!/usr/bin/env node
// Run independent bash command lines read from stdin side by side up to a concurrency cap.
// Node built-ins only. Every command runs to completion; its start and end are said at once, its output is printed in unbroken blocks
// (passed first, failed last) followed by one summary table.
import { spawn } from 'node:child_process';
import { availableParallelism } from 'node:os';
import { performance } from 'node:perf_hooks';
import process from 'node:process';

function parseArgs(argv) {
  let max = Math.max(1, availableParallelism());
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    let raw = null;
    if (arg === '--max') {
      raw = argv[++i];
      if (raw === undefined) throw new Error('missing value for --max');
    } else if (arg.startsWith('--max=')) {
      raw = arg.slice('--max='.length);
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
    if (!/^[1-9]\d*$/.test(raw)) {
      throw new Error(`invalid --max value: ${raw}`);
    }
    max = Number(raw);
  }
  return { max };
}

function parseCommands(text) {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'));
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function runOne(command, index, shell) {
  return new Promise((resolve) => {
    const started = performance.now();
    const chunks = [];
    let settled = false;
    const finish = (outcome) => {
      if (settled) return;
      settled = true;
      resolve({
        index,
        command,
        seconds: (performance.now() - started) / 1000,
        output: Buffer.concat(chunks).toString('utf8'),
        ...outcome,
      });
    };

    const child = spawn(shell, ['-e', '-o', 'pipefail', '-c', command], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: process.env,
    });
    child.stdout?.on('data', (chunk) => chunks.push(chunk));
    child.stderr?.on('data', (chunk) => chunks.push(chunk));
    child.on('error', (err) => {
      finish({ ok: false, exitCode: null, signal: null, error: err.code || err.message });
    });
    child.on('close', (code, signal) => {
      const ok = code === 0 && signal === null;
      finish({ ok, exitCode: code, signal, error: null });
    });
  });
}

function formatStatus(result) {
  if (result.error) return `error ${result.error}`;
  if (result.signal) return `signal ${result.signal}`;
  return `exit ${result.exitCode}`;
}

async function runAll(commands, max, shell) {
  const results = new Array(commands.length);
  let next = 0;

  async function worker() {
    while (true) {
      const idx = next++;
      if (idx >= commands.length) return;
      // Said at once: the output comes at the end, so a command that hangs would leave no trace in the log.
      process.stdout.write(`started: ${commands[idx]}\n`);
      results[idx] = await runOne(commands[idx], idx, shell);
      process.stdout.write(`finished: ${commands[idx]} (${formatStatus(results[idx])}, ${results[idx].seconds.toFixed(1)} s)\n`);
    }
  }

  const workers = Array.from({ length: Math.min(max, commands.length) }, () => worker());
  await Promise.all(workers);
  return results;
}

function printReport(results, wallSeconds, max) {
  const passed = results.filter((r) => r.ok);
  const failed = results.filter((r) => !r.ok);
  const ordered = [...passed, ...failed];

  const rule = '='.repeat(72);
  const subrule = '-'.repeat(72);

  for (const r of ordered) {
    const tag = r.ok ? 'PASS' : 'FAIL';
    process.stdout.write(`${rule}\n[${tag}] (${r.seconds.toFixed(2)}s, ${formatStatus(r)}) ${r.command}\n${subrule}\n`);
    if (r.output.length > 0) {
      process.stdout.write(r.output);
      if (!r.output.endsWith('\n')) process.stdout.write('\n');
    }
  }

  process.stdout.write(`${rule}\n`);
  process.stdout.write(`${'STATUS'.padEnd(6)}  ${'TIME'.padStart(7)}  ${'RESULT'.padEnd(14)}  COMMAND\n`);
  for (const r of ordered) {
    const tag = r.ok ? 'PASS' : 'FAIL';
    const sec = `${r.seconds.toFixed(2)}s`.padStart(7);
    const status = formatStatus(r).padEnd(14);
    process.stdout.write(`${tag.padEnd(6)}  ${sec}  ${status}  ${r.command}\n`);
  }
  process.stdout.write(
    `Summary: ${passed.length} passed, ${failed.length} failed, wall ${wallSeconds.toFixed(2)}s (cap ${max})\n`,
  );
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

  const stdin = await readStdin();
  const commands = parseCommands(stdin);
  if (commands.length === 0) {
    process.stderr.write('side-by-side: no commands provided on stdin\n');
    process.exitCode = 2;
    return;
  }

  const shell = process.env.SIDE_BY_SIDE_SHELL || 'bash';
  const wallStart = performance.now();
  const results = await runAll(commands, max, shell);
  const wallSeconds = (performance.now() - wallStart) / 1000;
  printReport(results, wallSeconds, max);

  if (results.some((r) => !r.ok)) {
    process.exitCode = 1;
  }
}

await main();

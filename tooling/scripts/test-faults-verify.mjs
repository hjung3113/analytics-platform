#!/usr/bin/env node
// Fault equivalence verifier for Stryker reports and scripted fault kill files.
// A Timeout mutant counts as caught and must stay caught.
// Prints one line each for Stryker and scripted faults:
//   <Label>: caught before <N>, caught after <N>, lost <N>, gained <N>
// Exits non-zero when lost > 0.
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { read, requireThat } from './test-proof-tree.mjs';

export const isCaught = (status) => status === 'Killed' || status === 'Timeout';

export function loadStrykerStatuses(paths) {
  const out = new Map();
  for (const path of paths) {
    const report = JSON.parse(read(resolve(path)));
    for (const [file, info] of Object.entries(report.files ?? {})) {
      for (const mutant of info.mutants ?? []) {
        const start = mutant.location?.start ?? { line: 0, column: 0 };
        const end = mutant.location?.end ?? { line: 0, column: 0 };
        const replacement = mutant.replacement ?? '';
        const key = `${file}:${start.line}:${start.column}-${end.line}:${end.column}:${mutant.mutatorName}:${replacement}`;
        out.set(key, { status: mutant.status });
      }
    }
  }
  return out;
}

export function loadXkillStatuses(paths) {
  const out = new Map();
  for (const path of paths) {
    const report = JSON.parse(read(resolve(path)));
    for (const [id, entry] of Object.entries(report)) {
      if (id.startsWith('baseline:')) continue;
      const status = entry?.error
        ? 'Timeout'
        : ((entry?.failed?.length || entry?.suite_err?.length) ? 'Killed' : 'Survived');
      out.set(id, { status });
    }
  }
  return out;
}

function countStatuses(map) {
  const counts = {};
  for (const { status } of map.values()) counts[status] = (counts[status] ?? 0) + 1;
  return counts;
}

export function compareFaults(beforeMap, afterMap) {
  const caughtBeforeSet = new Set();
  const caughtAfterSet = new Set();
  for (const [key, { status }] of beforeMap) if (isCaught(status)) caughtBeforeSet.add(key);
  for (const [key, { status }] of afterMap) if (isCaught(status)) caughtAfterSet.add(key);

  let matched = 0;
  let onlyBefore = 0;
  let onlyAfter = 0;
  const lostEntries = [];
  const gainedKeys = [];

  for (const [key, beforeInfo] of beforeMap) {
    if (afterMap.has(key)) {
      matched += 1;
      if (caughtBeforeSet.has(key) && !caughtAfterSet.has(key)) {
        lostEntries.push({ key, afterStatus: afterMap.get(key).status });
      }
    } else {
      onlyBefore += 1;
    }
  }
  for (const key of afterMap.keys()) {
    if (!beforeMap.has(key)) onlyAfter += 1;
    else if (caughtAfterSet.has(key) && !caughtBeforeSet.has(key)) gainedKeys.push(key);
  }

  lostEntries.sort((a, b) => a.key.localeCompare(b.key));
  gainedKeys.sort();

  return {
    faultsBefore: beforeMap.size,
    faultsAfter: afterMap.size,
    matched,
    onlyBefore,
    onlyAfter,
    statusBefore: countStatuses(beforeMap),
    statusAfter: countStatuses(afterMap),
    caughtBefore: caughtBeforeSet.size,
    caughtAfter: caughtAfterSet.size,
    lost: lostEntries.length,
    gained: gainedKeys.length,
    lostKeys: lostEntries.map((item) => item.key),
    lostEntries,
    gainedKeys,
  };
}

export function formatVerifyLine(label, result) {
  return `${label}: caught before ${result.caughtBefore}, caught after ${result.caughtAfter}, lost ${result.lost}, gained ${result.gained}`;
}

const splitPaths = (value) => value.split(',').map((item) => item.trim()).filter(Boolean);

function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      'stryker-before': { type: 'string' },
      'stryker-after': { type: 'string' },
      'scripted-before': { type: 'string' },
      'scripted-after': { type: 'string' },
      json: { type: 'boolean' },
    },
  });

  const pairs = [];
  if (positionals.length === 3 && ['s', 'x'].includes(positionals[0])) {
    const [kind, before, after] = positionals;
    pairs.push({
      label: kind === 's' ? 'Stryker' : 'Scripted',
      load: kind === 's' ? loadStrykerStatuses : loadXkillStatuses,
      before: splitPaths(before),
      after: splitPaths(after),
    });
  } else {
    requireThat(positionals.length === 0, 'Unexpected positional arguments');
    if (values['stryker-before'] || values['stryker-after']) {
      requireThat(values['stryker-before'] && values['stryker-after'], 'Both --stryker-before and --stryker-after are required');
      pairs.push({
        label: 'Stryker',
        load: loadStrykerStatuses,
        before: splitPaths(values['stryker-before']),
        after: splitPaths(values['stryker-after']),
      });
    }
    if (values['scripted-before'] || values['scripted-after']) {
      requireThat(values['scripted-before'] && values['scripted-after'], 'Both --scripted-before and --scripted-after are required');
      pairs.push({
        label: 'Scripted',
        load: loadXkillStatuses,
        before: splitPaths(values['scripted-before']),
        after: splitPaths(values['scripted-after']),
      });
    }
  }

  requireThat(pairs.length > 0,
    'Usage: node tooling/scripts/test-faults-verify.mjs [--stryker-before <a.json,...> --stryker-after <b.json,...>] [--scripted-before <x.json,...> --scripted-after <y.json,...>] [--json]');

  const results = {};
  let totalLost = 0;
  for (const pair of pairs) {
    const res = compareFaults(pair.load(pair.before), pair.load(pair.after));
    results[pair.label] = res;
    totalLost += res.lost;
  }

  if (values.json) {
    console.log(JSON.stringify(results, null, 2));
  } else {
    for (const [label, res] of Object.entries(results)) {
      console.log(formatVerifyLine(label, res));
      for (const entry of res.lostEntries.slice(0, 40)) {
        console.log(`  LOST ${entry.key} -> ${entry.afterStatus}`);
      }
    }
  }

  if (totalLost > 0) process.exitCode = 1;
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) main();

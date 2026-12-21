#!/usr/bin/env node
// Merged kill matrix for Stryker mutants (S), scripted domain faults (X) and hand reversions (H).
// Computes unique kills, zero-kill tests and greedy minimal covers at case and declaration-site level.
import { existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { findDeclarationSites } from './test-count.mjs';
import { read, requireThat } from './test-proof-tree.mjs';

const IGNORED_MUTANT_STATUSES = new Set(['Ignored', 'CompileError', 'RuntimeError', 'Pending']);

const testKey = (file, name) => `${file}\0${name}`;
const siteKey = (file, line) => `${file}\0${line}`;

/** Greedy set cover over universe using map of candidate -> Set of covered fault ids. */
export function greedyCover(universe, sets) {
  const left = new Set(universe);
  const chosen = [];
  while (left.size > 0) {
    let bestKey = null;
    let bestHits = 0;
    for (const [key, covered] of sets) {
      let hits = 0;
      for (const item of covered) if (left.has(item)) hits += 1;
      if (hits > bestHits || (hits === bestHits && hits > 0 && bestKey !== null && key < bestKey)) {
        bestKey = key;
        bestHits = hits;
      }
    }
    if (bestHits === 0 || bestKey === null) break;
    chosen.push(bestKey);
    for (const item of sets.get(bestKey)) left.delete(item);
  }
  return chosen;
}

function siteOf(siteMap, file, line) {
  const list = siteMap?.get(file);
  if (!list?.length) return { file, line: line > 0 ? line : -line };
  let best = null;
  for (const site of list) {
    if (site.line <= line && line <= site.end && (!best || site.line >= best.line)) {
      best = site;
    }
  }
  return best ? { file, line: best.line } : { file, line: -line };
}

export function loadSiteMapForFiles(root, pkg, files) {
  const map = new Map();
  for (const file of files) {
    const full = join(root, pkg, file);
    if (!existsSync(full)) continue;
    const { sites } = findDeclarationSites(file, read(full));
    map.set(file, sites);
  }
  return map;
}

/**
 * Builds a merged kill matrix.
 * groups: [{ group, stryker: [reportObj], xkill: [xkillObj] }]
 */
export function buildKillMatrix({ groups, faultMeta = new Map(), siteMap = new Map() }) {
  const tests = new Map();
  const groupOf = new Map();
  const killers = new Map();
  const faults = new Map();

  for (const { group, stryker = [], xkill = [] } of groups) {
    for (const { tag, report } of stryker) {
      const idMap = new Map();
      for (const [file, info] of Object.entries(report.testFiles ?? {})) {
        for (const test of info.tests ?? []) {
          const key = testKey(file, test.name);
          idMap.set(test.id, key);
          groupOf.set(key, group);
          if (!tests.has(key)) {
            const line = test.location?.start?.line ?? 0;
            const site = siteOf(siteMap, file, line);
            tests.set(key, { file, name: test.name, line, siteFile: site.file, siteLine: site.line });
          }
        }
      }
      for (const [file, info] of Object.entries(report.files ?? {})) {
        for (const mutant of info.mutants ?? []) {
          if (IGNORED_MUTANT_STATUSES.has(mutant.status)) continue;
          const fid = `S:${tag}:${mutant.id}`;
          faults.set(fid, {
            set: 'S',
            group,
            status: mutant.status,
            cls: mutant.mutatorName,
            file,
            line: mutant.location?.start?.line ?? 0,
          });
          if (mutant.status === 'Killed') {
            const ks = killers.get(fid) ?? new Set();
            for (const tid of mutant.killedBy ?? []) {
              const mapped = idMap.get(tid);
              if (mapped) ks.add(mapped);
            }
            killers.set(fid, ks);
          }
        }
      }
    }

    for (const report of xkill) {
      for (const [id, entry] of Object.entries(report)) {
        if (id.startsWith('baseline:')) continue;
        const kind = id.startsWith('real:') ? 'H' : 'X';
        const fid = `${kind}:${id}`;
        const meta = faultMeta.get(id) ?? {};
        if (entry?.error) {
          faults.set(fid, { set: kind, group, status: 'Timeout', cls: meta.cls ?? '?', file: meta.file ?? null, line: meta.line ?? 0 });
          continue;
        }
        const ks = killers.get(fid) ?? new Set();
        for (const [file, name] of entry?.failed ?? []) {
          const key = testKey(file, name);
          if (tests.has(key)) ks.add(key);
        }
        for (const file of entry?.suite_err ?? []) {
          for (const [key, test] of tests) if (test.file === file) ks.add(key);
        }
        const killed = ks.size > 0 || Boolean(entry?.failed?.length);
        faults.set(fid, {
          set: kind,
          group,
          status: killed ? 'Killed' : 'Survived',
          cls: meta.cls ?? '?',
          file: meta.file ?? null,
          line: meta.line ?? 0,
        });
        killers.set(fid, ks);
      }
    }
  }

  function analyse(selectedGroups, kindSet) {
    const groupFilter = new Set(selectedGroups);
    const matchingFaults = [];
    const status = {};
    const universe = new Set();
    for (const [fid, info] of faults) {
      if (!groupFilter.has(info.group) || !kindSet.has(info.set)) continue;
      matchingFaults.push(fid);
      status[info.status] = (status[info.status] ?? 0) + 1;
      if (info.status === 'Killed' && (killers.get(fid)?.size ?? 0) > 0) universe.add(fid);
    }

    const matchingTests = [...tests.keys()].filter((key) => groupFilter.has(groupOf.get(key)));
    const caseKills = new Map(matchingTests.map((key) => [key, new Set()]));
    const siteKills = new Map();
    const fileKills = new Map();
    for (const key of matchingTests) {
      const t = tests.get(key);
      const sk = siteKey(t.siteFile, t.siteLine);
      if (!siteKills.has(sk)) siteKills.set(sk, new Set());
      if (!fileKills.has(t.file)) fileKills.set(t.file, new Set());
    }

    const uniqueCases = new Set();
    const uniqueSites = new Set();
    const killerCounts = [];
    for (const fid of universe) {
      const ks = killers.get(fid);
      killerCounts.push(ks.size);
      const siteSet = new Set();
      for (const tk of ks) {
        if (!caseKills.has(tk)) continue;
        caseKills.get(tk).add(fid);
        const t = tests.get(tk);
        const sk = siteKey(t.siteFile, t.siteLine);
        siteKills.get(sk).add(fid);
        fileKills.get(t.file).add(fid);
        siteSet.add(sk);
      }
      if (ks.size === 1) uniqueCases.add([...ks][0]);
      if (siteSet.size === 1) uniqueSites.add([...siteSet][0]);
    }
    killerCounts.sort((a, b) => a - b);

    const minCases = greedyCover(universe, caseKills);
    const minSites = greedyCover(universe, siteKills);
    const minFiles = greedyCover(universe, fileKills);
    const zeroKillCases = matchingTests.filter((key) => caseKills.get(key).size === 0);
    const zeroKillSites = [...siteKills.keys()].filter((key) => siteKills.get(key).size === 0);
    const meanKillers = killerCounts.length
      ? Number((killerCounts.reduce((a, b) => a + b, 0) / killerCounts.length).toFixed(2))
      : 0;

    return {
      summary: {
        faults: matchingFaults.length,
        status,
        universe: universe.size,
        cases: matchingTests.length,
        sites: siteKills.size,
        files: fileKills.size,
        zeroKillCases: zeroKillCases.length,
        zeroKillSites: zeroKillSites.length,
        uniqueKillCases: uniqueCases.size,
        uniqueKillSites: uniqueSites.size,
        minCases: minCases.length,
        minSites: minSites.length,
        minFiles: minFiles.length,
        meanKillers,
        medianKillers: killerCounts.length ? killerCounts[Math.floor(killerCounts.length / 2)] : 0,
        killedByOne: killerCounts.filter((n) => n === 1).length,
      },
      minCases,
      minSites,
      zeroKillCases,
      zeroKillSites,
      uniqueCases: [...uniqueCases],
      uniqueSites: [...uniqueSites],
    };
  }

  const allGroups = [...new Set([...faults.values()].map((f) => f.group))].sort();
  const sxh = analyse(allGroups, new Set(['S', 'X', 'H']));
  const byKind = {};
  for (const label of ['S', 'X', 'H', 'SX', 'SXH']) {
    byKind[label] = analyse(allGroups, new Set(label)).summary;
  }

  return {
    all: byKind,
    keep: {
      cases: sxh.minCases.map((key) => {
        const t = tests.get(key);
        return [t.file, t.name];
      }),
      sites: sxh.minSites.map((key) => {
        const sep = key.indexOf('\0');
        return [key.slice(0, sep), Number(key.slice(sep + 1))];
      }),
    },
    zeroKillCases: sxh.zeroKillCases.map((key) => {
      const t = tests.get(key);
      return [t.file, t.name];
    }),
    zeroKillSites: sxh.zeroKillSites.map((key) => {
      const sep = key.indexOf('\0');
      return [key.slice(0, sep), Number(key.slice(sep + 1))];
    }),
    uniqueKillCases: sxh.uniqueCases.map((key) => {
      const t = tests.get(key);
      return [t.file, t.name];
    }),
    uniqueKillSites: sxh.uniqueSites.map((key) => {
      const sep = key.indexOf('\0');
      return [key.slice(0, sep), Number(key.slice(sep + 1))];
    }),
  };
}

function main() {
  const { values } = parseArgs({
    options: {
      out: { type: 'string' },
      root: { type: 'string' },
      pkg: { type: 'string' },
      group: { type: 'string' },
      stryker: { type: 'string', multiple: true },
      xkill: { type: 'string', multiple: true },
      meta: { type: 'string', multiple: true },
    },
  });

  requireThat(values.out && (values.stryker?.length || values.xkill?.length),
    'Usage: node tooling/scripts/test-faults-matrix.mjs --out <matrix.json> [--root <dir>] [--pkg <dir>] [--group <name>] [--stryker <a.json,...>] [--xkill <x.json,...>] [--meta <faults.json,...>]');

  const strykerReports = (values.stryker ?? []).flatMap((item) => item.split(',')).filter(Boolean).map((path) => ({
    tag: basename(path, '.json'),
    report: JSON.parse(read(resolve(path))),
  }));
  const xkillReports = (values.xkill ?? []).flatMap((item) => item.split(',')).filter(Boolean).map((path) => JSON.parse(read(resolve(path))));
  const faultMeta = new Map();
  for (const path of (values.meta ?? []).flatMap((item) => item.split(',')).filter(Boolean)) {
    for (const item of JSON.parse(read(resolve(path)))) faultMeta.set(item.id, item);
  }

  let siteMap = new Map();
  if (values.root && values.pkg) {
    const testFiles = new Set();
    for (const { report } of strykerReports) {
      for (const file of Object.keys(report.testFiles ?? {})) testFiles.add(file);
    }
    siteMap = loadSiteMapForFiles(resolve(values.root), values.pkg, testFiles);
  }

  const matrix = buildKillMatrix({
    groups: [{ group: values.group ?? 'default', stryker: strykerReports, xkill: xkillReports }],
    faultMeta,
    siteMap,
  });

  const outPath = resolve(values.out);
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, JSON.stringify(matrix, null, 2) + '\n');
  console.log(JSON.stringify(matrix.all.SXH));
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) main();

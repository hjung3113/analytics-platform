#!/usr/bin/env node
// Advisory greedy cover reader for paired fault evidence (ap.fault-pair/v1).
// Never used as pass/fail proof — suggests candidate minimal covers at case, site, and file level.
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { FAULT_PAIR_SCHEMA, witnessCaseKey } from './test-faults-pair.mjs';
import { read, requireThat } from './test-proof-tree.mjs';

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

/** Builds an advisory kill matrix from one ap.fault-pair/v1 evidence record. */
export function buildAdvisoryMatrix(evidence, { side = 'base' } = {}) {
  requireThat(evidence && typeof evidence === 'object' && evidence.schema === FAULT_PAIR_SCHEMA,
    `Expected ${FAULT_PAIR_SCHEMA} evidence object`);
  requireThat(side === 'base' || side === 'candidate', `side must be "base" or "candidate", got ${side}`);

  const field = side === 'base' ? 'old' : 'new';
  const universe = new Set();
  const caseKills = new Map();
  const fileKills = new Map();
  const uniqueCases = new Set();
  const uncovered = [];
  const skipped = [];

  for (const fault of evidence.faults ?? []) {
    const [r1, r2] = fault.rounds ?? [];
    const s1 = r1?.[field];
    const s2 = r2?.[field];
    if (side === 'base' && (fault.oldSkipped === true || s1?.outcome === 'skipped' || s2?.outcome === 'skipped')) {
      skipped.push(fault.id);
      continue;
    }
    if (!s1 || !s2) continue;

    const caught1 = (s1.witnesses ?? []).length > 0;
    const caught2 = (s2.witnesses ?? []).length > 0;
    if (!caught1 && !caught2) continue;

    universe.add(fault.id);
    // Use witnesses that appear in both rounds for conservative cover suggestions.
    const w1 = new Set((s1.witnesses ?? []).map((w) => witnessCaseKey(w.project, w.file, w.name)));
    const consistent = (s2.witnesses ?? [])
      .map((w) => ({ project: w.project ?? '', file: w.file, name: w.name, key: witnessCaseKey(w.project, w.file, w.name) }))
      .filter((w) => w1.has(w.key));

    if (consistent.length === 0) {
      uncovered.push(fault.id);
      continue;
    }

    for (const w of consistent) {
      if (!caseKills.has(w.key)) caseKills.set(w.key, new Set());
      caseKills.get(w.key).add(fault.id);
      if (!fileKills.has(w.file)) fileKills.set(w.file, new Set());
      fileKills.get(w.file).add(fault.id);
    }
    if (consistent.length === 1) uniqueCases.add(consistent[0].key);
  }

  const complete = skipped.length === 0;
  const coverable = new Set([...universe].filter((id) => !uncovered.includes(id)));
  const minCases = greedyCover(coverable, caseKills);
  const minFiles = greedyCover(coverable, fileKills);
  const unpack = (k) => {
    const [project, file, name] = JSON.parse(k);
    return project ? { project, file, name } : { file, name };
  };

  return {
    advisory: true,
    side,
    summary: {
      faults: (evidence.faults ?? []).length,
      caught: universe.size,
      skipped: skipped.length,
      complete,
      uncovered: complete ? uncovered.length : null,
      killingCases: caseKills.size,
      killingFiles: fileKills.size,
      uniqueKillCases: complete ? uniqueCases.size : null,
      minCases: complete ? minCases.length : null,
      minFiles: complete ? minFiles.length : null,
    },
    keep: complete ? {
      cases: minCases.map(unpack),
      files: minFiles,
    } : null,
    uniqueKillCases: complete ? [...uniqueCases].map(unpack) : null,
    uncovered: complete ? uncovered : null,
    ...(complete ? {} : { skipped }),
  };
}

function main() {
  const { values } = parseArgs({
    options: {
      evidence: { type: 'string' },
      out: { type: 'string' },
      side: { type: 'string' },
    },
  });

  requireThat(values.evidence,
    'Usage: node tooling/scripts/test-faults-matrix.mjs --evidence <pair.json> [--side base|candidate] [--out <matrix.json>]');

  const evidence = JSON.parse(read(resolve(values.evidence)));
  const matrix = buildAdvisoryMatrix(evidence, { side: values.side ?? 'base' });

  if (values.out) {
    const outPath = resolve(values.out);
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, JSON.stringify(matrix, null, 2) + '\n');
  }
  const note = matrix.summary.complete ? '' : `, incomplete: ${matrix.summary.skipped} skipped`;
  console.log(`advisory matrix (${matrix.side}${note}): ${JSON.stringify(matrix.summary)}`);
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) main();

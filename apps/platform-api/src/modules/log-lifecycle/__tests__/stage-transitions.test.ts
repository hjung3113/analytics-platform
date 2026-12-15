import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { LEGAL_STAGE_PAIRS, STAGES, canSetStage, reopenTarget, type Stage } from '../domain/stage-transitions.js';

describe('canSetStage', () => {
  it.each([
    ['registered', 'kickoff'],
    ['kickoff', 'alpha'],
    ['alpha', 'beta'],
    ['registered', 'cancelled'],
    ['kickoff', 'cancelled'],
    ['alpha', 'cancelled'],
    ['beta', 'cancelled'],
  ] as const)('%s -> %s is ok', (from, to) => {
    expect(canSetStage(from, to)).toBe('ok');
  });

  it.each(['registered', 'kickoff', 'alpha', 'beta', 'completed', 'cancelled'] as const)('%s -> completed needs the Gate', (from) => {
    expect(canSetStage(from, 'completed')).toBe('gate_required');
  });

  it.each([
    ['registered', 'registered'],
    ['registered', 'alpha'],
    ['registered', 'beta'],
    ['kickoff', 'registered'],
    ['beta', 'alpha'],
    ['beta', 'beta'],
    ['cancelled', 'registered'],
    ['cancelled', 'cancelled'],
    ['completed', 'beta'],
    ['completed', 'cancelled'],
    ['alpha', 'unknown'],
    ['unknown', 'kickoff'],
  ] as const)('%s -> %s is illegal', (from, to) => {
    // Deliberately bypass the trusted-call type for the malformed input rows.
    expect(canSetStage(from as Stage, to as Stage)).toBe('illegal_transition');
  });
});

describe('reopenTarget', () => {
  it.each(['registered', 'kickoff', 'alpha', 'beta'] as const)('cancelled returns to the stage before the cancel (%s)', (before) => {
    expect(reopenTarget('cancelled', before)).toBe(before);
  });
  it('completed returns to beta', () => {
    expect(reopenTarget('completed', null)).toBe('beta');
  });
  it.each([
    ['cancelled', null],
    ['cancelled', 'completed'],
    ['cancelled', 'cancelled'],
    ['registered', 'alpha'],
    ['beta', null],
  ] as const)('%s with %s before is not reopenable', (from, before) => {
    expect(reopenTarget(from, before)).toBeNull();
  });
});

describe('LEGAL_STAGE_PAIRS vs the guard trigger SQL (drift)', () => {
  const dir = new URL('../../../../migrations/', import.meta.url);
  const journal = JSON.parse(readFileSync(new URL('meta/_journal.json', dir), 'utf8')) as { entries: { tag: string }[] };
  const definition = /\bCREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+log_lifecycle\.project_guard\s*\(/i;
  const file = journal.entries.map(({ tag }) => `${tag}.sql`)
    .findLast(name => definition.test(readFileSync(new URL(name, dir), 'utf8')));

  it('finds the migration', () => {
    expect(file).toBeDefined();
  });

  it('reads the guard that protects open Rounds', () => {
    expect(readFileSync(new URL(file as string, dir), 'utf8').includes('project_open_round_stage_guard'), file).toBe(true);
  });

  it('lists exactly the same from -> to pairs', () => {
    const sql = readFileSync(new URL(file as string, dir), 'utf8');
    const block = /-- LEGAL_STAGE_PAIRS begin\n([\s\S]*?)-- LEGAL_STAGE_PAIRS end/.exec(sql)?.[1] ?? '';
    const fromSql: Record<string, string[]> = {};
    for (const m of block.matchAll(/OLD\.stage = '(\w+)' AND NEW\.stage IN \(([^)]*)\)/g)) {
      fromSql[m[1] as string] = [...(m[2] as string).matchAll(/'(\w+)'/g)].map((x) => x[1] as string);
    }
    expect(Object.keys(fromSql).sort()).toEqual([...STAGES].filter((s) => LEGAL_STAGE_PAIRS[s].length > 0).sort());
    for (const stage of STAGES) expect(fromSql[stage], stage).toEqual([...LEGAL_STAGE_PAIRS[stage]]);
  });

  it('every pair the service can produce is in the table', () => {
    for (const from of STAGES) {
      for (const to of STAGES) {
        if (canSetStage(from, to) === 'ok') expect(LEGAL_STAGE_PAIRS[from]).toContain(to);
      }
    }
    for (const before of ['registered', 'kickoff', 'alpha', 'beta'] as const) {
      expect(LEGAL_STAGE_PAIRS.cancelled).toContain(reopenTarget('cancelled', before));
    }
    expect(LEGAL_STAGE_PAIRS.completed).toContain(reopenTarget('completed', null));
    expect(LEGAL_STAGE_PAIRS.beta).toContain('completed');
  });
});

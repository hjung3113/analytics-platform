import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { REPORTER_FACING_STATUSES, type ReporterFacingStatus } from '@ap/feature-shared/enums';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const migrationsDir = resolve(here, '../../../../migrations');

interface SeedRow {
  from: string;
  to: string;
  allowed: boolean;
  reason: string | null;
  tag: string;
}

const EXPECTED_ALLOWED: Record<ReporterFacingStatus, readonly ReporterFacingStatus[]> = {
  received: ['closed', 'reviewing'],
  reviewing: ['assigned', 'closed', 'progress'],
  assigned: ['closed', 'progress'],
  progress: ['closed', 'prep', 'resolved'],
  prep: ['closed', 'progress', 'resolved'],
  resolved: ['closed', 'reopened'],
  reopened: ['closed', 'progress', 'resolved'],
  closed: ['reopened'],
};

function readTransitionSeedsFromJournal(): SeedRow[] {
  const journal = JSON.parse(readFileSync(resolve(migrationsDir, 'meta/_journal.json'), 'utf8')) as {
    entries: Array<{ tag: string }>;
  };
  const rows: SeedRow[] = [];
  const tupleRe =
    /\(\s*'([a-z_]+)'\s*,\s*'([a-z_]+)'\s*,\s*(true|false)\s*,\s*(NULL|'((?:[^']|'')*)')\s*\)/g;
  for (const { tag } of journal.entries) {
    const rawSql = readFileSync(resolve(migrationsDir, `${tag}.sql`), 'utf8');
    if (!rawSql.includes('reporter_facing_status_transitions')) continue;
    const sql = rawSql.replace(/--[^\n]*/g, '');
    const insertBlocks = sql.match(
      /INSERT\s+INTO\s+"voc"\."reporter_facing_status_transitions"[\s\S]*?;/gi,
    );
    if (!insertBlocks) continue;
    for (const block of insertBlocks) {
      for (const match of block.matchAll(tupleRe)) {
        const [, from, to, allowedRaw, rawReason, quotedReason] = match;
        if (!from || !to || !allowedRaw || !rawReason) continue;
        rows.push({
          from,
          to,
          allowed: allowedRaw === 'true',
          reason: rawReason === 'NULL' ? null : (quotedReason ?? '').replace(/''/g, "'"),
          tag,
        });
      }
    }
  }
  return rows;
}

describe('voc.reporter_facing_status_transitions migration seeds (#4037 5-06)', () => {
  it.each([
    ['reviewing', '다시 처리 중인 건은 검토 중으로 되돌릴 수 없습니다.'],
    ['assigned', '다시 처리 중인 건은 담당자 배정 단계로 되돌릴 수 없습니다.'],
  ])('uses the reopened transition message for %s', (to, reason) => {
    const row = readTransitionSeedsFromJournal().find((row) => row.from === 'reopened' && row.to === to);
    expect(row?.reason).toBe(reason);
  });

  it('seeds every non-self status pair with a concrete forbidden_reason when disallowed and preserves allowed transitions', () => {
    const rows = readTransitionSeedsFromJournal();
    const seen = new Map<string, SeedRow>();
    const duplicates: string[] = [];

    for (const row of rows) {
      const key = `${row.from}->${row.to}`;
      if (seen.has(key)) duplicates.push(`${key} (${row.tag})`);
      seen.set(key, row);
      expect(row.from, `self-transition in ${row.tag}`).not.toBe(row.to);
      if (row.allowed) {
        expect(row.reason, `allowed row ${key} must have NULL reason`).toBeNull();
      } else {
        expect(row.reason?.trim().length ?? 0, `disallowed row ${key} must have a reason`).toBeGreaterThan(0);
      }
    }

    expect(duplicates).toEqual([]);

    const missing: string[] = [];
    for (const from of REPORTER_FACING_STATUSES) {
      const actualAllowed: string[] = [];
      for (const to of REPORTER_FACING_STATUSES) {
        if (from === to) continue;
        const row = seen.get(`${from}->${to}`);
        if (!row) {
          missing.push(`${from}->${to}`);
        } else if (row.allowed) {
          actualAllowed.push(to);
        }
      }
      expect(actualAllowed.sort(), `allowed transitions from ${from}`).toEqual([
        ...EXPECTED_ALLOWED[from],
      ]);
    }

    expect(missing).toEqual([]);
  });
});

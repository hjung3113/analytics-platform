// #3441 — Unit tests for post-bulk ANALYZE helper and bulk-path wiring (post-commit, best-effort, never per single-Item edit).

import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import type pg from 'pg';
import { describe, expect, it, vi } from 'vitest';

import type { Db } from '../../../db/client.js';
import type { PlatformActor } from '../../platform-port/permissions.js';
import { type ApplyContext, runApply } from '../import-apply-service.js';
import { type AnalyzeLog, analyzeSearchTables } from '../repositories/search-analyze.js';
import { backfillStep, drainBatch, switchGeneration } from '../repositories/search-index.js';
import { backfillAll } from '../search-index-jobs.js';

const dialect = new PgDialect();
const WS = '11111111-1111-4111-8111-111111111111';
const ACTOR = '22222222-2222-4222-8222-222222222222';
const JOB = '33333333-3333-4333-8333-333333333333';
const ITEM = '44444444-4444-4444-8444-444444444444';

interface RecordedCall {
  sql: string;
  inTx: boolean;
}

const analyzes = (calls: readonly RecordedCall[]) => calls.filter((c) => c.sql.includes('knowledge.analyze_search_tables'));

function makeFakeDb(responder: (sql: string, inTx: boolean) => { rows?: Record<string, unknown>[]; rowCount?: number } | Error) {
  const calls: RecordedCall[] = [];
  const run = (inTx: boolean) => async (query: SQL) => {
    const text = dialect.sqlToQuery(query).sql;
    calls.push({ sql: text, inTx });
    const out = responder(text, inTx);
    if (out instanceof Error) throw out;
    return { rows: out.rows ?? [], rowCount: out.rowCount ?? (out.rows?.length ?? 0) };
  };
  const txHandle = { execute: run(true), transaction: async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => fn(txHandle) };
  const db = { execute: run(false), transaction: async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => fn(txHandle) } as unknown as Db;
  return { db, calls };
}

function makeFakeApplyPool(opts: { appliedCount: number; analyzeError?: Error }) {
  const calls: RecordedCall[] = [];
  let inTx = false;
  const nowIso = new Date().toISOString();
  const jobArrayRow = [JOB, WS, 'model', 'models.csv', 100, 'csv', '0'.repeat(64), ['code', 'name'], null, 'applying', 1, 'sealed-hash', null, 1, 1, 2, nowIso, ACTOR, nowIso, ACTOR];
  const client = {
    query: async (arg: string | { text: string; rowMode?: string }) => {
      const text = typeof arg === 'string' ? arg : arg.text;
      const lower = text.trim().toLowerCase();
      if (lower === 'begin') {
        inTx = true;
        calls.push({ sql: text, inTx });
        return { rows: [], rowCount: 0 };
      }
      if (lower === 'commit' || lower === 'rollback') {
        calls.push({ sql: text, inTx });
        inTx = false;
        return { rows: [], rowCount: 0 };
      }
      calls.push({ sql: text, inTx });
      if (lower.includes('pg_try_advisory_lock')) return { rows: [{ ok: true }], rowCount: 1 };
      if (lower.includes('knowledge.analyze_search_tables')) {
        if (opts.analyzeError) throw opts.analyzeError;
        return { rows: [], rowCount: 0 };
      }
      if (lower.includes('from "knowledge"."catalog_import_job"')) return { rows: [jobArrayRow], rowCount: 1 };
      if (lower.includes('group by "knowledge"."catalog_import_row"."apply_status"')) {
        const rows = opts.appliedCount > 0 ? [['applied', opts.appliedCount]] : [['skipped', 2]];
        return { rows, rowCount: rows.length };
      }
      if (lower.includes('count(*)::int') && lower.includes('catalog_import_row')) return { rows: [[0]], rowCount: 1 };
      return { rows: [], rowCount: 0 };
    },
    release: vi.fn(),
  };
  return { pool: { connect: async () => client } as unknown as pg.Pool, calls };
}

describe('analyzeSearchTables helper (#3441)', () => {
  it('executes SELECT knowledge.analyze_search_tables() and returns true', async () => {
    const { db, calls } = makeFakeDb(() => ({ rows: [] }));
    const warn = vi.fn();
    await expect(analyzeSearchTables(db, 'import_apply', { warn })).resolves.toBe(true);
    expect(calls).toEqual([{ sql: 'SELECT knowledge.analyze_search_tables()', inTx: false }]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('swallows errors, logs bounded errorFields without message/stack, and returns false', async () => {
    const err = Object.assign(new Error('sensitive postgres://user:secret@host/db detail'), { code: '55P03' });
    const { db } = makeFakeDb(() => err);
    const warn = vi.fn();
    await expect(analyzeSearchTables(db, 'search_backfill', { warn })).resolves.toBe(false);
    expect(warn).toHaveBeenCalledWith('knowledge.analyze_search_tables failed', { source: 'search_backfill', err_name: 'Error', err_code: '55P03' });
    expect(JSON.stringify(warn.mock.calls)).not.toContain('secret');
  });
});

describe('import apply post-commit ANALYZE wiring (#3441)', () => {
  const makeCtx = (pool: pg.Pool, warn: AnalyzeLog['warn']): ApplyContext => ({
    db: {} as Db,
    pool,
    actor: { workspace_id: WS, actor_id: ACTOR } as unknown as PlatformActor,
    authorize: async () => true,
    config: { budgetMs: 15_000 },
    log: { warn },
  });

  it('calls knowledge.analyze_search_tables() after finish commits when applied > 0, and skips when applied = 0', async () => {
    const withWrites = makeFakeApplyPool({ appliedCount: 5 });
    expect((await runApply(makeCtx(withWrites.pool, vi.fn()), JOB, 1)).kind).toBe('ok');
    expect(analyzes(withWrites.calls)).toEqual([{ sql: 'SELECT knowledge.analyze_search_tables()', inTx: false }]);
    const finishIdx = withWrites.calls.findIndex((c) => c.sql.includes('update "knowledge"."catalog_import_job"'));
    const analyzeIdx = withWrites.calls.findIndex((c) => c.sql.includes('knowledge.analyze_search_tables'));
    expect(finishIdx).toBeGreaterThanOrEqual(0);
    expect(analyzeIdx).toBeGreaterThan(finishIdx);

    const noWrites = makeFakeApplyPool({ appliedCount: 0 });
    expect((await runApply(makeCtx(noWrites.pool, vi.fn()), JOB, 1)).kind).toBe('ok');
    expect(analyzes(noWrites.calls)).toEqual([]);
  });

  it('does not fail the import apply when ANALYZE throws', async () => {
    const { pool } = makeFakeApplyPool({ appliedCount: 3, analyzeError: Object.assign(new Error('lock timeout'), { code: '55P03' }) });
    const warn = vi.fn();
    expect((await runApply(makeCtx(pool, warn), JOB, 1)).kind).toBe('ok');
    expect(warn).toHaveBeenCalledWith('knowledge.analyze_search_tables failed', { source: 'import_apply', err_name: 'Error', err_code: '55P03' });
  });
});

describe('search backfill / generation post-commit ANALYZE wiring (#3441)', () => {
  it.each([
    ['completes a finished backfill', 'reindex', true, 1],
    ['stays mid-backfill with open reindex rows', 'reindex', false, 0],
    ['processes a single-Item published notification', 'published', true, 0],
    ['processes a single-Item archived notification', 'archived', true, 0],
    ['processes a single-Item access_changed notification', 'access_changed', true, 0],
  ] as const)('drainBatch (%s) invokes ANALYZE %i time(s)', async (_label, reason, ready, expectedCalls) => {
    const { db, calls } = makeFakeDb((sqlText) => {
      if (sqlText.includes('UPDATE knowledge.search_outbox o SET state')) {
        return { rows: [{ outbox_id: 1, workspace_id: WS, item_id: ITEM, attempt_count: 0, reason }] };
      }
      if (sqlText.includes('AS ready')) return { rows: [{ ready }] };
      return { rows: [] };
    });
    expect((await drainBatch(db, { apply: async () => undefined })).done).toBe(1);
    const hits = analyzes(calls);
    expect(hits).toHaveLength(expectedCalls);
    for (const hit of hits) expect(hit.inTx).toBe(false);
  });

  it('backfillStep calls ANALYZE after commit when the trailing empty page closes an already-drained exact-multiple backfill', async () => {
    const { db, calls } = makeFakeDb((sqlText) => {
      if (sqlText.includes('FROM knowledge.search_index_pointer')) return { rows: [{ active_generation: 1, building_generation: null, previous_generation: null, previous_retired_at: null }] };
      if (sqlText.includes('SELECT count(*)::int AS n FROM knowledge.knowledge_item')) return { rows: [{ n: 2 }] };
      if (sqlText.includes('FROM knowledge.search_backfill_progress WHERE workspace_id')) return { rows: [{ state: 'running', last_item_id: ITEM, done_count: 2 }] };
      if (sqlText.includes('SELECT id FROM knowledge.knowledge_item')) return { rows: [] };
      if (sqlText.includes('AS ready')) return { rows: [{ ready: true }] };
      return { rows: [] };
    });
    expect(await backfillStep(db, WS, 2)).toEqual({ state: 'done', enqueued: 0 });
    expect(analyzes(calls)).toEqual([{ sql: 'SELECT knowledge.analyze_search_tables()', inTx: false }]);
  });

  it('switchGeneration calls ANALYZE after commit on success, never on refusal', async () => {
    const ok = makeFakeDb((sqlText) => {
      if (sqlText.includes('FROM knowledge.search_index_pointer')) return { rows: [{ active_generation: 1, building_generation: 2, previous_generation: null, previous_retired_at: null }] };
      if (sqlText.includes('FROM knowledge.search_backfill_progress')) return { rows: [{ state: 'done', generation: 2 }] };
      if (sqlText.includes('FROM knowledge.search_outbox')) return { rows: [{ n: 0 }] };
      if (sqlText.includes('FROM knowledge.search_document') || sqlText.includes('FROM knowledge.knowledge_item')) return { rows: [{ n: 10 }] };
      return { rows: [] };
    });
    expect((await switchGeneration(ok.db, WS)).ok).toBe(true);
    expect(analyzes(ok.calls)).toEqual([{ sql: 'SELECT knowledge.analyze_search_tables()', inTx: false }]);

    const refused = makeFakeDb((sqlText) =>
      sqlText.includes('FROM knowledge.search_index_pointer') ? { rows: [{ active_generation: 1, building_generation: null, previous_generation: null, previous_retired_at: null }] } : { rows: [] },
    );
    expect(await switchGeneration(refused.db, WS)).toEqual({ ok: false, reason: 'not_building' });
    expect(analyzes(refused.calls)).toEqual([]);
  });

  it('backfillAll calls ANALYZE after commit only when retired generations are purged', async () => {
    const makeAllDb = (purged: number) =>
      makeFakeDb((sqlText) => {
        if (sqlText.includes('FROM core.workspaces')) return { rows: [{ id: WS }] };
        if (sqlText.includes('FROM knowledge.search_index_pointer')) return { rows: [{ active_generation: 2, building_generation: null, previous_generation: 1, previous_retired_at: null }] };
        if (sqlText.includes('FROM knowledge.knowledge_item')) return { rows: [{ n: 0 }] };
        if (sqlText.includes('FROM knowledge.search_backfill_progress')) return { rows: [{ state: 'done', last_item_id: null, done_count: 0 }] };
        if (sqlText.includes('DELETE FROM knowledge.search_document')) return { rows: [], rowCount: purged };
        return { rows: [] };
      });
    const withPurge = makeAllDb(50);
    await backfillAll(withPurge.db);
    expect(analyzes(withPurge.calls)).toEqual([{ sql: 'SELECT knowledge.analyze_search_tables()', inTx: false }]);
    const withoutPurge = makeAllDb(0);
    await backfillAll(withoutPurge.db);
    expect(analyzes(withoutPurge.calls)).toEqual([]);
  });
});

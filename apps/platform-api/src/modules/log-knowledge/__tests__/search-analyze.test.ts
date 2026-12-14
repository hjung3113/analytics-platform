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
const maintenanceCall = { sql: 'SELECT knowledge.analyze_search_tables()', inTx: true };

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

function makeFakeApplyPool(opts: { appliedCount: number; applyPass?: number; currentPassApplied?: number; analyzeError?: Error }) {
  const calls: RecordedCall[] = [];
  let inTx = false;
  const nowIso = new Date().toISOString();
  const jobArrayRow = [JOB, WS, 'model', 'models.csv', 100, 'csv', '0'.repeat(64), ['code', 'name'], null, 'applying', 1, 'sealed-hash', null, opts.applyPass ?? 1, 1, 2, nowIso, ACTOR, nowIso, ACTOR];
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
      if (lower.includes('from "core"."actors"')) return { rows: [['admin']], rowCount: 1 };
      if (lower.includes('from "knowledge"."catalog_import_job"')) return { rows: [jobArrayRow], rowCount: 1 };
      if (lower.includes('group by "knowledge"."catalog_import_row"."apply_status"')) {
        const rows = opts.appliedCount > 0 ? [['applied', opts.appliedCount]] : [['skipped', 2]];
        return { rows, rowCount: rows.length };
      }
      if (lower.includes('select "row_no"') && lower.includes('"apply_status" =') && lower.includes('"apply_pass" =')) {
        const rows = (opts.currentPassApplied ?? opts.appliedCount) > 0 ? [[1]] : [];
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
  it('sets a transaction-local statement budget before ANALYZE and returns true', async () => {
    const { db, calls } = makeFakeDb(() => ({ rows: [] }));
    const warn = vi.fn();
    await expect(analyzeSearchTables(db, { source: 'import_apply', log: { warn } })).resolves.toBe(true);
    expect(calls).toEqual([{ sql: "SET LOCAL statement_timeout = '1s'", inTx: true }, maintenanceCall]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('swallows errors, logs bounded errorFields without message/stack, and returns false', async () => {
    const err = Object.assign(new Error('sensitive postgres://user:secret@host/db detail'), { code: '55P03' });
    const { db } = makeFakeDb(() => err);
    const warn = vi.fn();
    await expect(analyzeSearchTables(db, { source: 'search_backfill', log: { warn } })).resolves.toBe(false);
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
    tokenIsActive: async () => true,
    config: { budgetMs: 15_000 },
    log: { warn },
  });

  // Refresh planner statistics after commit so slow or failed ANALYZE cannot undo an import.
  it('calls knowledge.analyze_search_tables() after finish commits when applied > 0, and skips when applied = 0', async () => {
    const withWrites = makeFakeApplyPool({ appliedCount: 5 });
    expect((await runApply(makeCtx(withWrites.pool, vi.fn()), JOB, 1)).kind).toBe('ok');
    expect(analyzes(withWrites.calls)).toEqual([maintenanceCall]);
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

  it('skips ANALYZE when the retry pass applied nothing despite earlier applied rows', async () => {
    const { pool, calls } = makeFakeApplyPool({ appliedCount: 3, applyPass: 2, currentPassApplied: 0 });
    expect(await runApply(makeCtx(pool, vi.fn()), JOB, 1)).toMatchObject({ kind: 'ok', progress: { counts: { applied: 3 } } });
    expect(analyzes(calls)).toEqual([]);
  });
});

describe('search backfill / generation post-commit ANALYZE wiring (#3441)', () => {
  it.each(['drainBatch', 'backfillStep'] as const)('keeps the committed %s result when only the completion query fails', async (operation) => {
    const { db, calls } = makeFakeDb((text) => {
      if (text.includes('UPDATE knowledge.search_outbox o SET state')) {
        return { rows: [{ outbox_id: 1, workspace_id: WS, item_id: ITEM, attempt_count: 0, reason: 'reindex', backfill_generation: 1 }] };
      }
      if (text.includes('FROM knowledge.search_index_pointer')) return { rows: [{ active_generation: 1 }] };
      if (text.includes('FROM knowledge.search_backfill_progress WHERE workspace_id')) return { rows: [{ state: 'running', done_count: 2, generation: 1 }] };
      if (text.includes('AS ready')) return Object.assign(new Error('query cancelled'), { code: '57014' });
      return { rows: [] };
    });
    const warn = vi.fn();
    if (operation === 'drainBatch') {
      await expect(drainBatch(db, { apply: async () => undefined, log: { warn } })).resolves.toEqual({ claimed: 1, done: 1, failed: 0, dead: 0 });
    } else {
      await expect(backfillStep(db, WS, 2, { warn })).resolves.toEqual({ state: 'done', enqueued: 0 });
    }
    const check = calls.findIndex((call) => call.sql.includes('AS ready'));
    expect(calls[check - 1]).toEqual({ sql: "SET LOCAL statement_timeout = '1s'", inTx: true });
    expect(calls[check]?.inTx).toBe(true);
    expect(warn).toHaveBeenCalledWith('knowledge.analyze_search_tables failed', { source: 'search_backfill', err_name: 'Error', err_code: '57014' });
    expect(analyzes(calls)).toEqual([]);
  });
  it.each([
    ['completes a finished backfill', 'reindex', 1, true, 1],
    ['stays mid-backfill with open backfill rows', 'reindex', 1, false, 0],
    ['completes a backfill merged into a published notification', 'published', 1, true, 1],
    ['processes a single-Item ops requeue', 'reindex', null, true, 0],
    ['processes a single-Item published notification', 'published', null, true, 0],
    ['processes a single-Item archived notification', 'archived', null, true, 0],
    ['processes a single-Item access_changed notification', 'access_changed', null, true, 0],
  ] as const)('drainBatch %s', async (_label, reason, backfill_generation, ready, expectedCalls) => {
    const { db, calls } = makeFakeDb((sqlText) => {
      if (sqlText.includes('UPDATE knowledge.search_outbox o SET state')) {
        return { rows: [{ outbox_id: 1, workspace_id: WS, item_id: ITEM, attempt_count: 0, reason, backfill_generation }] };
      }
      if (sqlText.includes('AS ready')) return { rows: [{ ready }] };
      return { rows: [] };
    });
    expect((await drainBatch(db, { apply: async () => undefined })).done).toBe(1);
    expect(analyzes(calls)).toEqual(Array.from({ length: expectedCalls }, () => maintenanceCall));
  });

  it('backfillStep calls ANALYZE after commit when the trailing empty page closes an already-drained exact-multiple backfill', async () => {
    const { db, calls } = makeFakeDb((sqlText) => {
      if (sqlText.includes('FROM knowledge.search_index_pointer')) return { rows: [{ active_generation: 1, building_generation: null, previous_generation: null, previous_retired_at: null }] };
      if (sqlText.includes('SELECT count(*)::int AS n FROM knowledge.knowledge_item')) return { rows: [{ n: 2 }] };
      if (sqlText.includes('FROM knowledge.search_backfill_progress WHERE workspace_id')) return { rows: [{ state: 'running', last_item_id: ITEM, done_count: 2, generation: 1 }] };
      if (sqlText.includes('SELECT id FROM knowledge.knowledge_item')) return { rows: [] };
      if (sqlText.includes('AS ready')) return { rows: [{ ready: true }] };
      return { rows: [] };
    });
    expect(await backfillStep(db, WS, 2)).toEqual({ state: 'done', enqueued: 0 });
    expect(analyzes(calls)).toEqual([maintenanceCall]);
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
    expect(analyzes(ok.calls)).toEqual([maintenanceCall]);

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
    expect(analyzes(withPurge.calls)).toEqual([maintenanceCall]);
    const withoutPurge = makeAllDb(0);
    await backfillAll(withoutPurge.db);
    expect(analyzes(withoutPurge.calls)).toEqual([]);
  });

  it('backfillAll refreshes statistics for an earlier purge and propagates a later workspace failure', async () => {
    const failure = new Error('second workspace failed');
    let purged = false;
    const { db, calls } = makeFakeDb((text) => {
      if (text.includes('FROM core.workspaces')) return { rows: [{ id: WS }, { id: ITEM }] };
      if (text.includes('FROM knowledge.search_index_pointer')) {
        return purged ? failure : { rows: [{ active_generation: 2, building_generation: null, previous_generation: 1 }] };
      }
      if (text.includes('FROM knowledge.search_backfill_progress')) return { rows: [{ state: 'done' }] };
      if (text.includes('DELETE FROM knowledge.search_document')) {
        purged = true;
        return { rowCount: 50 };
      }
      return { rows: [] };
    });
    await expect(backfillAll(db)).rejects.toBe(failure);
    expect(analyzes(calls)).toEqual([maintenanceCall]);
  });
});

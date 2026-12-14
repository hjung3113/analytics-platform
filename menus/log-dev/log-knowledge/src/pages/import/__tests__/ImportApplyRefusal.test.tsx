// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { stubCompactTableGeometry } from '@ap/components/testing';
import { testAdapter, testSession } from '@ap/kernel/testing';
import type { ActionResponse, ActionResult, ApiResponse, MenuAction, MenuQuery } from '@ap/contracts';
import { CATALOG_MANAGE_PERMISSION, type ImportApplyCounts, type ImportApplyResult, type ImportRowView } from '../../../endpoints';
import { catalogMessages, importMessages } from '../../../messages';
import { ImportWizard } from '../ImportWizard';
import { clearDraft, readDraft } from '../importDraft';
import { applyEndText, runApplyLoop } from '../importModel';
import { knowledgeRegistry, mountWith } from '../../test-support';

const registry = knowledgeRegistry(['knowledge:catalog-manage'], {
  description: { ko: '목적', en: 'Purpose' },
  homeMenuId: 'log-knowledge-catalog',
  permission: CATALOG_MANAGE_PERMISSION,
});
const session = testSession(['knowledge:catalog-manage', 'platform:view'], {
  user: { id: 'admin', name: 'admin', title: { ko: '관리자', en: 'Admin' } },
});
const ok = (data: unknown): ApiResponse<never> => ({ outcome: 'ok', data, assessments: [], trust: null, correlationId: 'test' }) as ApiResponse<never>;
const answer = (over: Partial<ActionResponse<unknown>>): ActionResponse<never> =>
  ({ outcome: 'ok', data: null, version: null, fieldErrors: [], replayed: false, correlationId: 'test', ...over }) as ActionResponse<never>;

const emptyCounts: ImportApplyCounts = { applied: 0, unchanged: 0, skipped: 0, excluded: 0, unresolved: 0, conflict: 0, failed: 0, remaining: 0 };
const row = (rowNo: number, appliedStatus: ImportRowView['applyStatus']): ImportRowView => ({
  rowNo,
  raw: { 설비사명: `M${rowNo}`, 공정명: '', 모델명: `Model ${rowNo}` },
  normalized: null,
  errors: [],
  planState: 'new',
  targetId: null,
  targetVersion: null,
  resolution: null,
  mapTargetId: null,
  applyStatus: appliedStatus,
  applyError: null,
  resultTargetId: null,
  creates: null,
});

describe('runApplyLoop action-level refusals (#4191 addition)', () => {
  it.each([
    ['forbidden', 'forbidden', catalogMessages.forbidden.ko],
    ['not_found', 'not_found', importMessages.applyJobNotFound.ko],
  ] as const)('stops immediately on action-level %s after partial progress without retrying', async (outcome, expectedKind, expectedText) => {
    const retry = vi.fn(async (): Promise<ActionResult<ImportApplyResult>> => ({
      outcome: 'ok',
      data: { outcome: 'progress', jobId: 'j', status: 'completed', planVersion: 2, remaining: 0, counts: { ...emptyCounts, applied: 2, remaining: 0 } },
      version: null, fieldErrors: [], replayed: false, correlationId: 'c',
    }));
    const step = vi.fn<(_: number) => Promise<ActionResult<ImportApplyResult>>>()
      .mockResolvedValueOnce({
        outcome: 'ok',
        data: { outcome: 'progress', jobId: 'j', status: 'applying', planVersion: 2, remaining: 1, counts: { ...emptyCounts, applied: 1, remaining: 1 } },
        version: null, fieldErrors: [], replayed: false, correlationId: 'c',
      })
      .mockResolvedValueOnce({ outcome, data: null, version: null, fieldErrors: [], replayed: false, correlationId: 'c', retry } as ActionResult<ImportApplyResult>);
    const seen: number[] = [];

    const end = await runApplyLoop({ step, planVersion: 1, onProgress: p => seen.push(p.remaining), wait: async () => undefined });

    expect(end).toEqual({ kind: expectedKind });
    expect(step).toHaveBeenCalledTimes(2);
    expect(retry).not.toHaveBeenCalled();
    expect(seen).toEqual([1]);
    expect(applyEndText(end as Exclude<typeof end, { kind: 'done' | 'aborted' }>, 'ko')).toBe(expectedText);
  });

  it('still retries action-level error up to RETRY_LIMIT and returns failed', async () => {
    const retry = vi.fn(async (): Promise<ActionResult<ImportApplyResult>> => ({
      outcome: 'error', data: null, version: null, fieldErrors: [], replayed: false, correlationId: 'c', retry: () => retry(),
    }));
    const step = vi.fn(async (): Promise<ActionResult<ImportApplyResult>> => ({
      outcome: 'error', data: null, version: null, fieldErrors: [], replayed: false, correlationId: 'c', retry,
    }));

    const end = await runApplyLoop({ step, planVersion: 1, wait: async () => undefined });

    expect(end).toEqual({ kind: 'failed' });
    expect(step).toHaveBeenCalledTimes(1);
    expect(retry).toHaveBeenCalledTimes(2);
  });
});

let applyCalls = 0;
let firstApplyApplied = false;
let failDetailAfterRefusal = false;
let detailAfterRefusalFailed = false;
let nextApplyRefusal: 'forbidden' | 'not_found' | 'error' = 'forbidden';
let applyImmediateRefusal = false;
let calls: MenuAction[] = [];
let restoreGeometry: () => void;

const adapter = testAdapter({
  session: () => session,
  menuQuery: async (req: MenuQuery) => {
    if (req.endpoint === 'logKnowledge.importDetail') {
      if (detailAfterRefusalFailed) {
        return { outcome: 'error', data: null, assessments: [], trust: null, correlationId: 'test' } as unknown as ApiResponse<never>;
      }
      const counts: ImportApplyCounts = firstApplyApplied
        ? { ...emptyCounts, applied: 1, remaining: 1 }
        : { ...emptyCounts, remaining: 2 };
      return ok({
        job: { id: 'job-1', status: firstApplyApplied ? 'applying' : 'validated', planVersion: 1, rowVersion: 1, mapping: null, headers: [] },
        rows: [row(1, firstApplyApplied ? 'applied' : null), row(2, null)],
        total: 2,
        applyCounts: counts,
      });
    }
    return ok({ rows: [], total: 0 });
  },
  menuAction: async (req: MenuAction) => {
    calls.push(req);
    if (req.action === 'logKnowledge.importPaste') return answer({ data: { jobId: 'job-1', rowCount: 2, status: 'mapped' } });
    if (req.action === 'logKnowledge.importValidate') return answer({ data: { jobId: 'job-1', status: 'validated', planVersion: 1 }, version: '1' });
    if (req.action === 'logKnowledge.importApply') {
      applyCalls += 1;
      if (!applyImmediateRefusal && applyCalls === 1) {
        firstApplyApplied = true;
        return answer({
          data: { outcome: 'progress', jobId: 'job-1', status: 'applying', planVersion: 1, remaining: 1, counts: { ...emptyCounts, applied: 1, remaining: 1 } },
        });
      }
      if (failDetailAfterRefusal) detailAfterRefusalFailed = true;
      return answer({ outcome: nextApplyRefusal });
    }
    return answer({});
  },
});

const slow = { timeout: 8000 };
vi.setConfig({ testTimeout: 30000 });

beforeEach(() => {
  applyCalls = 0;
  firstApplyApplied = false;
  failDetailAfterRefusal = false;
  detailAfterRefusalFailed = false;
  nextApplyRefusal = 'forbidden';
  applyImmediateRefusal = false;
  calls = [];
  clearDraft();
  restoreGeometry = stubCompactTableGeometry();
});

afterEach(() => {
  cleanup();
  restoreGeometry();
});

async function runToApplyStep(onExit = vi.fn()) {
  window.history.replaceState(null, '', '/log/knowledge/catalog?v=1&tab=model');
  mountWith({ registry, adapter, ui: <ImportWizard onExit={onExit} /> });
  const maker = await screen.findByRole<HTMLInputElement>('textbox', { name: '1 · 설비사명' }, slow);
  const model = screen.getByRole<HTMLInputElement>('textbox', { name: '1 · 모델명' });
  fireEvent.change(maker, { target: { value: 'M1' } });
  fireEvent.change(model, { target: { value: 'Model 1' } });
  fireEvent.click(screen.getByRole('button', { name: '검사' }));
  return { onExit, applyButton: await screen.findByRole('button', { name: '적용' }, slow) };
}

function readSummaryCounts() {
  const dl = document.querySelector('dl');
  if (!dl) return new Map<string, string>();
  const map = new Map<string, string>();
  for (const dt of dl.querySelectorAll('dt')) {
    const dd = dt.nextElementSibling;
    map.set(dt.textContent ?? '', dd?.textContent ?? '');
  }
  return map;
}

describe('ImportWizard apply-loop refusal handling (#4191 addition)', () => {
  it.each([
    ['forbidden', catalogMessages.forbidden.ko, false],
    ['not_found', importMessages.applyJobNotFound.ko, false],
    ['not_found', importMessages.applyJobNotFound.ko, true],
  ] as const)('stops on action-level %s (%s, detailFail=%s) after partial apply, shows true applied & remaining counts, and invites no retry/continue', async (outcome, expectedText, detailFails) => {
    nextApplyRefusal = outcome;
    failDetailAfterRefusal = detailFails;
    const { onExit, applyButton } = await runToApplyStep();

    fireEvent.click(applyButton);

    expect(await screen.findByText(expectedText, {}, slow)).toBeTruthy();
    expect(applyCalls).toBe(2);
    expect(calls.filter(c => c.action === 'logKnowledge.importApply')).toHaveLength(2);

    const summary = readSummaryCounts();
    expect(summary.get(importMessages.applied.ko)).toBe('1');
    expect(summary.get(importMessages.remaining.ko)).toBe('1');

    expect(screen.queryByRole('button', { name: importMessages.applyAgain.ko })).toBeNull();
    expect(screen.queryByRole('button', { name: importMessages.retryFailed.ko })).toBeNull();
    expect(screen.queryByRole('button', { name: importMessages.keepGoing.ko })).toBeNull();
    expect(screen.queryByRole('button', { name: importMessages.resume.ko })).toBeNull();
    expect(screen.queryByText(importMessages.applyNoResponse.ko)).toBeNull();

    expect(screen.getByRole('button', { name: importMessages.backToCatalog.ko })).toBeTruthy();
    await waitFor(() => expect(readDraft({ adapter, session, revision: 0, scopeId: null })).toBeNull(), slow);

    fireEvent.click(screen.getByRole('button', { name: importMessages.backToList.ko }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(onExit).toHaveBeenCalledWith(true);
  });

  it('stops on immediate action-level forbidden with 0 rows applied and offers no retry/continue', async () => {
    nextApplyRefusal = 'forbidden';
    applyImmediateRefusal = true;
    const { applyButton } = await runToApplyStep();

    fireEvent.click(applyButton);

    expect(await screen.findByText(catalogMessages.forbidden.ko, {}, slow)).toBeTruthy();
    expect(applyCalls).toBe(1);
    expect(screen.queryByRole('button', { name: importMessages.applyAgain.ko })).toBeNull();
    expect(screen.queryByRole('button', { name: importMessages.keepGoing.ko })).toBeNull();
    expect(screen.queryByText(importMessages.applyNoResponse.ko)).toBeNull();
    expect(screen.getByRole('button', { name: importMessages.backToCatalog.ko })).toBeTruthy();
  });

  it('keeps action-level error behavior unchanged (shows applyNoResponse and applyAgain)', async () => {
    nextApplyRefusal = 'error';
    applyImmediateRefusal = true;
    const { applyButton } = await runToApplyStep();

    fireEvent.click(applyButton);

    expect(await screen.findByText(importMessages.applyNoResponse.ko, {}, slow)).toBeTruthy();
    expect(screen.getByRole('button', { name: importMessages.applyAgain.ko })).toBeTruthy();
  });
});

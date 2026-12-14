// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { stubCompactTableGeometry } from '@ap/components/testing';
import { testAdapter, testSession } from '@ap/kernel/testing';
import type { ActionResponse, ApiResponse, MenuAction, MenuQuery } from '@ap/contracts';
import { CATALOG_MANAGE_PERMISSION, type ImportApplyCounts, type ImportJobStatus, type ImportRowView } from '../../../endpoints';
import { catalogMessages, importMessages } from '../../../messages';
import { ImportWizard } from '../ImportWizard';
import { clearDraft, readDraft, writeDraft } from '../importDraft';
import { applyEndText } from '../importModel';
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
const row = (rowNo: number, applyStatus: ImportRowView['applyStatus'] = null): ImportRowView => ({
  rowNo,
  raw: { 설비사명: `M${rowNo}`, 공정명: '', 모델명: `Model ${rowNo}` },
  normalized: null,
  errors: [],
  planState: 'new',
  targetId: null,
  targetVersion: null,
  resolution: null,
  mapTargetId: null,
  applyStatus,
  applyError: null,
  resultTargetId: null,
  creates: null,
});

type ServerState = {
  status: ImportJobStatus;
  counts: ImportApplyCounts;
  rows: ImportRowView[];
  detailOverride: ((req: MenuQuery) => ApiResponse<never> | null) | null;
  applyOverride: ((callIndex: number, req: MenuAction) => ActionResponse<never> | null) | null;
  cancelOverride: ((req: MenuAction) => ActionResponse<never> | null) | null;
};

let state: ServerState;
let applyCalls: number;
let actions: MenuAction[];
let restoreGeometry: () => void;

const adapter = testAdapter({
  session: () => session,
  menuQuery: async (req: MenuQuery) => {
    if (req.endpoint === 'logKnowledge.importDetail') {
      const custom = state.detailOverride?.(req);
      if (custom) return custom;
      return ok({
        job: { id: 'job-1', status: state.status, planVersion: 1, rowVersion: 1, mapping: null, headers: [] },
        rows: state.rows,
        total: state.rows.length,
        applyCounts: state.counts,
      });
    }
    return ok({ rows: [], total: 0 });
  },
  menuAction: async (req: MenuAction) => {
    actions.push(req);
    if (req.action === 'logKnowledge.importPaste') return answer({ data: { jobId: 'job-1', rowCount: state.rows.length, status: 'mapped' } });
    if (req.action === 'logKnowledge.importValidate') return answer({ data: { jobId: 'job-1', status: state.status, planVersion: 1 }, version: '1' });
    if (req.action === 'logKnowledge.importCancel') {
      const custom = state.cancelOverride?.(req);
      if (custom) return custom;
      return answer({ data: { jobId: 'job-1', status: 'cancelled', planVersion: 1 }, version: '2' });
    }
    if (req.action === 'logKnowledge.importApply') {
      applyCalls += 1;
      const custom = state.applyOverride?.(applyCalls, req);
      if (custom) return custom;
      return answer({ outcome: 'forbidden' });
    }
    return answer({});
  },
});

const slow = { timeout: 2500 };
vi.setConfig({ testTimeout: 30000 });

beforeEach(() => {
  applyCalls = 0;
  actions = [];
  state = {
    status: 'validated',
    counts: { ...emptyCounts, remaining: 2 },
    rows: [row(1), row(2)],
    detailOverride: null,
    applyOverride: null,
    cancelOverride: null,
  };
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

describe('C1 · Import progress counts after a refusal or stop', () => {
  it('labels preflight counts as last confirmed and hides unread job status when the first apply call commits a row, returns forbidden, and detail read is forbidden', async () => {
    let detailForbidden = false;
    state.detailOverride = () => detailForbidden
      ? ({ outcome: 'forbidden', data: null, assessments: [], trust: null, correlationId: 'test' } as unknown as ApiResponse<never>)
      : null;
    state.applyOverride = () => {
      // Server committed row 1 before losing capability on row 2, then refuses both apply and detail.
      state.status = 'applying';
      state.counts = { ...emptyCounts, applied: 1, remaining: 1 };
      detailForbidden = true;
      return answer({ outcome: 'forbidden' });
    };

    const { applyButton } = await runToApplyStep();
    fireEvent.click(applyButton);

    expect(await screen.findByText(catalogMessages.forbidden.ko, {}, slow)).toBeTruthy();
    // Shows the last confirmed snapshot from preflight (applied 0, remaining 2) and explicitly says it is last confirmed.
    const summary = readSummaryCounts();
    expect(summary.get(importMessages.applied.ko)).toBe('0');
    expect(summary.get(importMessages.remaining.ko)).toBe('2');
    expect(screen.getByText(/마지막으로 확인한 값/)).toBeTruthy();
    expect(screen.getByText(/더 반영됐을 수 있습니다/)).toBeTruthy();
    // Never presents the unread preflight job status as current.
    expect(screen.queryByText(/작업 상태:/)).toBeNull();
    expect(screen.queryByRole('button', { name: importMessages.applyAgain.ko })).toBeNull();
  });

  it('uses the newer progress snapshot over preflight as last confirmed when a later call commits another row, returns forbidden, and detail read is forbidden', async () => {
    state.rows = [row(1), row(2), row(3)];
    state.counts = { ...emptyCounts, remaining: 3 };
    let detailForbidden = false;
    state.detailOverride = () => detailForbidden
      ? ({ outcome: 'forbidden', data: null, assessments: [], trust: null, correlationId: 'test' } as unknown as ApiResponse<never>)
      : null;
    state.applyOverride = callIndex => {
      if (callIndex === 1) {
        state.status = 'applying';
        state.counts = { ...emptyCounts, applied: 1, remaining: 2 };
        return answer({
          data: { outcome: 'progress', jobId: 'job-1', status: 'applying', planVersion: 1, remaining: 2, counts: { ...emptyCounts, applied: 1, remaining: 2 } },
        });
      }
      // Second call commits row 2 before capability is revoked.
      state.counts = { ...emptyCounts, applied: 2, remaining: 1 };
      detailForbidden = true;
      return answer({ outcome: 'forbidden' });
    };

    const { applyButton } = await runToApplyStep();
    fireEvent.click(applyButton);

    expect(await screen.findByText(catalogMessages.forbidden.ko, {}, slow)).toBeTruthy();
    const summary = readSummaryCounts();
    expect(summary.get(importMessages.applied.ko)).toBe('1');
    expect(summary.get(importMessages.remaining.ko)).toBe('2');
    expect(screen.getByText(/마지막으로 확인한 값/)).toBeTruthy();
    expect(screen.queryByText(/작업 상태:/)).toBeNull();
  });

  it('hides remaining and shows current status when apply completes and post-read is authorized', async () => {
    state.applyOverride = () => {
      state.status = 'completed';
      state.counts = { ...emptyCounts, applied: 2, remaining: 0 };
      return answer({
        data: { outcome: 'progress', jobId: 'job-1', status: 'completed', planVersion: 1, remaining: 0, counts: { ...emptyCounts, applied: 2, remaining: 0 } },
      });
    };

    const { applyButton } = await runToApplyStep();
    fireEvent.click(applyButton);

    expect(await screen.findByText(importMessages.didApply.ko, {}, slow)).toBeTruthy();
    const summary = readSummaryCounts();
    expect(summary.get(importMessages.applied.ko)).toBe('2');
    expect(summary.has(importMessages.remaining.ko)).toBe(false);
    expect(screen.getByText('작업 상태: 완료')).toBeTruthy();
    expect(screen.queryByText(/마지막으로 확인한 값/)).toBeNull();
  });

  it.each([
    ['failed', () => answer({ outcome: 'error' }), importMessages.applyNoResponse.ko],
    ['stalled', () => {
      state.status = 'applying';
      state.counts = { ...emptyCounts, remaining: 2 };
      return answer({
        data: { outcome: 'progress', jobId: 'job-1', status: 'applying', planVersion: 1, remaining: 2, counts: { ...emptyCounts, remaining: 2 } },
      });
    }, importMessages.applyStalled.ko],
  ] as const)('hides the remaining badge on a non-refusal %s stop', async (_label, reply, expectedText) => {
    state.applyOverride = () => reply();

    const { applyButton } = await runToApplyStep();
    fireEvent.click(applyButton);

    expect(await screen.findByText(expectedText, {}, slow)).toBeTruthy();
    const summary = readSummaryCounts();
    expect(summary.get(importMessages.applied.ko)).toBe('0');
    expect(summary.has(importMessages.remaining.ko)).toBe(false);
  });

  it.each(['forbidden', 'not_found'] as const)('keeps the remaining badge including a known zero on definite %s refusal', async outcome => {
    state.applyOverride = () => {
      state.status = 'applying';
      state.counts = { ...emptyCounts, applied: 2, remaining: 0 };
      return answer({ outcome });
    };

    const { applyButton } = await runToApplyStep();
    fireEvent.click(applyButton);

    const expected = outcome === 'forbidden' ? catalogMessages.forbidden.ko : importMessages.applyJobNotFound.ko;
    expect(await screen.findByText(expected, {}, slow)).toBeTruthy();
    const summary = readSummaryCounts();
    expect(summary.get(importMessages.applied.ko)).toBe('2');
    expect(summary.get(importMessages.remaining.ko)).toBe('0');
  });

  it('says current counts cannot be confirmed when no snapshot was observed', async () => {
    // Preflight returns a detail payload without applyCounts (simulated missing snapshot), apply refuses, post-read fails.
    let detailForbidden = false;
    state.detailOverride = () => detailForbidden
      ? ({ outcome: 'forbidden', data: null, assessments: [], trust: null, correlationId: 'test' } as unknown as ApiResponse<never>)
      : ok({
        job: { id: 'job-1', status: 'validated', planVersion: 1, rowVersion: 1, mapping: null, headers: [] },
        rows: [row(1), row(2)],
        total: 2,
        applyCounts: null,
      });
    state.applyOverride = () => {
      detailForbidden = true;
      return answer({ outcome: 'forbidden' });
    };

    const { applyButton } = await runToApplyStep();
    fireEvent.click(applyButton);

    expect(await screen.findByText(catalogMessages.forbidden.ko, {}, slow)).toBeTruthy();
    expect(screen.getByText(/현재 반영 수.*확인하지 못했습니다/)).toBeTruthy();
    expect(document.querySelector('dl')).toBeNull();
    expect(screen.queryByText(/작업 상태:/)).toBeNull();
  });
});

describe('C4 · Failed retry and failed preflight from partial_failure', () => {
  it('keeps counts and last-confirmed status when retry of partial_failure fails without progress and post-read fails', async () => {
    let failPostRead = false;
    state.detailOverride = () => failPostRead
      ? ({ outcome: 'error', data: null, assessments: [], trust: null, correlationId: 'test' } as unknown as ApiResponse<never>)
      : null;
    state.applyOverride = callIndex => {
      if (callIndex === 1) {
        state.status = 'partial_failure';
        state.counts = { ...emptyCounts, applied: 1, failed: 1, remaining: 0 };
        return answer({
          data: { outcome: 'progress', jobId: 'job-1', status: 'partial_failure', planVersion: 1, remaining: 0, counts: { ...emptyCounts, applied: 1, failed: 1, remaining: 0 } },
        });
      }
      failPostRead = true;
      return answer({ outcome: 'error' });
    };

    const { applyButton } = await runToApplyStep();
    fireEvent.click(applyButton);
    const retryFailed = await screen.findByRole('button', { name: importMessages.retryFailed.ko }, slow);
    expect(screen.getByText('작업 상태: 일부 실패')).toBeTruthy();

    fireEvent.click(retryFailed);

    expect(await screen.findByText(importMessages.applyNoResponse.ko, {}, slow)).toBeTruthy();
    const summary = readSummaryCounts();
    expect(summary.get(importMessages.applied.ko)).toBe('1');
    expect(summary.get(importMessages.failed.ko)).toBe('1');
    expect(summary.has(importMessages.remaining.ko)).toBe(false);
    expect(screen.getByText(/마지막으로 확인한 값.*일부 실패/)).toBeTruthy();
    expect(screen.queryByText(importMessages.nothingSaved.ko)).toBeNull();
    expect(screen.queryByRole('button', { name: '적용' })).toBeNull();
    expect(screen.getByRole('button', { name: importMessages.applyAgain.ko })).toBeTruthy();
  });

  it('keeps previous partial_failure outcome, counts, status, and retry button when preflight fails', async () => {
    let failPreflight = false;
    state.detailOverride = () => failPreflight
      ? ({ outcome: 'error', data: null, assessments: [], trust: null, correlationId: 'test' } as unknown as ApiResponse<never>)
      : null;
    state.applyOverride = () => {
      state.status = 'partial_failure';
      state.counts = { ...emptyCounts, applied: 1, failed: 1, remaining: 0 };
      return answer({
        data: { outcome: 'progress', jobId: 'job-1', status: 'partial_failure', planVersion: 1, remaining: 0, counts: { ...emptyCounts, applied: 1, failed: 1, remaining: 0 } },
      });
    };

    const { applyButton } = await runToApplyStep();
    fireEvent.click(applyButton);
    const retryFailed = await screen.findByRole('button', { name: importMessages.retryFailed.ko }, slow);

    failPreflight = true;
    fireEvent.click(retryFailed);

    expect(await screen.findByText(importMessages.jobReadFailed.ko, {}, slow)).toBeTruthy();
    expect(screen.getByText(importMessages.someFailed.ko)).toBeTruthy();
    expect(screen.getByText('작업 상태: 일부 실패')).toBeTruthy();
    const summary = readSummaryCounts();
    expect(summary.get(importMessages.applied.ko)).toBe('1');
    expect(summary.get(importMessages.failed.ko)).toBe('1');
    expect(summary.has(importMessages.remaining.ko)).toBe(false);
    expect(screen.getByRole('button', { name: importMessages.retryFailed.ko })).toBeTruthy();
    expect(screen.queryByText(importMessages.nothingSaved.ko)).toBeNull();
    expect(screen.queryByRole('button', { name: '적용' })).toBeNull();
  });
});

describe('C5 · Refusal-only apply not_found text and typed cancellation callers', () => {
  it.each([
    ['outer action not_found', () => answer({ outcome: 'not_found' })],
    ['inner data not_found', () => answer({ data: { outcome: 'not_found' } })],
  ] as const)('shows refusal-only text without restart/paste invitation on %s', async (_label, reply) => {
    state.applyOverride = () => reply();
    const { applyButton } = await runToApplyStep();

    fireEvent.click(applyButton);

    expect(await screen.findByText(importMessages.applyIncomplete.ko, {}, slow)).toBeTruthy();
    const ko = applyEndText({ kind: 'not_found' }, 'ko');
    const en = applyEndText({ kind: 'not_found' }, 'en');
    expect(screen.getByText(ko)).toBeTruthy();
    expect(ko).not.toMatch(/다시 붙여넣|처음부터|다시 시도/);
    expect(en).not.toMatch(/paste.*again|try again|new import/i);
  });

  it.each([
    ['cancel forbidden', () => answer({ outcome: 'forbidden' }), null, catalogMessages.forbidden.ko],
    ['cancel not_found', () => answer({ outcome: 'not_found' }), null, '가져오기 작업을 찾을 수 없습니다.'],
    ['pre-cancel detail forbidden', null, () => ({ outcome: 'forbidden', data: null, assessments: [], trust: null, correlationId: 'test' } as unknown as ApiResponse<never>), catalogMessages.forbidden.ko],
    ['pre-cancel detail not_found', null, () => ({ outcome: 'error', message: 'not_found', data: null, assessments: [], trust: null, correlationId: 'test' } as unknown as ApiResponse<never>), '가져오기 작업을 찾을 수 없습니다.'],
  ] as const)('check before re-paste shows definite refusal without retry on %s and keeps exit', async (_label, cancelReply, detailReply, expected) => {
    // Move to step 2 (review_required so validate lands on step 2 with «다시 붙여넣기»).
    state.status = 'review_required';
    window.history.replaceState(null, '', '/log/knowledge/catalog?v=1&tab=model');
    const onExit = vi.fn();
    mountWith({ registry, adapter, ui: <ImportWizard onExit={onExit} /> });
    fireEvent.change(await screen.findByRole<HTMLInputElement>('textbox', { name: '1 · 설비사명' }, slow), { target: { value: 'M1' } });
    fireEvent.change(screen.getByRole<HTMLInputElement>('textbox', { name: '1 · 모델명' }), { target: { value: 'Model 1' } });
    fireEvent.click(screen.getByRole('button', { name: '검사' }));
    fireEvent.click(await screen.findByRole('button', { name: importMessages.pasteAgain.ko }, slow));

    if (cancelReply) state.cancelOverride = () => cancelReply();
    if (detailReply) state.detailOverride = () => detailReply();
    const pastesBefore = actions.filter(a => a.action === 'logKnowledge.importPaste').length;

    fireEvent.click(await screen.findByRole('button', { name: importMessages.check.ko }, slow));

    expect(await screen.findByText(expected, {}, slow)).toBeTruthy();
    expect(screen.queryByText(/다시 시도/)).toBeNull();
    expect(actions.filter(a => a.action === 'logKnowledge.importPaste')).toHaveLength(pastesBefore);

    // Way out: exit via «목록으로» -> «그만두기» -> «그래도 나가기».
    fireEvent.click(screen.getByRole('button', { name: importMessages.backToList.ko }));
    fireEvent.click(await screen.findByRole('button', { name: importMessages.leave.ko }, slow));
    fireEvent.click(await screen.findByRole('button', { name: importMessages.leaveAnyway.ko }, slow));
    expect(onExit).toHaveBeenCalledWith(false);
  });

  it.each([
    ['cancel forbidden', () => answer({ outcome: 'forbidden' }), null, catalogMessages.forbidden.ko],
    ['cancel not_found', () => answer({ outcome: 'not_found' }), null, '가져오기 작업을 찾을 수 없습니다.'],
    ['pre-cancel detail forbidden', null, () => ({ outcome: 'forbidden', data: null, assessments: [], trust: null, correlationId: 'test' } as unknown as ApiResponse<never>), catalogMessages.forbidden.ko],
    ['pre-cancel detail not_found', null, () => ({ outcome: 'error', message: 'not_found', data: null, assessments: [], trust: null, correlationId: 'test' } as unknown as ApiResponse<never>), '가져오기 작업을 찾을 수 없습니다.'],
  ] as const)('start fresh on saved draft shows definite refusal without retry on %s and keeps freshAnyway way out', async (_label, cancelReply, detailReply, expected) => {
    const owner = { adapter, session, revision: 0, scopeId: null };
    writeDraft(owner, { rows: [['M1', '', 'Model 1']], file: null, jobId: 'job-1' });
    if (cancelReply) state.cancelOverride = () => cancelReply();
    if (detailReply) state.detailOverride = () => detailReply();

    window.history.replaceState(null, '', '/log/knowledge/catalog?v=1&tab=model');
    mountWith({ registry, adapter, ui: <ImportWizard onExit={vi.fn()} /> });

    fireEvent.click(await screen.findByRole('button', { name: importMessages.freshStart.ko }, slow));

    expect(await screen.findByText(expected, {}, slow)).toBeTruthy();
    expect(screen.queryByText(/다시 시도/)).toBeNull();
    const freshAnyway = await screen.findByRole('button', { name: importMessages.freshAnyway.ko }, slow);
    fireEvent.click(freshAnyway);
    await waitFor(() => expect(readDraft(owner)).toBeNull(), slow);
  });

  it('keeps transient cancel error copy on both cancellation callers', async () => {
    const owner = { adapter, session, revision: 0, scopeId: null };
    writeDraft(owner, { rows: [['M1', '', 'Model 1']], file: null, jobId: 'job-1' });
    state.cancelOverride = () => answer({ outcome: 'error' });

    window.history.replaceState(null, '', '/log/knowledge/catalog?v=1&tab=model');
    mountWith({ registry, adapter, ui: <ImportWizard onExit={vi.fn()} /> });

    fireEvent.click(await screen.findByRole('button', { name: importMessages.freshStart.ko }, slow));
    expect(await screen.findByText(importMessages.cancelDraftFailed.ko, {}, slow)).toBeTruthy();
    cleanup();

    clearDraft();
    state.status = 'review_required';
    mountWith({ registry, adapter, ui: <ImportWizard onExit={vi.fn()} /> });
    fireEvent.change(await screen.findByRole<HTMLInputElement>('textbox', { name: '1 · 설비사명' }, slow), { target: { value: 'M1' } });
    fireEvent.change(screen.getByRole<HTMLInputElement>('textbox', { name: '1 · 모델명' }), { target: { value: 'Model 1' } });
    fireEvent.click(screen.getByRole('button', { name: '검사' }));
    fireEvent.click(await screen.findByRole('button', { name: importMessages.pasteAgain.ko }, slow));
    fireEvent.click(await screen.findByRole('button', { name: importMessages.check.ko }, slow));
    expect(await screen.findByText(importMessages.cancelBeforeCheckFailed.ko, {}, slow)).toBeTruthy();
  });
});

// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { stubCompactTableGeometry } from '@ap/components/testing';
import { testAdapter, testSession } from '@ap/kernel/testing';
import type { ActionResponse, ApiResponse, MenuAction, MenuQuery } from '@ap/contracts';
import { CATALOG_MANAGE_PERMISSION, type ImportApplyCounts, type ImportJobStatus, type ImportRowView } from '../../../endpoints';
import { importMessages } from '../../../messages';
import { ImportWizard } from '../ImportWizard';
import { clearDraft } from '../importDraft';
import { knowledgeRegistry, mountWith } from '../../test-support';

const registry = knowledgeRegistry(['knowledge:catalog-manage'], {
  description: { ko: '목적', en: 'Purpose' },
  homeMenuId: 'log-knowledge-catalog',
  permission: CATALOG_MANAGE_PERMISSION,
});
const session = testSession(['knowledge:catalog-manage', 'platform:view'], {
  user: { id: 'admin', name: 'admin', title: { ko: '관리자', en: 'Admin' } },
});
type Detail = ApiResponse<never>;
const ok = (data: unknown): Detail => ({ outcome: 'ok', data, assessments: [], trust: null, correlationId: 'test' }) as Detail;
const refusal = (over: object): Detail => ({ data: null, assessments: [], trust: null, correlationId: 'test', ...over }) as unknown as Detail;
const answer = (over: Partial<ActionResponse<unknown>>): ActionResponse<never> =>
  ({ outcome: 'ok', data: null, version: null, fieldErrors: [], replayed: false, correlationId: 'test', ...over }) as ActionResponse<never>;

const FORBIDDEN = refusal({ outcome: 'forbidden' });
const TOO_LARGE = refusal({ outcome: 'too_large' });
const RETRYABLE = refusal({ outcome: 'error', recovery: { retryable: true } });
/** outcome, answer, SDK state title, Retry offered, values of the earlier answer dropped */
const FAILURES = [
  ['forbidden', FORBIDDEN, '이 Scope에 접근 권한이 없습니다', false, true],
  ['too_large', TOO_LARGE, '조회 범위가 너무 큽니다', false, true],
  ['retryable error', RETRYABLE, '데이터를 불러오지 못했습니다', true, false],
] as const;

const NO_COUNTS: ImportApplyCounts = { applied: 0, unchanged: 0, skipped: 0, excluded: 0, unresolved: 0, conflict: 0, failed: 0, remaining: 0 };
const PARTIAL: ImportApplyCounts = { ...NO_COUNTS, applied: 1, failed: 1 };
const row = (rowNo: number, planState: ImportRowView['planState']): ImportRowView => ({
  rowNo, raw: { 설비사명: `M${rowNo}`, 공정명: '', 모델명: `Model ${rowNo}` }, normalized: null,
  errors: planState === 'conflict' ? [{ field: 'model_name', code: 'ambiguous_name' }] : [],
  planState, targetId: null, targetVersion: null, resolution: null, mapTargetId: null, applyStatus: null, applyError: null, resultTargetId: null, creates: null,
});

let status: ImportJobStatus;
let counts: ImportApplyCounts;
let rows: ImportRowView[];
/** Status the job has once the server checked it. */
let checked: ImportJobStatus;
let detail: (() => Detail | Promise<Detail>) | null;
let applied: () => ActionResponse<never>;
let requests: string[];
let afterValidate: (() => void) | null;
let restoreGeometry: () => void;

const adapter = testAdapter({
  session: () => session,
  menuQuery: async (req: MenuQuery) => {
    if (req.endpoint !== 'logKnowledge.importDetail') return ok({ rows: [], total: 0 });
    requests.push('read');
    if (detail) return detail();
    return ok({ job: { id: 'job-1', status, planVersion: 1, rowVersion: 1, mapping: null, headers: [] }, rows, total: rows.length, applyCounts: counts });
  },
  menuAction: async (req: MenuAction) => {
    const name = req.action.replace('logKnowledge.', '');
    requests.push(name);
    if (name === 'importPaste') { status = 'mapped'; return answer({ data: { jobId: 'job-1', rowCount: rows.length, status } }); }
    if (name === 'importValidate') { status = checked; afterValidate?.(); return answer({ data: { jobId: 'job-1', status, planVersion: 1 }, version: '1' }); }
    if (name === 'importApply') return applied();
    return answer({});
  },
});

const slow = { timeout: 8000 };
vi.setConfig({ testTimeout: 30000 });

beforeEach(() => {
  status = 'mapped'; checked = 'review_required'; counts = NO_COUNTS; rows = [row(1, 'new'), row(2, 'conflict')];
  detail = null; afterValidate = null; requests = [];
  applied = () => {
    status = 'partial_failure'; counts = PARTIAL;
    return answer({ data: { outcome: 'progress', jobId: 'job-1', status, planVersion: 1, remaining: 0, counts } });
  };
  clearDraft();
  restoreGeometry = stubCompactTableGeometry();
});
afterEach(() => { cleanup(); restoreGeometry(); });

/** The first one: the job read's Retry stands above the one a rows table offers for its own page. */
const button = (name: string) => screen.queryAllByRole<HTMLButtonElement>('button', { name })[0] ?? null;
const press = async (name: string) => {
  await waitFor(() => expect(button(name)?.disabled).toBe(false), slow);
  fireEvent.click(button(name)!);
};
const heading = () => screen.getByRole('heading', { level: 3 }).textContent;
const summary = () => document.querySelector('section dl');
const writes = () => requests.filter(name => name !== 'read');
const retry = '다시 시도';

async function paste(onExit = vi.fn()) {
  window.history.replaceState(null, '', '/log/knowledge/catalog?v=1&tab=model');
  mountWith({ registry, adapter, ui: <ImportWizard onExit={onExit} /> });
  fireEvent.change(await screen.findByRole('textbox', { name: '1 · 설비사명' }, slow), { target: { value: 'M1' } });
  fireEvent.change(screen.getByRole('textbox', { name: '1 · 모델명' }), { target: { value: 'Model 1' } });
  await press('검사');
}
async function toStep2() { await paste(); await screen.findByText('검사 결과 행', {}, slow); }
async function toStep3() { await toStep2(); await press('다음 단계'); await screen.findByRole('button', { name: '모두 건너뛰기' }, slow); }
async function toApply() { checked = 'validated'; rows = [row(1, 'new'), row(2, 'new')]; await paste(); await screen.findByRole('button', { name: '적용' }, slow); }
async function toPartialFailure() { await toApply(); await press('적용'); await screen.findByRole('button', { name: '실패 행 다시 적용' }, slow); await screen.findByText('Model 1', {}, slow); }
/** The answered table read of an earlier step must not be counted as part of what follows. */
const forget = () => { requests = []; };

describe.each(FAILURES)('job read answers %s', (_name, failure, title, retryable, dropped) => {
  it('right after pasting: shows its state and keeps the pasted list and the job', async () => {
    detail = () => failure;
    await paste();
    // The state stands alone: one title, announced by its own live region and by no other around it.
    const state = (await screen.findByText(title, {}, slow)).closest('[role="alert"], [role="status"]');
    expect(screen.getAllByText(title)).toHaveLength(1);
    expect(state?.getAttribute('role')).toBe(retryable ? 'alert' : 'status');
    expect(state?.parentElement?.closest('[role="alert"], [role="status"], [data-tone]')).toBeNull();
    expect(button(retry) !== null).toBe(retryable);
    expect(heading()).toContain('목록 붙여넣기');
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: '1 · 모델명' }).value).toBe('Model 1');
    expect(button('이어서 하기')).toBeTruthy();
    expect(button('새로 시작')).toBeTruthy();
    detail = null;
    forget();
    await press('이어서 하기');
    await waitFor(() => expect(heading()).toContain('검사 결과'), slow);
    expect(screen.queryByText(title)).toBeNull();
  });

  it('on the check result: shows its state and drops the plan only when it is lost', async () => {
    await toStep2();
    afterValidate = () => { detail = () => failure; };
    await press('다시 검사');
    expect((await screen.findAllByText(title, {}, slow)).length).toBeGreaterThan(0);
    expect(button(retry) !== null).toBe(retryable);
    expect(summary() === null).toBe(dropped);
    expect(screen.queryByText('검사 결과 행') === null).toBe(dropped);
    expect(button('다시 검사') === null).toBe(dropped);
    expect(button('다음 단계') === null).toBe(dropped);
    if (!dropped) return;
    // The job is still held, so the person can go back to the list, resume it or cancel it.
    await press('다시 붙여넣기');
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: '1 · 모델명' }).value).toBe('Model 1');
    expect(button('새로 시작')).toBeTruthy();
    expect(button('이어서 하기')).toBeTruthy();
    expect(button('검사')?.disabled).toBe(true);
  });

  it('while resolving rows: shows its state and drops the rows only when it is lost', async () => {
    await toStep3();
    detail = () => failure;
    await press('모두 건너뛰기');
    expect(await screen.findByText(title, {}, slow)).toBeTruthy();
    expect(button(retry) !== null).toBe(retryable);
    expect(screen.queryByText('Model 2') === null).toBe(dropped);
    expect(button('모두 건너뛰기') === null).toBe(dropped);
    if (dropped) await waitFor(() => expect(document.activeElement).toBe(button('이어서 하기')), slow);
  });

  it('before the first apply: offers no apply on a dropped plan', async () => {
    await toApply();
    detail = () => failure;
    forget();
    await press('적용');
    expect(await screen.findByText(title, {}, slow)).toBeTruthy();
    expect(button(retry) !== null).toBe(retryable);
    expect(writes()).toEqual([]);
    expect(button('적용') === null).toBe(dropped);
    expect(screen.queryByText(importMessages.applyCounts(2, 0).ko, { exact: false }) === null).toBe(dropped);
    expect(screen.queryByText(importMessages.nothingSaved.ko) === null).toBe(dropped);
  });

  it('before a second apply: keeps the earlier outcome and never says nothing was saved', async () => {
    await toPartialFailure();
    detail = () => failure;
    forget();
    await press('실패 행 다시 적용');
    expect((await screen.findAllByText(title, {}, slow)).length).toBeGreaterThan(0);
    expect(button(retry) !== null).toBe(retryable);
    expect(writes()).toEqual([]);
    expect(screen.getByText(importMessages.someFailed.ko)).toBeTruthy();
    expect(screen.queryByText(importMessages.nothingSaved.ko)).toBeNull();
    expect(summary() === null).toBe(dropped);
    expect(screen.queryByText('작업 상태: 일부 실패') === null).toBe(dropped);
    expect(screen.queryByText(importMessages.rowsMayBeApplied.ko) !== null).toBe(dropped);
    expect(button('실패 행 다시 적용') === null).toBe(dropped);
    expect(button('카탈로그로 돌아가기')).toBeTruthy();
    detail = null;
    forget();
    await press(dropped ? '이어서 하기' : retry);
    await waitFor(() => expect(screen.queryByText(title)).toBeNull(), slow);
    expect(await screen.findByText('작업 상태: 일부 실패')).toBeTruthy();
    expect(button('실패 행 다시 적용')).toBeTruthy();
    expect(writes()).toEqual([]);
  });
});

describe('Retry of a failed job read', () => {
  it.each([
    ['mapped', '검사 결과'],
    ['review_required', '검사 결과'],
    ['validated', '적용 결과'],
    ['applying', '적용 결과'],
  ] as const)('reads a %s job again, writes nothing and moves on to its step', async (jobStatus, expected) => {
    detail = () => RETRYABLE;
    await paste();
    await screen.findByRole('button', { name: retry }, slow);
    status = jobStatus;
    detail = null;
    forget();
    await press(retry);
    await waitFor(() => expect(heading()).toContain(expected), slow);
    expect(requests).toContain('read');
    expect(writes()).toEqual([]);
    expect(button('이어서 하기')).toBeNull();
    expect(button('다시 적용') !== null).toBe(jobStatus === 'applying');
    // A job that was never checked goes no further than the check itself.
    if (jobStatus === 'mapped') {
      expect(button('다음 단계')?.disabled).toBe(true);
      // The reason is the notice above, said once; the button points at it.
      const reason = screen.getByText(importMessages.checkBeforeNext.ko);
      expect(button('다음 단계')?.getAttribute('aria-describedby')).toBe(reason.id);
      await press('다시 검사');
      await waitFor(() => expect(button('다음 단계')?.disabled).toBe(false), slow);
      expect(writes()).toEqual(['importValidate']);
    }
  });

  it('starts over when the job has ended elsewhere', async () => {
    await toStep2();
    afterValidate = () => { detail = () => FORBIDDEN; };
    await press('다시 검사');
    await screen.findByText('이 Scope에 접근 권한이 없습니다', {}, slow);
    status = 'cancelled';
    detail = null;
    await press('이어서 하기');
    expect(await screen.findByText(importMessages.cannotResume.ko, {}, slow)).toBeTruthy();
    expect(heading()).toContain('목록 붙여넣기');
    expect(button('검사')?.disabled).toBe(false);
  });
});

it('keeps a dropped plan withdrawn while the next read is pending and when it fails for now', async () => {
  await toStep2();
  afterValidate = () => { detail = () => FORBIDDEN; };
  await press('다시 검사');
  await screen.findByText('이 Scope에 접근 권한이 없습니다', {}, slow);
  let release!: (value: Detail) => void;
  detail = () => new Promise<Detail>(resolve => { release = resolve; });
  forget();
  await press('이어서 하기');
  await waitFor(() => expect(requests).toEqual(['read']), slow);
  expect(summary()).toBeNull();
  await act(async () => { release(RETRYABLE); await Promise.resolve(); });
  expect(await screen.findByText('데이터를 불러오지 못했습니다', {}, slow)).toBeTruthy();
  expect(summary()).toBeNull();
  expect(button('다시 검사')).toBeNull();
  detail = null;
  forget();
  await press(retry);
  await screen.findByText('검사 결과 행', {}, slow);
  expect(summary()).toBeTruthy();
  expect(writes()).toEqual([]);
});

it('says rows may already be applied when the person leaves after a refused read', async () => {
  detail = null;
  await toApply();
  applied = () => { status = 'applying'; counts = { ...NO_COUNTS, applied: 1, remaining: 1 }; return answer({ outcome: 'error' }); };
  await press('적용');
  await screen.findByRole('button', { name: '다시 적용' }, slow);
  detail = () => FORBIDDEN;
  await press('다시 적용');
  await screen.findByText(importMessages.rowsMayBeApplied.ko, {}, slow);
  expect(screen.getByText(importMessages.applyNoResponse.ko)).toBeTruthy();
  expect(button('다시 적용')).toBeNull();
  await press('목록으로');
  expect(await screen.findByText(importMessages.leavePartial.ko, {}, slow)).toBeTruthy();
});

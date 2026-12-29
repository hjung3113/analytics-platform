// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { stubCompactTableGeometry } from '@ap/components/testing';
import { testAdapter, testSession, useToastsForTest } from '@ap/kernel/testing';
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
let detail: ((page: { page: number; pageSize: number }) => Detail | Promise<Detail> | null) | null;
let planVersion: number;
let validated: (() => ActionResponse<never>) | null;
let applied: () => ActionResponse<never>;
let requests: string[];
let afterValidate: (() => void) | null;
let restoreGeometry: () => void;

const current = () => ok({ job: { id: 'job-1', status, planVersion, rowVersion: 1, mapping: null, headers: [] }, rows, total: rows.length, applyCounts: counts });

const adapter = testAdapter({
  session: () => session,
  menuQuery: async (req: MenuQuery) => {
    if (req.endpoint !== 'logKnowledge.importDetail') return ok({ rows: [], total: 0 });
    requests.push('read');
    const own = detail?.(req.params as { page: number; pageSize: number });
    return own ?? current();
  },
  menuAction: async (req: MenuAction) => {
    const name = req.action.replace('logKnowledge.', '');
    requests.push(name);
    if (name === 'importPaste') { status = 'mapped'; return answer({ data: { jobId: 'job-1', rowCount: rows.length, status } }); }
    if (name === 'importValidate' && validated) return validated();
    if (name === 'importValidate') { status = checked; afterValidate?.(); return answer({ data: { jobId: 'job-1', status, planVersion: 1 }, version: '1' }); }
    if (name === 'importApply') return applied();
    return answer({});
  },
});

const slow = { timeout: 8000 };
vi.setConfig({ testTimeout: 30000 });

beforeEach(() => {
  status = 'mapped'; checked = 'review_required'; counts = NO_COUNTS; rows = [row(1, 'new'), row(2, 'conflict')];
  detail = null; validated = null; planVersion = 1; afterValidate = null; requests = [];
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

function Toasts() {
  return <div data-testid="toasts">{useToastsForTest().map(toast => <p key={toast.id}>{toast.text} {toast.detail}</p>)}</div>;
}

async function paste(onExit = vi.fn()) {
  window.history.replaceState(null, '', '/log/knowledge/catalog?v=1&tab=model');
  mountWith({ registry, adapter, ui: <><button type="button">바깥</button><ImportWizard onExit={onExit} /><Toasts /></> });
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
    // The counts are the first apply's own report, so a refused read does not take them (#3930).
    expect(summary()?.textContent).toContain('반영1');
    expect(screen.queryByText(/마지막으로 확인한 값/)).toBeTruthy();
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

/** Page size of the rows table; the wizard reads whole jobs by 200 and a job's state by 1. */
const TABLE_PAGE = 25;
const WHOLE_PAGE = 200;
/** Only the read of the job's state fails, so no rows table can stand in for it. */
const failState = (failure: Detail) => { detail = req => (req.pageSize === 1 ? failure : null); };
const FINAL = refusal({ outcome: 'error', recovery: { retryable: false }, correlationId: 'trace-final' });
const LOST = [
  ['forbidden', FORBIDDEN, '이 Scope에 접근 권한이 없습니다'],
  ['too_large', TOO_LARGE, '조회 범위가 너무 큽니다'],
  ['final error', FINAL, '데이터를 불러오지 못했습니다'],
] as const;
/** Presses the control the way a person does: it has the focus first. */
const pressFocused = async (name: string) => {
  await waitFor(() => expect(button(name)?.disabled).toBe(false), slow);
  button(name)!.focus();
  fireEvent.click(button(name)!);
};
const pending = () => {
  let release!: (value: Detail) => void;
  const promise = new Promise<Detail>(resolve => { release = resolve; });
  return { promise, release: (value: Detail) => act(async () => { release(value); await promise; await Promise.resolve(); }) };
};
const exportCsv = async () => {
  await screen.findByText('Model 1', {}, slow);
  fireEvent.keyDown(screen.getByRole('button', { name: /^내보내기/ }), { key: 'Enter' });
  fireEvent.click(await screen.findByRole('menuitem', { name: /전체.*CSV/ }, slow));
};
/** One call applies a row, the next one gets no answer. */
const applyOneThenFail = (after: Detail) => {
  let call = 0;
  applied = () => {
    call += 1;
    if (call > 1) { failState(after); return answer({ outcome: 'error' }); }
    status = 'applying'; counts = { ...NO_COUNTS, applied: 1, remaining: 1 };
    return answer({ data: { outcome: 'progress', jobId: 'job-1', status, planVersion: 1, remaining: 1, counts } });
  };
};

describe.each(LOST)('a lost answer (%s) of any job read withdraws the plan', (_name, failure, title) => {
  it('after the apply: keeps the outcome and the counts the apply reported, and offers no other write', async () => {
    await toApply();
    applyOneThenFail(failure);
    await press('적용');
    expect(await screen.findByText(title, {}, slow)).toBeTruthy();
    expect(screen.getByText(importMessages.applyNoResponse.ko)).toBeTruthy();
    expect(summary()?.textContent).toContain('반영1');
    expect(screen.getByText(/더 반영됐을 수 있습니다/)).toBeTruthy();
    expect(screen.queryByText(/작업 상태:/)).toBeNull();
    expect(screen.queryByText('적용 결과 행')).toBeNull();
    expect(button('다시 적용')).toBeNull();
    detail = null;
    forget();
    await press('이어서 하기');
    await screen.findByRole('button', { name: '다시 적용' }, slow);
    expect(writes()).toEqual([]);
  });

  it('after an apply that failed some rows: keeps that outcome without the apply control', async () => {
    await toApply();
    const partial = applied;
    applied = () => { failState(failure); return partial(); };
    await press('적용');
    expect(await screen.findByText(title, {}, slow)).toBeTruthy();
    expect(screen.getByText(importMessages.someFailed.ko)).toBeTruthy();
    expect(summary()?.textContent).toContain('실패1');
    expect(button('실패 행 다시 적용')).toBeNull();
    expect(button('이어서 하기')).toBeTruthy();
  });

  it('from the check result table', async () => {
    detail = req => (req.pageSize === TABLE_PAGE ? failure : null);
    await paste();
    expect(await screen.findByText(title, {}, slow)).toBeTruthy();
    await waitFor(() => expect(summary()).toBeNull(), slow);
    expect(button('다음 단계')).toBeNull();
    expect(button('이어서 하기')).toBeTruthy();
  });

  it('from the apply result table', async () => {
    await toApply();
    detail = req => (req.pageSize === TABLE_PAGE ? failure : null);
    await press('적용');
    expect(await screen.findByText(title, {}, slow)).toBeTruthy();
    await waitFor(() => expect(button('실패 행 다시 적용')).toBeNull(), slow);
    expect(screen.getByText(importMessages.someFailed.ko)).toBeTruthy();
    expect(screen.queryByText(/작업 상태:/)).toBeNull();
  });

  it('from an export', async () => {
    await toStep2();
    await screen.findByText('Model 1', {}, slow);
    detail = req => (req.pageSize === WHOLE_PAGE ? failure : null);
    await exportCsv();
    expect(await screen.findByText(title, {}, slow)).toBeTruthy();
    expect(document.querySelector('section')?.textContent).toContain(failure.correlationId);
    expect(button(retry)).toBeNull();
    expect(summary()).toBeNull();
    expect(button('다음 단계')).toBeNull();
  });

  it('from an export whose button has the focus: the step heading gets it (#4819)', async () => {
    await toStep2();
    await screen.findByText('Model 1', {}, slow);
    const held = pending();
    detail = req => (req.pageSize === WHOLE_PAGE ? held.promise : null);
    await exportCsv();
    const trigger = screen.getByRole('button', { name: /^내보내기/ });
    act(() => trigger.focus());
    expect(document.activeElement === trigger).toBe(true);
    await held.release(failure);
    expect(await screen.findByText(title, {}, slow)).toBeTruthy();
    expect(trigger.isConnected).toBe(false);
    expect(document.activeElement?.tagName).toBe('H3');
  });

  it('before a cancel: keeps the list and the job', async () => {
    await toStep2();
    await press('다시 붙여넣기');
    detail = () => failure;
    forget();
    await press('검사');
    expect(await screen.findByText(title, {}, slow)).toBeTruthy();
    expect(writes()).toEqual([]);
    expect(button('이어서 하기')).toBeTruthy();
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: '1 · 모델명' }).value).toBe('Model 1');
  });
});

it('drops counts only the read before the apply gave when the read after it is refused', async () => {
  await toApply();
  counts = { ...NO_COUNTS, remaining: 2 };
  applied = () => { failState(FORBIDDEN); return answer({ outcome: 'error' }); };
  await press('적용');
  await screen.findByText('이 Scope에 접근 권한이 없습니다', {}, slow);
  expect(summary()).toBeNull();
  expect(screen.getByText(/더 반영됐을 수 있습니다/)).toBeTruthy();
  expect(button('다시 적용')).toBeNull();
});

it('marks the result as last confirmed when the read after the apply fails for now, and Retry only reads', async () => {
  await toApply();
  applyOneThenFail(RETRYABLE);
  await press('적용');
  expect((await screen.findAllByText('데이터를 불러오지 못했습니다', {}, slow)).length).toBeGreaterThan(0);
  expect(summary()?.textContent).toContain('반영1');
  expect(screen.getByText(/마지막으로 확인한 값/)).toBeTruthy();
  detail = null;
  forget();
  await press(retry);
  await waitFor(() => expect(screen.queryByText(/마지막으로 확인한 값/)).toBeNull(), slow);
  expect(screen.getByText('작업 상태: 적용 중')).toBeTruthy();
  expect(writes()).toEqual([]);
});

it('marks an earlier result as last confirmed when the read before the next apply fails for now', async () => {
  await toPartialFailure();
  detail = () => RETRYABLE;
  await press('실패 행 다시 적용');
  expect(await screen.findByText(/마지막으로 확인한 값/, {}, slow)).toBeTruthy();
  expect(screen.getByText('작업 상태: 일부 실패')).toBeTruthy();
});

it('reports a passing export failure with its trace and keeps the plan', async () => {
  await toStep2();
  await screen.findByText('Model 1', {}, slow);
  detail = req => (req.pageSize === WHOLE_PAGE ? refusal({ outcome: 'error', recovery: { retryable: true }, correlationId: 'trace-export' }) : null);
  await exportCsv();
  await waitFor(() => expect(screen.getByTestId('toasts').textContent).toContain('trace-export'), slow);
  expect(summary()).toBeTruthy();
});

describe('an export answer that comes late', () => {
  async function pendingExport() {
    await toStep2();
    await screen.findByText('Model 1', {}, slow);
    const held = pending();
    detail = req => (req.pageSize === WHOLE_PAGE ? held.promise : null);
    forget();
    await exportCsv();
    await waitFor(() => expect(requests).toContain('read'), slow);
    detail = null;
    return held;
  }

  it('does not withdraw a plan that was read after it was asked', async () => {
    const held = await pendingExport();
    validated = () => answer({ outcome: 'conflict' });
    await press('다시 검사');
    await screen.findByText(importMessages.jobChanged.ko, {}, slow);
    await held.release(FORBIDDEN);
    expect(summary()).toBeTruthy();
    expect(button('다음 단계')).toBeTruthy();
    expect(screen.queryByText('이 Scope에 접근 권한이 없습니다')).toBeNull();
  });

  it('does not bring a withdrawn plan back', async () => {
    const held = await pendingExport();
    afterValidate = () => { detail = () => FORBIDDEN; };
    await press('다시 검사');
    await screen.findByText('이 Scope에 접근 권한이 없습니다', {}, slow);
    await held.release(current());
    expect(summary()).toBeNull();
    expect(button('다음 단계')).toBeNull();
  });

  it('does not touch the next job', async () => {
    const held = await pendingExport();
    await press('다시 붙여넣기');
    await press('검사');
    await screen.findByText('검사 결과 행', {}, slow);
    await held.release(FORBIDDEN);
    expect(summary()).toBeTruthy();
    expect(screen.queryByText('이 Scope에 접근 권한이 없습니다')).toBeNull();
  });
});

describe('an apply sends only the plan on the screen', () => {
  it.each([
    ['적용', async () => { await toApply(); }],
    ['다시 적용', async () => {
      await toApply();
      applied = () => answer({ outcome: 'error' });
      await press('적용');
      await screen.findByRole('button', { name: '다시 적용' }, slow);
    }],
    ['실패 행 다시 적용', toPartialFailure],
  ] as const)('%s waits for a new click when the plan changed', async (name, reach) => {
    await reach();
    planVersion = 2;
    rows = [row(1, 'new')];
    forget();
    await press(name);
    expect(await screen.findByText(importMessages.jobChanged.ko, {}, slow)).toBeTruthy();
    expect(writes()).toEqual([]);
    if (name === '적용') expect(screen.getByText(importMessages.applyCounts(1, 0).ko, { exact: false })).toBeTruthy();
    const again = name === '실패 행 다시 적용' ? name : '적용';
    await press(again);
    await waitFor(() => expect(writes()[0]).toBe('importApply'), slow);
  });

  it.each([
    ['mapped', '검사 결과'],
    ['applying', '적용 결과'],
    ['partial_failure', '목록 붙여넣기'],
    ['cancelled', '목록 붙여넣기'],
  ] as const)('sends nothing when the job became %s elsewhere', async (next, step) => {
    await toApply();
    status = next;
    forget();
    await press('적용');
    expect(await screen.findByText(['mapped', 'applying'].includes(next) ? importMessages.jobChanged.ko : importMessages.cannotResume.ko, {}, slow)).toBeTruthy();
    expect(heading()).toContain(step);
    expect(writes()).toEqual([]);
  });
});

describe('reading again keeps the input and writes nothing', () => {
  it.each([
    ['이어서 하기', 'cancelled'], ['이어서 하기', 'failed'], [retry, 'cancelled'], [retry, 'failed'],
  ] as const)('%s on a job that is %s elsewhere keeps the pasted rows', async (name, ended) => {
    await toStep2();
    afterValidate = () => { detail = () => (name === retry ? RETRYABLE : FORBIDDEN); };
    await press('다시 검사');
    await waitFor(() => expect(button(name)).toBeTruthy(), slow);
    status = ended;
    detail = null;
    forget();
    await press(name);
    await screen.findByText(importMessages.cannotResume.ko, {}, slow);
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: '1 · 모델명' }).value).toBe('Model 1');
    expect(button('이어서 하기')).toBeNull();
    expect(button('검사')?.disabled).toBe(false);
    expect(writes()).toEqual([]);
  });

  it('keeps an opened CSV file', async () => {
    window.history.replaceState(null, '', '/log/knowledge/catalog?v=1&tab=model');
    mountWith({ registry, adapter, ui: <ImportWizard onExit={vi.fn()} /> });
    const bytes = new TextEncoder().encode('설비사명,모델명\nM1,Model 1');
    const csv = Object.assign(new File([bytes], 'models.csv'), { arrayBuffer: async () => bytes.buffer });
    fireEvent.change(await screen.findByLabelText('CSV 파일 선택', {}, slow), { target: { files: [csv] } });
    await screen.findByText('· 파일 models.csv', {}, slow);
    detail = () => FORBIDDEN;
    await press('검사');
    await screen.findByText('이 Scope에 접근 권한이 없습니다', {}, slow);
    status = 'cancelled';
    detail = null;
    await press('이어서 하기');
    await screen.findByText(importMessages.cannotResume.ko, {}, slow);
    expect(screen.getByText('· 파일 models.csv')).toBeTruthy();
  });

  it('이어서 하기 on the first step after a refused read leaves the check to its own button', async () => {
    detail = () => FORBIDDEN;
    await paste();
    await screen.findByText('이 Scope에 접근 권한이 없습니다', {}, slow);
    detail = null;
    forget();
    await press('이어서 하기');
    await waitFor(() => expect(heading()).toContain('검사 결과'), slow);
    expect(writes()).toEqual([]);
    expect(button('다음 단계')?.disabled).toBe(true);
  });
});

describe('keyboard focus', () => {
  const onHeading = () => waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { level: 3 })), slow);

  it('goes to the heading when a recheck retires its button', async () => {
    await toStep2();
    const held = pending();
    afterValidate = () => { detail = () => held.promise; };
    await pressFocused('다시 검사');
    await onHeading();
    await held.release(RETRYABLE);
    await onHeading();
  });

  it('goes to the heading when Retry is answered with a refusal on the same step', async () => {
    await toStep2();
    afterValidate = () => { detail = () => RETRYABLE; };
    await press('다시 검사');
    await waitFor(() => expect(button(retry)).toBeTruthy(), slow);
    detail = () => FORBIDDEN;
    await pressFocused(retry);
    await screen.findByText('이 Scope에 접근 권한이 없습니다', {}, slow);
    await onHeading();
  });

  it('goes to the heading when Apply disappears during the read before it', async () => {
    await toApply();
    const held = pending();
    detail = () => held.promise;
    await pressFocused('적용');
    await onHeading();
    await held.release(FORBIDDEN);
    await onHeading();
  });

  it.each([
    ['a control outside the wizard', () => button('바깥')!],
    ['the way out of the wizard', () => button('목록으로')!],
  ])('stays on %s while the plan is withdrawn and read again', async (_name, target) => {
    await toStep2();
    const held = pending();
    afterValidate = () => { detail = () => held.promise; };
    await pressFocused('다시 검사');
    target().focus();
    await held.release(FORBIDDEN);
    await screen.findByText('이 Scope에 접근 권한이 없습니다', {}, slow);
    expect(document.activeElement).toBe(target());
    detail = null;
    fireEvent.click(button('이어서 하기')!);
    await screen.findByText('검사 결과 행', {}, slow);
    expect(document.activeElement).toBe(target());
  });
});

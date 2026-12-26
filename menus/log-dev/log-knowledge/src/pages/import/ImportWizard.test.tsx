// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, createEvent, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { stubCompactTableGeometry } from '@ap/components/testing';
import { testAdapter, testSession } from '@ap/kernel/testing';
import { type ActionResponse, type ApiResponse, type MenuAction, type MenuQuery } from '@ap/contracts';
import { CATALOG_MANAGE_PERMISSION, type ImportRowView } from '../../endpoints';
import CatalogManagement from '../CatalogManagement';
import { clearDraft, readDraft } from './importDraft';
import { JOB_STATUS_LABEL } from './importModel';
import { knowledgeRegistry, mountWith } from '../test-support';

const registry = knowledgeRegistry(['knowledge:catalog-manage'], { description: { ko: '목적', en: 'Purpose' }, homeMenuId: 'log-knowledge-catalog', permission: CATALOG_MANAGE_PERMISSION });
const session = testSession(['knowledge:catalog-manage', 'platform:view'], { user: { id: 'admin', name: 'admin', title: { ko: '관리자', en: 'Admin' } } });
const ok = (data: unknown): ApiResponse<never> => ({ outcome: 'ok', data, assessments: [], trust: null, correlationId: 'fixture' }) as ApiResponse<never>;
const answer = (over: Partial<ActionResponse<unknown>>): ActionResponse<never> =>
  ({ outcome: 'ok', data: null, version: null, fieldErrors: [], replayed: false, correlationId: 'fixture', ...over }) as ActionResponse<never>;

/** A one-job fake of the import server: row 1 is new (brings a maker and a process), row 2 conflicts, row 3 is an error. */
let conflicts: boolean;
let skipped: boolean;
let version: number;
let applied: number;
let calls: MenuAction[];
let refuse: Partial<ActionResponse<unknown>> | null;
let refuseCancel: boolean;
let applyAnswer: Partial<ActionResponse<unknown>> | null;
let holdApply: Promise<void> | null;
let detailFails: boolean | 'forbidden';
let failDetailAfterApply: boolean;
let holdDetail: Promise<void> | null;
let currentSession = session;
const sessionListeners = new Set<() => void>();
const row = (rowNo: number, over: Partial<ImportRowView>): ImportRowView => ({
  rowNo, raw: { 설비사명: `M${rowNo}`, 공정명: '', 모델명: `Model ${rowNo}` }, normalized: null, errors: [], planState: 'new', targetId: null, targetVersion: null, resolution: null, mapTargetId: null,
  applyStatus: null, applyError: null, resultTargetId: null, creates: null, ...over,
});
const rows = (): ImportRowView[] => [
  row(1, { creates: { vendor: 'Delta Corp', processes: ['Dry Clean'] }, applyStatus: applied > 0 ? 'applied' : null }),
  ...(conflicts ? [row(2, { planState: 'conflict', targetId: 'abc', resolution: skipped ? 'skip' : null, applyStatus: applied > 0 ? 'skipped' : null })] : []),
  row(3, { planState: 'error', errors: [{ field: 'vendor_name', code: 'required' }], applyStatus: applied > 0 ? 'excluded' : null }),
];
const counts = () => ({ applied: applied > 0 ? 1 : 0, unchanged: 0, skipped: applied > 0 && conflicts ? 1 : 0, excluded: applied > 0 ? 1 : 0, unresolved: 0, conflict: 0, failed: 0, remaining: applied === 1 ? 1 : 0 });
const adapter = testAdapter({
  menuQuery: async (req: MenuQuery) => {
    if (req.endpoint === 'logKnowledge.importDetail') {
      if (holdDetail) await holdDetail;
      if (detailFails) return { outcome: detailFails === true ? 'error' : detailFails, data: null, assessments: [], trust: null, correlationId: 'fixture' } as unknown as ApiResponse<never>;
      const all = rows();
      return ok({
        job: { id: 'job-1', status: applied > 1 ? 'completed' : applied === 1 ? 'applying' : 'review_required', planVersion: 4, rowVersion: version, mapping: null, headers: [] },
        rows: all, total: all.length, applyCounts: counts(),
      });
    }
    return ok({ rows: [], total: 0 });
  },
  menuAction: async (req: MenuAction) => {
    calls.push(req);
    if (refuse) return answer(refuse);
    if (refuseCancel && req.action === 'logKnowledge.importCancel') return answer({ outcome: 'forbidden' });
    if (failDetailAfterApply && req.action === 'logKnowledge.importApply') detailFails = true;
    if (applyAnswer && req.action === 'logKnowledge.importApply') return answer(applyAnswer);
    if (holdApply && req.action === 'logKnowledge.importApply') await holdApply;
    switch (req.action) {
      case 'logKnowledge.importPaste': return answer({ data: { jobId: 'job-1', rowCount: 3, status: 'mapped' } });
      case 'logKnowledge.importValidate': version += 1; return answer({ data: { jobId: 'job-1', status: 'review_required', planVersion: 4 }, version: String(version) });
      case 'logKnowledge.importResolve': skipped = true; version += 1; return answer({ data: { jobId: 'job-1', status: 'review_required', planVersion: 5, resolved: 1 }, version: String(version) });
      case 'logKnowledge.importCancel': return answer({ data: { jobId: 'job-1', status: 'cancelled', planVersion: 4 }, version: String(version + 1) });
      case 'logKnowledge.importApply': {
        applied += 1;
        return answer({ data: { outcome: 'progress', jobId: 'job-1', status: applied > 1 ? 'completed' : 'applying', planVersion: 4, remaining: applied > 1 ? 0 : 1, counts: counts() } });
      }
      default: return answer({});
    }
  },
  session: () => currentSession,
  subscribe: listener => { sessionListeners.add(listener); return () => { sessionListeners.delete(listener); }; },
});

const slow = { timeout: 8000 };
vi.setConfig({ testTimeout: 30000 });
let restoreGeometry: () => void;
beforeEach(() => { conflicts = true; skipped = false; version = 1; applied = 0; calls = []; refuse = null; refuseCancel = false; applyAnswer = null; holdApply = null; detailFails = false; failDetailAfterApply = false; holdDetail = null; currentSession = session; clearDraft(); restoreGeometry = stubCompactTableGeometry(); });
afterEach(() => { cleanup(); restoreGeometry(); });

function open(tab = 'model') {
  window.history.replaceState(null, '', `/log/knowledge/catalog?v=1&tab=${tab}`);
  mountWith({ registry, adapter, ui: <CatalogManagement /> });
}
const makerCell = () => screen.findByRole<HTMLInputElement>('textbox', { name: '1 · 설비사명' }, slow);
const gridValues = () => within(screen.getByRole('table', { name: '붙여넣을 목록' }))
  .getAllByRole<HTMLInputElement>('textbox').map(cell => cell.value);
async function fillGrid(text = 'A\t\tB') {
  fireEvent.paste(await makerCell(), { clipboardData: { getData: (type: string) => type === 'text/plain' ? text : '' } });
}
async function chooseCsv(name: string, text: string) {
  const bytes = new TextEncoder().encode(text);
  const file = Object.assign(new File([bytes], name), { arrayBuffer: async () => bytes.buffer });
  fireEvent.change(screen.getByLabelText('CSV 파일 선택'), { target: { files: [file] } });
  await screen.findByText(`· 파일 ${name}`, {}, slow);
}
const paste = async () => {
  fireEvent.click(await screen.findByRole('button', { name: '가져오기' }, slow));
  await fillGrid();
  fireEvent.click(screen.getByRole('button', { name: '검사' }));
};
const draftOwner = { adapter, session, revision: 0, scopeId: null };
const savedDraft = () => readDraft(draftOwner);
const draftSaved = () => savedDraft() !== null;
const stepName = () => document.querySelector('[aria-current="step"]')?.textContent ?? '';
const next = () => fireEvent.click(screen.getByRole('button', { name: '다음 단계' }));
const toApplyStep = async () => {
  await paste();
  await screen.findByText('아직 아무것도 저장되지 않았습니다', {}, slow);
  next();
  await screen.findByText('확인이 필요한 행 1개', {}, slow);
  fireEvent.click(screen.getByRole('button', { name: '모두 건너뛰기' }));
  await waitFor(() => expect((screen.getByRole('button', { name: '다음 단계' }) as HTMLButtonElement).disabled).toBe(false), slow);
  next();
  return screen.findByRole('button', { name: '적용' }, slow);
};
const actions = () => calls.map(c => c.action.replace('logKnowledge.', ''));

describe('catalog import wizard', () => {
  it('has no 가져오기 button on the SW 버전 tab', async () => {
    open('software');
    await screen.findByRole('button', { name: 'SW 버전 등록' }, slow);
    expect(screen.queryByRole('button', { name: '가져오기' })).toBeNull();
  });

  it('paste → check → skip → apply in two calls → result; versions and plan versions travel on the calls', async () => {
    open();
    await paste();
    await screen.findByText('아직 아무것도 저장되지 않았습니다', {}, slow);
    expect(stepName()).toContain('검사 결과');
    expect(document.activeElement?.textContent).toBe('2. 검사 결과');
    const counts = document.querySelector('dl')!;
    expect(counts.textContent).toMatch(/새로 추가1/);
    expect(counts.textContent).toMatch(/확인 필요1/);
    expect(counts.textContent).toMatch(/오류1/);
    expect(screen.getByText(/새로 만들 설비사/).textContent).toMatch(/설비사 1 · 공정 1/);
    expect(calls.find(c => c.action.endsWith('importValidate'))?.expectedVersion).toBe('1');
    next();
    await screen.findByText('확인이 필요한 행 1개', {}, slow);
    expect(screen.getByText(/같은 모델이 카탈로그에 있지만 비활성입니다/)).toBeTruthy();
    expect((screen.getByRole('button', { name: '다음 단계' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: '모두 건너뛰기' }));
    await waitFor(() => expect((screen.getByRole('button', { name: '다음 단계' }) as HTMLButtonElement).disabled).toBe(false), slow);
    expect(calls.find(c => c.action.endsWith('importResolve'))?.expectedVersion).toBe('2');
    next();
    fireEvent.click(await screen.findByRole('button', { name: '적용' }, slow));
    await screen.findByText('적용했습니다', {}, slow);
    const applyCalls = calls.filter(c => c.action.endsWith('importApply'));
    expect(applyCalls).toHaveLength(2);
    expect(applyCalls.map(c => c.input)).toEqual([{ jobId: 'job-1', expectedPlanVersion: 4 }, { jobId: 'job-1', expectedPlanVersion: 4 }]);
    expect(new Set(applyCalls.map(c => c.idempotencyKey)).size).toBe(2);
    expect(stepName()).toContain('적용 결과');
    fireEvent.click(screen.getByRole('button', { name: '카탈로그로 돌아가기' }));
    await screen.findByRole('button', { name: '모델 등록' }, slow);
  });

  it('skips step 3 when nothing needs a decision', async () => {
    conflicts = false;
    open();
    await paste();
    await screen.findByText('아직 아무것도 저장되지 않았습니다', {}, slow);
    next();
    expect(await screen.findByRole('button', { name: '적용' }, slow)).toBeTruthy();
    expect(stepName()).toContain('적용 결과');
    expect(actions()).not.toContain('importResolve');
  });

  it('shows the refusal sentence and keeps the check button usable', async () => {
    refuse = { outcome: 'invalid', fieldErrors: [{ path: ['text'], code: 'missing_header' }, { path: ['text', 'headers', '모델명'], code: 'missing_header' }] };
    open();
    fireEvent.click(await screen.findByRole('button', { name: '가져오기' }, slow));
    await chooseCsv('missing-model.csv', '설비사명\nA');
    expect(await makerCell()).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '검사' }));
    expect(await screen.findByText(/‘모델명’ 머리글이 없습니다/, {}, slow)).toBeTruthy();
    expect(stepName()).toContain('목록 붙여넣기');
    expect(screen.queryByText(/missing_header/)).toBeNull();
    expect((screen.getByRole('button', { name: '검사' }) as HTMLButtonElement).disabled).toBe(false);
    expect(actions()).toEqual(['importPaste']);
    expect(calls[0]?.input).toEqual({ text: '설비사명\nA', sourceName: 'missing-model.csv' });
    fireEvent.click(screen.getByRole('button', { name: '검사' }));
    await waitFor(() => expect(actions()).toEqual(['importPaste', 'importPaste']), slow);
    expect(calls[1]?.input).toEqual(calls[0]?.input);
  });

  it('asks before leaving and cancels the staged job with its current version', async () => {
    open();
    await paste();
    await screen.findByText('아직 아무것도 저장되지 않았습니다', {}, slow);
    fireEvent.click(screen.getByRole('button', { name: '목록으로' }));
    await screen.findByText('가져오기를 그만둘까요?', {}, slow);
    fireEvent.click(screen.getByText('그만두기'));
    await screen.findByRole('button', { name: '모델 등록' }, slow);
    expect(calls.filter(c => c.action.endsWith('importCancel'))).toHaveLength(1);
    expect(calls.find(c => c.action.endsWith('importCancel'))?.expectedVersion).toBe(String(version));
    expect(actions()).not.toContain('importApply');
  });

  it('focuses the first cell and explains what to add when an empty grid is checked', async () => {
    open();
    fireEvent.click(await screen.findByRole('button', { name: '가져오기' }, slow));
    const check = await screen.findByRole('button', { name: '검사' }, slow);
    expect((check as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(check);
    expect(document.activeElement).toBe(await makerCell());
    expect(screen.getByText('목록을 붙여넣거나 CSV 파일을 열면 검사할 수 있습니다.')).toBeTruthy();
    expect(calls).toEqual([]);
    await fillGrid();
    const ready = screen.getByRole('button', { name: '검사' });
    expect((ready as HTMLButtonElement).disabled).toBe(false);
    expect(ready.getAttribute('aria-describedby')).toBeNull();
  });

  it('leaving a blank step 1 asks nothing and cancels nothing', async () => {
    open();
    fireEvent.click(await screen.findByRole('button', { name: '가져오기' }, slow));
    fireEvent.click(await screen.findByRole('button', { name: '목록으로' }, slow));
    await screen.findByRole('button', { name: '모델 등록' }, slow);
    expect(calls).toEqual([]);
  });

  it('keeps keyboard focus after 건너뛰기: it moves to the step\'s next control, never to body', async () => {
    open();
    await paste();
    await screen.findByText('아직 아무것도 저장되지 않았습니다', {}, slow);
    next();
    await screen.findByText('확인이 필요한 행 1개', {}, slow);
    const skip = screen.getByRole('button', { name: '2행 건너뛰기' });
    skip.focus();
    fireEvent.click(skip);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: '다음 단계' })), slow);
    expect(document.activeElement).not.toBe(document.body);
  });

  it('계속하기 closes the leave dialog and stays on the step', async () => {
    open();
    await paste();
    await screen.findByText('아직 아무것도 저장되지 않았습니다', {}, slow);
    fireEvent.click(screen.getByRole('button', { name: '목록으로' }));
    await screen.findByText('가져오기를 그만둘까요?', {}, slow);
    fireEvent.click(screen.getByRole('button', { name: '계속하기' }));
    await waitFor(() => expect(screen.queryByText('가져오기를 그만둘까요?')).toBeNull(), slow);
    expect(stepName()).toContain('검사 결과');
    expect(actions()).not.toContain('importCancel');
  });

  it('re-pasting keeps the old job and sends no new paste when cancelling it is refused', async () => {
    open();
    await paste();
    await screen.findByText('아직 아무것도 저장되지 않았습니다', {}, slow);
    refuseCancel = true;
    fireEvent.click(screen.getByRole('button', { name: '다시 붙여넣기' }));
    fireEvent.click(await screen.findByRole('button', { name: '검사' }, slow));
    await screen.findByText('이 작업을 할 권한이 없습니다.', {}, slow);
    expect(actions().filter(a => a === 'importPaste')).toHaveLength(1);
  });

  it('a conflict answer stops the apply but keeps the job: leaving still asks and cancels', async () => {
    open();
    fireEvent.click(await toApplyStep());
    applyAnswer = { data: { outcome: 'conflict', reason: 'state' } };
    await screen.findByText('적용을 끝내지 못했습니다', {}, slow);
    fireEvent.click(screen.getByRole('button', { name: '목록으로' }));
    await screen.findByText('가져오기를 그만둘까요?', {}, slow);
    fireEvent.click(screen.getByText('그만두기'));
    await screen.findByRole('button', { name: '모델 등록' }, slow);
    expect(actions()).toContain('importCancel');
  });

  it('exhausted transport retries leave a 다시 적용 button and the exit confirmation', async () => {
    open();
    const apply = await toApplyStep();
    applyAnswer = { outcome: 'error' };
    fireEvent.click(apply);
    await screen.findByText('적용을 끝내지 못했습니다', {}, slow);
    expect(screen.getByRole('button', { name: '다시 적용' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '카탈로그로 돌아가기' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '목록으로' }));
    await screen.findByText('가져오기를 그만둘까요?', {}, slow);
  });

  it('unmounting during an in-flight apply step rejects nothing', async () => {
    open();
    const apply = await toApplyStep();
    let release!: () => void;
    holdApply = new Promise<void>(resolve => { release = resolve; });
    fireEvent.click(apply);
    await waitFor(() => expect(actions()).toContain('importApply'), slow);
    cleanup();
    release();
    await new Promise(resolve => { setTimeout(resolve, 50); });
  });

  describe('draft kept across leaving through the menu', () => {
    it('restores the pasted text and offers 이어서 하기 for a staged job', async () => {
      open();
      await paste();
      await screen.findByText('아직 아무것도 저장되지 않았습니다', {}, slow);
      expect(calls[0]?.input).toEqual({ text: '설비사명\t모델명\nA\tB' });
      cleanup();
      open();
      fireEvent.click(await screen.findByRole('button', { name: '가져오기' }, slow));
      expect(gridValues()).toEqual(['A', '', 'B']);
      const check = screen.getByRole('button', { name: '검사' });
      expect((check as HTMLButtonElement).disabled).toBe(true);
      // #2574: the earlier job's choice is named first, though text is present.
      expect(document.getElementById(check.getAttribute('aria-describedby') ?? '')?.textContent).toBe('이전 작업을 이어서 하거나 새로 시작하면 검사할 수 있습니다.');
      fireEvent.click(screen.getByRole('button', { name: '이어서 하기' }));
      await screen.findByText('아직 아무것도 저장되지 않았습니다', {}, slow);
      expect(stepName()).toContain('검사 결과');
    });

    it('새로 시작 cancels the saved job and clears the text', async () => {
      open();
      await paste();
      await screen.findByText('아직 아무것도 저장되지 않았습니다', {}, slow);
      cleanup();
      calls = [];
      open();
      fireEvent.click(await screen.findByRole('button', { name: '가져오기' }, slow));
      fireEvent.click(await screen.findByRole('button', { name: '새로 시작' }, slow));
      await waitFor(() => expect(gridValues()).toEqual(['', '', '']), slow);
      expect(actions()).toContain('importCancel');
      // The draft is dropped by a passive effect after the grid clears.
      await waitFor(() => expect(draftSaved()).toBe(false), slow);
    });

    it('is cleared by 그만두기 and by a finished apply', async () => {
      open();
      await paste();
      await screen.findByText('아직 아무것도 저장되지 않았습니다', {}, slow);
      expect(draftSaved()).toBe(true);
      fireEvent.click(screen.getByRole('button', { name: '목록으로' }));
      await screen.findByText('가져오기를 그만둘까요?', {}, slow);
      fireEvent.click(screen.getByText('그만두기'));
      await screen.findByRole('button', { name: '모델 등록' }, slow);
      expect(draftSaved()).toBe(false);
      fireEvent.click(await toApplyStep());
      await screen.findByText('적용했습니다', {}, slow);
      expect(draftSaved()).toBe(false);
    });

    it('asks the browser before unloading while a draft exists, and not when blank', async () => {
      open();
      fireEvent.click(await screen.findByRole('button', { name: '가져오기' }, slow));
      const blank = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(blank);
      expect(blank.defaultPrevented).toBe(false);
      await fillGrid();
      const draft = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(draft);
      expect(draft.defaultPrevented).toBe(true);
    });
  });
  describe('FIX2 review items', () => {
    const userB = testSession(['knowledge:catalog-manage', 'platform:view'], { user: { id: 'other', name: 'other', title: { ko: '다른 사용자', en: 'Other' } } });
    const signInAs = (next: typeof session) => act(() => { currentSession = next; sessionListeners.forEach(l => l()); });

    it('C1: changing the session clears the previous generation’s draft', async () => {
      open();
      await paste();
      await screen.findByText('아직 아무것도 저장되지 않았습니다', {}, slow);
      expect(draftSaved()).toBe(true);
      signInAs(userB);
      expect(gridValues()).toEqual(['', '', '']);
      expect(screen.queryByRole('button', { name: '이어서 하기' })).toBeNull();
      expect(savedDraft()).toBeNull();
      signInAs(session);
      expect(gridValues()).toEqual(['', '', '']);
      expect(screen.queryByRole('button', { name: '이어서 하기' })).toBeNull();
    });

    const reopenApplying = async () => {
      open();
      await paste();
      await screen.findByText('아직 아무것도 저장되지 않았습니다', {}, slow);
      cleanup();
      applied = 1;
      open();
      fireEvent.click(await screen.findByRole('button', { name: '가져오기' }, slow));
      fireEvent.click(await screen.findByRole('button', { name: '이어서 하기' }, slow));
    };

    it('C2: resuming an applying job keeps its id and offers 다시 적용, which continues the apply', async () => {
      await reopenApplying();
      const again = await screen.findByRole('button', { name: '다시 적용' }, slow);
      expect(savedDraft()?.jobId).toBe('job-1');
      expect(screen.queryByText(/이어서 할 수 없습니다/)).toBeNull();
      fireEvent.click(again);
      await screen.findByText('적용했습니다', {}, slow);
      expect(actions()).toContain('importApply');
      expect(draftSaved()).toBe(false);
    });

    it('C2: leaving an applying job asks, says rows may be applied already, and abandons without cancelling', async () => {
      await reopenApplying();
      await screen.findByRole('button', { name: '다시 적용' }, slow);
      calls = [];
      fireEvent.click(screen.getByRole('button', { name: '목록으로' }));
      await screen.findByText(/이미 카탈로그에 반영됐을 수 있습니다/, {}, slow);
      fireEvent.click(screen.getByText('그만두기'));
      await screen.findByRole('button', { name: '모델 등록' }, slow);
      expect(actions()).not.toContain('importCancel');
      expect(draftSaved()).toBe(false);
    });

    it('C2: resuming a job that already ended says so and clears the saved draft', async () => {
      open();
      await paste();
      await screen.findByText('아직 아무것도 저장되지 않았습니다', {}, slow);
      cleanup();
      applied = 2;
      open();
      fireEvent.click(await screen.findByRole('button', { name: '가져오기' }, slow));
      fireEvent.click(await screen.findByRole('button', { name: '이어서 하기' }, slow));
      await screen.findByText(/이어서 할 수 없습니다/, {}, slow);
      await waitFor(() => expect(draftSaved()).toBe(false), slow);
    });

    it('C3: a partial failure whose status re-read fails still offers 실패 행 다시 적용', async () => {
      open();
      const apply = await toApplyStep();
      failDetailAfterApply = true;
      applyAnswer = { data: { outcome: 'progress', jobId: 'job-1', status: 'partial_failure', planVersion: 4, remaining: 0, counts: { applied: 1, unchanged: 0, skipped: 1, excluded: 1, unresolved: 0, conflict: 0, failed: 1, remaining: 0 } } };
      fireEvent.click(apply);
      await screen.findByText('일부 행을 반영하지 못했습니다', {}, slow);
      expect(screen.getByRole('button', { name: '실패 행 다시 적용' })).toBeTruthy();
      expect(screen.getByText('작업 상태: ' + JOB_STATUS_LABEL['partial_failure'])).toBeTruthy();
    });

    it('C5: a paste that succeeds but whose detail read fails keeps the job id and offers retry and cancel', async () => {
      detailFails = true;
      open();
      await paste();
      await screen.findByText('데이터를 불러오지 못했습니다', {}, slow);
      await waitFor(() => expect(savedDraft()?.jobId).toBe('job-1'), slow);
      detailFails = false;
      const retry = await screen.findByRole('button', { name: '이어서 하기' }, slow);
      await waitFor(() => expect((retry as HTMLButtonElement).disabled).toBe(false), slow);
      fireEvent.click(retry);
      await screen.findByText('아직 아무것도 저장되지 않았습니다', {}, slow);
      expect(stepName()).toContain('검사 결과');
      expect(actions().filter(a => a === 'importPaste')).toHaveLength(1);
    });

    it('C2: the job id is in the draft while the detail read is still pending, and stays after an unmount mid-read', async () => {
      let release!: () => void;
      holdDetail = new Promise<void>(resolve => { release = resolve; });
      open();
      await paste();
      await waitFor(() => expect(actions()).toContain('importPaste'), slow);
      await waitFor(() => expect(savedDraft()?.jobId).toBe('job-1'), slow);
      cleanup();
      await act(async () => { release(); await Promise.resolve(); });
      expect(savedDraft()?.jobId).toBe('job-1');
      holdDetail = null;
      open();
      fireEvent.click(await screen.findByRole('button', { name: '가져오기' }, slow));
      expect(await screen.findByRole('button', { name: '이어서 하기' }, slow)).toBeTruthy();
    });

    it('C1: a failed re-read before 다시 적용 keeps the stopped recovery and never says nothing was saved', async () => {
      await reopenApplying();
      const again = await screen.findByRole('button', { name: '다시 적용' }, slow);
      detailFails = true;
      fireEvent.click(again);
      await screen.findByText('데이터를 불러오지 못했습니다', {}, slow);
      const retry = await screen.findByRole('button', { name: '다시 적용' }, slow);
      await waitFor(() => expect((retry as HTMLButtonElement).disabled).toBe(false), slow);
      expect(screen.queryByText('아직 아무것도 저장되지 않았습니다')).toBeNull();
      expect(screen.queryByRole('button', { name: '적용' })).toBeNull();
      expect(savedDraft()?.jobId).toBe('job-1');
      detailFails = false;
      fireEvent.click(retry);
      await screen.findByText('적용했습니다', {}, slow);
    });

    it('C5: after the failed read, 새로 시작 cancels that job', async () => {
      detailFails = true;
      open();
      await paste();
      await screen.findByText('데이터를 불러오지 못했습니다', {}, slow);
      detailFails = false;
      const fresh = await screen.findByRole('button', { name: '새로 시작' }, slow);
      await waitFor(() => expect((fresh as HTMLButtonElement).disabled).toBe(false), slow);
      fireEvent.click(fresh);
      await waitFor(() => expect(actions()).toContain('importCancel'), slow);
      await waitFor(() => expect(draftSaved()).toBe(false), slow);
    });
  });
});

it('uses the shared sticky conflict table with numeric alignment (#2192)', async () => {
  mountWith({ registry, adapter, ui: <CatalogManagement /> });
  await paste();
  await screen.findByText('아직 아무것도 저장되지 않았습니다', {}, slow);
  next();
  const header = await screen.findByRole('columnheader', { name: '행' }, slow);
  expect(header.classList.contains('text-right')).toBe(true);
  expect(header.classList.contains('border-b')).toBe(true);
  expect(header.closest('thead')!.classList.contains('sticky')).toBe(true);
});

describe('importPaste input', () => {
  const canonical = '설비사명\t공정명\t모델명';
  const namesOnly = '설비사명\t모델명';
  const row = 'Maker\tEtch\tModel';
  const capRows = Array.from({ length: 1000 }, (_, index) => `Maker\tEtch\tModel ${index + 1}`).join('\n');
  const unchanged = ['Keep Maker', 'Etch', 'Keep Model'];
  const csvText = '\uFEFFmodel_name,vendor_name,process_names\r\n"File, Model",File Maker,"Etch, CMP"\r\n';
  const mixedRowMessage = '머리글 낱말이 든 행입니다. 그 셀을 고치거나 행을 삭제해 주세요. 머리글 낱말과 같은 실제 이름은 CSV 파일로 가져오세요.';
  const mixedRow = 'Keep Maker\tETCH\tmodel_code';

  async function expectBlockedGrid(expected: string[]) {
    expect(gridValues()).toEqual(expected);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '검사' })); });
    expect(calls).toEqual([]);
    expect(gridValues()).toEqual(expected);
    expect(screen.getByText(mixedRowMessage)).toBeTruthy();
  }

  beforeEach(async () => {
    open();
    fireEvent.click(await screen.findByRole('button', { name: '가져오기' }, slow));
  });

  it.each([
    ['the Korean template', `${canonical}\n${row}`, `${canonical}\n${row}`],
    ['the English template', `vendor_name\tprocess_names\tmodel_name\n${row}`, `${canonical}\n${row}`],
    ['a reordered template', 'model_name\tvendor_name\tprocess_names\nModel\tMaker\tEtch', `${canonical}\n${row}`],
    ['a two-column template', 'vendor_name\tmodel_name\n"Preview\nMaker"\t"Model ""A"""', `${namesOnly}\nPreview Maker\t"Model ""A"""`],
    ['a three-column template with no process values', `${canonical}\nMaker\t\tModel`, `${namesOnly}\nMaker\tModel`],
    ['a process value in a later row', `${canonical}\nMaker\t\tModel 1\nMaker\tEtch\tModel 2`, `${canonical}\nMaker\t\tModel 1\nMaker\tEtch\tModel 2`],
    ['an unrecognized first row', 'Vendor\tProcess\tModel', `${canonical}\nVendor\tProcess\tModel`],
    ['a header and 1,000 data rows', `${canonical}\n${capRows}`, `${canonical}\n${capRows}`],
  ])('sends the exact mapped text for %s', async (_case, range, text) => {
    await fillGrid(range);
    fireEvent.click(screen.getByRole('button', { name: '검사' }));
    await waitFor(() => expect(calls[0]?.input).toEqual({ text }), slow);
  });

  it.each([
    ['the Korean header only', canonical],
    ['the English header only', 'vendor_name\tprocess_names\tmodel_name'],
  ])('leaves the empty grid unchanged and sends nothing for %s', async (_case, header) => {
    await fillGrid(header);
    fireEvent.click(screen.getByRole('button', { name: '검사' }));
    expect(gridValues()).toEqual(['', '', '']);
    expect(screen.getByText('목록을 붙여넣거나 CSV 파일을 열면 검사할 수 있습니다.')).toBeTruthy();
    expect(calls).toEqual([]);
  });

  it.each(['제조사\tNotes\t모델', 'Notes\t공정명\t모델명'])('keeps the draft and sends nothing for the refused header %s', async header => {
    await fillGrid(unchanged.join('\t'));
    await fillGrid(`${header}\nNew\tEtch\tNew Model`);
    expect(screen.getByText(/Notes.*머리글을 확인해 주세요/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '검사' }));
    expect(gridValues()).toEqual(unchanged);
    expect(calls).toEqual([]);
  });

  it.each([
    ['a code-only header', 'vendor_code\tprocess_codes\tmodel_code\nV\tP\tM', 'vendor_code'],
    ['a name and code header', 'vendor_name\tprocess_codes\tmodel_name\nMaker\tP\tModel', 'process_codes'],
    ['a single code header', 'model_code', 'model_code'],
  ])('refuses %s and directs the user to CSV without changing the draft', async (_case, range, column) => {
    await fillGrid(unchanged.join('\t'));
    const before = savedDraft();
    expect(before?.rows).toEqual([unchanged]);
    await fillGrid(range);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '검사' })); });
    expect(gridValues()).toEqual(unchanged);
    expect(savedDraft()).toEqual(before);
    expect(calls).toEqual([]);
    expect(screen.getByText(`‘${column}’ 열이 포함된 목록은 CSV 파일로 열어 주세요.`)).toBeTruthy();
  });

  it.each([
    ['code aliases', ['vendor_code', 'process_codes', 'model_code']],
    ['mixed aliases outside their columns', ['model_name', 'process_codes', 'vendor_name']],
  ])('marks a typed row of %s as a header and blocks checking', async (_case, header) => {
    const cells = within(screen.getByRole('table', { name: '붙여넣을 목록' })).getAllByRole('textbox');
    header.forEach((value, index) => fireEvent.change(cells[index]!, { target: { value } }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '검사' })); });
    expect(calls).toEqual([]);
    expect(screen.getByText('머리글 낱말이 든 행입니다. 그 셀을 고치거나 행을 삭제해 주세요. 머리글 낱말과 같은 실제 이름은 CSV 파일로 가져오세요.')).toBeTruthy();
    expect(document.activeElement).toBe(cells[0]);
    expect(gridValues()).toEqual(header);
  });

  it('checks a file with code headers byte for byte', async () => {
    const text = '\uFEFFvendor_code,process_codes,model_code\r\nV,P,M\r\n';
    await chooseCsv('codes.csv', text);
    fireEvent.click(screen.getByRole('button', { name: '검사' }));
    await waitFor(() => expect(calls[0]?.input).toEqual({ text, sourceName: 'codes.csv' }), slow);
  });

  it('keeps the repeated template line in the draft and blocks checking', async () => {
    await fillGrid(`${canonical}\n${row}\nvendor_name\tprocess_names\tmodel_name\nMaker\tCMP\tOther`);
    const before = gridValues();
    expect(before).toEqual(['Maker', 'Etch', 'Model', 'vendor_name', 'process_names', 'model_name', 'Maker', 'CMP', 'Other']);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '검사' })); });
    expect(calls).toEqual([]);
    expect(screen.getByText('머리글 낱말이 든 행입니다. 그 셀을 고치거나 행을 삭제해 주세요. 머리글 낱말과 같은 실제 이름은 CSV 파일로 가져오세요.')).toBeTruthy();
    expect(gridValues()).toEqual(before);
  });

  it('H2 blocks two-column repeated headers merged with a saved process cell', async () => {
    fireEvent.click(screen.getByRole('button', { name: '행 추가' }));
    fireEvent.change(screen.getByRole('textbox', { name: '2 · 공정명' }), { target: { value: 'ETCH' } });
    await fillGrid('vendor_name\tmodel_name\nMaker\tModel\nvendor_name\tmodel_name');
    await expectBlockedGrid(['Maker', '', 'Model', 'vendor_name', 'ETCH', 'model_name']);
  });

  it('H2 blocks a mixed code-header row below a data row', async () => {
    await fillGrid(`${row}\nvendor_code\tNotes\tmodel_code`);
    await expectBlockedGrid(['Maker', 'Etch', 'Model', 'vendor_code', 'Notes', 'model_code']);
  });

  it('H2 blocks a directly typed header word in a data row', async () => {
    await fillGrid('Keep Maker\tETCH\tKeep Model');
    const model = screen.getByRole('textbox', { name: '1 · 모델명' });
    fireEvent.change(model, { target: { value: 'model_code' } });
    await expectBlockedGrid(mixedRow.split('\t'));
  });

  it('H2 blocks a restored mixed draft before any edit', async () => {
    await fillGrid('Keep Maker\tETCH\tKeep Model');
    fireEvent.change(screen.getByRole('textbox', { name: '1 · 모델명' }), { target: { value: 'model_code' } });
    expect(savedDraft()?.rows).toEqual([mixedRow.split('\t')]);
    cleanup();
    open();
    fireEvent.click(await screen.findByRole('button', { name: '가져오기' }, slow));
    await expectBlockedGrid(mixedRow.split('\t'));
  });

  it('H2 blocks a header word inserted by native plain-text paste', async () => {
    await fillGrid('Keep Maker\tETCH\tKeep Model');
    const model = screen.getByRole('textbox', { name: '1 · 모델명' });
    fireEvent.keyDown(model, { key: 'v', shiftKey: true, metaKey: true });
    const event = createEvent.paste(model, { clipboardData: { getData: () => 'model_code' } });
    fireEvent(model, event);
    expect(event.defaultPrevented).toBe(false);
    // jsdom dispatches the paste event without performing the browser's insertion.
    fireEvent.input(model, { target: { value: 'model_code' } });
    await expectBlockedGrid(mixedRow.split('\t'));
  });

  it.each([
    ['checks the file text byte for byte', { remove: false }],
    ['checks the untouched grid after removing the file', { remove: true }],
  ] as const)('%s', async (_case, { remove }) => {
    await fillGrid(unchanged.join('\t'));
    await chooseCsv('models.csv', csvText);
    const maker = await makerCell();
    expect(maker.disabled).toBe(true);
    expect(screen.getByRole<HTMLButtonElement>('button', { name: '1행 삭제' }).disabled).toBe(true);
    expect(screen.getByRole<HTMLButtonElement>('button', { name: '행 추가' }).disabled).toBe(true);
    await fillGrid('Changed\tChanged\tChanged');
    expect(gridValues()).toEqual(unchanged);
    if (remove) {
      fireEvent.click(screen.getByRole('button', { name: 'CSV 제거' }));
      expect(screen.queryByText('· 파일 models.csv')).toBeNull();
      expect(maker.disabled).toBe(false);
      expect(gridValues()).toEqual(unchanged);
    }
    fireEvent.click(screen.getByRole('button', { name: '검사' }));
    const expected = remove ? { text: `${canonical}\n${unchanged.join('\t')}` } : { text: csvText, sourceName: 'models.csv' };
    await waitFor(() => expect(calls[0]?.input).toEqual(expected), slow);
  });
});

describe('ImportWizard refused export focus (#4819)', () => {
  it('moves focus to the step heading when an export read is refused while the export menu is closing', async () => {
    open();
    await paste();
    await screen.findByText('아직 아무것도 저장되지 않았습니다', {}, slow);
    const exportButton = await screen.findByRole('button', { name: /^내보내기/ }, slow);
    exportButton.focus();
    fireEvent.keyDown(exportButton, { key: 'Enter' });
    const exportItem = await screen.findByRole('menuitem', { name: /CSV로 내보내기/ }, slow);

    detailFails = 'forbidden';
    fireEvent.click(exportItem);

    await waitFor(() => expect(screen.queryByRole('button', { name: /^내보내기/ })).toBeNull(), slow);
    await waitFor(() => expect(document.activeElement).not.toBe(document.body), slow);
    expect(document.activeElement?.tagName).toBe('H3');
  });
});

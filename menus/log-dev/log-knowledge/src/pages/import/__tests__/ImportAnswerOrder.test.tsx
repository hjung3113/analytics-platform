// @vitest-environment jsdom
// Which job answers may change the wizard (#3930): every answer here is held on its own and delivered in the order the test states.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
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
type Done = ActionResponse<never>;
const envelope = (over: object): Detail => ({ data: null, assessments: [], trust: null, correlationId: 'test', ...over }) as unknown as Detail;
const answer = (over: Partial<ActionResponse<unknown>> = {}): Done =>
  ({ outcome: 'ok', data: null, version: null, fieldErrors: [], replayed: false, correlationId: 'test', ...over }) as Done;
const FORBIDDEN = envelope({ outcome: 'forbidden' });
const RETRYABLE = envelope({ outcome: 'error', recovery: { retryable: true } });
const REFUSED = '이 Scope에 접근 권한이 없습니다';
const PASSING = '데이터를 불러오지 못했습니다';

const NO_COUNTS: ImportApplyCounts = { applied: 0, unchanged: 0, skipped: 0, excluded: 0, unresolved: 0, conflict: 0, failed: 0, remaining: 0 };
const row = (rowNo: number, planState: ImportRowView['planState'] = 'new'): ImportRowView => ({
  rowNo, raw: { 설비사명: `M${rowNo}`, 공정명: '', 모델명: `Model ${rowNo}` }, normalized: null,
  errors: planState === 'conflict' ? [{ field: 'model_name', code: 'ambiguous_name' }] : [],
  planState, targetId: null, targetVersion: null, resolution: null, mapTargetId: null, applyStatus: null, applyError: null, resultTargetId: null, creates: null,
});

/** The wizard reads whole jobs (and exports) by 200, a rows table by 25 and a job's state by 1. */
const WHOLE = 200, TABLE = 25, STATE = 1;
type Held<T> = { size: number; name: string; release: (value: T) => Promise<void> };

let status: ImportJobStatus;
let checked: ImportJobStatus;
let counts: ImportApplyCounts;
let rows: ImportRowView[];
let holdSizes: number[];
let holdActions: string[];
let reads: Held<Detail>[];
let actions: Held<Done>[];
let writes: string[];
let applied: () => Done;
/** What a read of the job's state answers, when it is not the job. */
let stateAnswer: Detail | null;
let restoreGeometry: () => void;

const current = () => envelope({ outcome: 'ok', data: { job: { id: 'job-1', status, planVersion: 1, rowVersion: 1, mapping: null, headers: [] }, rows, total: rows.length, applyCounts: counts } });
function hold<T>(into: Held<T>[], size: number, name: string): Promise<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  into.push({ size, name, release: value => act(async () => { resolve(value); await promise; await new Promise(done => { setTimeout(done, 0); }); }) });
  return promise;
}

const adapter = testAdapter({
  session: () => session,
  menuQuery: async (req: MenuQuery) => {
    if (req.endpoint !== 'logKnowledge.importDetail') return envelope({ outcome: 'ok', data: { rows: [], total: 0 } });
    const { pageSize } = req.params as { pageSize: number };
    if (holdSizes.includes(pageSize)) return hold(reads, pageSize, 'read');
    return (pageSize === STATE ? stateAnswer : null) ?? current();
  },
  menuAction: async (req: MenuAction) => {
    const name = req.action.replace('logKnowledge.', '');
    writes.push(name);
    if (holdActions.includes(name)) return hold(actions, 0, name);
    if (name === 'importPaste') { status = 'mapped'; return answer({ data: { jobId: 'job-1', rowCount: rows.length, status } }); }
    if (name === 'importValidate') { status = checked; return answer({ data: { jobId: 'job-1', status, planVersion: 1 }, version: '1' }); }
    if (name === 'importApply') return applied();
    return answer();
  },
});

const slow = { timeout: 8000 };
vi.setConfig({ testTimeout: 30000 });
beforeEach(() => {
  status = 'mapped'; checked = 'review_required'; counts = NO_COUNTS; rows = [row(1), row(2, 'conflict')];
  holdSizes = []; holdActions = []; reads = []; actions = []; writes = []; stateAnswer = null;
  applied = () => answer({ outcome: 'error' });
  clearDraft();
  restoreGeometry = stubCompactTableGeometry();
});
afterEach(() => { cleanup(); restoreGeometry(); });

const button = (name: string) => screen.queryAllByRole<HTMLButtonElement>('button', { name })[0] ?? null;
const press = async (name: string) => {
  await waitFor(() => expect(button(name)?.disabled).toBe(false), slow);
  fireEvent.click(button(name)!);
};
const summary = () => document.querySelector('section dl');
/** The n-th held read of a size, once it was asked. */
const asked = async (size: number, at = 0) => {
  await waitFor(() => expect(reads.filter(read => read.size === size).length).toBeGreaterThan(at), slow);
  return reads.filter(read => read.size === size)[at]!;
};
const sent = async (name: string) => {
  await waitFor(() => expect(actions.some(action => action.name === name)).toBe(true), slow);
  return actions.find(action => action.name === name)!;
};
const settle = () => act(async () => { await new Promise(done => { setTimeout(done, 20); }); });

async function paste() {
  const onExit = vi.fn();
  window.history.replaceState(null, '', '/log/knowledge/catalog?v=1&tab=model');
  mountWith({ registry, adapter, ui: <><button type="button">바깥</button><ImportWizard onExit={onExit} /></> });
  fireEvent.change(await screen.findByRole('textbox', { name: '1 · 설비사명' }, slow), { target: { value: 'M1' } });
  fireEvent.change(screen.getByRole('textbox', { name: '1 · 모델명' }), { target: { value: 'Model 1' } });
  await press('검사');
  return onExit;
}
async function toPlan() {
  const onExit = await paste();
  await screen.findByText('Model 1', {}, slow);
  writes = [];
  return onExit;
}
async function toApply() {
  checked = 'validated'; rows = [row(1), row(2)];
  await paste();
  await screen.findByRole('button', { name: '적용' }, slow);
}
const sortButton = () => within(screen.getByRole('columnheader', { name: /^행/ })).getAllByRole<HTMLButtonElement>('button')[0]!;
/** Asks the rows table for another page while something else is under way. */
const askTablePage = async (at = 0) => { fireEvent.click(sortButton()); return asked(TABLE, at); };
const startExport = async () => {
  fireEvent.keyDown(screen.getByRole('button', { name: /^내보내기/ }), { key: 'Enter' });
  fireEvent.click(await screen.findByRole('menuitem', { name: /전체.*CSV/ }, slow));
  return asked(WHOLE);
};
/** A recheck whose read of the whole job is held, over a plan that gets a third row. */
const startRecheck = async (at = 0) => {
  holdSizes = [WHOLE, TABLE];
  await press('다시 검사');
  const whole = await asked(WHOLE, at);
  rows = [row(1), row(2), row(3)];
  return whole;
};
const newPlanShows = () => {
  expect(summary()?.textContent ?? 'none').toContain('새로 추가3');
  expect(screen.queryByText(REFUSED)).toBeNull();
};
const withdrawn = () => {
  expect(screen.getByText(REFUSED)).toBeTruthy();
  expect(summary()).toBeNull();
  expect(button('다시 검사')).toBeNull();
  expect(button('이어서 하기')).toBeTruthy();
};
/** A browser takes the focus from a button that is switched off, without a blur the page can act on. jsdom refuses to, so it is done by hand. */
const loseFocusWhileOff = (control: HTMLButtonElement) => {
  const quiet = (event: Event) => { event.stopImmediatePropagation(); };
  for (const type of ['blur', 'focusout']) window.addEventListener(type, quiet, true);
  control.disabled = false;
  control.blur();
  control.disabled = true;
  for (const type of ['blur', 'focusout']) window.removeEventListener(type, quiet, true);
};
const openLeave = async () => { await press('목록으로'); await screen.findByRole('alertdialog', {}, slow); };

describe('a table or export answer around a recheck', () => {
  it('order 1: a table page asked later that answers first does not drop the new plan', async () => {
    await toPlan();
    const whole = await startRecheck();
    const page = await askTablePage();
    await page.release(current());
    await whole.release(current());
    newPlanShows();
  });

  it.each([['ok', () => current()], ['retryable', () => RETRYABLE]] as const)('order 2: a table page refused first stays refused after the recheck answers %s', async (_name, late) => {
    await toPlan();
    const whole = await startRecheck();
    const page = await askTablePage();
    await page.release(FORBIDDEN);
    withdrawn();
    await whole.release(late());
    withdrawn();
    expect(screen.queryByText(PASSING)).toBeNull();
  });

  it('order 3: an export refused after a later table page answered still withdraws the plan', async () => {
    await toPlan();
    holdSizes = [WHOLE, TABLE];
    const whole = await startExport();
    const page = await askTablePage();
    await page.release(current());
    expect(summary()).toBeTruthy();
    await whole.release(FORBIDDEN);
    withdrawn();
  });
});

describe('a read before a cancel', () => {
  it('order 4: refused after a newer read of the job was accepted, it changes nothing', async () => {
    const onExit = await toPlan();
    holdActions = ['importValidate'];
    await press('다시 검사');
    const check = await sent('importValidate');
    holdSizes = [STATE, WHOLE];
    await openLeave();
    await press('그만두기');
    const before = await asked(STATE);
    await check.release(answer({ data: { jobId: 'job-1', status: 'review_required', planVersion: 1 }, version: '1' }));
    rows = [row(1), row(2), row(3)];
    await (await asked(WHOLE)).release(current());
    await before.release(FORBIDDEN);
    newPlanShows();
    expect(writes).toEqual(['importValidate']);
    expect(onExit).not.toHaveBeenCalled();
    expect(screen.getByText(importMessages.cancelExitFailed.ko)).toBeTruthy();
  });

  it('three reads B, A, C: C refused, then B refused, then A answered keeps the plan withdrawn', async () => {
    await toPlan();
    holdActions = ['importValidate'];
    await press('다시 검사');
    const check = await sent('importValidate');
    holdSizes = [STATE, WHOLE];
    await openLeave();
    await press('그만두기');
    const b = await asked(STATE);
    await check.release(answer({ data: { jobId: 'job-1', status: 'review_required', planVersion: 1 }, version: '1' }));
    const a = await asked(WHOLE);
    await press('계속하기');
    await openLeave();
    await press('그만두기');
    const c = await asked(STATE, 1);
    await c.release(FORBIDDEN);
    await b.release(FORBIDDEN);
    await a.release(current());
    await press('계속하기');
    withdrawn();
  });
});

describe('the counts of an apply', () => {
  it('order 5: the first counts stay, as last confirmed, when the read before the second apply is refused', async () => {
    await toApply();
    applied = () => {
      status = 'partial_failure'; counts = { ...NO_COUNTS, applied: 1, failed: 1 };
      return answer({ data: { outcome: 'progress', jobId: 'job-1', status, planVersion: 1, remaining: 0, counts } });
    };
    await press('적용');
    await screen.findByText('적용 결과 행', {}, slow);
    writes = [];
    holdSizes = [WHOLE];
    await press('실패 행 다시 적용');
    await (await asked(WHOLE)).release(FORBIDDEN);
    expect(summary()?.textContent ?? 'none').toContain('반영1');
    expect(summary()?.textContent ?? 'none').toContain('실패1');
    expect(screen.getByText(/마지막으로 확인한 값/)).toBeTruthy();
    expect(button('실패 행 다시 적용')).toBeNull();
    expect(writes).toEqual([]);
  });

  it('order 6: newer counts of the read before the second apply win over the first apply’s', async () => {
    await toApply();
    applied = () => {
      status = 'partial_failure'; counts = { ...NO_COUNTS, applied: 1, failed: 1 };
      return answer({ data: { outcome: 'progress', jobId: 'job-1', status, planVersion: 1, remaining: 0, counts } });
    };
    await press('적용');
    await screen.findByText('적용 결과 행', {}, slow);
    counts = { ...NO_COUNTS, applied: 5, failed: 1 };
    applied = () => answer({ outcome: 'error' });
    holdSizes = [WHOLE, STATE];
    await press('실패 행 다시 적용');
    await (await asked(WHOLE)).release(current());
    await (await asked(STATE)).release(RETRYABLE);
    expect(summary()?.textContent ?? 'none').toContain('반영5');
    expect(screen.getByText(/마지막으로 확인한 값/)).toBeTruthy();
  });

  it('the first counts stay when the second apply reports none and the read after it is refused', async () => {
    await toApply();
    applied = () => {
      status = 'partial_failure'; counts = { ...NO_COUNTS, applied: 1, failed: 1 };
      return answer({ data: { outcome: 'progress', jobId: 'job-1', status, planVersion: 1, remaining: 0, counts } });
    };
    await press('적용');
    await screen.findByText('적용 결과 행', {}, slow);
    applied = () => { stateAnswer = FORBIDDEN; return answer({ outcome: 'error' }); };
    await press('실패 행 다시 적용');
    await screen.findByText(REFUSED, {}, slow);
    expect(summary()?.textContent ?? 'none').toContain('반영1');
    expect(screen.getByText(/마지막으로 확인한 값/)).toBeTruthy();
  });
});

describe('Leave', () => {
  it('order 7: pressed twice, it reads once and cancels once', async () => {
    const onExit = await toPlan();
    holdSizes = [STATE];
    holdActions = ['importCancel'];
    await openLeave();
    await press('그만두기');
    fireEvent.click(button('그만두기')!);
    const read = await asked(STATE);
    await settle();
    expect(reads).toHaveLength(1);
    await read.release(current());
    const cancel = await sent('importCancel');
    expect(button('계속하기')?.disabled).toBe(true);
    expect(button('그만두기')?.disabled).toBe(true);
    fireEvent.keyDown(screen.getByRole('alertdialog'), { key: 'Escape' });
    expect(screen.queryByRole('alertdialog')).toBeTruthy();
    await cancel.release(answer());
    expect(writes).toEqual(['importCancel']);
    expect(onExit).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['계속하기', () => { fireEvent.click(button('계속하기')!); }],
    ['Escape', () => { fireEvent.keyDown(screen.getByRole('alertdialog'), { key: 'Escape' }); }],
  ] as const)('order 7: %s during the read before the cancel stops it, and Leave works again', async (_name, stop) => {
    const onExit = await toPlan();
    holdSizes = [STATE];
    await openLeave();
    await press('그만두기');
    const read = await asked(STATE);
    stop();
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull(), slow);
    await read.release(current());
    await settle();
    expect(writes).toEqual([]);
    expect(onExit).not.toHaveBeenCalled();
    expect(summary()).toBeTruthy();
    holdSizes = [];
    await openLeave();
    await press('그만두기');
    await waitFor(() => expect(onExit).toHaveBeenCalledTimes(1), slow);
    expect(writes).toEqual(['importCancel']);
  });

  it('order 8: a cancel that conflicts with a running check says so, is not sent again by itself, and works when pressed again', async () => {
    const onExit = await toPlan();
    holdActions = ['importValidate', 'importCancel'];
    await press('다시 검사');
    const check = await sent('importValidate');
    await openLeave();
    button('그만두기')!.focus();
    await press('그만두기');
    const cancel = await sent('importCancel');
    loseFocusWhileOff(button('그만두기')!);
    expect(document.activeElement === document.body).toBe(true);
    await cancel.release(answer({ outcome: 'conflict', version: '2' }));
    expect(await screen.findByText(importMessages.cancelExitFailed.ko, {}, slow)).toBeTruthy();
    expect(document.activeElement === button('그만두기')).toBe(true);
    await settle();
    expect(writes).toEqual(['importValidate', 'importCancel']);
    expect(onExit).not.toHaveBeenCalled();
    holdActions = ['importValidate'];
    await press('그만두기');
    await waitFor(() => expect(onExit).toHaveBeenCalledTimes(1), slow);
    expect(writes).toEqual(['importValidate', 'importCancel', 'importCancel']);
    await check.release(answer({ outcome: 'conflict', version: '3' }));
  });

  it('«그래도 나가기» during another try leaves without a cancel', async () => {
    const onExit = await toPlan();
    stateAnswer = RETRYABLE;
    await openLeave();
    await press('그만두기');
    await screen.findByText(importMessages.cancelExitFailed.ko, {}, slow);
    holdSizes = [STATE];
    await press('그만두기');
    const read = await asked(STATE);
    await press('그래도 나가기');
    await read.release(current());
    await settle();
    expect(writes).toEqual([]);
    expect(onExit).toHaveBeenCalledTimes(1);
  });
});

describe('keyboard focus in the rows table', () => {
  it('goes to the step heading when a recheck on the same step replaces the table', async () => {
    await toPlan();
    const whole = await startRecheck();
    const control = sortButton();
    control.focus();
    expect(document.activeElement === control).toBe(true);
    await whole.release(current());
    newPlanShows();
    expect(control.isConnected).toBe(false);
    await waitFor(() => expect(document.activeElement === screen.getByRole('heading', { level: 3 })).toBe(true), slow);
  });

  it('is not taken from a control outside when the table is replaced', async () => {
    await toPlan();
    const whole = await startRecheck();
    sortButton().focus();
    button('바깥')!.focus();
    await whole.release(current());
    newPlanShows();
    expect(document.activeElement === button('바깥')).toBe(true);
  });
});

/**
 * Both answers arrive in one turn: the refusal of a question asked later, and the `ok` a caller is still carrying to where it uses it.
 * `ticks`: how many promise steps the refusal comes behind the `ok` (negative: before it). A plan passes more steps than a single page,
 * so the refusal has to come some steps behind to land between the plan's arrival and its use.
 */
const sameTurn = (ok: Held<Detail>, refused: Held<Detail>, ticks: number) => act(async () => {
  const done: Promise<void>[] = [];
  const [first, second] = ticks < 0 ? [() => refused.release(FORBIDDEN), () => ok.release(current())] : [() => ok.release(current()), () => refused.release(FORBIDDEN)];
  done.push(first());
  for (let tick = 0; tick < Math.abs(ticks) - (ticks < 0 ? 1 : 0); tick += 1) await Promise.resolve();
  done.push(second());
  await Promise.all(done);
});

describe('a refusal between an answer and its use', () => {
  /** The Leave dialog is open first, so that its read can be asked after the one under test. Nothing else in the wizard asks then. */
  const leaveRead = async (at = 0) => { await press('그만두기'); return asked(STATE, at); };
  const refusedInLeave = async () => {
    expect(await screen.findByText(importMessages.cancelExitFailed.ko, {}, slow)).toBeTruthy();
    await press('계속하기');
    expect(screen.getByText(REFUSED)).toBeTruthy();
  };

  it.each([['the read first', 0], ['the refusal first', -1]] as const)('Leave: an export page refused with the read before the cancel sends no cancel (%s)', async (_name, ticks) => {
    const onExit = await toPlan();
    holdSizes = [WHOLE, STATE];
    const first = await startExport();
    await openLeave();
    const before = await leaveRead();
    await first.release(envelope({ outcome: 'ok', data: { job: { id: 'job-1', status, planVersion: 1, rowVersion: 1, mapping: null, headers: [] }, rows, total: 3, applyCounts: counts } }));
    const second = await asked(WHOLE, 1);
    await sameTurn(before, second, ticks);
    expect(writes).toEqual([]);
    expect(onExit).not.toHaveBeenCalled();
    expect(screen.getByText(REFUSED)).toBeTruthy();
    expect(summary()).toBeNull();
    expect(await screen.findByText(importMessages.cancelExitFailed.ko, {}, slow)).toBeTruthy();
    holdSizes = [];
    await press('그만두기');
    await waitFor(() => expect(onExit).toHaveBeenCalledTimes(1), slow);
    expect(writes).toEqual(['importCancel']);
  });

  it.each([['the read first', 0], ['the refusal first', -1]] as const)('the read after Apply: the refusal wins and the reported counts stay (%s)', async (_name, ticks) => {
    await toApply();
    applied = () => {
      status = 'partial_failure'; counts = { ...NO_COUNTS, applied: 1, failed: 1 };
      return answer({ data: { outcome: 'progress', jobId: 'job-1', status, planVersion: 1, remaining: 0, counts } });
    };
    holdSizes = [STATE];
    const apply = button('적용')!;
    await openLeave();
    fireEvent.click(apply);
    const after = await asked(STATE);
    const refused = await leaveRead(1);
    counts = { ...NO_COUNTS, applied: 7, failed: 1 };
    await sameTurn(after, refused, ticks);
    await refusedInLeave();
    expect(summary()?.textContent ?? 'none').toContain('반영1');
    expect(summary()?.textContent ?? 'none').toContain('실패1');
    expect(screen.getByText(/마지막으로 확인한 값/)).toBeTruthy();
    expect(screen.queryByText('적용 결과 행')).toBeNull();
    expect(button('실패 행 다시 적용')).toBeNull();
    expect(writes.filter(name => name === 'importCancel')).toEqual([]);
  });

  /** The steps a refusal can come behind and still be there before the plan is used: 3 lands right before the use, 4 comes after it. */
  const TICKS = [-1, 0, 1, 2, 3] as const;

  it.each(TICKS)('the read before Apply: no Apply is sent (%i steps)', async ticks => {
    await toApply();
    writes = [];
    holdSizes = [WHOLE, STATE];
    const apply = button('적용')!;
    await openLeave();
    fireEvent.click(apply);
    const before = await asked(WHOLE);
    const refused = await leaveRead();
    await sameTurn(before, refused, ticks);
    expect(writes).toEqual([]);
    await refusedInLeave();
    expect(button('적용')).toBeNull();
    expect(button('이어서 하기')).toBeTruthy();
  });

  it.each(TICKS)('the read after a paste: no check is sent on it (%i steps)', async ticks => {
    holdSizes = [WHOLE, STATE];
    await paste();
    const staged = await asked(WHOLE);
    await openLeave();
    const refused = await leaveRead();
    await sameTurn(staged, refused, ticks);
    expect(writes).toEqual(['importPaste']);
    await refusedInLeave();
    expect(button('이어서 하기')).toBeTruthy();
  });

  it.each(TICKS)('the read after a recheck: the step does not move (%i steps)', async ticks => {
    await toPlan();
    checked = 'validated';
    holdSizes = [WHOLE, STATE];
    await press('다시 검사');
    const whole = await asked(WHOLE);
    await openLeave();
    const refused = await leaveRead();
    await sameTurn(whole, refused, ticks);
    await refusedInLeave();
    withdrawn();
    expect(screen.getByRole('heading', { level: 3 }).textContent).toMatch(/^2\./);
  });

  it.each(TICKS)('«이어서 하기»: the step does not move (%i steps)', async ticks => {
    await toPlan();
    holdSizes = [WHOLE, STATE];
    await press('다시 검사');
    await (await asked(WHOLE)).release(FORBIDDEN);
    withdrawn();
    status = 'validated';
    await press('이어서 하기');
    const whole = await asked(WHOLE, 1);
    await openLeave();
    const refused = await leaveRead();
    await sameTurn(whole, refused, ticks);
    await refusedInLeave();
    withdrawn();
    expect(screen.getByRole('heading', { level: 3 }).textContent).toMatch(/^2\./);
  });
});

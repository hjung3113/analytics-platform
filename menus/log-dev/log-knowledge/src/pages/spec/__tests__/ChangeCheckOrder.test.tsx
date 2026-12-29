// @vitest-environment jsdom
// A check of a spec change (#3930): Add waits for a running page read, asks once and opens only on that answer; Retire and Confirm drop late answers.
import { StrictMode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import type { ActionResponse, ApiResponse, MenuAction, MenuQuery } from '@ap/contracts';
import { useMenuQuery } from '@ap/kernel';
import { testAdapter, testSession } from '@ap/kernel/testing';
import { stubCompactTableGeometry } from '@ap/components/testing';
import { modelSpecEndpoint, type SoftwareRow, type SpecChangeRow } from '../../../endpoints';
import { ChangeDrawer } from '../ChangeDrawer';
import { knowledgeRegistry, mountWith } from '../../test-support';

const modelId = '00000003-0000-4000-8000-000000000008', sw = '00000004-0000-4000-8000-00000000000e';
const registry = knowledgeRegistry(['knowledge:spec-publish', 'knowledge:catalog-manage'], { description: { ko: '로그', en: 'Log' }, homeMenuId: 'log-knowledge-models' });
const software = [{ id: sw, versionLabel: 'v1.0', releaseOrder: 1 }] as unknown as SoftwareRow[];
const answer = (outcome: string, data: unknown = null) => ({ outcome, data, assessments: [], trust: null, correlationId: 'test', ...(outcome === 'error' ? { message: 'network_error', recovery: { retryable: true } } : {}) }) as ApiResponse<never>;
const usable = () => answer('ok', { revision: { id: 'r', modelId, revisionNo: 1, state: 'published', schemaVersion: 1, sourceDocRef: { docLabel: 'Spec', docVersion: '1' }, contentSha256: null, publishedAt: null, publishedBy: null }, modules: [], events: [], relations: [] });
const change = (word: string, version: number): SpecChangeRow => ({
  id: '00000007-0000-4000-8000-000000000002', softwareId: sw, softwareLabel: 'v1.0', endsBeforeSoftwareId: null, endsBeforeLabel: null, targetKind: 'event', targetKey: 'ARM/MOVE', changeKind: 'changed',
  change: { before: { name: `${word}Before` }, after: { name: `${word}After` } }, note: `${word} note`, evidenceRef: null, basedOnRevNo: 1, needsRevalidation: true, revalidationRevNo: 2,
  retiredAt: null, retiredBy: null, retiredByChangeId: null, createdAt: '2026-11-01T00:00:00Z', createdBy: 'admin', version,
});

type Held = { name: string; resolve: (response: ApiResponse<never>) => void };
let holding: boolean, held: Held[], basisAnswer: () => ApiResponse<never>, reads: string[], writes: MenuAction[], outcome: ActionResponse<never>['outcome'], onClose: ReturnType<typeof vi.fn<() => void>>, restore = () => {};
/** The browser's own signal: the Kernel queues a declared read that starts offline. */
const network = (state: 'online' | 'offline') => act(() => { window.dispatchEvent(new Event(state)); });
const slow = { timeout: 8000 };
vi.setConfig({ testTimeout: 30000 });
beforeEach(() => { restore = stubCompactTableGeometry(); holding = false; held = []; basisAnswer = usable; reads = []; writes = []; outcome = 'conflict'; onClose = vi.fn<() => void>(); });
afterEach(() => { network('online'); cleanup(); restore(); });

const CONFLICTED = /다른 변경이 먼저 완료됐습니다/, UNKNOWN = /결과를 확인하지 못했습니다/, NO_SPEC = /발행된 명세를 찾지 못했습니다/, REFUSED = '이 Scope에 접근 권한이 없습니다', FAILED = '데이터를 불러오지 못했습니다';
const RECHECK = '최신 확인 후 다시 검토', PAGE = '명세 새로 읽기';
const STATES = [['forbidden', REFUSED], ['error', FAILED], ['ok', NO_SPEC]] as const;
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });
const note = () => screen.getByLabelText<HTMLTextAreaElement>(/메모/);
const settleAll = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
const heldRead = async (name = 'modelSpec') => { await waitFor(() => expect(held.some(read => read.name === name)).toBe(true), slow); return held.splice(held.findIndex(read => read.name === name), 1)[0]!; };
const deliver = async (read: Held, response: ApiResponse<never>) => { await act(async () => read.resolve(response)); await settleAll(); };

function AddHost() {
  const spec = useMenuQuery(modelSpecEndpoint, { modelId }, true);
  return <><button type="button" onClick={spec.refetch}>{PAGE}</button><ChangeDrawer modelId={modelId} software={software} mode="add" selectedSoftware={null} basis={spec} onClose={onClose} /></>;
}
const rowDrawer = (mode: 'retire' | 'confirm') => <ChangeDrawer modelId={modelId} software={software} row={change('Server', 1)} mode={mode} selectedSoftware={null} onClose={onClose} />;
function mount(ui: React.ReactNode, strict = false) {
  const session = testSession(['platform:view', 'knowledge:spec-publish']);
  const adapter = testAdapter({
    session: () => session,
    menuQuery: async (req: MenuQuery) => {
      const name = req.endpoint.replace('logKnowledge.', '');
      reads.push(name);
      if (holding) return new Promise<ApiResponse<never>>(resolve => { held.push({ name, resolve }); });
      return name === 'modelSpec' ? basisAnswer() : answer('ok', { rows: [change('Fresh', 4)], total: 1 });
    },
    menuAction: async (req: MenuAction) => {
      writes.push(req);
      return { outcome, data: null, version: null, fieldErrors: [], replayed: false, correlationId: 'test' } as unknown as ActionResponse<never>;
    },
  });
  mountWith({ registry, adapter, slot: true, ui: strict ? <StrictMode>{ui}</StrictMode> : ui });
}
type Lock = 'conflict' | 'unknown';
const LOCKS: Lock[] = ['conflict', 'unknown'];
/** Add over a write that ended as `lock`; the page read that follows it answers `after`. */
async function locked(lock: Lock, after = usable, strict = false) {
  mount(<AddHost />, strict);
  fireEvent.change(await screen.findByLabelText(/대상 \(JSON\)/, {}, slow), { target: { value: '{"module":"Typed","event":"MOVE"}' } });
  fireEvent.change(note(), { target: { value: 'typed note' } });
  await waitFor(() => expect(button('추가').disabled).toBe(false), slow);
  outcome = lock; basisAnswer = after;
  fireEvent.click(button('추가'));
  await screen.findByText(lock === 'conflict' ? CONFLICTED : UNKNOWN, {}, slow);
  await settleAll();
  reads = [];
}
/** Add is off in the button and in the form, the typed input is there, and so is the way to ask again. */
function expectClosed() {
  expect(button('추가').disabled).toBe(true);
  fireEvent.submit(note().closest('form')!);
  expect(writes).toHaveLength(1);
  expect(note().value).toBe('typed note');
  expect(button(RECHECK).disabled).toBe(false);
  expect(button('취소').disabled).toBe(false);
}
const expectChecking = () => { expect(button('처리 중…').disabled).toBe(true); expect(button(RECHECK).disabled).toBe(true); expect(button('취소').disabled).toBe(false); };
const lockText = (lock: Lock) => { expect(screen.queryByText(CONFLICTED) !== null).toBe(lock === 'conflict'); expect(screen.queryByText(UNKNOWN) !== null).toBe(lock === 'unknown'); };

// 8
it.each(LOCKS.flatMap(lock => STATES.map(([kind, text]) => [lock, kind, text] as const)))('order 8: after %s and a page read that answers %s, one press opens Add', async (lock, kind, text) => {
  await locked(lock, () => answer(kind), true);
  if (kind !== 'error') expect(screen.getByText(text)).toBeTruthy();
  expectClosed();
  basisAnswer = usable;
  const recheck = button(RECHECK);
  recheck.focus(); fireEvent.click(recheck);
  await waitFor(() => expect(button('추가').disabled).toBe(false), slow);
  expect(reads).toEqual(['modelSpec']);
  expect(note().value).toBe('typed note');
  expect(screen.queryByRole('button', { name: RECHECK })).toBeNull();
  expect(screen.queryByText(text)).toBeNull();
  expect(screen.getByRole('dialog').contains(document.activeElement)).toBe(true);
});
it('order 8: a specification refused before any write leaves the way to ask again', async () => {
  mount(<AddHost />);
  fireEvent.change(await screen.findByLabelText(/메모/, {}, slow), { target: { value: 'typed note' } });
  await waitFor(() => expect(button('추가').disabled).toBe(false), slow);
  basisAnswer = () => answer('forbidden');
  fireEvent.click(button(PAGE));
  await screen.findByText(REFUSED, {}, slow);
  basisAnswer = usable;
  fireEvent.click(button(RECHECK));
  await waitFor(() => expect(button('추가').disabled).toBe(false), slow);
  expect(writes).toHaveLength(0);
});

// 9
it.each(LOCKS)('order 9: after %s, a page read held at the press and then refused is not the answer of the check', async lock => {
  await locked(lock, () => answer('error'));
  holding = true;
  fireEvent.click(button(PAGE));
  const page = await heldRead();
  fireEvent.click(button(RECHECK));
  await settleAll();
  expect(reads).toEqual(['modelSpec']);
  expectChecking();
  await deliver(page, answer('forbidden'));
  expectChecking();
  await deliver(await heldRead(), usable());
  expect(button('추가').disabled).toBe(false);
  expect(screen.queryByText(REFUSED)).toBeNull();
  expect(reads).toEqual(['modelSpec', 'modelSpec']);
});
it('order 9: a usable page read held at the press does not open Add when the fresh answer fails', async () => {
  await locked('unknown', () => answer('error'));
  holding = true;
  fireEvent.click(button(PAGE));
  const page = await heldRead();
  fireEvent.click(button(RECHECK));
  await deliver(page, usable());
  expectChecking();
  await deliver(await heldRead(), answer('error'));
  expectClosed();
  lockText('unknown');
});

// 10
it.each(LOCKS.flatMap(lock => STATES.map(([kind, text]) => [lock, kind, text] as const)))('order 10: after %s, a fresh answer %s keeps Add closed, says so once and keeps the way to ask', async (lock, kind, text) => {
  await locked(lock, () => answer('too_large'), true);
  holding = true;
  const recheck = button(RECHECK);
  recheck.focus(); fireEvent.click(recheck);
  await deliver(await heldRead(), answer(kind));
  expectClosed();
  lockText(lock);
  expect(screen.getAllByText(text)).toHaveLength(1);
  expect(document.activeElement).toBe(button(RECHECK));
  fireEvent.click(kind === 'error' ? button('다시 시도') : button(RECHECK));
  await deliver(await heldRead(), usable());
  expect(button('추가').disabled).toBe(false);
  expect(screen.queryByText(text)).toBeNull();
});

// 11
it.each(LOCKS.flatMap(lock => (['waiting', 'asked'] as const).map(phase => [lock, phase] as const)))('order 11: after %s, Cancel ends a check that is %s; a late usable answer opens Add only after an unknown result', async (lock, phase) => {
  await locked(lock, () => answer('error'));
  holding = true;
  if (phase === 'waiting') fireEvent.click(button(PAGE));
  const running = phase === 'waiting' ? await heldRead() : null;
  fireEvent.click(button(RECHECK));
  const read = running ?? await heldRead();
  await settleAll();
  expectChecking();
  button('취소').focus(); fireEvent.click(button('취소'));
  expectClosed();
  expect(document.activeElement).toBe(button('취소'));
  expect(onClose).not.toHaveBeenCalled();
  expect(screen.queryByText('저장하지 않은 입력을 버릴까요?')).toBeNull();
  await deliver(read, usable());
  if (lock === 'conflict') expectClosed(); else expect(button('추가').disabled).toBe(false);
  expect(note().value).toBe('typed note');
  expect(reads).toEqual(['modelSpec']);
});
it('order 11: offline, Cancel ends a check that was never sent', async () => {
  await locked('conflict');
  network('offline');
  fireEvent.click(button(RECHECK));
  await settleAll();
  expect(reads).toEqual([]);
  expectChecking();
  fireEvent.click(button('취소'));
  expectClosed();
});

// 12
it.each((['retire', 'confirm'] as const).flatMap(mode => (['modelSpec', 'specChanges'] as const).flatMap(name => (['ok', 'forbidden'] as const).map(kind => [mode, name, kind] as const))))(
  'order 12: %s cancelled during %s keeps its row, version and text when the answer comes late as %s', async (mode, name, kind) => {
    mount(rowDrawer(mode));
    fireEvent.click(await screen.findByRole('button', { name: '확인' }, slow));
    await screen.findByText(CONFLICTED, {}, slow);
    reads = []; holding = true;
    fireEvent.click(button(RECHECK));
    if (name === 'specChanges') await deliver(await heldRead('modelSpec'), usable());
    const late = await heldRead(name);
    const before = within(screen.getByRole('dialog')).getByRole('region').textContent;
    expect(button('취소').disabled).toBe(false);
    fireEvent.click(button('취소'));
    await deliver(late, kind === 'forbidden' ? answer('forbidden') : name === 'modelSpec' ? usable() : answer('ok', { rows: [change('Fresh', 4)], total: 1 }));
    expect(within(screen.getByRole('dialog')).getByRole('region').textContent).toBe(before);
    expect(screen.getByText(CONFLICTED)).toBeTruthy();
    expect(document.body.textContent).toContain('Server');
    expect(button('확인').disabled).toBe(true);
    expect(button(RECHECK).disabled).toBe(false);
    expect(held).toHaveLength(0);
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(button('취소'));
    expect(onClose).toHaveBeenCalledTimes(1);
    // The next check reads the row and its version.
    outcome = 'ok'; holding = false;
    fireEvent.click(button(RECHECK));
    await waitFor(() => expect(button('확인').disabled).toBe(false), slow);
    fireEvent.click(button('확인'));
    await waitFor(() => expect(writes).toHaveLength(2), slow);
    expect(writes[1]).toMatchObject({ expectedVersion: '4' });
  });

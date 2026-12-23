// @vitest-environment jsdom
// The specification a new change is written for (#3930): once refused or in doubt, only a new answer that holds a specification opens Add.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import type { ActionResponse, ApiResponse, MenuAction, MenuQuery } from '@ap/contracts';
import type { QueryState } from '@ap/kernel';
import { testAdapter, testSession } from '@ap/kernel/testing';
import { stubCompactTableGeometry } from '@ap/components/testing';
import type { SoftwareRow } from '../../../endpoints';
import { ChangeDrawer } from '../ChangeDrawer';
import SpecScreen from '../SpecScreen';
import { knowledgeRegistry, mountWith, treeWith } from '../../test-support';

const modelId = '00000003-0000-4000-8000-000000000008', sw = '00000004-0000-4000-8000-00000000000e';
const registry = knowledgeRegistry(['knowledge:spec-publish', 'knowledge:catalog-manage'], { description: { ko: '로그', en: 'Log' }, homeMenuId: 'log-knowledge-models' });
const software = [{ id: sw, versionLabel: 'v1.0', releaseOrder: 1 }] as unknown as SoftwareRow[];
const spec = {
  revision: { id: 'r', modelId, revisionNo: 1, state: 'published', schemaVersion: 1, sourceDocRef: { docLabel: 'Spec', docVersion: '1' }, contentSha256: null, publishedAt: null, publishedBy: null },
  modules: [{ id: 'm', moduleKey: 'ARM', name: 'Arm', parentModuleId: null }], events: [], relations: [],
};
const answer = (outcome: string, data: unknown = null, correlationId = 'test') => ({ outcome, data, assessments: [], trust: null, correlationId, ...(outcome === 'error' ? { message: 'network_error', recovery: { retryable: true } } : {}) }) as ApiResponse<never>;
let writes: MenuAction[], outcome: ActionResponse<never>['outcome'], holdWrite: Promise<void> | null, specReads: (() => ApiResponse<never>)[], restore = () => {};
const slow = { timeout: 8000 };
vi.setConfig({ testTimeout: 30000 });
beforeEach(() => { restore = stubCompactTableGeometry(); HTMLElement.prototype.scrollIntoView = vi.fn(); writes = []; outcome = 'unknown'; holdWrite = null; specReads = []; });
afterEach(() => { cleanup(); restore(); });

const session = testSession(['platform:view', 'knowledge:spec-publish']);
/** Spec reads take the scripted answers in order; the last one stays. */
const adapter = testAdapter({
  session: () => session,
  menuQuery: async (req: MenuQuery) => {
    const name = req.endpoint.replace('logKnowledge.', '');
    if (name === 'modelSpec') return (specReads.length > 1 ? specReads.shift()! : specReads[0] ?? (() => answer('ok', spec)))();
    if (name === 'softwareVersions') return answer('ok', { rows: software, total: 1 });
    return answer('ok', name === 'modelSpecRevisions' || name === 'specChanges' ? { rows: [], total: 0 } : null);
  },
  menuAction: async (req: MenuAction) => {
    writes.push(req);
    if (holdWrite) await holdWrite;
    return { outcome, data: null, version: null, fieldErrors: [], replayed: false, correlationId: 'test' } as unknown as ActionResponse<never>;
  },
});
const UNKNOWN = '결과를 확인하지 못했습니다. 최신 상태를 확인해 주세요.', NO_SPEC = /발행된 명세를 찾지 못했습니다/, REFUSED = '이 Scope에 접근 권한이 없습니다';
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });
const note = () => screen.getByLabelText<HTMLTextAreaElement>(/메모/);
const type = async () => {
  fireEvent.change(await screen.findByLabelText(/대상 \(JSON\)/, {}, slow), { target: { value: '{"module":"Typed","event":"MOVE"}' } });
  fireEvent.change(note(), { target: { value: 'typed note' } });
};
/** Add is off in the button and in the form, and the typed input is still there. */
function expectClosed(sent: number) {
  expect(button('추가').disabled).toBe(true);
  fireEvent.submit(note().closest('form')!);
  expect(writes).toHaveLength(sent);
  expect(note().value).toBe('typed note');
}

type Basis = Pick<QueryState<unknown>, 'response' | 'status' | 'refetch'>;
/** The drawer over a specification read whose states are delivered by hand. */
async function drawer() {
  const ui = (basis: Basis) => treeWith({ registry, adapter, slot: true, ui: <ChangeDrawer modelId={modelId} software={software} mode="add" selectedSoftware={null} basis={basis} onClose={() => {}} /> });
  const first = answer('ok', spec);
  const view = mountWith({ registry, adapter, slot: true, ui: null });
  const deliver = (response: ApiResponse<never> | null, status: Basis['status'] = 'done') => view.rerender(ui({ response, status, refetch: () => {} }));
  deliver(first);
  await type();
  return { deliver, first };
}
const send = async () => { fireEvent.click(button('추가')); await screen.findByText(UNKNOWN, {}, slow); };

it('stays closed after an unknown result when the specification read again holds none, and says so', async () => {
  const { deliver, first } = await drawer();
  await send();
  expectClosed(1);
  deliver(first, 'refreshing');
  expectClosed(1);
  deliver(answer('ok', null));
  expectClosed(1);
  expect(screen.getByText(NO_SPEC)).toBeTruthy();
  expect(screen.getByText(/결과를 확인하지 못했습니다/)).toBeTruthy();
  deliver(answer('ok', spec));
  expect(button('추가').disabled).toBe(false);
  expect(screen.queryByText(NO_SPEC)).toBeNull();
  expect(note().value).toBe('typed note');
});

it.each(['forbidden', 'too_large'])('stays closed from a %s specification through a passing failure and a running read, until a new one is read', async kind => {
  const { deliver } = await drawer();
  const refused = answer(kind);
  deliver(refused); expectClosed(0);
  deliver(refused, 'refreshing'); expectClosed(0);
  deliver(answer('error')); expectClosed(0);
  deliver(null, 'loading'); expectClosed(0);
  deliver(answer('ok', null)); expectClosed(0);
  const readable = answer('ok', spec);
  deliver(readable, 'refreshing'); expectClosed(0);
  deliver(readable);
  expect(button('추가').disabled).toBe(false);
});

it('an answer that arrived while the write was running does not confirm its unknown result', async () => {
  const { deliver } = await drawer();
  let release = () => {};
  holdWrite = new Promise(resolve => { release = resolve; });
  fireEvent.click(button('추가'));
  await waitFor(() => expect(writes).toHaveLength(1));
  const during = answer('ok', spec);
  deliver(during);
  await act(async () => release());
  await screen.findByText(UNKNOWN, {}, slow);
  expectClosed(1);
  deliver(answer('ok', spec));
  expect(button('추가').disabled).toBe(false);
});

async function adding() {
  window.history.replaceState(null, '', `/logDev/log-knowledge-spec/${modelId}?v=1&tab=changes&drawer=add`);
  mountWith({ registry, adapter, ui: <SpecScreen params={{ modelId }} />, slot: true });
  await type();
}
it('keeps Add closed on the screen when the read after an unknown result answers with no specification', async () => {
  await adding();
  specReads = [() => answer('ok', null)];
  await send();
  expect(await screen.findByText(NO_SPEC, {}, slow)).toBeTruthy();
  expectClosed(1);
});

it('announces the same refusal of both reads once and keeps the trace number of each within reach', async () => {
  await adding();
  outcome = 'conflict';
  specReads = [() => answer('forbidden', null, 'trace-page'), () => answer('forbidden', null, 'trace-check')];
  fireEvent.click(button('추가'));
  const dialog = within(screen.getByRole('dialog'));
  await dialog.findByText(/trace-page/, {}, slow);
  fireEvent.click(await screen.findByRole('button', { name: '최신 확인 후 다시 검토' }, slow));
  const trace = await dialog.findByText(/trace-check/, {}, slow);
  expect(trace.textContent).toContain('trace-page');
  expect(trace.closest('[inert]')).toBeNull();
  expect(screen.getAllByText(REFUSED).filter(el => !el.closest('[inert]'))).toHaveLength(1);
});

const RECHECK = '최신 확인 후 다시 검토', CONFLICTED = /다른 변경이 먼저 완료됐습니다/;
/** A conflict whose own re-read of the page's specification is refused. */
async function conflictedOverRefusal() {
  await adding();
  outcome = 'conflict'; specReads = [() => answer('forbidden')];
  fireEvent.click(button('추가'));
  await within(screen.getByRole('dialog')).findByText(REFUSED, {}, slow);
  await waitFor(() => expect(button(RECHECK).disabled).toBe(false), slow);
  expectClosed(1);
}
it('one check after a conflict opens Add again when access is back, with the typed input kept', async () => {
  await conflictedOverRefusal();
  let release = () => {};
  const page = new Promise<ApiResponse<never>>(resolve => { release = () => resolve(answer('ok', spec)); });
  specReads = [() => answer('ok', spec), () => page as unknown as ApiResponse<never>];
  fireEvent.click(button(RECHECK));
  await waitFor(() => expect(specReads).toHaveLength(1), slow);
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
  // The page's own read has not answered: still checking, still a conflict.
  expect(screen.queryByRole('button', { name: '추가' })).toBeNull();
  expect(screen.getByText(CONFLICTED)).toBeTruthy();
  await act(async () => release());
  await waitFor(() => expect(button('추가').disabled).toBe(false), slow);
  expect(screen.queryByRole('button', { name: RECHECK })).toBeNull();
  expect(screen.queryByText(REFUSED)).toBeNull();
  expect(note().value).toBe('typed note');
  outcome = 'ok';
  fireEvent.click(button('추가'));
  await waitFor(() => expect(writes).toHaveLength(2), slow);
  expect(writes[1]!.input).toMatchObject({ note: 'typed note', target: { module: 'Typed' } });
});

it.each([['forbidden', REFUSED], ['error', '데이터를 불러오지 못했습니다'], ['ok', NO_SPEC]] as const)('keeps the check at hand when the page read it renewed answers %s', async (kind, text) => {
  await conflictedOverRefusal();
  specReads = [() => answer('ok', spec), () => answer(kind)];
  fireEvent.click(button(RECHECK));
  await waitFor(() => expect(specReads).toHaveLength(1), slow);
  await waitFor(() => expect(button(RECHECK).disabled).toBe(false), slow);
  expect(screen.getAllByText(text).filter(el => !el.closest('[inert]')).length).toBeGreaterThan(0);
  expectClosed(1);
  specReads = [() => answer('ok', spec)];
  fireEvent.click(button(RECHECK));
  await waitFor(() => expect(button('추가').disabled).toBe(false), slow);
});

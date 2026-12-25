// @vitest-environment jsdom
// Checks of the spec editors (#3930) over a read the Kernel has queued offline: it still runs, so a check waits for it, then asks for its own answer.
// A check that has ended sends nothing more, and one failed answer is announced once with one Retry on the whole screen.
import { useState } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import type { ActionResponse, ApiResponse, MenuAction, MenuQuery } from '@ap/contracts';
import { useMenuQuery } from '@ap/kernel';
import { testAdapter, testSession } from '@ap/kernel/testing';
import { stubCompactTableGeometry } from '@ap/components/testing';
import { modelSpecEndpoint, specDraftEndpoint, type SoftwareRow, type SpecChangeRow } from '../../../endpoints';
import { ChangeDrawer } from '../ChangeDrawer';
import { DraftEditor } from '../DraftDrawer';
import SpecScreen from '../SpecScreen';
import { knowledgeRegistry, mountWith } from '../../test-support';

const modelId = '00000003-0000-4000-8000-000000000008', sw = '00000004-0000-4000-8000-00000000000e';
const draftId = '00000007-0000-4000-8000-000000000001', otherId = '00000007-0000-4000-8000-000000000009';
const registry = knowledgeRegistry(['knowledge:spec-publish', 'knowledge:catalog-manage'], { description: { ko: '로그', en: 'Log' }, homeMenuId: 'log-knowledge-models' });
const software = [{ id: sw, versionLabel: 'v1.0', releaseOrder: 1 }] as unknown as SoftwareRow[];
const answer = (outcome: string, data: unknown = null, correlationId = 'test') => ({ outcome, data, assessments: [], trust: null, correlationId, ...(outcome === 'error' ? { message: 'network_error', recovery: { retryable: true } } : {}) }) as ApiResponse<never>;
const content = (name: string) => ({ modules: [{ id: 'm1', moduleKey: name.toUpperCase(), name: `${name}Module`, parentModuleId: null }], events: [], relations: [] });
const release = (name: string, revisionNo: number) => answer('ok', { revision: { id: `pub${revisionNo}`, modelId, revisionNo, state: 'published', schemaVersion: 1, sourceDocRef: { docLabel: `${name}Doc`, docVersion: 'p1' }, contentSha256: null, publishedAt: null, publishedBy: null }, ...content(name) });
const draft = (id: string, name: string, version: number) => answer('ok', { revision: { id, modelId, revisionNo: 2, state: 'draft', schemaVersion: 1, sourceDocRef: { docLabel: `${name}Doc`, docVersion: 'd1' }, version, createdAt: '2026-11-02T00:00:00Z', createdBy: 'admin' }, ...content(name) });
const revisions = (id?: string) => answer('ok', { rows: id ? [{ id, revisionNo: 2, state: 'draft', version: 5 }] : [], total: Number(!!id) });
const row = { id: '00000007-0000-4000-8000-000000000002', softwareId: sw, softwareLabel: 'v1.0', endsBeforeSoftwareId: null, endsBeforeLabel: null, targetKind: 'event', targetKey: 'ARM/MOVE', changeKind: 'changed',
  change: { before: { name: 'Before' }, after: { name: 'After' } }, note: 'note', evidenceRef: null, basedOnRevNo: 1, needsRevalidation: true, revalidationRevNo: 2,
  retiredAt: null, retiredBy: null, retiredByChangeId: null, createdAt: '2026-11-01T00:00:00Z', createdBy: 'admin', version: 1 } as unknown as SpecChangeRow;

type Held = { name: string; resolve: (response: ApiResponse<never>) => void };
let holding: string[], held: Held[], reads: string[], writes: MenuAction[], outcome: ActionResponse<never>['outcome'], holdWrite: Promise<void> | null, onClose: ReturnType<typeof vi.fn<() => void>>, restore = () => {};
/** The browser's own signal: the Kernel queues a declared read that starts offline. */
const network = (state: 'online' | 'offline') => act(() => { window.dispatchEvent(new Event(state)); });
const slow = { timeout: 8000 };
vi.setConfig({ testTimeout: 30000 });
beforeEach(() => { restore = stubCompactTableGeometry(); HTMLElement.prototype.scrollIntoView = vi.fn(); holding = []; held = []; reads = []; writes = []; outcome = 'conflict'; holdWrite = null; onClose = vi.fn<() => void>(); });
afterEach(() => { network('online'); cleanup(); restore(); });

const REFUSED = '이 Scope에 접근 권한이 없습니다', FAILED = '데이터를 불러오지 못했습니다', RETRY = '다시 시도';
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });
const count = (name: string) => reads.filter(read => read === name).length;
const settleAll = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
const heldRead = async (name: string) => { await waitFor(() => expect(held.some(read => read.name === name)).toBe(true), slow); return held.splice(held.findIndex(read => read.name === name), 1)[0]!; };
const deliver = async (read: Held, response: ApiResponse<never>) => { await act(async () => read.resolve(response)); await settleAll(); };
function mount(ui: React.ReactNode) {
  const session = testSession(['platform:view', 'knowledge:spec-publish']);
  const adapter = testAdapter({
    session: () => session,
    menuQuery: async (req: MenuQuery) => {
      const name = req.endpoint.replace('logKnowledge.', '');
      reads.push(name);
      if (holding.includes(name)) return new Promise<ApiResponse<never>>(resolve => { held.push({ name, resolve }); });
      switch (name) {
        case 'modelSpec': return release('First', 1);
        case 'modelSpecRevisions': return revisions();
        case 'specDraft': return draft(draftId, 'Server', 5);
        case 'softwareVersions': return answer('ok', { rows: software, total: 1 });
        case 'specChanges': return answer('ok', { rows: [], total: 0 });
        default: return answer('ok');
      }
    },
    menuAction: async (req: MenuAction) => {
      writes.push(req);
      if (holdWrite) await holdWrite;
      return { outcome, data: null, version: null, fieldErrors: [], replayed: false, correlationId: 'test' } as unknown as ActionResponse<never>;
    },
  });
  mountWith({ registry, adapter, slot: true, ui });
}

// Add ---------------------------------------------------------------------------------------------------------------------------------------
const RECHECK = '최신 확인 후 다시 검토', RESULT = { conflict: /다른 변경이 먼저 완료됐습니다/, unknown: /결과를 확인하지 못했습니다/ };
const note = () => screen.getByLabelText<HTMLTextAreaElement>(/메모/);
function AddHost() {
  const spec = useMenuQuery(modelSpecEndpoint, { modelId }, true);
  return <ChangeDrawer modelId={modelId} software={software} mode="add" selectedSoftware={null} basis={spec} onClose={onClose} />;
}
async function typeChange() {
  fireEvent.change(await screen.findByLabelText(/대상 \(JSON\)/, {}, slow), { target: { value: '{"module":"Typed","event":"MOVE"}' } });
  fireEvent.change(note(), { target: { value: 'typed note' } });
  await waitFor(() => expect(button('추가').disabled).toBe(false), slow);
}
/** The write went out online and settled offline: the page's read after it is queued over the answer it keeps. */
async function addQueued(lock: keyof typeof RESULT) {
  mount(<AddHost />);
  await typeChange();
  let finish = () => {};
  holdWrite = new Promise(resolve => { finish = resolve; }); outcome = lock;
  fireEvent.click(button('추가'));
  await waitFor(() => expect(writes).toHaveLength(1), slow);
  network('offline');
  await act(async () => finish());
  await screen.findByText(RESULT[lock], {}, slow);
  await settleAll();
  reads = []; holding = ['modelSpec'];
  fireEvent.click(button(RECHECK));
  await settleAll();
  expect(reads).toEqual([]);
  expect(button('처리 중…').disabled).toBe(true);
}
function expectAddClosed() {
  expect(button('추가').disabled).toBe(true);
  expect(button(RECHECK).disabled).toBe(false);
  expect(note().value).toBe('typed note');
  expect(writes).toHaveLength(1);
}
it.each(['conflict', 'unknown'] as const)('Add after %s: a queued read that is refused is not the answer of the check; the fresh one opens Add', async lock => {
  await addQueued(lock);
  network('online');
  await deliver(await heldRead('modelSpec'), answer('forbidden'));
  expect(button('처리 중…').disabled).toBe(true);
  await deliver(await heldRead('modelSpec'), release('Fresh', 2));
  expect(reads).toEqual(['modelSpec', 'modelSpec']);
  expect(button('추가').disabled).toBe(false);
  expect(screen.queryByText(REFUSED)).toBeNull();
  expect(note().value).toBe('typed note');
});
it.each(['conflict', 'unknown'] as const)('Add after %s: a queued read that is usable does not open Add when the fresh one is refused', async lock => {
  await addQueued(lock);
  network('online');
  await deliver(await heldRead('modelSpec'), release('Queued', 2));
  expect(button('처리 중…').disabled).toBe(true);
  await deliver(await heldRead('modelSpec'), answer('forbidden'));
  expect(reads).toEqual(['modelSpec', 'modelSpec']);
  expect(screen.getByText(REFUSED)).toBeTruthy();
  expectAddClosed();
});
it('Add: Cancel ends a check that waits for a queued read, and the read that is sent later does not open Add', async () => {
  await addQueued('conflict');
  fireEvent.click(button('취소'));
  expectAddClosed();
  expect(onClose).not.toHaveBeenCalled();
  network('online');
  await deliver(await heldRead('modelSpec'), release('Queued', 2));
  expect(reads).toEqual(['modelSpec']);
  expectAddClosed();
});

// Draft -------------------------------------------------------------------------------------------------------------------------------------
const CHECK = '최신 발행본 확인', CHECKING = '확인하는 중…', CONFLICT = '다른 사람이 먼저 발행하거나 변경했습니다. 입력은 유지됩니다.', RELEASE = '발행본 새로 읽기', DRAFT = '초안 새로 읽기', OTHER = '다른 초안';
const ALL = ['modelSpec', 'modelSpecRevisions', 'specDraft'];
const choice = () => screen.queryByRole('group', { name: /^현재 발행본|^열린 초안/ });
const tsv = () => screen.getByLabelText<HTMLTextAreaElement>('명세 TSV');
/** The editor beside other readers of the same release and draft. */
function DraftHost() {
  const [id, setId] = useState<string | null>(draftId);
  const spec = useMenuQuery(modelSpecEndpoint, { modelId }, true), own = useMenuQuery(specDraftEndpoint, { revisionId: draftId }, true);
  return <>
    <button type="button" onClick={spec.refetch}>{RELEASE}</button><button type="button" onClick={own.refetch}>{DRAFT}</button><button type="button" onClick={() => setId(otherId)}>{OTHER}</button>
    {id && <button type="button" onClick={() => setId(null)}>편집기 닫기</button>}
    {id && <DraftEditor modelId={modelId} modelLabel="M-100" revisionId={id} onClose={onClose} />}
  </>;
}
async function draftConflicted() {
  mount(<DraftHost />);
  await waitFor(() => expect(tsv().value).toContain('ServerModule'), slow);
  fireEvent.change(tsv(), { target: { value: 'kind\tmodule\nmodule\tTyped' } });
  fireEvent.click(button('저장'));
  await screen.findByText(CONFLICT, {}, slow);
  await waitFor(() => expect(button(CHECK).disabled).toBe(false), slow);
  await settleAll();
  reads = []; holding = ALL;
}
function expectDraftClosed() {
  expect(choice()).toBeNull();
  expect(button('저장').disabled).toBe(true);
  expect(button(CHECK).disabled).toBe(false);
  expect(tsv().value).toContain('Typed');
  expect(writes).toHaveLength(1);
}
const QUEUED = [['modelSpec', RELEASE], ['specDraft', DRAFT]] as const;
it.each(QUEUED.flatMap(([name, reread]) => [false, true].map(refused => [name, refused, reread] as const)))('Draft: a queued %s read (refused: %s) settles before the check asks anything', async (name, refused, reread) => {
  await draftConflicted();
  network('offline');
  fireEvent.click(button(reread));
  fireEvent.click(button(CHECK));
  await settleAll();
  expect(reads).toEqual([]);
  network('online');
  const queued = await heldRead(name);
  await settleAll();
  expect(reads).toEqual([name]);
  await deliver(queued, refused ? answer('forbidden') : name === 'modelSpec' ? release('Queued', 2) : draft(draftId, 'Server', 5));
  expect(choice()).toBeNull();
  expect(button(CHECKING).disabled).toBe(true);
  const fresh = await heldRead('modelSpec');
  await deliver(await heldRead('modelSpecRevisions'), revisions());
  await deliver(fresh, release('Fresh', 3));
  expect(choice()!.textContent).toContain('FreshModule');
  expect(count('modelSpec')).toBe(name === 'modelSpec' ? 2 : 1);
  expect(count('modelSpecRevisions')).toBe(1);
  expect(tsv().value).toContain('Typed');
});
it.each(QUEUED)('Draft: Cancel ends a check that waits for a queued %s read, and nothing of the check is asked later', async (name, reread) => {
  await draftConflicted();
  network('offline');
  fireEvent.click(button(reread));
  fireEvent.click(button(CHECK));
  await settleAll();
  expect(button(CHECKING).disabled).toBe(true);
  fireEvent.click(button('취소'));
  expectDraftClosed();
  expect(onClose).not.toHaveBeenCalled();
  network('online');
  await deliver(await heldRead(name), name === 'modelSpec' ? release('Queued', 2) : draft(draftId, 'Server', 5));
  expect(reads).toEqual([name]);
  expectDraftClosed();
});

it('Draft: an answer of the check that is asked again offline is not final until the queued read settles', async () => {
  await draftConflicted();
  fireEvent.click(button(CHECK));
  await deliver(await heldRead('modelSpec'), release('Second', 3));
  network('offline');
  fireEvent.click(button(RELEASE));
  await deliver(await heldRead('modelSpecRevisions'), revisions());
  expect(choice()).toBeNull();
  expect(button(CHECKING).disabled).toBe(true);
  network('online');
  await deliver(await heldRead('modelSpec'), release('Third', 4));
  expect(choice()!.textContent).toContain('ThirdModule');
});

// A check that ended sends nothing more -------------------------------------------------------------------------------------------------------
/** Each way a check ends while its history is held, and how many draft reads other than its own that takes. */
const ENDS = {
  'Cancel': async () => { fireEvent.click(button('취소')); return 0; },
  'a failure of the release': async (spec: Held) => { await deliver(spec, answer('error')); return 0; },
  'a refusal of the release': async (spec: Held) => { await deliver(spec, answer('forbidden')); return 0; },
  'a refusal of the draft': async () => { fireEvent.click(button(DRAFT)); await deliver(await heldRead('specDraft'), answer('forbidden')); return 1; },
  'another revision': async () => { fireEvent.click(button(OTHER)); await heldRead('specDraft'); return 1; },
  'closing the editor': async () => { fireEvent.click(button('편집기 닫기')); return 0; },
};
it.each(Object.keys(ENDS) as (keyof typeof ENDS)[])('Draft: after %s, a late history sends no read of the open draft', async end => {
  await draftConflicted();
  fireEvent.click(button(CHECK));
  const spec = await heldRead('modelSpec'), history = await heldRead('modelSpecRevisions');
  const others = await ENDS[end](spec);
  await settleAll();
  expect(count('specDraft')).toBe(others);
  await deliver(history, revisions(otherId));
  expect(count('specDraft')).toBe(others);
  expect(count('modelSpecRevisions')).toBe(1);
  expect(choice()).toBeNull();
});
it('Draft: a check that still runs reads the open draft its history names', async () => {
  await draftConflicted();
  fireEvent.click(button(CHECK));
  const spec = await heldRead('modelSpec');
  await deliver(await heldRead('modelSpecRevisions'), revisions(otherId));
  await deliver(await heldRead('specDraft'), draft(otherId, 'Found', 6));
  await deliver(spec, release('Second', 3));
  expect(count('specDraft')).toBe(1);
  expect(choice()!.textContent).toContain('FoundModule');
});
it('Retire: closed during its first read, it does not go on to read the changes', async () => {
  function RetireHost() {
    const [open, setOpen] = useState(true);
    return <><button type="button" onClick={() => setOpen(false)}>편집기 닫기</button>{open && <ChangeDrawer modelId={modelId} software={software} row={row} mode="retire" selectedSoftware={null} onClose={onClose} />}</>;
  }
  mount(<RetireHost />);
  fireEvent.click(await screen.findByRole('button', { name: '확인' }, slow));
  await screen.findByText(RESULT.conflict, {}, slow);
  reads = []; holding = ['modelSpec', 'specChanges'];
  fireEvent.click(button(RECHECK));
  const spec = await heldRead('modelSpec');
  fireEvent.click(button('편집기 닫기'));
  await deliver(spec, release('Second', 3));
  expect(reads).toEqual(['modelSpec']);
});

// One answer, one announcement ----------------------------------------------------------------------------------------------------------------
const active = (elements: HTMLElement[]) => elements.filter(el => !el.closest('[inert]'));
const alerts = () => active(screen.queryAllByRole('alert', { hidden: true })).filter(el => el.textContent?.includes(FAILED));
const traces = (id: string) => active(screen.queryAllByText(new RegExp(id)));
const retries = () => active(screen.queryAllByRole('button', { name: RETRY, hidden: true }));
/** Add on the full screen after a conflict; the page's read that follows it is held. */
async function addOnScreen() {
  window.history.replaceState(null, '', `/logDev/log-knowledge-spec/${modelId}?v=1&tab=changes&drawer=add`);
  mount(<SpecScreen params={{ modelId }} />);
  await typeChange();
  holding = ['modelSpec'];
  fireEvent.click(button('추가'));
  await screen.findByText(RESULT.conflict, {}, slow);
  return heldRead('modelSpec');
}
it('the screen announces a retryable failure of a check once, with the Retry of the drawer', async () => {
  await deliver(await addOnScreen(), release('Second', 2));
  const recheck = button(RECHECK);
  recheck.focus(); fireEvent.click(recheck);
  await deliver(await heldRead('modelSpec'), answer('error', null, 'trace-check'));
  const dialog = screen.getByRole('dialog');
  // The page keeps its look: both copies are drawn, one is active.
  expect(screen.getAllByText(/trace-check/)).toHaveLength(2);
  for (const copies of [alerts(), traces('trace-check'), retries()]) {
    expect(copies).toHaveLength(1);
    expect(dialog.contains(copies[0]!)).toBe(true);
  }
  expect(document.activeElement).toBe(button(RECHECK));
  expectAddClosed();
  // The one Retry asks again and opens Add.
  fireEvent.click(retries()[0]!);
  await deliver(await heldRead('modelSpec'), release('Third', 3));
  expect(button('추가').disabled).toBe(false);
  expect(screen.queryByText(/trace-check/)).toBeNull();
});
it('the page has its own failure again after the drawer closes', async () => {
  await deliver(await addOnScreen(), release('Second', 2));
  fireEvent.click(button(RECHECK));
  await deliver(await heldRead('modelSpec'), answer('error', null, 'trace-check'));
  fireEvent.click(button('취소'));
  fireEvent.click(await screen.findByRole('button', { name: '버리고 닫기' }, slow));
  await waitFor(() => expect(screen.queryByLabelText(/메모/)).toBeNull(), slow);
  // Closing reads the page again; until that answers, its failure is the page's own.
  await heldRead('modelSpec');
  for (const copies of [alerts(), traces('trace-check'), retries()]) expect(copies).toHaveLength(1);
});
it('a failure of the page that the drawer does not show stays active on the page, with its Retry', async () => {
  await deliver(await addOnScreen(), answer('error', null, 'trace-page'));
  expect(within(screen.getByRole('dialog')).queryByText(/trace-page/)).toBeNull();
  for (const copies of [alerts(), traces('trace-page'), retries()]) expect(copies).toHaveLength(1);
});
it('focus on the Retry of the page moves to the heading when the drawer takes the failure over', async () => {
  await deliver(await addOnScreen(), answer('error', null, 'trace-page'));
  fireEvent.click(button(RECHECK));
  const fresh = await heldRead('modelSpec');
  act(() => retries()[0]!.focus());
  await deliver(fresh, answer('error', null, 'trace-check'));
  expect(retries()).toHaveLength(1);
  expect(document.activeElement?.tagName).toBe('H1');
});

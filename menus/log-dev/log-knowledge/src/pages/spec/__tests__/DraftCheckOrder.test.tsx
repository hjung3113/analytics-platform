// @vitest-environment jsdom
// A check of an open spec draft (#3930): it waits for reads already running, asks once, and ends with its first final answer, in whatever order they come.
import { StrictMode, useState } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import type { ActionResponse, ApiResponse, MenuAction, MenuQuery } from '@ap/contracts';
import { useMenuQuery } from '@ap/kernel';
import { testAdapter, testSession } from '@ap/kernel/testing';
import { stubCompactTableGeometry } from '@ap/components/testing';
import { modelSpecEndpoint, specDraftEndpoint } from '../../../endpoints';
import { DraftEditor } from '../DraftDrawer';
import { knowledgeRegistry, mountWith } from '../../test-support';

const modelId = '00000003-0000-4000-8000-000000000008', draftId = '00000007-0000-4000-8000-000000000001', otherId = '00000007-0000-4000-8000-000000000009';
const registry = knowledgeRegistry(['knowledge:spec-publish', 'knowledge:catalog-manage'], { description: { ko: '로그', en: 'Log' }, homeMenuId: 'log-knowledge-models' });
const answer = (outcome: string, data: unknown = null) => ({ outcome, data, assessments: [], trust: null, correlationId: 'test', ...(outcome === 'error' ? { message: 'network_error', recovery: { retryable: true } } : {}) }) as ApiResponse<never>;
const content = (name: string) => ({ modules: [{ id: 'm1', moduleKey: name.toUpperCase(), name: `${name}Module`, parentModuleId: null }], events: [], relations: [] });
const release = (name: string, revisionNo: number) => answer('ok', { revision: { id: `pub${revisionNo}`, modelId, revisionNo, state: 'published', schemaVersion: 1, sourceDocRef: { docLabel: `${name}Doc`, docVersion: 'p1' }, contentSha256: null, publishedAt: null, publishedBy: null }, ...content(name) });
const draft = (id: string, name: string, version: number) => answer('ok', { revision: { id, modelId, revisionNo: 2, state: 'draft', schemaVersion: 1, sourceDocRef: { docLabel: `${name}Doc`, docVersion: 'd1' }, version, createdAt: '2026-11-02T00:00:00Z', createdBy: 'admin' }, ...content(name) });
const revisions = (id?: string) => answer('ok', { rows: id ? [{ id, revisionNo: 2, state: 'draft', version: 5 }] : [], total: Number(!!id) });

type Held = { name: string; resolve: (response: ApiResponse<never>) => void };
let holding: string[], held: Held[], reads: string[], writes: MenuAction[], outcome: ActionResponse<never>['outcome'], holdWrite: Promise<void> | null, onClose: ReturnType<typeof vi.fn<() => void>>, restore = () => {};
/** The browser's own signal: the Kernel queues a declared read that starts offline. */
const network = (state: 'online' | 'offline') => act(() => { window.dispatchEvent(new Event(state)); });
const slow = { timeout: 8000 };
vi.setConfig({ testTimeout: 30000 });
beforeEach(() => { restore = stubCompactTableGeometry(); holding = []; held = []; reads = []; writes = []; outcome = 'conflict'; holdWrite = null; onClose = vi.fn<() => void>(); });
afterEach(() => { network('online'); cleanup(); restore(); });

const CONFLICT = '다른 사람이 먼저 발행하거나 변경했습니다. 입력은 유지됩니다.', RECHECK = '최신 발행본 확인', CHECKING = '확인하는 중…', KEEP = '내 입력 유지', REPLACE = '발행본으로 바꾸기';
const REFUSED = '이 Scope에 접근 권한이 없습니다', FAILED = '데이터를 불러오지 못했습니다', RELEASE = '발행본 새로 읽기', DRAFT = '초안 새로 읽기';
const ALL = ['modelSpec', 'modelSpecRevisions', 'specDraft'];
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });
const choice = () => screen.queryByRole('group', { name: /^현재 발행본|^열린 초안/ });
const summary = () => screen.getByRole('region', { name: '발행 전 변경 요약' });
const tsv = () => screen.getByLabelText<HTMLTextAreaElement>('명세 TSV');
const shown = () => [document.body.textContent, ...[...document.querySelectorAll<HTMLInputElement>('input,textarea')].map(el => el.value)].join('\n');
const count = (name: string) => reads.filter(read => read === name).length;
const settleAll = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
const heldRead = async (name: string) => { await waitFor(() => expect(held.some(read => read.name === name)).toBe(true), slow); return held.splice(held.findIndex(read => read.name === name), 1)[0]!; };
/** Answers held reads in one turn, in the order given. */
const deliver = async (...answers: [Held, ApiResponse<never>][]) => { await act(async () => { for (const [read, response] of answers) read.resolve(response); }); await settleAll(); };

/** The editor beside other readers of the same release and draft. */
function Host() {
  const [id, setId] = useState(draftId);
  const spec = useMenuQuery(modelSpecEndpoint, { modelId }, true), own = useMenuQuery(specDraftEndpoint, { revisionId: draftId }, true);
  return <>
    <button type="button" onClick={spec.refetch}>{RELEASE}</button><button type="button" onClick={own.refetch}>{DRAFT}</button><button type="button" onClick={() => setId(otherId)}>다른 초안</button>
    <DraftEditor modelId={modelId} modelLabel="M-100" revisionId={id} onClose={onClose} />
  </>;
}
async function conflicted(strict = false) {
  const session = testSession(['platform:view', 'knowledge:spec-publish']);
  const adapter = testAdapter({
    session: () => session,
    menuQuery: async (req: MenuQuery) => {
      const name = req.endpoint.replace('logKnowledge.', '');
      reads.push(name);
      if (holding.includes(name)) return new Promise<ApiResponse<never>>(resolve => { held.push({ name, resolve }); });
      if (name === 'modelSpec') return release('First', 1);
      if (name === 'modelSpecRevisions') return revisions();
      return name === 'specDraft' ? draft(draftId, 'Server', 5) : answer('ok');
    },
    menuAction: async (req: MenuAction) => {
      writes.push(req);
      if (holdWrite) await holdWrite;
      return { outcome, data: outcome === 'ok' ? { revisionId: draftId, version: '9' } : null, version: null, fieldErrors: [], replayed: false, correlationId: 'test' } as unknown as ActionResponse<never>;
    },
  });
  mountWith({ registry, adapter, ui: strict ? <StrictMode><Host /></StrictMode> : <Host /> });
  await waitFor(() => expect(tsv().value).toContain('ServerModule'), slow);
  fireEvent.change(tsv(), { target: { value: 'kind\tmodule\nmodule\tTyped' } });
  fireEvent.click(button('저장'));
  await screen.findByText(CONFLICT, {}, slow);
  await waitFor(() => expect(button(RECHECK).disabled).toBe(false), slow);
  await settleAll();
  reads = [];
}
/** A check that has asked: every read is held, and the found draft is in hand when `found` names it. */
async function asked(found?: string) {
  holding = ALL;
  fireEvent.click(button(RECHECK));
  const spec = await heldRead('modelSpec'), history = await heldRead('modelSpecRevisions');
  if (found) {
    await deliver([history, revisions(found)]);
    await deliver([await heldRead('specDraft'), draft(found, 'Found', 6)]);
  }
  return { spec, history };
}
/** Nothing to pick, nothing to send, and the way to ask again and the typed text at hand. */
function expectClosed() {
  expect(choice()).toBeNull();
  expect(screen.queryByRole('button', { name: KEEP })).toBeNull();
  for (const name of ['저장', '발행', '반려']) expect(button(name).disabled).toBe(true);
  expect(button(RECHECK).disabled).toBe(false);
  expect(button('취소').disabled).toBe(false);
  expect(tsv().value).toContain('Typed');
  expect(writes).toHaveLength(1);
}
/** The next check asks and offers what it reads. */
async function expectNextCheck() {
  holding = []; held = [];
  fireEvent.click(button(RECHECK));
  await waitFor(() => expect(choice()).not.toBeNull(), slow);
}

// 1 --- the editor's own draft is refused while a check holds a draft it found
it.each([['before the release', false, draftId], ['in the turn of the release', true, draftId], ['before the release, another draft found', false, otherId]] as const)(
  'order 1: a refusal of the draft %s ends the check, and nothing it found is offered', async (_name, together, found) => {
    await conflicted(true);
    const { spec } = await asked(found);
    fireEvent.click(button(DRAFT));
    const own = await heldRead('specDraft');
    if (together) await deliver([own, answer('forbidden')], [spec, release('Second', 3)]);
    else { await deliver([own, answer('forbidden')]); expectClosed(); await deliver([spec, release('Second', 3)]); }
    expectClosed();
    expect(screen.getByText(REFUSED)).toBeTruthy();
    expect(shown()).not.toMatch(/Found|Server/);
    await expectNextCheck();
  });

it('order 1: answers that arrive after the refusal offer nothing', async () => {
  await conflicted();
  const { spec, history } = await asked();
  fireEvent.click(button(DRAFT));
  await deliver([await heldRead('specDraft'), answer('forbidden')]);
  expectClosed();
  await deliver([history, revisions()], [spec, release('Second', 3)]);
  expectClosed();
});

// 2 --- control
it('order 2: a draft that answers it is closed does not end the check, and another revision is offered', async () => {
  await conflicted();
  const { spec } = await asked(otherId);
  fireEvent.click(button(DRAFT));
  await deliver([await heldRead('specDraft'), answer('ok', null)]);
  expect(button(CHECKING).disabled).toBe(true);
  await deliver([spec, release('Second', 3)]);
  expect(choice()!.textContent).toContain('FoundModule');
  expect(writes).toHaveLength(1);
});

// 3 --- a failed answer is final at once
it.each(['forbidden', 'error'])('order 3: a %s history ends the check while the release is held', async kind => {
  await conflicted();
  const { spec, history } = await asked();
  await deliver([history, answer(kind)]);
  expectClosed();
  expect(screen.getByText(kind === 'error' ? FAILED : REFUSED)).toBeTruthy();
  expect(screen.getByText(CONFLICT)).toBeTruthy();
  await deliver([spec, release('Second', 3)]);
  expectClosed();
  if (kind === 'error') expect(summary().textContent).toContain('r3');
});
it('order 3: a failed draft ends the check, and a release that fails later shows its own state', async () => {
  await conflicted();
  const { spec, history } = await asked();
  await deliver([history, revisions(otherId)]);
  await deliver([await heldRead('specDraft'), answer('error')]);
  expectClosed();
  expect(within(summary()).queryByText(REFUSED)).toBeNull();
  await deliver([spec, answer('forbidden')]);
  expectClosed();
  expect(screen.getByText(FAILED)).toBeTruthy();
  expect(within(summary()).getByText(REFUSED)).toBeTruthy();
});
it.each(['forbidden', 'error'])('order 3: a %s release ends the check while the history is held, shown once', async kind => {
  await conflicted(true);
  const { spec, history } = await asked();
  await deliver([spec, answer(kind)]);
  expectClosed();
  expect(screen.getAllByText(kind === 'error' ? FAILED : REFUSED)).toHaveLength(1);
  await deliver([history, revisions()]);
  expectClosed();
  await expectNextCheck();
});
it('order 3: a refusal wins over a passing failure of the same turn, so the values it had answered go', async () => {
  await conflicted();
  const { spec, history } = await asked();
  await deliver([spec, answer('error')], [history, answer('forbidden')]);
  expectClosed();
  expect(screen.getByText(REFUSED)).toBeTruthy();
  expect(shown()).not.toMatch(/Server|First/);
});

// 4 --- the Kernel queues a declared read that starts offline
it('order 4: offline, a failed history ends the check whose release was never sent', async () => {
  await conflicted();
  holding = ['modelSpecRevisions'];
  network('offline');
  fireEvent.click(button(RECHECK));
  await deliver([await heldRead('modelSpecRevisions'), answer('error')]);
  expect(count('modelSpec')).toBe(0);
  expect(screen.getByText(FAILED)).toBeTruthy();
  expectClosed();
});
it('order 4: offline, Cancel ends a check whose history has answered, and the release that is sent later offers nothing', async () => {
  await conflicted();
  holding = ['modelSpecRevisions'];
  network('offline');
  fireEvent.click(button(RECHECK));
  await deliver([await heldRead('modelSpecRevisions'), revisions()]);
  expect(button(CHECKING).disabled).toBe(true);
  fireEvent.click(button('취소'));
  expectClosed();
  network('online');
  await waitFor(() => expect(count('modelSpec')).toBe(1), slow);
  await settleAll();
  expectClosed();
  expect(onClose).not.toHaveBeenCalled();
});
it('order 4: a failed release under a choice that is asked again offline does not switch the check off', async () => {
  await conflicted();
  await expectNextCheck();
  holding = ['modelSpec'];
  fireEvent.click(button(RELEASE));
  await deliver([await heldRead('modelSpec'), answer('error')]);
  network('offline');
  fireEvent.click(button(RELEASE));
  await settleAll();
  expectClosed();
  fireEvent.click(button(RECHECK));
  fireEvent.click(button('취소'));
  expectClosed();
});

// 5 --- Cancel
it('order 5: Cancel ends the check only, and its late answers do not count for the next one', async () => {
  await conflicted();
  const { spec } = await asked(draftId);
  button('취소').focus(); fireEvent.click(button('취소'));
  expectClosed();
  expect(document.activeElement).toBe(button('취소'));
  expect(onClose).not.toHaveBeenCalled();
  expect(screen.queryByRole('dialog')).toBeNull();
  // The release of the first check still runs: the second waits for it and asks for its own.
  fireEvent.click(button(RECHECK));
  await settleAll();
  expect(count('modelSpecRevisions')).toBe(1);
  await deliver([spec, release('Second', 3)]);
  expect(choice()).toBeNull();
  const next = await heldRead('modelSpec'), history = await heldRead('modelSpecRevisions');
  await deliver([history, revisions()], [next, release('Third', 4)]);
  expect(choice()!.textContent).toContain('ThirdModule');
  expect(shown()).not.toContain('Found');
});
it('order 5: a history of a cancelled check is dropped during the next one, and the next Cancel closes', async () => {
  await conflicted();
  const first = await asked();
  fireEvent.click(button('취소'));
  await deliver([first.spec, release('Second', 3)]);
  const second = await asked();
  await deliver([first.history, answer('forbidden')]);
  expect(button(CHECKING).disabled).toBe(true);
  expect(screen.queryByText(REFUSED)).toBeNull();
  await deliver([second.spec, release('Third', 4)], [second.history, revisions()]);
  expect(choice()!.textContent).toContain('ThirdModule');
  fireEvent.click(button('취소'));
  expect(await screen.findByRole('dialog')).toBeTruthy();
});

// 6 --- reads running at the press
it.each([['modelSpec', RELEASE], ['specDraft', DRAFT]] as const)('order 6: a %s read running at the press is waited for, answered or refused, before anything is asked', async (name, reread) => {
  await conflicted();
  for (const refused of [false, true]) {
    reads = []; holding = ALL;
    fireEvent.click(button(reread));
    const running = await heldRead(name);
    fireEvent.click(button(RECHECK));
    await settleAll();
    expect(reads).toEqual([name]);
    expect(button(CHECKING).disabled).toBe(true);
    expect(button('취소').disabled).toBe(false);
    await deliver([running, refused ? answer('forbidden') : name === 'modelSpec' ? release('Running', 2) : draft(draftId, 'Server', 5)]);
    expect(choice()).toBeNull();
    expect(button(CHECKING).disabled).toBe(true);
    await deliver([await heldRead('modelSpec'), release('Fresh', 3)], [await heldRead('modelSpecRevisions'), revisions()]);
    expect(choice()!.textContent).toContain('FreshModule');
    // Taken back for the second pass.
    if (!refused) { fireEvent.click(button(RELEASE)); await deliver([await heldRead('modelSpec'), answer('error')]); }
  }
});

// 7 --- release content already in the editor
/** The pick wrote the release into the editor, and the next save conflicts again. */
async function copied() {
  await conflicted();
  await expectNextCheck();
  outcome = 'ok';
  fireEvent.click(button(REPLACE));
  await waitFor(() => expect(tsv().value).toContain('FirstModule'), slow);
  await waitFor(() => expect(button('저장').disabled).toBe(false), slow);
  outcome = 'conflict';
  fireEvent.click(button('저장'));
  await screen.findByText(CONFLICT, {}, slow);
  await settleAll();
  reads = [];
}
it.each(['waiting', 'asked'])('order 7: copied release content goes with a refusal while the check is %s', async phase => {
  await copied();
  holding = ALL;
  if (phase === 'waiting') fireEvent.click(button(RELEASE));
  const running = phase === 'waiting' ? await heldRead('modelSpec') : null;
  fireEvent.click(button(RECHECK));
  await deliver([running ?? await heldRead('modelSpec'), answer('forbidden')]);
  expect(shown()).not.toMatch(/First/);
  if (running) {
    expect(button(CHECKING).disabled).toBe(true);
    await deliver([await heldRead('modelSpec'), release('Fresh', 3)], [await heldRead('modelSpecRevisions'), revisions()]);
    expect(choice()!.textContent).toContain('FreshModule');
  } else {
    expect(screen.getAllByText(REFUSED)).toHaveLength(1);
    expect(button(RECHECK).disabled).toBe(false);
    await deliver([await heldRead('modelSpecRevisions'), revisions()]);
    expect(choice()).toBeNull();
  }
});
it.each([false, true])('order 7: a release refused while the pick is being written is not copied, also when it can be read again (%s)', async again => {
  await conflicted();
  await expectNextCheck();
  let finish = () => {};
  holdWrite = new Promise(resolve => { finish = resolve; }); outcome = 'ok';
  fireEvent.click(button(REPLACE));
  await waitFor(() => expect(writes).toHaveLength(2), slow);
  holding = ['modelSpec'];
  fireEvent.click(button(RELEASE));
  await deliver([await heldRead('modelSpec'), answer('forbidden')]);
  if (again) { fireEvent.click(button(RELEASE)); await deliver([await heldRead('modelSpec'), release('Later', 4)]); }
  await act(async () => finish());
  await settleAll();
  expect(shown()).not.toMatch(/First/);
  expect(tsv().value).toContain('Typed');
  expect(button('저장').disabled).toBe(true);
  expect(button(RECHECK).disabled).toBe(false);
});

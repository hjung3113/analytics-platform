// @vitest-environment jsdom
// The comparison and the recovery choice of an open spec draft stand on one answer of the release (#3930), whatever order the reads settle in.
import { useState } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import type { ActionResponse, ApiResponse, MenuAction, MenuQuery } from '@ap/contracts';
import { useMenuQuery } from '@ap/kernel';
import { testAdapter, testSession } from '@ap/kernel/testing';
import { stubCompactTableGeometry } from '@ap/components/testing';
import { modelSpecEndpoint } from '../../../endpoints';
import { DraftEditor } from '../DraftDrawer';
import { knowledgeRegistry, mountWith } from '../../test-support';

const modelId = '00000003-0000-4000-8000-000000000008', draftId = '00000007-0000-4000-8000-000000000001', otherId = '00000007-0000-4000-8000-000000000009';
const registry = knowledgeRegistry(['knowledge:spec-publish', 'knowledge:catalog-manage'], { description: { ko: '로그', en: 'Log' }, homeMenuId: 'log-knowledge-models' });
const answer = (outcome: string, data: unknown = null) => ({ outcome, data, assessments: [], trust: null, correlationId: 'test', ...(outcome === 'error' ? { message: 'network_error', recovery: { retryable: true } } : {}) }) as ApiResponse<never>;
const content = (name: string) => ({ modules: [{ id: 'm1', moduleKey: name.toUpperCase(), name: `${name}Module`, parentModuleId: null }], events: [], relations: [] });
const release = (name: string, revisionNo: number) => answer('ok', { revision: { id: `pub${revisionNo}`, modelId, revisionNo, state: 'published', schemaVersion: 1, sourceDocRef: { docLabel: `${name}Doc`, docVersion: 'p1' }, contentSha256: null, publishedAt: null, publishedBy: null }, ...content(name) });
const draft = (id: string, name: string, version: number) => ({ revision: { id, modelId, revisionNo: 2, state: 'draft', schemaVersion: 1, sourceDocRef: { docLabel: `${name}Doc`, docVersion: 'd1' }, version, createdAt: '2026-11-02T00:00:00Z', createdBy: 'admin' }, ...content(name) });

type Held = { name: string; deliver: (response: ApiResponse<never>) => Promise<void> };
let current: ApiResponse<never>, openDraft: boolean, holding: string[], held: Held[], reads: string[], writes: MenuAction[], outcome: ActionResponse<never>['outcome'], restore = () => {};
const slow = { timeout: 8000 };
vi.setConfig({ testTimeout: 30000 });
beforeEach(() => { restore = stubCompactTableGeometry(); current = release('First', 1); openDraft = false; holding = []; held = []; reads = []; writes = []; outcome = 'conflict'; });
afterEach(() => { cleanup(); restore(); });

const CONFLICT = '다른 사람이 먼저 발행하거나 변경했습니다. 입력은 유지됩니다.', RECHECK = '최신 발행본 확인', CHECKING = '확인하는 중…', KEEP = '내 입력 유지', REPLACE = '발행본으로 바꾸기';
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });
const choice = () => screen.queryByRole('group', { name: /^현재 발행본|^열린 초안/ });
const summary = () => screen.getByRole('region', { name: '발행 전 변경 요약' });
const tsv = () => screen.getByLabelText<HTMLTextAreaElement>('명세 TSV');
const heldRead = async (name: string) => { await waitFor(() => expect(held.some(read => read.name === name)).toBe(true), slow); return held.splice(held.findIndex(read => read.name === name), 1)[0]!; };
const settleAll = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });

/** The editor, a control that moves it to another revision or closes it, and another reader of the same release. */
function Host() {
  const [id, setId] = useState<string | null>(draftId);
  const other = useMenuQuery(modelSpecEndpoint, { modelId }, true);
  return <>
    <button type="button" onClick={() => setId(otherId)}>다른 초안</button><button type="button" onClick={() => setId(null)}>닫기</button>
    <button type="button" onClick={other.refetch}>발행본 새로 읽기</button>
    {id && <DraftEditor modelId={modelId} modelLabel="M-100" revisionId={id} onClose={() => {}} />}
  </>;
}
async function conflicted() {
  const session = testSession(['platform:view', 'knowledge:spec-publish']);
  const adapter = testAdapter({
    session: () => session,
    menuQuery: async (req: MenuQuery) => {
      const name = req.endpoint.replace('logKnowledge.', '');
      reads.push(name);
      if (holding.includes(name)) return new Promise<ApiResponse<never>>(resolve => { held.push({ name, deliver: response => act(async () => resolve(response)) }); });
      if (name === 'modelSpec') return current;
      if (name === 'modelSpecRevisions') return answer('ok', { rows: openDraft ? [{ id: draftId, revisionNo: 2, state: 'draft', version: 5 }] : [], total: Number(openDraft) });
      if (name === 'specDraft') return answer('ok', (req.params as { revisionId: string }).revisionId === otherId ? draft(otherId, 'Other', 4) : draft(draftId, 'Server', 5));
      return answer('ok');
    },
    menuAction: async (req: MenuAction) => {
      writes.push(req);
      return { outcome, data: outcome === 'ok' ? { revisionId: draftId, version: '9' } : null, version: null, fieldErrors: [], replayed: false, correlationId: 'test' } as unknown as ActionResponse<never>;
    },
  });
  mountWith({ registry, adapter, ui: <Host /> });
  await waitFor(() => expect(tsv().value).toContain('ServerModule'), slow);
  fireEvent.change(tsv(), { target: { value: 'kind\tmodule\nmodule\tTyped' } });
  fireEvent.click(button('저장'));
  await screen.findByText(CONFLICT, {}, slow);
  await waitFor(() => expect(button(RECHECK).disabled).toBe(false), slow);
  await settleAll();
  reads = [];
}
/** Checking: nothing to pick, nothing to press twice, nothing to send. */
function expectChecking() {
  expect(button(CHECKING).disabled).toBe(true);
  expect(choice()).toBeNull();
  for (const name of ['저장', '발행', '반려']) expect(button(name).disabled).toBe(true);
  expect(writes).toHaveLength(1);
}
async function offered() {
  await conflicted();
  fireEvent.click(button(RECHECK));
  await screen.findByRole('group', { name: '현재 발행본 r1' }, slow);
}

it.each([false, true])('offers the choice only with the release answer the comparison shows, read once (open draft %s)', async isOpen => {
  await conflicted();
  openDraft = isOpen; holding = ['modelSpec'];
  fireEvent.click(button(RECHECK));
  const read = await heldRead('modelSpec');
  await settleAll();
  expectChecking();
  await read.deliver(release('Second', 3));
  await waitFor(() => expect(choice()).not.toBeNull(), slow);
  expect(summary().textContent).toContain('기준 Revision: r3');
  if (!isOpen) expect(within(choice()!).getByText(/SecondModule/)).toBeTruthy();
  expect(reads.filter(name => name === 'modelSpec')).toHaveLength(1);
  expect(reads).toHaveLength(isOpen ? 3 : 2);
});

it('waits for the history when the release answers first, and offers the newest release then', async () => {
  await conflicted();
  holding = ['modelSpecRevisions'];
  current = release('Second', 3);
  fireEvent.click(button(RECHECK));
  const history = await heldRead('modelSpecRevisions');
  await waitFor(() => expect(summary().textContent).toContain('r3'), slow);
  expectChecking();
  current = release('Third', 4);
  fireEvent.click(button('발행본 새로 읽기'));
  await waitFor(() => expect(summary().textContent).toContain('r4'), slow);
  await history.deliver(answer('ok', { rows: [], total: 0 }));
  expect(within(await screen.findByRole('group', { name: '현재 발행본 r4' }, slow)).getByText(/ThirdModule/)).toBeTruthy();
});

it('waits for a read that is already running, then asks for its own answer', async () => {
  await conflicted();
  holding = ['modelSpec'];
  fireEvent.click(button('발행본 새로 읽기'));
  const running = await heldRead('modelSpec');
  fireEvent.click(button(RECHECK));
  await settleAll();
  expectChecking();
  await running.deliver(release('Second', 3));
  const asked = await heldRead('modelSpec');
  expectChecking();
  await asked.deliver(release('Third', 4));
  await screen.findByRole('group', { name: '현재 발행본 r4' }, slow);
  expect(reads.filter(name => name === 'modelSpec')).toHaveLength(2);
});

it('a newer release replaces the offered content and its number before the pick can be sent', async () => {
  await offered();
  holding = ['modelSpec'];
  fireEvent.click(button('발행본 새로 읽기'));
  const read = await heldRead('modelSpec');
  for (const name of [REPLACE, KEEP]) { expect(button(name).disabled).toBe(true); fireEvent.click(button(name)); }
  expect(button('취소').disabled).toBe(false);
  await read.deliver(release('Second', 3));
  const group = await screen.findByRole('group', { name: '현재 발행본 r3' }, slow);
  expect(group.textContent).toContain('SecondModule');
  expect(group.textContent).not.toMatch(/First|r1/);
  expect(writes).toHaveLength(1);
  outcome = 'ok'; holding = [];
  current = release('Second', 3);
  fireEvent.click(button(REPLACE));
  await waitFor(() => expect(writes).toHaveLength(2), slow);
  expect(writes[1]).toMatchObject({ action: 'logKnowledge.specDraftCreate', input: { sourceDocRef: { docLabel: 'SecondDoc' } } });
  await waitFor(() => expect(tsv().value).toContain('SecondModule'), slow);
});

it.each([false, true])('a retryable failure takes the choice off until the release answers again (open draft %s)', async isOpen => {
  openDraft = isOpen;
  await conflicted();
  fireEvent.click(button(RECHECK));
  await waitFor(() => expect(choice()).not.toBeNull(), slow);
  current = answer('error');
  fireEvent.click(button('발행본 새로 읽기'));
  const retry = await within(summary()).findByRole('button', { name: '다시 시도' }, slow);
  expect(choice()).toBeNull();
  expect(screen.getByText(CONFLICT)).toBeTruthy();
  for (const name of ['저장', '발행', '반려']) expect(button(name).disabled).toBe(true);
  expect(button(RECHECK).disabled).toBe(false);
  current = release('Second', 3);
  fireEvent.click(retry);
  await waitFor(() => expect(choice()).not.toBeNull(), slow);
  if (!isOpen) expect(choice()!.textContent).toContain('SecondModule');
  expect(writes).toHaveLength(1);
});

it('a refusal removes the offered choice, and a release that is gone leaves nothing to pick', async () => {
  await offered();
  current = answer('ok');
  fireEvent.click(button('발행본 새로 읽기'));
  expect(await screen.findByText('발행된 명세를 찾지 못했습니다. 입력은 유지됩니다.', {}, slow)).toBeTruthy();
  expect(choice()).toBeNull();
  current = release('Second', 3);
  fireEvent.click(button('발행본 새로 읽기'));
  await screen.findByRole('group', { name: '현재 발행본 r3' }, slow);
  current = answer('forbidden');
  fireEvent.click(button('발행본 새로 읽기'));
  await screen.findByText('이 Scope에 접근 권한이 없습니다', {}, slow);
  expect(choice()).toBeNull();
  // Withdrawn for good: a later answer alone does not bring the old choice back.
  current = release('Third', 4);
  fireEvent.click(button('발행본 새로 읽기'));
  await waitFor(() => expect(screen.queryByText('이 Scope에 접근 권한이 없습니다')).toBeNull(), slow);
  expect(choice()).toBeNull();
  expect(tsv().value).toContain('Typed');
});

it.each(['modelSpec', 'modelSpecRevisions'])('moving to another revision ends a check that waits for %s, and its late answer offers nothing', async name => {
  await conflicted();
  holding = [name];
  fireEvent.click(button(RECHECK));
  const read = await heldRead(name);
  await settleAll();
  expectChecking();
  fireEvent.click(button('다른 초안'));
  await waitFor(() => expect(button(RECHECK).disabled).toBe(false), slow);
  await read.deliver(name === 'modelSpec' ? release('Second', 3) : answer('ok', { rows: [], total: 0 }));
  await settleAll();
  expect(choice()).toBeNull();
  // The next check is the new revision's own.
  holding = [];
  fireEvent.click(button(RECHECK));
  await waitFor(() => expect(choice()).not.toBeNull(), slow);
});

it('moving to another revision takes the offered choice of the old one away', async () => {
  await offered();
  fireEvent.click(button('다른 초안'));
  await waitFor(() => expect(choice()).toBeNull());
  await waitFor(() => expect(button(RECHECK).disabled).toBe(false), slow);
  expect(choice()).toBeNull();
  expect(screen.getByText(CONFLICT)).toBeTruthy();
});

it('closing the editor during a check leaves nothing behind', async () => {
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  await conflicted();
  holding = ['modelSpec', 'modelSpecRevisions'];
  fireEvent.click(button(RECHECK));
  const [spec, history] = [await heldRead('modelSpec'), await heldRead('modelSpecRevisions')];
  fireEvent.click(button('닫기'));
  await history.deliver(answer('ok', { rows: [], total: 0 }));
  await spec.deliver(release('Second', 3));
  await settleAll();
  expect(choice()).toBeNull();
  expect(screen.queryByRole('button', { name: CHECKING })).toBeNull();
  expect(errors).not.toHaveBeenCalled();
  errors.mockRestore();
});

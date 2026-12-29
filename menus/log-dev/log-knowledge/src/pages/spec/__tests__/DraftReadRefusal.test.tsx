// @vitest-environment jsdom
// Failed re-checks and re-reads of an open spec draft (#3930): their own state, no value copied from an earlier answer, the person's edits stay.
import { useState } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import type { ActionResponse, ApiResponse, MenuAction, MenuQuery } from '@ap/contracts';
import { testAdapter, testSession } from '@ap/kernel/testing';
import { stubCompactTableGeometry } from '@ap/components/testing';
import type { ModelSpecData, SpecDraftData } from '../../../endpoints';
import { DraftEditor } from '../DraftDrawer';
import { knowledgeRegistry, mountWith } from '../../test-support';

const modelId = '00000003-0000-4000-8000-000000000008', draftId = '00000007-0000-4000-8000-000000000001';
const registry = knowledgeRegistry(['knowledge:spec-publish', 'knowledge:catalog-manage'], { description: { ko: '로그', en: 'Log' }, homeMenuId: 'log-knowledge-models' });
const ok = (data: unknown): ApiResponse<never> => ({ outcome: 'ok', data, assessments: [], trust: null, correlationId: 'test' }) as ApiResponse<never>;
const failure = (outcome: string): ApiResponse<never> => ({ ...ok(null), outcome, ...(outcome === 'error' ? { message: 'network_error', recovery: { retryable: true } } : {}) }) as ApiResponse<never>;
const content = (name: string) => ({
  modules: [{ id: 'm1', moduleKey: name.toUpperCase(), name, parentModuleId: null }],
  events: [{ id: 'e1', moduleId: 'm1', eventKey: 'MOVE', name: 'Move', fields: [], triggerRule: null, detailDocRef: null }], relations: [],
});
const published: ModelSpecData = {
  revision: { id: 'pub', modelId, revisionNo: 1, state: 'published', schemaVersion: 1, sourceDocRef: { docLabel: 'PublishedDoc', docVersion: 'p1' }, contentSha256: null, publishedAt: '2026-11-01T00:00:00Z', publishedBy: 'admin' }, ...content('PubModule'),
};
const draft = (docLabel: string, module: string, version: number): SpecDraftData => ({
  revision: { id: draftId, modelId, revisionNo: 2, state: 'draft', schemaVersion: 1, sourceDocRef: { docLabel, docVersion: 'd1' }, version, createdAt: '2026-11-02T00:00:00Z', createdBy: 'admin' }, ...content(module),
});
type ReadName = 'modelSpec' | 'modelSpecRevisions' | 'specDraft';
let fail: Partial<Record<ReadName, string>>, stored: SpecDraftData, openDraft: boolean, outcome: ActionResponse<never>['outcome'], hold: Promise<void> | null;
let reads: string[], writes: MenuAction[], restore = () => {};
/** Answers one read by hand; `null` leaves it to the stored fixtures. */
let script: ((name: ReadName, params: Record<string, unknown>) => Promise<ApiResponse<never>> | null) | null;
const slow = { timeout: 8000 };
vi.setConfig({ testTimeout: 30000 });
beforeEach(() => { restore = stubCompactTableGeometry(); fail = {}; stored = draft('ServerDoc', 'ServerModule', 1); openDraft = true; outcome = 'conflict'; hold = null; reads = []; writes = []; script = null; });
afterEach(() => { cleanup(); restore(); });

const TITLE: Record<string, string> = { forbidden: '이 Scope에 접근 권한이 없습니다', too_large: '조회 범위가 너무 큽니다', error: '데이터를 불러오지 못했습니다' };
const CASES = [['forbidden', false], ['too_large', false], ['error', true]] as const;
const CONFLICT = '다른 사람이 먼저 발행하거나 변경했습니다. 입력은 유지됩니다.';
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });
const tsv = () => screen.queryByLabelText<HTMLTextAreaElement>('명세 TSV');
const docLabel = () => screen.queryByLabelText<HTMLInputElement>(/원본 문서/);
const docVersion = () => screen.queryByLabelText<HTMLInputElement>(/문서 버전/);
/** Everything on screen, the values of the controls included. */
const shown = () => [document.body.textContent, ...[...document.querySelectorAll<HTMLInputElement>('input,textarea')].map(el => el.value)].join('\n');

async function open(edit: 'version' | 'text' | 'nothing', ui = <DraftEditor modelId={modelId} modelLabel="M-100" revisionId={draftId} onClose={() => {}} />) {
  const session = testSession(['platform:view', 'knowledge:spec-publish']);
  const adapter = testAdapter({
    session: () => session,
    menuQuery: async (req: MenuQuery) => {
      const name = req.endpoint.replace('logKnowledge.', '') as ReadName;
      reads.push(name);
      const scripted = script?.(name, req.params as Record<string, unknown>);
      if (scripted) return scripted;
      const bad = fail[name];
      if (hold) await hold;
      if (bad) return failure(bad);
      if (name === 'modelSpec') return ok(published);
      if (name === 'modelSpecRevisions') return ok({ rows: openDraft ? [{ id: draftId, revisionNo: 2, state: 'draft', version: stored.revision.version }] : [], total: Number(openDraft) });
      if (name === 'specDraft') return ok(stored);
      return ok(null);
    },
    menuAction: async (req: MenuAction) => {
      writes.push(req);
      return { outcome, data: outcome === 'ok' ? { revisionId: draftId, version: '9' } : null, version: null, fieldErrors: [], replayed: false, correlationId: 'test' } as unknown as ActionResponse<never>;
    },
  });
  mountWith({ registry, adapter, ui });
  if (edit === 'nothing') return;
  await waitFor(() => expect(tsv()?.value).toContain('ServerModule'), slow);
  if (edit === 'version') fireEvent.change(docVersion()!, { target: { value: 'typed-version' } });
  else fireEvent.change(tsv()!, { target: { value: 'kind\tmodule\nmodule\tTypedModule' } });
}
/** A save answered `conflict`, then the reads settle. */
async function conflicted() {
  fireEvent.click(button('저장'));
  await screen.findByText(CONFLICT, {}, slow);
  await waitFor(() => expect(button('최신 발행본 확인').disabled).toBe(false));
}

it.each(CASES.flatMap(([kind, retry]) => (['modelSpec', 'modelSpecRevisions', 'specDraft'] as const).map(read => [kind, read, retry] as const)))(
  'a %s re-check of %s shows its state, keeps the edit and the conflict, and checks again with reads only', async (kind, read, retry) => {
    await open('version'); await conflicted();
    fail = { [read]: kind };
    fireEvent.click(button('최신 발행본 확인'));
    expect((await screen.findAllByText(TITLE[kind]!, {}, slow)).length).toBeGreaterThan(0);
    expect(screen.queryAllByRole('button', { name: '다시 시도' }).length > 0).toBe(retry);
    expect(screen.getByText(CONFLICT)).toBeTruthy();
    expect(docVersion()?.value).toBe('typed-version');
    if (retry) expect(tsv()?.value).toContain('ServerModule');
    else { expect(shown()).not.toMatch(/Server|PubModule|PublishedDoc|r1|r2/); expect(tsv()).toBeNull(); expect(docLabel()).toBeNull(); }
    for (const name of ['저장', '발행', '반려']) expect(button(name).disabled).toBe(true);
    // The next check is still pending: nothing withdrawn comes back.
    let release = () => {};
    hold = new Promise(resolve => { release = resolve; });
    fail = {}; stored = draft('FreshDoc', 'FreshModule', 5);
    fireEvent.click(retry ? screen.getAllByRole('button', { name: '다시 시도' })[0]! : button('최신 발행본 확인'));
    await screen.findByRole('button', { name: '확인하는 중…' });
    if (!retry) expect(shown()).not.toMatch(/Server|PubModule|PublishedDoc/);
    release(); hold = null;
    const box = await screen.findByRole('group', { name: '열린 초안 r2 (다른 사람이 저장)' }, slow);
    expect(within(box).getByText(/FreshModule/)).toBeTruthy();
    expect(writes).toHaveLength(1);
    // Keeping the input fills what was withdrawn from the answer the person can read, so nothing empty or withdrawn is saved.
    fireEvent.click(button('내 입력 유지'));
    await waitFor(() => expect(button('저장').disabled).toBe(false), slow);
    outcome = 'ok';
    fireEvent.click(button('저장'));
    await waitFor(() => expect(writes).toHaveLength(2), slow);
    expect(writes[1]).toMatchObject({ action: 'logKnowledge.specDraftSave', expectedVersion: '5', input: { sourceDocRef: { docVersion: 'typed-version' } } });
    if (!retry) { expect(writes[1]!.input).toMatchObject({ sourceDocRef: { docLabel: 'FreshDoc' } }); expect(JSON.stringify(writes[1]!.input)).toContain('FreshModule'); expect(JSON.stringify(writes[1]!.input)).not.toContain('Server'); }
  });

it('keeps a withdrawn field withdrawn when the next check fails for a passing reason', async () => {
  await open('text'); await conflicted();
  fail = { modelSpec: 'forbidden' };
  fireEvent.click(button('최신 발행본 확인'));
  await screen.findAllByText(TITLE['forbidden']!, {}, slow);
  fail = { modelSpec: 'error' };
  fireEvent.click(button('최신 발행본 확인'));
  await screen.findAllByText(TITLE['error']!, {}, slow);
  expect(shown()).not.toMatch(/Server|PubModule|PublishedDoc/);
  expect(tsv()?.value).toContain('TypedModule');
});

it('fills a withdrawn source from the release when no draft is open any more', async () => {
  await open('text'); await conflicted();
  fail = { modelSpecRevisions: 'forbidden' };
  fireEvent.click(button('최신 발행본 확인'));
  await screen.findAllByText(TITLE['forbidden']!, {}, slow);
  fail = {}; openDraft = false;
  fireEvent.click(button('최신 발행본 확인'));
  await screen.findByRole('group', { name: '현재 발행본 r1' }, slow);
  expect(writes).toHaveLength(1);
  outcome = 'ok';
  fireEvent.click(button('내 입력 유지'));
  await waitFor(() => expect(writes).toHaveLength(2), slow);
  expect(writes[1]).toMatchObject({ action: 'logKnowledge.specDraftCreate', input: { sourceDocRef: { docLabel: 'PublishedDoc', docVersion: 'p1' } } });
  await waitFor(() => expect(tsv()?.value).toContain('TypedModule'), slow);
});

// A write conflict re-reads the open draft by itself; that read used to replace the whole form, the typed text included.
it.each(CASES)('a %s re-read of the open draft shows its state beside the typed text', async (kind, retry) => {
  await open('text');
  fail = { specDraft: kind };
  fireEvent.click(button('저장'));
  expect((await screen.findAllByText(TITLE[kind]!, {}, slow)).length).toBeGreaterThan(0);
  expect(screen.queryAllByRole('button', { name: '다시 시도' }).length > 0).toBe(retry);
  expect(screen.getByText(CONFLICT)).toBeTruthy();
  expect(tsv()?.value).toContain('TypedModule');
  if (!retry) expect(shown()).not.toMatch(/Server/);
  for (const name of ['저장', '발행', '반려']) expect(button(name).disabled).toBe(true);
  // The way on stays: check again, choose, and only then write.
  fail = {}; stored = draft('FreshDoc', 'FreshModule', 5);
  fireEvent.click(button('최신 발행본 확인'));
  await screen.findByRole('group', { name: '열린 초안 r2 (다른 사람이 저장)' }, slow);
  expect(writes).toHaveLength(1);
  fireEvent.click(button('내 입력 유지'));
  await waitFor(() => expect(button('저장').disabled).toBe(false), slow);
  await waitFor(() => expect(screen.queryByText(TITLE[kind]!)).toBeNull(), slow);
  expect(tsv()?.value).toContain('TypedModule');
  if (!retry) expect(docLabel()?.value).toBe('FreshDoc');
});

it.each(CASES)('a %s read of the release shows its state in the comparison', async (kind, retry) => {
  fail = { modelSpec: kind };
  await open('text');
  const summary = screen.getByRole('region', { name: '발행 전 변경 요약' });
  expect(await within(summary).findByText(TITLE[kind]!, {}, slow)).toBeTruthy();
  expect(within(summary).queryByRole('button', { name: '다시 시도' }) !== null).toBe(retry);
  expect(tsv()?.value).toContain('TypedModule');
});

it('a draft refused on its first read shows only its state', async () => {
  fail = { specDraft: 'forbidden' };
  await open('nothing');
  expect(await screen.findByText(TITLE['forbidden']!, {}, slow)).toBeTruthy();
  expect(docLabel()).toBeNull();
  for (const name of ['저장', '발행', '반려']) expect(button(name).disabled).toBe(true);
});

const RELEASE = '현재 발행본 r1', OPEN_DRAFT = '열린 초안 r2 (다른 사람이 저장)';
const recheck = async (group: string) => { fireEvent.click(button('최신 발행본 확인')); return screen.findByRole('group', { name: group }, slow); };
const saved = async (count: number) => {
  await waitFor(() => expect(button('저장').disabled).toBe(false), slow);
  fireEvent.click(button('저장'));
  await waitFor(() => expect(writes).toHaveLength(count), slow);
  return writes[count - 1]!;
};

// Recovery and the comparison read the same release: the choice cannot outlive a refusal of either.
it.each([[true, OPEN_DRAFT], [false, RELEASE]] as const)('withdraws the offered choice when the comparison read of the release is refused (open draft %s)', async (isOpen, group) => {
  await open('text'); await conflicted();
  openDraft = isOpen;
  let refuse = () => {};
  const refused = new Promise<ApiResponse<never>>(resolve => { refuse = () => resolve(failure('forbidden')); });
  script = name => name === 'modelSpec' ? refused : null;
  reads = [];
  fireEvent.click(button('최신 발행본 확인'));
  // The other reads have answered; the release the comparison waits for has not, so there is nothing to pick yet.
  await waitFor(() => expect(reads).toContain(isOpen ? 'specDraft' : 'modelSpecRevisions'), slow);
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
  expect(screen.queryByRole('group', { name: group })).toBeNull();
  expect(screen.queryByRole('button', { name: '내 입력 유지' })).toBeNull();
  refuse();
  await screen.findByText(TITLE['forbidden']!, {}, slow);
  expect(screen.queryByRole('group', { name: group })).toBeNull();
  expect(screen.queryByRole('button', { name: '내 입력 유지' })).toBeNull();
  expect(shown()).not.toMatch(/Server|PubModule|PublishedDoc/);
  expect(tsv()?.value).toContain('TypedModule');
  for (const name of ['저장', '발행', '반려']) expect(button(name).disabled).toBe(true);
  expect(writes).toHaveLength(1);
  // A new check that every read answers offers the choice again.
  script = null; stored = draft('FreshDoc', 'FreshModule', 5);
  await recheck(group);
});

it('withdraws release content already taken into the editor when the release is refused before it is saved', async () => {
  await open('version'); await conflicted();
  openDraft = false;
  await recheck(RELEASE);
  outcome = 'ok'; fail = { modelSpec: 'forbidden' };
  fireEvent.click(button('내 입력 유지'));
  await waitFor(() => expect(writes).toHaveLength(2), slow);
  expect((await screen.findAllByText(TITLE['forbidden']!, {}, slow)).length).toBeGreaterThan(0);
  await waitFor(() => expect(shown()).not.toMatch(/PubModule|PublishedDoc/), slow);
  expect(docVersion()?.value).toBe('typed-version');
  expect(button('저장').disabled).toBe(true);
});

it('keeping the input sends only the edited field over each fresh open draft', async () => {
  await open('version'); await conflicted();
  for (const [index, name, version] of [[2, 'Fresh', 5], [3, 'Newer', 7]] as const) {
    stored = draft(`${name}Doc`, `${name}Module`, version);
    await recheck(OPEN_DRAFT);
    fireEvent.click(button('내 입력 유지'));
    const write = await saved(index);
    expect(write).toMatchObject({ action: 'logKnowledge.specDraftSave', expectedVersion: String(version), input: { revisionId: draftId, sourceDocRef: { docLabel: `${name}Doc`, docVersion: 'typed-version' }, modules: [{ name: `${name}Module` }] } });
    expect(JSON.stringify(write.input)).not.toContain('Server');
    await screen.findByText(CONFLICT, {}, slow);
    await waitFor(() => expect(button('최신 발행본 확인').disabled).toBe(false));
  }
});

it('keeping the input sends the edited TSV with the fresh source of the open draft', async () => {
  await open('text'); await conflicted();
  stored = draft('FreshDoc', 'FreshModule', 5);
  await recheck(OPEN_DRAFT);
  fireEvent.click(button('내 입력 유지'));
  const write = await saved(2);
  expect(write).toMatchObject({ expectedVersion: '5', input: { sourceDocRef: { docLabel: 'FreshDoc', docVersion: 'd1' }, text: expect.stringContaining('TypedModule') } });
});

it('keeping the input over a release creates and saves the draft from the release except for the edited field', async () => {
  await open('version'); await conflicted();
  openDraft = false; outcome = 'ok';
  await recheck(RELEASE);
  fireEvent.click(button('내 입력 유지'));
  await waitFor(() => expect(writes).toHaveLength(2), slow);
  expect(writes[1]).toMatchObject({ action: 'logKnowledge.specDraftCreate', input: { sourceDocRef: { docLabel: 'PublishedDoc', docVersion: 'typed-version' } } });
  const write = await saved(3);
  expect(write).toMatchObject({ action: 'logKnowledge.specDraftSave', expectedVersion: '9', input: { sourceDocRef: { docLabel: 'PublishedDoc', docVersion: 'typed-version' }, modules: [{ name: 'PubModule' }] } });
});

it('a field saved before the conflict is no longer an edit of the person', async () => {
  await open('version');
  outcome = 'ok'; await saved(1);
  outcome = 'conflict';
  fireEvent.change(docLabel()!, { target: { value: 'typed-label' } });
  await saved(2);
  await waitFor(() => expect(button('최신 발행본 확인').disabled).toBe(false), slow);
  stored = draft('FreshDoc', 'FreshModule', 5);
  await recheck(OPEN_DRAFT);
  fireEvent.click(button('내 입력 유지'));
  expect(await saved(3)).toMatchObject({ expectedVersion: '5', input: { sourceDocRef: { docLabel: 'typed-label', docVersion: 'd1' } } });
});

it('closes every write while another draft revision is loading', async () => {
  const otherId = '00000007-0000-4000-8000-000000000009';
  function Host() {
    const [id, setId] = useState(draftId);
    return <><button type="button" onClick={() => setId(otherId)}>다른 초안</button><DraftEditor modelId={modelId} modelLabel="M-100" revisionId={id} onClose={() => {}} /></>;
  }
  await open('nothing', <Host />);
  await waitFor(() => expect(button('저장').disabled).toBe(false), slow);
  let answer = () => {};
  const other = draft('OtherDoc', 'OtherModule', 4);
  const read = new Promise<ApiResponse<never>>(resolve => { answer = () => resolve(ok({ ...other, revision: { ...other.revision, id: otherId } })); });
  script = (name, params) => name === 'specDraft' && params['revisionId'] === otherId ? read : null;
  fireEvent.click(button('다른 초안'));
  for (const name of ['저장', '발행', '반려']) expect(button(name).disabled).toBe(true);
  answer();
  const write = await saved(1);
  expect(write).toMatchObject({ expectedVersion: '4', input: { revisionId: otherId, sourceDocRef: { docLabel: 'OtherDoc' }, modules: [{ name: 'OtherModule' }] } });
});

/** Presses a control the way a keyboard user does: it holds focus when it is activated. */
const press = (name: string) => { const control = button(name); control.focus(); fireEvent.click(control); };
it('moves focus from the pressed check to the choice, and from the pick to the heading', async () => {
  await open('version'); await conflicted();
  press('최신 발행본 확인');
  const group = await screen.findByRole('group', { name: OPEN_DRAFT }, slow);
  await waitFor(() => expect(document.activeElement).toBe(group));
  press('내 입력 유지');
  await waitFor(() => expect(screen.queryByRole('group', { name: OPEN_DRAFT })).toBeNull(), slow);
  expect(document.activeElement).toBe(screen.getByRole('heading', { name: '명세 초안 편집' }));
});
it('moves focus from a pressed Retry to the choice it led to, and leaves focus that is elsewhere', async () => {
  await open('version'); await conflicted();
  fail = { modelSpecRevisions: 'error' };
  fireEvent.click(button('최신 발행본 확인'));
  await screen.findByRole('button', { name: '다시 시도' }, slow);
  fail = {};
  press('다시 시도');
  const group = await screen.findByRole('group', { name: OPEN_DRAFT }, slow);
  await waitFor(() => expect(document.activeElement).toBe(group));
  button('취소').focus();
  fireEvent.click(button('내 입력 유지'));
  await waitFor(() => expect(screen.queryByRole('group', { name: OPEN_DRAFT })).toBeNull(), slow);
  expect(document.activeElement).toBe(button('취소'));
});

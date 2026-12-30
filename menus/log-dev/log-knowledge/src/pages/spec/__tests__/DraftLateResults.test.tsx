// @vitest-environment jsdom
// Results that arrive late in an open spec draft (#3930): a file read, a save receipt, and the focus a settled save leaves behind.
import { StrictMode, useState } from 'react';
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import type { ActionResponse, ApiResponse, MenuAction, MenuQuery } from '@ap/contracts';
import { testAdapter, testSession } from '@ap/kernel/testing';
import { stubCompactTableGeometry } from '@ap/components/testing';
import type { SpecDraftData } from '../../../endpoints';
import { DraftEditor } from '../DraftDrawer';
import { knowledgeRegistry, mountWith } from '../../test-support';

const modelId = '00000003-0000-4000-8000-000000000008', draftId = '00000007-0000-4000-8000-000000000001', otherId = '00000007-0000-4000-8000-000000000009';
const registry = knowledgeRegistry(['knowledge:spec-publish', 'knowledge:catalog-manage'], { description: { ko: '로그', en: 'Log' }, homeMenuId: 'log-knowledge-models' });
const ok = (data: unknown): ApiResponse<never> => ({ outcome: 'ok', data, assessments: [], trust: null, correlationId: 'test' }) as ApiResponse<never>;
const draft = (id: string, name: string, version: number): SpecDraftData => ({
  revision: { id, modelId, revisionNo: 2, state: 'draft', schemaVersion: 1, sourceDocRef: { docLabel: `${name}Doc`, docVersion: 'd1' }, version, createdAt: '2026-11-02T00:00:00Z', createdBy: 'admin' },
  modules: [{ id: 'm1', moduleKey: name.toUpperCase(), name: `${name}Module`, parentModuleId: null }], events: [], relations: [],
});
type Outcome = ActionResponse<never>['outcome'];
let stored: SpecDraftData, draftRead: string, writes: MenuAction[], replies: ((outcome: Outcome) => Promise<void>)[], restore = () => {};
const slow = { timeout: 8000 };
vi.setConfig({ testTimeout: 30000 });
beforeEach(() => { restore = stubCompactTableGeometry(); stored = draft(draftId, 'Server', 1); draftRead = 'ok'; writes = []; replies = []; });
afterEach(() => { cleanup(); restore(); });

const CONFLICT = '다른 사람이 먼저 발행하거나 변경했습니다. 입력은 유지됩니다.', RECHECK = '최신 발행본 확인';
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });
const tsv = () => screen.getByLabelText<HTMLTextAreaElement>('명세 TSV');
const docVersion = () => screen.getByLabelText<HTMLInputElement>(/문서 버전/);
const fileInput = () => screen.getByLabelText<HTMLInputElement>('TSV 형식 .txt 읽기');

/** The editor beside a control outside it, which also moves it to another revision. */
function Host() {
  const [id, setId] = useState(draftId);
  return <><button type="button" onClick={() => setId(otherId)}>다른 초안</button><button type="button">바깥</button><DraftEditor modelId={modelId} modelLabel="M-100" revisionId={id} onClose={() => {}} /></>;
}
async function open(strict = false) {
  const session = testSession(['platform:view', 'knowledge:spec-publish']);
  const adapter = testAdapter({
    session: () => session,
    menuQuery: async (req: MenuQuery) => {
      const name = req.endpoint.replace('logKnowledge.', '');
      if (name === 'modelSpecRevisions') return ok({ rows: [{ id: draftId, revisionNo: 2, state: 'draft', version: stored.revision.version }], total: 1 });
      if (name !== 'specDraft') return ok(null);
      if (draftRead !== 'ok') return { ...ok(null), outcome: draftRead, ...(draftRead === 'error' ? { message: 'network_error', recovery: { retryable: true } } : {}) } as ApiResponse<never>;
      return ok((req.params as { revisionId: string }).revisionId === otherId ? draft(otherId, 'Other', 4) : stored);
    },
    // Every write waits for its reply by hand.
    menuAction: (req: MenuAction) => {
      writes.push(req);
      return new Promise<ActionResponse<never>>(resolve => {
        replies.push(outcome => act(async () => resolve({ outcome, data: outcome === 'ok' ? { revisionId: draftId, version: '9' } : null, version: null, fieldErrors: [], replayed: false, correlationId: 'test' } as unknown as ActionResponse<never>)));
      });
    },
  });
  mountWith({ registry, adapter, ui: strict ? <StrictMode><Host /></StrictMode> : <Host /> });
  await waitFor(() => expect(tsv().value).toContain('ServerModule'), slow);
}
/** Chooses a file whose content arrives by hand. */
function chooseFile() {
  let load = (_text: string) => {}, fail = () => {};
  const text = new Promise<string>((resolve, reject) => { load = resolve; fail = () => reject(new Error('unreadable')); });
  const file = Object.assign(new File(['x'], 'spec.txt', { type: 'text/plain' }), { text: () => text });
  fireEvent.change(fileInput(), { target: { files: [file] } });
  return { load: (value: string) => act(async () => load(value)), fail: () => act(async () => fail()) };
}
async function save(count: number, outcome: Outcome) {
  await waitFor(() => expect(button('저장').disabled).toBe(false), slow);
  fireEvent.click(button('저장'));
  await waitFor(() => expect(writes).toHaveLength(count), slow);
  await replies[count - 1]!(outcome);
  return writes[count - 1]!;
}
async function keepMine(version: number) {
  stored = draft(draftId, 'Fresh', version);
  await waitFor(() => expect(button(RECHECK).disabled).toBe(false), slow);
  fireEvent.click(button(RECHECK));
  fireEvent.click(await screen.findByRole('button', { name: '내 입력 유지' }, slow));
}
const FILE_A = 'kind\tmodule\nmodule\tTypedA', FILE_B = 'kind\tmodule\nmodule\tFileB';

it('sends nothing and takes no second file while a chosen file is being read, then keeps the file through a later conflict', async () => {
  await open();
  fireEvent.change(tsv(), { target: { value: FILE_A } });
  const file = chooseFile();
  for (const name of ['저장', '발행', '반려']) expect(button(name).disabled).toBe(true);
  expect(fileInput().disabled).toBe(true);
  expect(button('취소').disabled).toBe(false);
  fireEvent.click(button('저장'));
  expect(writes).toHaveLength(0);
  await file.load(FILE_B);
  expect(tsv().value).toBe(FILE_B);
  expect((await save(1, 'ok')).input).toMatchObject({ text: FILE_B, format: 'tsv' });
  const second = chooseFile();
  await second.load(FILE_A);
  await save(2, 'conflict');
  await keepMine(5);
  expect((await save(3, 'ok')).input).toMatchObject({ text: FILE_A });
});

it('opens the editor again when the chosen file cannot be read', async () => {
  await open();
  const file = chooseFile();
  expect(button('저장').disabled).toBe(true);
  await file.fail();
  expect(button('저장').disabled).toBe(false);
  expect(tsv().value).toContain('ServerModule');
});

it('drops a file whose editor has moved to another revision', async () => {
  await open();
  const file = chooseFile();
  fireEvent.click(button('다른 초안'));
  await waitFor(() => expect(tsv().value).toContain('OtherModule'), slow);
  expect(button('저장').disabled).toBe(false);
  await file.load(FILE_B);
  expect(tsv().value).toContain('OtherModule');
  const write = await save(1, 'ok');
  expect(write.input).toMatchObject({ revisionId: otherId });
  expect(JSON.stringify(write.input)).not.toContain('FileB');
});

it('shows a file that lands after the draft was refused: it is the input of the person', async () => {
  await open();
  draftRead = 'error';
  await save(1, 'ok');
  const retry = await screen.findByRole('button', { name: '다시 시도' }, slow);
  const file = chooseFile();
  draftRead = 'forbidden';
  fireEvent.click(retry);
  await screen.findByText('이 Scope에 접근 권한이 없습니다', {}, slow);
  expect(screen.queryByLabelText('명세 TSV')).toBeNull();
  await file.load(FILE_B);
  expect(tsv().value).toBe(FILE_B);
  expect(button('저장').disabled).toBe(true);
  draftRead = 'ok';
  await keepMine(5);
  expect((await save(2, 'ok')).input).toMatchObject({ sourceDocRef: { docLabel: 'FreshDoc' }, text: FILE_B });
});

it('a save clears only the edits it sent', async () => {
  await open();
  fireEvent.change(docVersion(), { target: { value: 'sent' } });
  fireEvent.click(button('저장'));
  await waitFor(() => expect(writes).toHaveLength(1), slow);
  // An input that still lands while the receipt is on its way.
  fireEvent.change(docVersion(), { target: { value: 'late' } });
  await replies[0]!('ok');
  await save(2, 'conflict');
  await keepMine(5);
  expect((await save(3, 'ok')).input).toMatchObject({ sourceDocRef: { docLabel: 'FreshDoc', docVersion: 'late' } });
});

/** Until the test ends, the browser frame that drops focus from a disabled button does not come. */
async function holdFocusDrop() {
  // jsdom asks its own window for that frame; in Vitest the global `window` is another object.
  const { window: own } = (globalThis as unknown as { jsdom: { window: { _requestFocusFixup(): void } } }).jsdom;
  const request = vi.spyOn(own, '_requestFocusFixup').mockImplementation(() => {});
  onTestFinished(() => { request.mockRestore(); });
  // One that is already due still comes: let it pass.
  await nextFrame();
}
const nextFrame = () => new Promise(resolve => { requestAnimationFrame(resolve); });

it.each([
  ['after the browser drops focus', true, false],
  ['before the browser drops focus', false, false],
  ['after the browser drops focus, StrictMode', true, true],
  ['before the browser drops focus, StrictMode', false, true],
] as const)(
  'hands focus from a Save that stays off after a conflict to the recheck button (%s)', async (_name, dropped, strict) => {
    // The answer comes before the browser drops focus.
    if (!dropped) await holdFocusDrop();
    await open(strict);
    const saveButton = button('저장');
    saveButton.focus();
    expect(document.activeElement).toBe(saveButton);
    fireEvent.click(saveButton);
    await waitFor(() => expect(writes).toHaveLength(1), slow);
    expect(saveButton.disabled).toBe(true);
    if (dropped) await waitFor(() => expect(document.activeElement).toBe(document.body));
    // Still running: nothing moves focus, also after the frames in which it would have dropped.
    else { await nextFrame(); await nextFrame(); expect(document.activeElement).toBe(saveButton); }
    await replies[0]!('conflict');
    await screen.findByText(CONFLICT, {}, slow);
    expect(saveButton.isConnected && saveButton.disabled).toBe(true);
    await waitFor(() => expect(document.activeElement).toBe(button(RECHECK)));
  });

it('gives focus back to Save when it comes on again', async () => {
  await open();
  const saveButton = button('저장');
  saveButton.focus();
  expect(document.activeElement).toBe(saveButton);
  fireEvent.click(saveButton);
  await waitFor(() => expect(writes).toHaveLength(1), slow);
  expect(saveButton.disabled).toBe(true);
  await waitFor(() => expect(document.activeElement).toBe(document.body));
  await replies[0]!('ok');
  await waitFor(() => expect(document.activeElement).toBe(saveButton), slow);
});

it('does not take focus the person moved out of the editor while Save was running', async () => {
  await open();
  const saveButton = button('저장');
  saveButton.focus(); fireEvent.click(saveButton);
  await waitFor(() => expect(writes).toHaveLength(1), slow);
  act(() => button('바깥').focus());
  await replies[0]!('conflict');
  await screen.findByText(CONFLICT, {}, slow);
  await waitFor(() => expect(button(RECHECK).disabled).toBe(false), slow);
  expect(document.activeElement).toBe(button('바깥'));
});

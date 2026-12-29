// @vitest-environment jsdom
// Leaving an Item with an unsent comment (#4757): every move that drops the text asks once, and no move that keeps it asks.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { stubCompactTableGeometry } from '@ap/components/testing';
import { usePlatform } from '@ap/kernel';
import { memoryStorage, testAdapter, testSession, useLeaveRequest } from '@ap/kernel/testing';
import type { ActionResponse, ApiResponse, MenuAction } from '@ap/contracts';
import { ITEM_PUBLISH_PERMISSION, type ItemDetail as ItemDetailData } from '../../../endpoints';
import ItemDetail from '../ItemDetail';
import { knowledgeRegistry, treeWith } from '../../test-support';
import { KernelFormSurfaceHost } from '@ap/components';

const registry = knowledgeRegistry(['knowledge:catalog-manage', 'knowledge:item-publish'], {
  description: { ko: '로그 지식', en: 'Log Knowledge' }, homeMenuId: 'log-knowledge-items',
});
const ITEM = '00000006-0000-4000-8000-000000000001', OTHER = '00000006-0000-4000-8000-000000000002', CREATED = '00000006-0000-4000-8000-000000000003';
const OWNER = '00000003-0000-4000-8000-000000000002';
const FILE_ID = '0000000a-0000-4000-8000-000000000001', FILE = 'chamber-rows.csv', AT = '2026-11-01T09:00:00.000Z';
const TEXT = '보내지 않은 댓글';
const session = testSession(['knowledge:catalog-manage', ITEM_PUBLISH_PERMISSION, 'platform:view'], { user: { id: 'actor-1' } });
const slow = { timeout: 8000 };
vi.setConfig({ testTimeout: 30_000 });

const reply = (data: unknown): ApiResponse<never> => ({ outcome: 'ok', data, assessments: [], trust: null, correlationId: 'test' }) as ApiResponse<never>;
const answer = (over: Partial<ActionResponse<unknown>> = {}) => ({ outcome: 'ok', data: { id: CREATED }, fieldErrors: [], replayed: false, version: null, correlationId: 'test', ...over }) as ActionResponse<never>;
function detailOf(id: string, revisionNo: number): ItemDetailData {
  const title = `챔버 압력 로그 지연 r${revisionNo}`;
  return {
    relations: [], subjects: [], assessments: [], links: [],
    item: {
      id, itemNo: 1, title, typeCode: 'anomaly', owner: { kind: 'model', modelId: '00000003-0000-4000-8000-000000000008', modelName: 'Alpha 100' },
      verificationState: 'observed', processingState: 'open', publicationState: 'published', latestRevisionNo: 2, updatedAt: AT, version: '1', createdBy: 'actor-1', createdAt: AT,
    },
    revision: {
      revisionNo, title, typeCode: 'anomaly', observation: `관찰 내용 r${revisionNo}`, expected: null, analysisOpinion: null, improvement: null, evidence: [], changeNote: null,
      publishedBy: 'actor-1', publishedAt: AT,
    },
    revisions: [2, 1].map(no => ({ revisionNo: no, title, publishedBy: 'actor-1', publishedAt: AT, changeNote: null })),
    files: [{ id: FILE_ID, fileName: FILE, sizeBytes: 18_432, uploadedBy: 'actor-1', uploadedAt: AT }],
  };
}
let respond: (request: MenuAction) => ActionResponse<never> | Promise<ActionResponse<never>>;
let writes: MenuAction[];
const adapter = testAdapter({
  session: () => session,
  menuQuery: async req => {
    const params = req.params as { itemId: string; revisionNo?: number };
    if (req.endpoint === 'logKnowledge.itemDetail') return reply(detailOf(params.itemId, params.revisionNo ?? 2));
    if (req.endpoint === 'logKnowledge.itemAttachmentPreview') {
      return reply({ attachmentId: FILE_ID, sha256: 'a'.repeat(64), rows: [1, 2, 3].map(row => ({ row, cells: ['value', String(row)] })), format: 'text', encoding: 'utf-8', delimiter: 'comma',
        sheet: null, sheets: [], encodingReplaced: false, nextFrom: null, truncated: { columns: false, cells: false } });
    }
    if (req.endpoint === 'logKnowledge.models') return reply({ rows: [{ id: OWNER, code: 'B-10', name: 'Beta 10', active: true }], total: 1 });
    return reply({ rows: [], total: 0 });
  },
  menuAction: async req => { writes.push(req); return respond(req); },
});

let platform: ReturnType<typeof usePlatform>;
/** Mounts the Item by address the way the app's outlet does: another menu or another Item is another instance. */
function Outlet() {
  platform = usePlatform();
  const itemId = platform.route?.menu.id === 'log-knowledge-item' ? platform.route.params.itemId : undefined;
  return itemId ? <ItemDetail key={itemId} params={{ itemId }} /> : <p>다른 화면</p>;
}
/** Stands in for the shell's one question. */
function Question() {
  const request = useLeaveRequest();
  return request && <div role="alertdialog" aria-label="이동 확인">
    <button type="button" onClick={request.cancel}>머무르기</button>
    <button type="button" onClick={request.confirm}>변경 버리고 이동</button>
  </div>;
}
let restore = () => {};
beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  const createRange = document.createRange.bind(document);
  vi.spyOn(document, 'createRange').mockImplementation(() => Object.assign(createRange(), { getClientRects: () => [] as unknown as DOMRectList, getBoundingClientRect: () => new DOMRect() }));
  writes = [];
  respond = () => answer();
  restore = stubCompactTableGeometry();
});
afterEach(() => { cleanup(); restore(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const editor = () => screen.findByRole('textbox', { name: '댓글 작성', hidden: true }, slow);
const expectText = (text: string) => waitFor(async () => expect((await editor()).textContent).toBe(text), slow);
const question = () => screen.queryAllByRole('alertdialog', { name: '이동 확인' });
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const send = () => fireEvent.click(screen.getByRole('button', { name: '댓글 남기기' }));
async function type(text = TEXT) {
  fireEvent.paste(await editor(), { clipboardData: { files: [], items: [], getData: (kind: string) => (kind === 'text/plain' ? text : '') } });
  await expectText(text);
}
async function cite() {
  fireEvent.click(await screen.findByRole('button', { name: `${FILE} 미리보기` }, slow));
  const dialog = within(await screen.findByRole('dialog', { name: FILE }, slow));
  fireEvent.click(await dialog.findByRole('button', { name: '2행' }, slow));
  fireEvent.click(dialog.getByRole('button', { name: '인용' }));
  await screen.findByRole('button', { name: '인용 제거' }, slow);
}
async function open() {
  window.history.replaceState(null, '', '/log/knowledge/items?v=1');
  render(treeWith({ registry, adapter, ui: <KernelFormSurfaceHost><Outlet /><Question /></KernelFormSurfaceHost>, slot: true, slotLabel: '상세 패널' }));
  toItem(ITEM);
  await editor();
}
const toItem = (itemId: string) => act(() => { platform.navigate(platform.linkTo('log-knowledge-item', { params: { itemId } })); });
const toList = () => act(() => { platform.navigate(platform.linkTo('log-knowledge-items')); });
/** jsdom delivers a traversal in later tasks, and a held Back adds the way forward again. */
const back = () => act(async () => { window.history.back(); for (let hop = 0; hop < 8; hop += 1) await new Promise(done => { setTimeout(done, 0); }); });

it.each([
  ['another menu', toList, () => screen.findByText('다른 화면')],
  ['another Item', () => toItem(OTHER), () => waitFor(() => expect(window.location.pathname).toContain(OTHER))],
  ['Back', back, () => screen.findByText('다른 화면')],
] as const)('asks once before %s; staying keeps the text and discarding moves on', async (_name, move, arrived) => {
  await open();
  await type();
  await move();
  expect(question()).toHaveLength(1);
  press('머무르기');
  expect(window.location.pathname).toContain(ITEM);
  await expectText(TEXT);

  await move();
  press('변경 버리고 이동');
  await arrived();
  expect(question()).toHaveLength(0);
  toItem(ITEM);
  await expectText('');
});

it('asks for a chosen file reference without text, and not once it is removed', async () => {
  await open();
  await cite();
  toList();
  expect(question()).toHaveLength(1);
  press('머무르기');
  press('인용 제거');
  toList();
  expect(question()).toHaveLength(0);
  expect(await screen.findByText('다른 화면')).toBeTruthy();
});

it.each(['', '   '])('does not ask for an editor holding «%s»', async text => {
  await open();
  if (text) {
    fireEvent.paste(await editor(), { clipboardData: { files: [], items: [], getData: (kind: string) => (kind === 'text/plain' ? text : '') } });
  }
  toList();
  expect(question()).toHaveLength(0);
  expect(await screen.findByText('다른 화면')).toBeTruthy();
});

it('does not ask when another Revision or a drawer opens, which keep the text', async () => {
  await open();
  await type();
  act(() => { platform.setPage({ rev: '1' }); });
  await screen.findByText('관찰 내용 r1', {}, slow);
  act(() => { platform.setPage({ rev: null, drawer: 'derive' }); });
  expect(question()).toHaveLength(0);
  act(() => { platform.setPage({ drawer: null }); });
  expect(question()).toHaveLength(0);
  await expectText(TEXT);
});

it('is clean once the comment is sent, and asks while the send has no answer', async () => {
  let deliver: (response: ActionResponse<never>) => void = () => {};
  respond = () => new Promise(done => { deliver = done; });
  await open();
  await type();
  await cite();
  send();
  toList();
  expect(question()).toHaveLength(1);
  // The answer takes the question away; the person stays where they are.
  await act(async () => { deliver(answer()); });
  await waitFor(() => expect(question()).toHaveLength(0), slow);
  expect(window.location.pathname).toContain(ITEM);
  await expectText('');
  toList();
  expect(question()).toHaveLength(0);
  expect(await screen.findByText('다른 화면')).toBeTruthy();
});

it('asks while a send is unconfirmed, and not after its replay is answered', async () => {
  respond = () => answer({ outcome: 'unknown', data: null });
  await open();
  await type();
  send();
  const replay = await screen.findByRole('button', { name: '같은 요청 다시 보내기' }, slow);
  toList();
  expect(question()).toHaveLength(1);
  press('머무르기');
  await expectText(TEXT);
  respond = () => answer();
  fireEvent.click(replay);
  await expectText('');
  toList();
  expect(question()).toHaveLength(0);
});

const TRIGGER = '검증 상태 변경';
const reason = () => within(screen.getByRole('group', { name: TRIGGER })).getByRole<HTMLTextAreaElement>('textbox', { name: /^사유/ });
async function chooseState() {
  fireEvent.click(await screen.findByRole('button', { name: TRIGGER }, slow));
  fireEvent.click(within(screen.getByRole('group', { name: TRIGGER })).getByRole('radio', { name: '검증됨' }));
  fireEvent.change(reason(), { target: { value: '직접 쓴 사유' } });
}

it.each(['comment first', 'state change first'])('asks one question for a comment and an open state change (%s), and discarding drops both', async order => {
  await open();
  if (order === 'comment first') { await type(); await chooseState(); } else { await chooseState(); await type(); }
  toList();
  expect(screen.getAllByRole('alertdialog')).toHaveLength(1);
  press('머무르기');
  await expectText(TEXT);
  expect(reason().value).toBe('직접 쓴 사유');

  toList();
  press('변경 버리고 이동');
  await screen.findByText('다른 화면');
  toItem(ITEM);
  await expectText('');
  expect((await screen.findByRole('button', { name: TRIGGER })).getAttribute('aria-expanded')).toBe('false');
});

it('drops only the state change when the move keeps the comment', async () => {
  await open();
  await type();
  await chooseState();
  act(() => { platform.setPage({ rev: '1' }); });
  expect(screen.getAllByRole('alertdialog')).toHaveLength(1);
  press('변경 버리고 이동');
  await screen.findByText('관찰 내용 r1', {}, slow);
  await expectText(TEXT);
});

it('closes the related-Item form before asking, so staying cannot create the Item twice', async () => {
  await open();
  await type();
  act(() => { platform.setPage({ drawer: 'derive' }); });
  await screen.findByRole('textbox', { name: /^제목/ }, slow);
  fireEvent.click(screen.getAllByRole('combobox')[0]!);
  fireEvent.click(await screen.findByRole('option', { name: /Beta 10/ }, slow));
  fireEvent.change(screen.getByRole('textbox', { name: /^관찰 사실/ }), { target: { value: '파생 관찰' } });
  fireEvent.click(screen.getByRole('button', { name: '관련 Item 작성' }));
  await waitFor(() => expect(question()).toHaveLength(1), slow);
  press('머무르기');
  await waitFor(() => expect(screen.queryByRole('button', { name: '관련 Item 작성' })).toBeNull(), slow);
  await expectText(TEXT);
  expect(writes.map(write => write.action)).toEqual(['logKnowledge.itemDerive']);
});

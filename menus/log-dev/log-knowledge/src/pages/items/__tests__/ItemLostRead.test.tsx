// @vitest-environment jsdom
// A re-read of the Item detail the server will not repeat (#3930): it withdraws the earlier detail like a refusal, a passing failure does not.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { stubCompactTableGeometry } from '@ap/components/testing';
import { testAdapter, testSession } from '@ap/kernel/testing';
import type { ActionResponse, ApiResponse, MenuAction, MenuQuery } from '@ap/contracts';
import { CATALOG_MANAGE_PERMISSION, ITEM_PUBLISH_PERMISSION, type ItemDetail as ItemDetailData } from '../../../endpoints';
import ItemDetail from '../ItemDetail';
import { ItemFormHost, knowledgeRegistry, treeWith } from '../../test-support';

const registry = knowledgeRegistry(['knowledge:catalog-manage', 'knowledge:item-publish'], {
  description: { ko: '목적', en: 'Purpose' }, homeMenuId: 'log-knowledge-catalog', permission: CATALOG_MANAGE_PERMISSION,
});
const session = testSession(['knowledge:catalog-manage', ITEM_PUBLISH_PERMISSION, 'platform:view'], {
  user: { id: 'actor-1', name: 'publisher', title: { ko: '사용자', en: 'User' } },
});
const ok = (data: unknown): ApiResponse<never> => ({ outcome: 'ok', data, assessments: [], trust: null, correlationId: 'test' }) as ApiResponse<never>;
const ITEM_ID = '00000006-0000-4000-8000-000000000001', AT = '2026-11-01T09:00:00.000Z', TITLE = '챔버 압력 로그 지연', FILE = 'chamber-rows.csv';
const detail: ItemDetailData = {
  relations: [], subjects: [], assessments: [], links: [],
  item: {
    id: ITEM_ID, itemNo: 1, title: TITLE, typeCode: 'anomaly', owner: { kind: 'model', modelId: '00000003-0000-4000-8000-000000000008', modelName: 'Alpha 100' },
    verificationState: 'observed', processingState: 'open', publicationState: 'published', latestRevisionNo: 1, updatedAt: AT, version: '1', createdBy: 'actor-1', createdAt: AT,
  },
  revision: {
    revisionNo: 1, title: TITLE, typeCode: 'anomaly', observation: '관찰 내용', expected: null, analysisOpinion: null, improvement: null, evidence: [], changeNote: null,
    publishedBy: 'actor-1', publishedAt: AT,
  },
  revisions: [{ revisionNo: 1, title: TITLE, publishedBy: 'actor-1', publishedAt: AT, changeNote: null }],
  files: [{ id: '0000000a-0000-4000-8000-000000000001', fileName: FILE, sizeBytes: 18_432, uploadedBy: 'actor-1', uploadedAt: AT }],
};
let reread: Partial<ApiResponse<never>> | null = null;
const adapter = testAdapter({
  session: () => session,
  menuQuery: async (req: MenuQuery) => {
    if (req.endpoint === 'logKnowledge.itemDetail') return reread ? { ...ok(null), ...reread } as ApiResponse<never> : ok(detail);
    if (req.endpoint === 'logKnowledge.itemAttachmentPreview') {
      return ok({ attachmentId: detail.files[0]!.id, sha256: 'a'.repeat(64), rows: [{ row: 1, cells: ['value', '1'] }], format: 'text', encoding: 'utf-8', delimiter: 'comma', sheet: null, sheets: [], encodingReplaced: false, nextFrom: null, truncated: { columns: false, cells: false } });
    }
    return ok({ rows: [], total: 0 });
  },
  menuAction: async (_req: MenuAction) => ({ outcome: 'conflict', data: null, version: null, fieldErrors: [], replayed: false, correlationId: 'test' }) as ActionResponse<never>,
});
const slow = { timeout: 8000 };
vi.setConfig({ testTimeout: 30000 });
let restore = () => {};
beforeEach(() => { reread = null; restore = stubCompactTableGeometry(); });
afterEach(() => { cleanup(); restore(); });

const lost = { outcome: 'error', message: 'query_failed', recovery: { retryable: false } } as const;
async function openItem() {
  window.history.replaceState(null, '', `/log/knowledge/items/${ITEM_ID}?v=1`);
  render(treeWith({ registry, adapter, ui: <ItemFormHost><ItemDetail params={{ itemId: ITEM_ID }} /></ItemFormHost>, slot: true, slotLabel: '상세 패널' }));
  await screen.findByRole('button', { name: '검증 상태 변경' }, slow);
}
/** A refused write makes the screen read the Item again, and that read is refused. */
async function refuse(before = () => {}) {
  fireEvent.click(screen.getByRole('button', { name: '검증 상태 변경' }));
  pick('검증됨');
  fireEvent.change(reason(), { target: { value: '사유' } });
  before();
  reread = { outcome: 'forbidden' };
  fireEvent.click(within(control()).getByRole('button', { name: '검증됨' }));
  await screen.findByText(REFUSED, {}, slow);
  await waitFor(() => expect(screen.queryByText('관찰 내용')).toBeNull(), slow);
}
/** Opens the file preview and a state control with a typed rationale, then a refused write starts the re-read that answers `answer`. */
async function rereadWith(answer: Partial<ApiResponse<never>>) {
  window.history.replaceState(null, '', `/log/knowledge/items/${ITEM_ID}?v=1`);
  render(treeWith({ registry, adapter, ui: <ItemFormHost><ItemDetail params={{ itemId: ITEM_ID }} /></ItemFormHost>, slot: true, slotLabel: '상세 패널' }));
  fireEvent.click(await screen.findByRole('button', { name: '검증 상태 변경' }, slow));
  const control = screen.getByRole('group', { name: '검증 상태 변경' });
  fireEvent.click(within(control).getByRole('radio', { name: '검증됨' }));
  fireEvent.change(within(control).getByRole('textbox', { name: /^사유/ }), { target: { value: '직접 쓴 사유' } });
  fireEvent.click(screen.getByRole('button', { name: `${FILE} 미리보기` }));
  await screen.findByRole('dialog', { name: FILE }, slow);
  reread = answer;
  fireEvent.click(within(control).getByRole('button', { name: '검증됨', hidden: true }));
}

it.each([
  ['forbidden', { outcome: 'forbidden' }, '이 Scope에 접근 권한이 없습니다'],
  ['too_large', { outcome: 'too_large' }, '조회 범위가 너무 큽니다'],
  ['error that will not pass', lost, '데이터를 불러오지 못했습니다'],
] as const)('withdraws the earlier detail and the open file preview after a %s re-read', async (_name, answer, title) => {
  await rereadWith(answer);
  expect(await screen.findByText(title, {}, slow)).toBeTruthy();
  await waitFor(() => expect(screen.queryByText('관찰 내용')).toBeNull(), slow);
  expect(screen.queryByRole('dialog', { name: FILE })).toBeNull();
  expect(screen.queryByText(FILE)).toBeNull();
  expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull();
});

it.each([
  ['error the server says will pass', { outcome: 'error', message: 'boom', recovery: { retryable: true } }],
  ['error with no recovery value', { outcome: 'error', message: 'boom' }],
  ['timeout', { outcome: 'timeout', recovery: { retryable: true } }],
] as const)('keeps the earlier detail, the preview and the typed rationale after a %s', async (_name, answer) => {
  await rereadWith(answer);
  await waitFor(() => expect(document.body.textContent).toMatch(/데이터를 불러오지 못했습니다|시간/), slow);
  expect(screen.getByText('관찰 내용')).toBeTruthy();
  expect(screen.getByRole('dialog', { name: FILE })).toBeTruthy();
  expect(screen.getByDisplayValue('직접 쓴 사유')).toBeTruthy();
});

/** The server lets the person read the Item again: its revision address asks anew. */
async function readable() {
  reread = null;
  act(() => {
    window.history.pushState(null, '', `${window.location.pathname}?v=1&rev=1`);
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
  await screen.findByText('관찰 내용', {}, slow);
}
const REFUSED = '이 Scope에 접근 권한이 없습니다';
const control = () => screen.getByRole('group', { name: '검증 상태 변경' });
const reason = () => within(control()).getByRole<HTMLTextAreaElement>('textbox', { name: /^사유/ });
const pick = (state: string) => fireEvent.click(within(control()).getByRole('radio', { name: state }));

it.each([['검증 상태 변경', '검증됨'], ['처리 상태 변경', '조사 중']])('offers the typed rationale of «%s» again for the same choice once the Item can be read', async (trigger, state) => {
  await openItem();
  const group = () => screen.getByRole('group', { name: trigger });
  const text = () => within(group()).getByRole<HTMLTextAreaElement>('textbox', { name: /^사유/ });
  fireEvent.click(screen.getByRole('button', { name: trigger }));
  fireEvent.click(within(group()).getByRole('radio', { name: state }));
  fireEvent.change(text(), { target: { value: '직접 쓴 사유' } });
  reread = { outcome: 'forbidden' };
  fireEvent.click(within(group()).getByRole('button', { name: state }));
  await screen.findByText(REFUSED, {}, slow);
  await waitFor(() => expect(screen.queryByText('관찰 내용')).toBeNull(), slow);
  expect(screen.queryByDisplayValue('직접 쓴 사유')).toBeNull();
  await readable();
  expect((await screen.findByRole('button', { name: trigger }, slow)).getAttribute('aria-expanded')).toBe('true');
  expect(within(group()).getByRole('radio', { name: state }).getAttribute('aria-checked')).toBe('true');
  expect(text().value).toBe('직접 쓴 사유');
});

it('does not bring back a rationale the person left for another choice', async () => {
  await openItem();
  fireEvent.click(screen.getByRole('button', { name: '검증 상태 변경' }));
  pick('검증됨');
  fireEvent.change(reason(), { target: { value: '버린 사유' } });
  pick('이견 있음');
  expect(reason().value).toBe('');
  pick('검증됨');
  expect(reason().value).toBe('');
});

it('keeps an unsent comment through a refused re-read', async () => {
  const createRange = document.createRange.bind(document);
  const range = vi.spyOn(document, 'createRange').mockImplementation(() => Object.assign(createRange(), { getClientRects: () => [], getBoundingClientRect: () => new DOMRect() }));
  await openItem();
  const editor = await screen.findByRole('textbox', { name: '댓글 작성' }, slow);
  fireEvent.paste(editor, { clipboardData: { files: [], items: [], getData: (type: string) => (type === 'text/plain' ? '보내지 않은 댓글' : '') } });
  await waitFor(() => expect(editor.textContent).toContain('보내지 않은 댓글'), slow);
  await refuse();
  expect(document.body.textContent).not.toContain('보내지 않은 댓글');
  await readable();
  await waitFor(() => expect(screen.getByRole('textbox', { name: '댓글 작성' }).textContent).toContain('보내지 않은 댓글'), slow);
  range.mockRestore();
});

it('moves focus from the Item region to the page heading', async () => {
  await openItem();
  const trigger = screen.getByRole('button', { name: '검증 상태 변경' });
  await refuse(() => within(control()).getByRole('button', { name: '검증됨' }).focus());
  expect(trigger.isConnected).toBe(false);
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1 })));
});

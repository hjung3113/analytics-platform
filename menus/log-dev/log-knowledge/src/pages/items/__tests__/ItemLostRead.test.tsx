// @vitest-environment jsdom
// A re-read of the Item detail the server will not repeat (#3930): it withdraws the earlier detail like a refusal, a passing failure does not.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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

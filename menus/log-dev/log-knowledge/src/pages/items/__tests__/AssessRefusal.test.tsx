// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { stubCompactTableGeometry } from '@ap/components/testing';
import { testAdapter, testSession } from '@ap/kernel/testing';
import type { ActionResponse, ApiResponse, MenuAction, MenuQuery } from '@ap/contracts';
import { CATALOG_MANAGE_PERMISSION, ITEM_PUBLISH_PERMISSION, type ItemDetail as ItemDetailData } from '../../../endpoints';
import { catalogMessages, itemMessages } from '../../../messages';
import ItemDetail from '../ItemDetail';
import { ItemWriteDrawer } from '../ItemWriteDrawer';
import { ItemFormHost, knowledgeRegistry, treeWith } from '../../test-support';

const registry = knowledgeRegistry(['knowledge:catalog-manage', 'knowledge:item-publish'], {
  description: { ko: '목적', en: 'Purpose' },
  homeMenuId: 'log-knowledge-catalog',
  permission: CATALOG_MANAGE_PERMISSION,
});
const publisher = testSession(['knowledge:catalog-manage', ITEM_PUBLISH_PERMISSION, 'platform:view'], {
  user: { id: 'actor-1', name: 'publisher', title: { ko: '사용자', en: 'User' } },
});
const ok = (data: unknown): ApiResponse<never> => ({ outcome: 'ok', data, assessments: [], trust: null, correlationId: 'test' }) as ApiResponse<never>;

const ITEM_ID = '00000006-0000-4000-8000-000000000001';
const MODEL_ID = '00000003-0000-4000-8000-000000000008';
const detail: ItemDetailData = {
  relations: [],
  subjects: [],
  item: {
    id: ITEM_ID,
    itemNo: 1,
    title: '챔버 압력 로그 지연',
    typeCode: 'anomaly',
    owner: { kind: 'model', modelId: MODEL_ID, modelName: 'Alpha 100' },
    verificationState: 'observed',
    processingState: 'open',
    publicationState: 'published',
    latestRevisionNo: 1,
    updatedAt: '2026-11-01T09:00:00.000Z',
    version: '1',
    createdBy: 'actor-1',
    createdAt: '2026-11-01T08:00:00.000Z',
  },
  revision: {
    revisionNo: 1,
    title: '챔버 압력 로그 지연',
    typeCode: 'anomaly',
    observation: '관찰 내용',
    expected: '기대 기준',
    analysisOpinion: null,
    improvement: null,
    evidence: [],
    changeNote: null,
    publishedBy: 'actor-1',
    publishedAt: '2026-11-01T09:00:00.000Z',
  },
  revisions: [{ revisionNo: 1, title: '챔버 압력 로그 지연', publishedBy: 'actor-1', publishedAt: '2026-11-01T09:00:00.000Z', changeNote: null }],
  assessments: [],
  links: [],
  files: [],
};

let writes: MenuAction[] = [];
let queries: MenuQuery[] = [];
let writeOutcome: ActionResponse<never>['outcome'] = 'ok';
let restoreGeometry: () => void;

const adapter = testAdapter({
  session: () => publisher,
  menuQuery: async (req: MenuQuery) => {
    queries.push(req);
    if (req.endpoint === 'logKnowledge.itemDetail') return ok(detail);
    if (req.endpoint === 'logKnowledge.itemActivity') return ok({ rows: [] });
    return ok({ rows: [], total: 0 });
  },
  menuAction: async (req: MenuAction) => {
    writes.push(req);
    return { outcome: writeOutcome, data: null, version: null, fieldErrors: [], replayed: false, correlationId: 'test' } as ActionResponse<never>;
  },
});

const slow = { timeout: 8000 };
vi.setConfig({ testTimeout: 30000 });

beforeEach(() => {
  writes = [];
  queries = [];
  writeOutcome = 'ok';
  restoreGeometry = stubCompactTableGeometry();
});

afterEach(() => {
  cleanup();
  restoreGeometry();
  vi.restoreAllMocks();
});

describe('assessment submit refusal handling (#4191)', () => {
  it.each([
    ['forbidden', catalogMessages.forbidden.ko],
    ['not_found', itemMessages.itemNotFound.ko],
  ] as const)('shows %s refusal text instead of retry, keeps rationale and avoids detail re-read', async (outcome, expectedText) => {
    window.history.replaceState(null, '', `/log/knowledge/items/${ITEM_ID}?v=1`);
    render(treeWith({ registry, adapter, ui: <ItemFormHost><ItemDetail params={{ itemId: ITEM_ID }} /></ItemFormHost>, slot: true, slotLabel: '상세 패널' }));
    await screen.findByRole('heading', { level: 1, name: '챔버 압력 로그 지연' }, slow);

    const properties = document.querySelector<HTMLElement>('[data-detail-region="properties"]')!;
    fireEvent.click(within(properties).getByRole('button', { name: '검증 상태 변경' }));
    const group = screen.getByRole('group', { name: '검증 상태 변경' });
    fireEvent.click(within(group).getByRole('radio', { name: '검증됨' }));
    const rationale = within(group).getByRole('textbox', { name: /^사유/ }) as HTMLTextAreaElement;
    fireEvent.change(rationale, { target: { value: '보존해야 할 사유' } });

    const readsBefore = queries.filter(q => q.endpoint === 'logKnowledge.itemDetail').length;
    writeOutcome = outcome;
    fireEvent.click(within(group).getByRole('button', { name: '검증됨' }));

    await waitFor(() => expect(writes).toHaveLength(1), slow);
    expect(await within(group).findByText(expectedText, {}, slow)).toBeTruthy();
    expect(within(group).queryByText(catalogMessages.couldNotSaveRetry.ko)).toBeNull();
    expect(rationale.value).toBe('보존해야 할 사유');
    expect(queries.filter(q => q.endpoint === 'logKnowledge.itemDetail')).toHaveLength(readsBefore);
  });

  it('keeps error -> couldNotSaveRetry and unknown -> assessmentUnknown', async () => {
    window.history.replaceState(null, '', `/log/knowledge/items/${ITEM_ID}?v=1`);
    render(treeWith({ registry, adapter, ui: <ItemFormHost><ItemDetail params={{ itemId: ITEM_ID }} /></ItemFormHost>, slot: true, slotLabel: '상세 패널' }));
    await screen.findByRole('heading', { level: 1, name: '챔버 압력 로그 지연' }, slow);

    const properties = document.querySelector<HTMLElement>('[data-detail-region="properties"]')!;
    fireEvent.click(within(properties).getByRole('button', { name: '검증 상태 변경' }));
    const group = screen.getByRole('group', { name: '검증 상태 변경' });
    fireEvent.click(within(group).getByRole('radio', { name: '검증됨' }));
    fireEvent.change(within(group).getByRole('textbox', { name: /^사유/ }), { target: { value: '사유' } });

    writeOutcome = 'error';
    fireEvent.click(within(group).getByRole('button', { name: '검증됨' }));
    expect(await within(group).findByText(catalogMessages.couldNotSaveRetry.ko, {}, slow)).toBeTruthy();

    writeOutcome = 'unknown';
    fireEvent.click(within(group).getByRole('button', { name: '검증됨' }));
    expect(await within(group).findByText(itemMessages.assessmentUnknown.ko, {}, slow)).toBeTruthy();
  });

  it('shows itemNotFound instead of retry when itemRevise returns not_found in ItemWriteDrawer', async () => {
    window.history.replaceState(null, '', `/log/knowledge/items/${ITEM_ID}?v=1`);
    render(treeWith({
      registry,
      adapter,
      ui: <ItemWriteDrawer target={{ mode: 'revise', detail, viewedRevisionNo: null, onReload: vi.fn() }} onClose={vi.fn()} />,
      slot: true,
    }));
    fireEvent.change(await screen.findByLabelText(/변경 사유/), { target: { value: '수정 사유' } });
    writeOutcome = 'not_found';
    fireEvent.click(screen.getByRole('button', { name: '새 리비전 저장' }));
    expect(await screen.findByText(itemMessages.itemNotFound.ko, {}, slow)).toBeTruthy();
    expect(screen.queryByText(catalogMessages.couldNotSaveRetry.ko)).toBeNull();
  });
});

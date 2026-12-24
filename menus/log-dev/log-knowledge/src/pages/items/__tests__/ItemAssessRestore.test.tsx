// @vitest-environment jsdom
// The state choice a publisher had open when the Item was refused (#4702): it comes back open once the Item can be read, and only then.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { stubCompactTableGeometry } from '@ap/components/testing';
import { testAdapter, testSession } from '@ap/kernel/testing';
import type { ActionResponse, ApiResponse, MenuAction } from '@ap/contracts';
import { CATALOG_MANAGE_PERMISSION, ITEM_PUBLISH_PERMISSION, type ItemDetail as ItemDetailData } from '../../../endpoints';
import ItemDetail from '../ItemDetail';
import { ItemFormHost, knowledgeRegistry, treeWith } from '../../test-support';

const registry = knowledgeRegistry(['knowledge:catalog-manage', 'knowledge:item-publish'], {
  description: { ko: '목적', en: 'Purpose' }, homeMenuId: 'log-knowledge-catalog', permission: CATALOG_MANAGE_PERMISSION,
});
const sessionOf = (id: string) => testSession(['knowledge:catalog-manage', ITEM_PUBLISH_PERMISSION, 'platform:view'], {
  user: { id, name: 'publisher', title: { ko: '사용자', en: 'User' } },
});
let session = sessionOf('actor-1');
const ITEM_ID = '00000006-0000-4000-8000-000000000001', OTHER_ID = '00000006-0000-4000-8000-000000000002', AT = '2026-11-01T09:00:00.000Z';
const REFUSED = '이 Scope에 접근 권한이 없습니다', TRIGGER = '검증 상태 변경';
const slow = { timeout: 8000 };
vi.setConfig({ testTimeout: 30_000 });

let refused: boolean, latest: number, verificationState: string, writes: MenuAction[], restore = () => {};
const listeners = new Set<() => void>();
const reply = (data: unknown, outcome = 'ok') => ({ outcome, data, assessments: [], trust: null, correlationId: 'test' }) as ApiResponse<never>;
function detailOf(id: string, revisionNo = latest): ItemDetailData {
  const title = '챔버 압력 로그 지연';
  return {
    relations: [], subjects: [], assessments: [], links: [], files: [],
    item: {
      id, itemNo: 1, title, typeCode: 'anomaly', owner: { kind: 'model', modelId: '00000003-0000-4000-8000-000000000008', modelName: 'Alpha 100' },
      verificationState, processingState: 'open', publicationState: 'published', latestRevisionNo: latest, updatedAt: AT, version: '1', createdBy: 'actor-1', createdAt: AT,
    } as ItemDetailData['item'],
    revision: {
      revisionNo, title, typeCode: 'anomaly', observation: '관찰 내용', expected: null, analysisOpinion: null, improvement: null, evidence: [], changeNote: null,
      publishedBy: 'actor-1', publishedAt: AT,
    },
    revisions: Array.from({ length: latest }, (_, index) => ({ revisionNo: latest - index, title, publishedBy: 'actor-1', publishedAt: AT, changeNote: null })),
  };
}
const adapter = testAdapter({
  session: () => session,
  subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
  menuQuery: async req => {
    if (req.endpoint !== 'logKnowledge.itemDetail') return reply({ rows: [], total: 0 });
    return refused ? reply(null, 'forbidden') : reply(detailOf((req.params as { itemId: string }).itemId, (req.params as { revisionNo?: number }).revisionNo));
  },
  // The write is refused as out of date, so the screen reads the Item again.
  menuAction: async req => { writes.push(req); return { outcome: 'conflict', data: null, version: null, fieldErrors: [], replayed: false, correlationId: 'test' } as ActionResponse<never>; },
});
beforeEach(() => { session = sessionOf('actor-1'); refused = false; latest = 1; verificationState = 'observed'; writes = []; restore = stubCompactTableGeometry(); });
afterEach(() => { cleanup(); restore(); listeners.clear(); });

const ui = (itemId: string) => treeWith({ registry, adapter, ui: <ItemFormHost><ItemDetail params={{ itemId }} /></ItemFormHost>, slot: true, slotLabel: '상세 패널' });
const trigger = () => screen.findByRole('button', { name: TRIGGER }, slow);
const control = () => screen.getByRole('group', { name: TRIGGER });
const reason = () => within(control()).getByRole<HTMLTextAreaElement>('textbox', { name: /^사유/ });
const pick = (state: string) => fireEvent.click(within(control()).getByRole('radio', { name: state }));
function visit(query: string) {
  act(() => {
    window.history.pushState(null, '', `/log/knowledge/items/${ITEM_ID}?v=1${query}`);
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
}
async function open() {
  window.history.replaceState(null, '', `/log/knowledge/items/${ITEM_ID}?v=1&scopeId=MEM`);
  const view = render(ui(ITEM_ID));
  fireEvent.click(await trigger());
  return view;
}
/** The processing control's write starts the re-read that is refused, so the 검증 상태 panel stays exactly as the person left it. */
async function refuse() {
  fireEvent.click(screen.getByRole('button', { name: '처리 상태 변경' }));
  const processing = within(screen.getByRole('group', { name: '처리 상태 변경' }));
  fireEvent.click(processing.getByRole('radio', { name: '조사 중' }));
  fireEvent.change(processing.getByRole('textbox', { name: /^사유/ }), { target: { value: '처리 사유' } });
  refused = true;
  fireEvent.click(processing.getByRole('button', { name: '조사 중' }));
  await screen.findByText(REFUSED, {}, slow);
  await waitFor(() => expect(screen.queryByText('관찰 내용')).toBeNull(), slow);
}
async function readable(query = '&scopeId=MEM&rev=1') {
  refused = false;
  visit(query);
  await screen.findByText('관찰 내용', {}, slow);
}
const expectClosed = async () => expect((await trigger()).getAttribute('aria-expanded')).toBe('false');

it.each(['', '직접 쓴 사유'])('brings back the chosen state with its rationale «%s», sends nothing and leaves focus alone', async text => {
  await open();
  pick('검증됨');
  if (text) fireEvent.change(reason(), { target: { value: text } });
  await refuse();
  expect(screen.queryByRole('group', { name: TRIGGER })).toBeNull();
  const sent = writes.length, focused = document.activeElement;
  await readable();
  expect((await trigger()).getAttribute('aria-expanded')).toBe('true');
  expect(within(control()).getByRole('radio', { name: '검증됨' }).getAttribute('aria-checked')).toBe('true');
  expect(reason().value).toBe(text);
  expect(writes).toHaveLength(sent);
  expect(document.activeElement).toBe(focused);

  // It is guarded like a choice made by hand.
  fireEvent.click(within(control()).getByRole('button', { name: '취소' }));
  expect(await screen.findByRole('alertdialog')).toBeTruthy();
});

it('brings back the last choice only, without the rationale of the one before it', async () => {
  await open();
  pick('검증됨');
  fireEvent.change(reason(), { target: { value: '버린 사유' } });
  pick('이견 있음');
  await refuse();
  await readable();
  await trigger();
  expect(within(control()).getByRole('radio', { name: '이견 있음' }).getAttribute('aria-checked')).toBe('true');
  expect(reason().value).toBe('');
  pick('검증됨');
  expect(reason().value).toBe('');
});

it('does not bring back a choice the person cancelled', async () => {
  await open();
  pick('검증됨');
  fireEvent.click(within(control()).getByRole('button', { name: '취소' }));
  fireEvent.click(await screen.findByRole('button', { name: '버리기' }));
  await waitFor(() => expect(screen.queryByRole('group', { name: TRIGGER })).toBeNull());
  await refuse();
  await readable();
  await expectClosed();
});

it('does not bring back a choice that is now the current state, also after the state moves on', async () => {
  await open();
  pick('검증됨');
  await refuse();
  verificationState = 'verified';
  await readable();
  await expectClosed();
  await refuseAgain();
  verificationState = 'observed';
  await readable('&scopeId=MEM');
  await expectClosed();
});
/** The restored 처리 choice is sent once more, and the re-read is refused again. */
async function refuseAgain() {
  refused = true;
  fireEvent.click(within(screen.getByRole('group', { name: '처리 상태 변경' })).getByRole('button', { name: '조사 중' }));
  await waitFor(() => expect(screen.queryByText('관찰 내용')).toBeNull(), slow);
}

it('drops the choice with a change of Scope', async () => {
  await open();
  pick('검증됨');
  await refuse();
  await readable('&scopeId=XIA&rev=1');
  await expectClosed();
});

/** The host starts a new session generation: the screen mounts anew and reads the Item again. */
async function renew(id: string) {
  session = sessionOf(id);
  await act(async () => { for (const listener of [...listeners]) listener(); });
}
const expectRestored = async (text: string) => {
  await screen.findByText('관찰 내용', {}, slow);
  expect((await trigger()).getAttribute('aria-expanded')).toBe('true');
  expect(within(control()).getByRole('radio', { name: '검증됨' }).getAttribute('aria-checked')).toBe('true');
  expect(reason().value).toBe(text);
};

it.each(['', '직접 쓴 사유'])('keeps the open choice with its rationale «%s» through a renewed session of the same person', async text => {
  await open();
  pick('검증됨');
  if (text) fireEvent.change(reason(), { target: { value: text } });
  const before = control();
  await renew('actor-1');
  await expectRestored(text);
  expect(before.isConnected).toBe(false);
  expect(writes).toHaveLength(0);
});

it('withholds the choice while the renewed session cannot read the Item, and brings it back once it can', async () => {
  await open();
  pick('검증됨');
  fireEvent.change(reason(), { target: { value: '직접 쓴 사유' } });
  await refuse();
  await renew('actor-1');
  await screen.findByText(REFUSED, {}, slow);
  expect(screen.queryByDisplayValue('직접 쓴 사유')).toBeNull();
  await readable();
  await expectRestored('직접 쓴 사유');
});

it.each(['before', 'after'])('gives another person nothing of the choice (session changes %s the Item is refused)', async when => {
  await open();
  pick('검증됨');
  fireEvent.change(reason(), { target: { value: '직접 쓴 사유' } });
  if (when === 'after') await refuse();
  refused = false;
  await renew('actor-2');
  await screen.findByText('관찰 내용', {}, slow);
  await expectClosed();
  fireEvent.click(await trigger());
  pick('검증됨');
  expect(reason().value).toBe('');
  // Nor does it wait for the first person to return.
  await renew('actor-1');
  await screen.findByText('관찰 내용', {}, slow);
  await expectClosed();
});

it('drops the choice with a change of Item', async () => {
  const view = await open();
  pick('검증됨');
  await refuse();
  refused = false;
  view.rerender(ui(OTHER_ID));
  await screen.findByText('관찰 내용', {}, slow);
  view.rerender(ui(ITEM_ID));
  await screen.findByText('관찰 내용', {}, slow);
  await expectClosed();
});

it('closes an open form when the Scope changes while the Item stays readable, on both axes', async () => {
  await open();
  pick('검증됨');
  fireEvent.change(reason(), { target: { value: 'MEM에서 쓴 사유' } });
  fireEvent.click(screen.getByRole('button', { name: '처리 상태 변경' }));
  fireEvent.click(within(screen.getByRole('group', { name: '처리 상태 변경' })).getByRole('radio', { name: '조사 중' }));
  visit('&scopeId=XIA');
  await waitFor(() => expect(screen.queryByRole('group', { name: TRIGGER })).toBeNull(), slow);
  expect(screen.queryByRole('group', { name: '처리 상태 변경' })).toBeNull();
  expect(screen.queryByDisplayValue('MEM에서 쓴 사유')).toBeNull();
  fireEvent.click(await trigger());
  pick('검증됨');
  expect(reason().value).toBe('');
  expect(writes).toHaveLength(0);
});

describe('an Item that is first readable again at an older Revision', () => {
  const back = async () => { visit('&scopeId=MEM&rev=2'); return trigger(); };
  async function lostThenOlder() {
    await open();
    pick('검증됨');
    fireEvent.change(reason(), { target: { value: '직접 쓴 사유' } });
    await refuse();
    latest = 2;
    await readable('&scopeId=MEM&rev=1');
    expect(screen.queryByRole('button', { name: TRIGGER })).toBeNull();
    expect(screen.queryByDisplayValue('직접 쓴 사유')).toBeNull();
  }

  it('opens the panel with state and rationale at the latest Revision and takes no focus', async () => {
    await lostThenOlder();
    const focused = document.activeElement;
    await back();
    await expectRestored('직접 쓴 사유');
    expect(document.activeElement).toBe(focused);
  });

  it('does not bring back a choice that became the current state meanwhile', async () => {
    verificationState = 'observed';
    await open();
    pick('검증됨');
    await refuse();
    latest = 2; verificationState = 'verified';
    await readable('&scopeId=MEM&rev=1');
    verificationState = 'observed';
    await back();
    await expectClosed();
  });

  it('does not bring back a restored choice discarded in the leave question', async () => {
    await lostThenOlder();
    await back();
    await expectRestored('직접 쓴 사유');
    fireEvent.click(screen.getByRole('button', { name: /^r1/ }));
    fireEvent.click(await screen.findByRole('button', { name: '버리기' }, slow));
    await waitFor(() => expect(screen.queryByRole('button', { name: TRIGGER })).toBeNull(), slow);
    await back();
    await expectClosed();
  });
});

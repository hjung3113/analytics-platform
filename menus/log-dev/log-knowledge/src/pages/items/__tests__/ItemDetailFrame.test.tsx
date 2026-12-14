// @vitest-environment jsdom
// 지식 Item 상세 on the shared item-detail frame (#3808): properties list, state-change controls, activity stream and comments.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { stubCompactTableGeometry } from '@ap/components/testing';
import { testAdapter, testSession } from '@ap/kernel/testing';
import type { ActionResponse, ApiResponse, FieldError, MenuAction, MenuQuery } from '@ap/contracts';
import { CATALOG_MANAGE_PERMISSION, ITEM_PUBLISH_PERMISSION, type ItemActivityEntry, type ItemActivityParams, type ItemDetail as ItemDetailData, type ItemFile, type ItemRevision } from '../../../endpoints';
import ItemDetail from '../ItemDetail';
import { detailSection, ItemFormHost, knowledgeRegistry, property, treeWith } from '../../test-support';

const registry = knowledgeRegistry(['knowledge:catalog-manage', 'knowledge:item-publish'], { description: { ko: '목적', en: 'Purpose' }, homeMenuId: 'log-knowledge-catalog', permission: CATALOG_MANAGE_PERMISSION });
const user = { id: 'actor-reader-1', name: 'reader', title: { ko: '사용자', en: 'User' } };
const publisher = testSession(['knowledge:catalog-manage', ITEM_PUBLISH_PERMISSION, 'platform:view'], { user });
const reader = testSession(['knowledge:catalog-manage', 'platform:view'], { user });
const noView = testSession(['knowledge:catalog-manage'], { user });
let session = publisher;
const ok = (data: unknown): ApiResponse<never> => ({ outcome: 'ok', data, assessments: [], trust: null, correlationId: 'fixture' }) as ApiResponse<never>;
const done = (data: unknown, version: string | null): ActionResponse<never> => ({ outcome: 'ok', data, version, fieldErrors: [], replayed: false, correlationId: 'fixture' }) as ActionResponse<never>;

// ---- a small stateful server (hand-written; a menu screen test does not import the mock) ----
const uuid = (n: number) => `00000006-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
const ITEM = uuid(1), ARCHIVED = uuid(2), LINKED = uuid(3);
const owner = { kind: 'model' as const, modelId: 'm-a100', modelName: 'Alpha 100' };
const FILE_A: ItemFile = { id: '0000000a-0000-4000-8000-000000000001', fileName: 'chamber-rows.csv', sizeBytes: 18_432, uploadedBy: 'actor-bbbb-2222', uploadedAt: '2026-11-01T08:00:00.000Z' };
const FILE_B: ItemFile = { id: '0000000a-0000-4000-8000-000000000002', fileName: 'handoff-trace.log', sizeBytes: 5_120, uploadedBy: 'actor-aaaa-1111', uploadedAt: '2026-11-01T08:30:00.000Z' };
/** The fixture server pages activity by this many rows, so a short history already has an older page. */
const PAGE = 4;
let clock = 0;
const tick = () => new Date(Date.UTC(2026, 10, 1, 9, 0, 0) + (clock += 60_000)).toISOString();
type Rec = {
  id: string; itemNo: number; version: number; verification: string; processing: string; publication: 'published' | 'archived';
  revisions: ItemRevision[]; activity: ItemActivityEntry[];
  /** The Item's files (#3808 f); none unless a test adds them. */
  files?: ItemFile[];
};
const revision = (n: number): ItemRevision => ({
  revisionNo: n, title: n === 1 ? '챔버 압력 로그 지연' : '챔버 압력 로그 지연 (보완)', typeCode: 'anomaly', observation: `관찰 r${n}`, expected: '기대 기준',
  analysisOpinion: null, improvement: null, changeNote: n === 1 ? null : `${n}차 보완`, publishedBy: 'actor-aaaa-1111', publishedAt: tick(),
  evidence: [{ ordinal: 1, sourceKind: 'log_file', sourceOwner: 'MARS', sourceRef: 'logs/a.log', sourceVersion: null, contentHash: null, locator: null, note: null }],
});
const doc = (text: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });
let store: Rec[] = [];
let writes: MenuAction[] = [];
let queries: MenuQuery[] = [];
let nextError: { outcome: 'invalid'; fieldErrors: FieldError[] } | { outcome: 'unknown' | 'error' } | null = null;
/** While set, every detail read waits for it (a re-read still running). */
let holdDetail: Promise<void> | null = null;
/** The next cursor read answers `cursor_invalid` (expired, or another server instance). */
let rejectCursor = false;
/** The next older activity page answers that the Item is no longer readable (`ok` with no data). */
let hideOlder = false;
/** The next older activity page fails once; `holdOlder` delays older pages until released. */
let failOlder = false;
let olderRefusal: 'forbidden' | 'too_large' | null = null;
let holdOlder: Promise<void> | null = null;
/** Every first activity page (no cursor) times out while set. */
let failFirst = false;
function seed() {
  clock = 0;
  const r1 = revision(1), first = tick();
  const r2 = revision(2);
  store = [
    { id: ITEM, itemNo: 1, version: 1, verification: 'observed', processing: 'open', publication: 'published', revisions: [r1, r2], activity: [
      { kind: 'revision', id: 'revision:1', at: r1.publishedAt, actorId: 'actor-aaaa-1111', revisionNo: 1 },
      { kind: 'assessment', id: 'assessment:a-1', at: first, actorId: 'actor-bbbb-2222', axis: 'verification', from: 'not_checked', to: 'observed', rationale: '현장 로그에서 확인' },
      { kind: 'revision', id: 'revision:2', at: r2.publishedAt, actorId: 'actor-aaaa-1111', revisionNo: 2 },
    ] },
    { id: ARCHIVED, itemNo: 2, version: 1, verification: 'not_checked', processing: 'open', publication: 'archived', revisions: [revision(1)], activity: [] },
    { id: LINKED, itemNo: 3, version: 1, verification: 'not_checked', processing: 'open', publication: 'published', revisions: [revision(1)], activity: [] },
  ];
}
const recOf = (id: unknown) => store.find(r => r.id === id);
function detailOf(r: Rec, revisionNo?: number): ItemDetailData | null {
  const rev = r.revisions.find(x => x.revisionNo === (revisionNo ?? r.revisions.length));
  if (!rev) return null;
  const latest = r.revisions.at(-1)!;
  return {
    item: { id: r.id, itemNo: r.itemNo, title: latest.title, typeCode: latest.typeCode, owner, verificationState: r.verification as never, processingState: r.processing as never,
      publicationState: r.publication, latestRevisionNo: r.revisions.length, updatedAt: latest.publishedAt, version: String(r.version), createdBy: 'actor-aaaa-1111', createdAt: r.revisions[0]!.publishedAt },
    revision: rev,
    revisions: [...r.revisions].reverse().map(x => ({ revisionNo: x.revisionNo, title: x.title, publishedBy: x.publishedBy, publishedAt: x.publishedAt, changeNote: x.changeNote })),
    assessments: [],
    links: r.id === ITEM ? [{ kind: 'related', direction: 'outgoing', itemId: LINKED, itemNo: 3, title: '연결된 사례', owner, sourceRevisionNo: null }] : [],
    subjects: [],
    relations: [{ ordinal: 1, kind: 'observed', source: 'PM/START', predicate: 'before', target: 'PM/END', resolved: true, sourceLabel: null, targetLabel: null }],
    files: r.files ?? [],
  };
}
const KINDS = { comment: ['comment'], history: ['assessment', 'revision'], attachment: ['attachment'] } as const;
/** The server's contract: the newest `PAGE` rows of the walk, returned oldest first, and a cursor for the page before them. */
function activityOf(p: ItemActivityParams) {
  const r = recOf(p.itemId);
  if (!r) return null;
  const kinds: readonly string[] = p.categories ? p.categories.flatMap(c => KINDS[c]) : ['comment', 'assessment', 'revision', 'attachment'];
  const rows = r.activity.filter(e => kinds.includes(e.kind));
  const end = p.cursor === undefined ? rows.length : Number(p.cursor);
  const start = Math.max(0, end - PAGE);
  return { rows: rows.slice(start, end), ...(start > 0 ? { olderCursor: String(start) } : {}) };
}
function act$(req: MenuAction): ActionResponse<never> {
  const i = req.input as Record<string, unknown>;
  if (nextError) { const e = nextError; nextError = null; return { ...done(null, null), outcome: e.outcome, fieldErrors: e.outcome === 'invalid' ? e.fieldErrors : [] } as ActionResponse<never>; }
  const rec = recOf(i.id)!;
  if (req.action === 'logKnowledge.itemComment') {
    if (rec.publication === 'archived') return { ...done(null, null), outcome: 'invalid', fieldErrors: [{ path: ['id'], code: 'archived' }] } as ActionResponse<never>;
    const body = String((i.bodyRichContent as ReturnType<typeof doc>).content[0]?.content[0]?.text ?? '');
    rec.activity.push({ kind: 'comment', id: `comment:c-${rec.activity.length}`, at: tick(), actorId: user.id, body, bodyRichContent: doc(body) as never, correctsCommentId: null, references: [] });
    return done({ commentId: `c-${rec.activity.length}` }, null);
  }
  if (req.expectedVersion !== String(rec.version)) return { ...done(null, String(rec.version)), outcome: 'conflict' } as ActionResponse<never>;
  if (req.action === 'logKnowledge.itemAssess') {
    const axis = i.dimension as 'verification' | 'processing';
    rec.activity.push({ kind: 'assessment', id: `assessment:a-${rec.activity.length}`, at: tick(), actorId: user.id, axis, from: rec[axis], to: String(i.newState), rationale: String(i.rationale) });
    rec[axis] = String(i.newState); rec.version += 1;
    return done({ id: rec.id, itemNo: rec.itemNo }, String(rec.version));
  }
  return done(null, null);
}
const adapter = testAdapter({
  menuQuery: async (req: MenuQuery) => {
    queries.push(req);
    const p = req.params as ItemActivityParams & { revisionNo?: number };
    if (req.endpoint === 'logKnowledge.itemDetail') { if (holdDetail) await holdDetail; const r = recOf(p.itemId); return ok(r ? detailOf(r, p.revisionNo) : null); }
    if (req.endpoint === 'logKnowledge.itemActivity' && p.cursor !== undefined && rejectCursor) {
      rejectCursor = false;
      return { ...ok(null), outcome: 'error', message: 'cursor_invalid' } as ApiResponse<never>;
    }
    if (req.endpoint === 'logKnowledge.itemActivity' && p.cursor !== undefined && hideOlder) return ok(null);
    if (req.endpoint === 'logKnowledge.itemActivity' && p.cursor !== undefined && olderRefusal) {
      return { ...ok(null), outcome: olderRefusal, recovery: { retryable: true } };
    }
    if (req.endpoint === 'logKnowledge.itemActivity' && p.cursor !== undefined && failOlder) {
      failOlder = false;
      return { ...ok(null), outcome: 'error', message: 'client_timeout' } as ApiResponse<never>;
    }
    if (req.endpoint === 'logKnowledge.itemActivity' && p.cursor !== undefined && holdOlder) await holdOlder;
    if (req.endpoint === 'logKnowledge.itemActivity' && p.cursor === undefined && failFirst) {
      return { ...ok(null), outcome: 'timeout', message: 'client_timeout', recovery: { retryable: true } } as ApiResponse<never>;
    }
    if (req.endpoint === 'logKnowledge.itemActivity') return ok(activityOf(p));
    return ok({ rows: [], total: 0 });
  },
  menuAction: async (req: MenuAction) => { writes.push(req); return act$(req); },
  session: () => session,
});

let restoreGeometry: () => void;
beforeEach(() => { seed(); writes = []; queries = []; nextError = null; holdDetail = null; rejectCursor = false; hideOlder = false; failOlder = false; holdOlder = null; failFirst = false; session = publisher; restoreGeometry = stubCompactTableGeometry(); });
afterEach(() => { cleanup(); restoreGeometry(); vi.restoreAllMocks(); });

function mount(itemId = ITEM, search = '') {
  window.history.replaceState(null, '', `/log/knowledge/items/${itemId}?v=1${search}`);
  render(treeWith({ registry, adapter, ui: <ItemFormHost><ItemDetail params={{ itemId }} /></ItemFormHost>, slot: true, slotLabel: '상세 패널' }));
}
const slow = { timeout: 8000 };
/** The menu's own conflict and wait answers of a state control (#3808 C2): the detail is re-read already, so neither asks for a refresh. */
const CONFLICT_TEXT = '이 Item이 그 사이 바뀌어 보내지 않았습니다. 다시 불러온 최신 상태를 확인한 뒤 다시 보내 주세요.';
const WAIT_TEXT = '최신 상태를 아직 불러오지 못해 보내지 않았습니다. 불러온 뒤 다시 보내 주세요.';
vi.setConfig({ testTimeout: 30000 });
const url = () => new URLSearchParams(window.location.search);
const region = (name: 'properties' | 'activity') => document.querySelector<HTMLElement>(`[data-detail-region="${name}"]`)!;
const loaded = () => screen.findByRole('heading', { level: 1, name: '챔버 압력 로그 지연 (보완)' }, slow);
const entries = () => within(region('activity')).getAllByRole('listitem');
const detailReads = () => queries.filter(q => q.endpoint === 'logKnowledge.itemDetail');
const trigger = (name: '검증 상태 변경' | '처리 상태 변경') => within(region('properties')).getByRole('button', { name });
const controlOf = (name: '검증 상태 변경' | '처리 상태 변경') => screen.getByRole('group', { name });
function openVerification(target: string) {
  fireEvent.click(trigger('검증 상태 변경'));
  fireEvent.click(within(controlOf('검증 상태 변경')).getByRole('radio', { name: target }));
}
const rationale = () => within(controlOf('검증 상태 변경')).getByRole('textbox', { name: /^사유/ }) as HTMLTextAreaElement;
const send = (target: string) => fireEvent.click(within(controlOf('검증 상태 변경')).getByRole('button', { name: target }));

function stubSelectionGeometry() {
  const createRange = document.createRange.bind(document);
  // ProseMirror measures the restored selection in a focused editor.
  vi.spyOn(document, 'createRange').mockImplementation(() => Object.assign(createRange(), { getClientRects: () => [], getBoundingClientRect: () => new DOMRect() }));
}
async function comment(text: string) {
  stubSelectionGeometry();
  const editor = await within(region('activity')).findByRole('textbox', { name: '댓글 작성' }, slow);
  fireEvent.paste(editor, { clipboardData: { files: [], items: [], getData: (type: string) => (type === 'text/plain' ? text : '') } });
  const post = within(region('activity')).getByRole('button', { name: '댓글 남기기' });
  await waitFor(() => expect(post.hasAttribute('disabled')).toBe(false), slow);
  fireEvent.click(post);
}

describe('지식 Item 상세 frame (#3808)', () => {
  it('declares the page regions: single-value properties beside the body, whose sections hold the lists', async () => {
    mount();
    await loaded();
    // Lead capture review (#3808 L1): the properties column holds only the single-value rows.
    const terms = within(region('properties')).getAllByRole('term').map(term => term.textContent);
    expect(terms).toEqual(['소유', '유형', '발행', '검증 상태', '처리 상태']);
    const values = within(region('properties')).getAllByRole('definition');
    expect(values[0]!.textContent).toContain('Alpha 100');
    expect(values[1]!.textContent).toBe('이상 사례');
    expect(values[2]!.textContent).toContain('발행됨');
    expect(values[2]!.textContent).toContain('r2');
    expect(values[3]!.textContent).toContain('관찰됨');
    expect(values[4]!.textContent).toContain('열림');
    // Body: the viewed Revision's blocks, then 근거, 대상, 연결 Item and 리비전 as titled sections; relations stay unrendered.
    const body = document.querySelector<HTMLElement>('[data-detail-region="body"]')!;
    expect(within(body).getByRole('region', { name: '관찰 사실' })).toBeTruthy();
    expect(detailSection('근거').textContent).toContain('MARS');
    expect(detailSection('대상').textContent).toContain('연결된 대상이 없습니다.');
    expect(within(detailSection('연결 Item')).getByRole('link', { name: 'KI-3' })).toBeTruthy();
    expect(within(detailSection('리비전')).getAllByRole('button').map(b => b.textContent)).toEqual([expect.stringContaining('r2'), expect.stringContaining('r1')]);
    const order = ['개선 방향', '근거', '대상', '연결 Item', '리비전'].map(name => detailSection(name));
    for (const [index, section] of order.slice(1).entries()) expect(order[index]!.compareDocumentPosition(section) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(document.body.textContent).not.toContain('PM/START');
    // Each state control sits in its own row.
    expect(property('검증 상태').contains(trigger('검증 상태 변경'))).toBe(true);
    expect(property('처리 상태').contains(trigger('처리 상태 변경'))).toBe(true);
  });

  it('the header «수정» is the one edit entry: no «새 리비전», and 수정 opens the revise drawer through the address', async () => {
    mount();
    await loaded();
    expect(screen.queryByRole('button', { name: '새 리비전' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '수정' }));
    await waitFor(() => expect(url().get('drawer')).toBe('revise'));
    expect(await screen.findByRole('heading', { name: '기술 Item 수정' }, slow)).toBeTruthy();
  });

  it('a reader sees the properties with plain state badges but no state controls and no 새 리비전', async () => {
    session = reader;
    mount();
    await loaded();
    expect(within(region('properties')).getAllByRole('term')).toHaveLength(5);
    expect(property('검증 상태').textContent).toContain('관찰됨');
    expect(property('처리 상태').textContent).toContain('열림');
    expect(within(region('properties')).queryByRole('button', { name: /새 리비전|검증 상태 변경|처리 상태 변경/ })).toBeNull();
  });

  it.each([
    ['a publisher', publisher, ITEM, 1],
    ['a reader', reader, ITEM, 0],
    ['a publisher on an archived Item', publisher, ARCHIVED, 0],
  ] as const)('shows each state once in its row for %s: the control or the plain badge, nothing beside it', async (_who, who, itemId, controls) => {
    session = who;
    mount(itemId);
    await screen.findByRole('heading', { level: 1 }, slow);
    await waitFor(() => expect(within(region('properties')).getAllByRole('term')).toHaveLength(5), slow);
    const verification = itemId === ITEM ? '관찰됨' : '미확인';
    expect(within(property('검증 상태')).getAllByText(new RegExp(verification))).toHaveLength(1);
    expect(within(property('처리 상태')).getAllByText(/열림/)).toHaveLength(1);
    expect(within(region('properties')).getAllByText(new RegExp(verification))).toHaveLength(1);
    expect(within(region('properties')).getAllByText(/열림/)).toHaveLength(1);
    expect(within(property('검증 상태')).queryAllByRole('button', { name: '검증 상태 변경' })).toHaveLength(controls);
    expect(within(property('처리 상태')).queryAllByRole('button', { name: '처리 상태 변경' })).toHaveLength(controls);
  });

  it('drawer=assess opens the 검증 상태 control and leaves the address, without a page-key warning', async () => {
    mount(ITEM, '&drawer=assess');
    await loaded();
    await waitFor(() => expect(trigger('검증 상태 변경').getAttribute('aria-expanded')).toBe('true'), slow);
    expect(trigger('처리 상태 변경').getAttribute('aria-expanded')).toBe('false');
    expect(within(controlOf('검증 상태 변경')).getAllByRole('radio').map(r => r.closest('div')!.textContent)).toEqual(['미확인', '검증됨', '이견 있음']);
    await waitFor(() => expect(url().get('drawer')).toBeNull());
    expect(screen.queryByText('필터 값이 올바르지 않습니다')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('requires a rationale of at most 2000 characters before any write, with the existing hint', async () => {
    mount();
    await loaded();
    openVerification('검증됨');
    expect(within(controlOf('검증 상태 변경')).getByText('판단 변경 이력에 남습니다 (2000자 이하)')).toBeTruthy();
    send('검증됨');
    expect(await within(controlOf('검증 상태 변경')).findByText('필수 항목입니다.', {}, slow)).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(rationale()));
    expect(rationale().getAttribute('aria-invalid')).toBe('true');
    fireEvent.change(rationale(), { target: { value: '가'.repeat(2001) } });
    send('검증됨');
    expect(await within(controlOf('검증 상태 변경')).findByText('입력 길이가 너무 깁니다.', {}, slow)).toBeTruthy();
    expect(writes).toHaveLength(0);
    fireEvent.change(rationale(), { target: { value: '두 번째 설비에서도 재현' } });
    send('검증됨');
    await waitFor(() => expect(writes).toHaveLength(1), slow);
    expect(writes[0]).toMatchObject({ action: 'logKnowledge.itemAssess', expectedVersion: '1', input: { id: ITEM, dimension: 'verification', newState: 'verified', rationale: '두 번째 설비에서도 재현' } });
  });

  it('a typed rationale holds the address: picking another Revision asks first and keeps the input', async () => {
    mount();
    await loaded();
    openVerification('검증됨');
    fireEvent.change(rationale(), { target: { value: '쓰다 만 사유' } });
    fireEvent.click(within(detailSection('리비전')).getByRole('button', { name: /r1/ }));
    const question = await screen.findByRole('alertdialog', { name: '작성 중인 내용을 버릴까요?' });
    expect(url().get('rev')).toBeNull();
    fireEvent.click(within(question).getByRole('button', { name: '계속 작성' }));
    expect(url().get('rev')).toBeNull();
    expect(rationale().value).toBe('쓰다 만 사유');
  });

  it('a typed rationale asks before 취소 discards it; «계속 작성» keeps it', async () => {
    mount();
    await loaded();
    openVerification('검증됨');
    const typed = rationale();
    fireEvent.change(typed, { target: { value: '쓰다 만 사유' } });
    const cancel = within(controlOf('검증 상태 변경')).getByRole('button', { name: '취소' });
    fireEvent.click(cancel);
    expect(await screen.findByRole('alertdialog', { name: '작성 중인 내용을 버릴까요?' })).toBeTruthy();
    expect(typed.isConnected).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: '계속 작성' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(rationale().value).toBe('쓰다 만 사유');
    fireEvent.click(cancel);
    fireEvent.click(await screen.findByRole('button', { name: '버리기' }));
    await waitFor(() => expect(trigger('검증 상태 변경').getAttribute('aria-expanded')).toBe('false'));
    expect(writes).toHaveLength(0);
  });

  it('disables both controls with the reason while an older Revision is shown', async () => {
    mount(ITEM, '&rev=1');
    expect(await screen.findByText(/이전 리비전 r1을 보고 있습니다/, {}, slow)).toBeTruthy();
    expect(within(region('properties')).getAllByText('최신 리비전을 볼 때만 판단을 바꿀 수 있습니다.')).toHaveLength(2);
    expect(within(region('properties')).queryByRole('button', { name: /검증 상태 변경|처리 상태 변경/ })).toBeNull();
  });

  it('a conflict says so, re-reads the detail, keeps the rationale and writes against the new version', async () => {
    mount();
    await loaded();
    openVerification('검증됨');
    fireEvent.change(rationale(), { target: { value: '충돌 뒤에도 남길 사유' } });
    recOf(ITEM)!.version = 2;
    const reads = detailReads().length;
    send('검증됨');
    expect(await within(controlOf('검증 상태 변경')).findByText(CONFLICT_TEXT, {}, slow)).toBeTruthy();
    await waitFor(() => expect(detailReads().length).toBeGreaterThan(reads), slow);
    expect(rationale().value).toBe('충돌 뒤에도 남길 사유');
    await act(async () => {});
    send('검증됨');
    await waitFor(() => expect(writes).toHaveLength(2), slow);
    expect(writes[1]).toMatchObject({ action: 'logKnowledge.itemAssess', expectedVersion: '2', input: { rationale: '충돌 뒤에도 남길 사유' } });
  });

  it('a send while the detail is still re-read after the user\'s own change waits without blaming anyone, then writes the new version', async () => {
    mount();
    await loaded();
    fireEvent.click(trigger('처리 상태 변경'));
    const processing = controlOf('처리 상태 변경');
    fireEvent.click(within(processing).getByRole('radio', { name: '조사 중' }));
    fireEvent.change(within(processing).getByRole('textbox', { name: /^사유/ }), { target: { value: '원인 조사 시작' } });
    let release = () => {};
    holdDetail = new Promise<void>(resolve => { release = resolve; });
    const reads = detailReads().length;
    fireEvent.click(within(processing).getByRole('button', { name: '조사 중' }));
    // The own change is answered and its re-read of the detail has started (held).
    await waitFor(() => expect(detailReads().length).toBeGreaterThan(reads), slow);
    try {
      openVerification('검증됨');
      fireEvent.change(rationale(), { target: { value: '두 번째 설비에서도 재현' } });
      send('검증됨');
      expect(await within(controlOf('검증 상태 변경')).findByText(WAIT_TEXT, {}, slow)).toBeTruthy();
      expect(controlOf('검증 상태 변경').textContent).not.toContain('다른 사람');
      expect(writes).toHaveLength(1);
    } finally { await act(async () => { release(); }); }
    await waitFor(() => expect(property('처리 상태').textContent).toContain('조사 중'), slow);
    expect(rationale().value).toBe('두 번째 설비에서도 재현');
    send('검증됨');
    await waitFor(() => expect(writes).toHaveLength(2), slow);
    expect(writes[1]).toMatchObject({ action: 'logKnowledge.itemAssess', expectedVersion: '2', input: { dimension: 'verification', newState: 'verified' } });
  });

  it('a state change shows in properties and as the last activity entry without a reload', async () => {
    mount();
    await loaded();
    await waitFor(() => expect(entries()).toHaveLength(3), slow);
    openVerification('검증됨');
    fireEvent.change(rationale(), { target: { value: '두 번째 설비에서도 재현' } });
    send('검증됨');
    await waitFor(() => expect(entries()).toHaveLength(4), slow);
    const last = entries().at(-1)!;
    for (const text of ['기술 검증 변경', '관찰됨', '검증됨', '두 번째 설비에서도 재현']) expect(last.textContent).toContain(text);
    await waitFor(() => expect(within(region('properties')).getAllByRole('definition')[3]!.textContent).toContain('검증됨'));
  });

  it('a reader comments; the entry appears last in 전체 and in 댓글', async () => {
    session = reader;
    mount();
    await loaded();
    await waitFor(() => expect(entries()).toHaveLength(3), slow);
    await comment('같은 현상을 또 봤습니다');
    await waitFor(() => expect(writes).toHaveLength(1), slow);
    expect(writes[0]).toMatchObject({ action: 'logKnowledge.itemComment', input: { id: ITEM } });
    await waitFor(() => expect(entries().at(-1)!.textContent).toContain('같은 현상을 또 봤습니다'), slow);
    expect(entries().at(-1)!.textContent).toContain('댓글');
    fireEvent.click(within(region('activity')).getByRole('radio', { name: '댓글' }));
    await waitFor(() => expect(entries()).toHaveLength(1), slow);
    expect(entries()[0]!.textContent).toContain('같은 현상을 또 봤습니다');
  });

  it.each([
    ['bodyRichContent', 'secret_detected', '댓글에서 비밀 정보로 보이는 내용을 지워 주세요.'],
    ['body', 'too_long', '댓글이 글자 수 제한을 넘었습니다.'],
    ['bodyRichContent', 'unsupported_node', '지원하지 않는 서식 또는 값이 있습니다.'],
  ])('a refused comment body (%s %s) is worded by the SDK field text', async (field, code, text) => {
    mount();
    await loaded();
    nextError = { outcome: 'invalid', fieldErrors: [{ path: [field], code }] };
    await comment('토큰 붙여넣음');
    expect(await within(region('activity')).findByText(text, undefined, slow)).toBeTruthy();
  });

  it('keeps an unconfirmed comment locked when «같은 요청 다시 보내기» ends in error, so it never goes out under a new key', async () => {
    mount();
    await loaded();
    await waitFor(() => expect(entries()).toHaveLength(3), slow);
    nextError = { outcome: 'unknown' };
    await comment('확인 안 된 댓글');
    const retry = await within(region('activity')).findByRole('button', { name: '같은 요청 다시 보내기' }, slow);
    const post = () => within(region('activity')).getByRole('button', { name: '댓글 남기기' });
    expect(post().hasAttribute('disabled')).toBe(true);
    nextError = { outcome: 'error' };
    fireEvent.click(retry);
    await waitFor(() => expect(writes).toHaveLength(2), slow);
    await act(async () => {});
    expect(within(region('activity')).getByRole('button', { name: '같은 요청 다시 보내기' })).toBeTruthy();
    expect(post().hasAttribute('disabled')).toBe(true);
    // The kept request goes out again under its first key, and only then the composer clears.
    const key = writes[0]!.idempotencyKey;
    fireEvent.click(within(region('activity')).getByRole('button', { name: '같은 요청 다시 보내기' }));
    await waitFor(() => expect(entries().at(-1)!.textContent).toContain('확인 안 된 댓글'), slow);
    expect(writes.filter(write => write.action === 'logKnowledge.itemComment').every(write => write.idempotencyKey === key)).toBe(true);
    await waitFor(() => expect(within(region('activity')).queryByRole('button', { name: '같은 요청 다시 보내기' })).toBeNull(), slow);
  });

  it('keeps a typed draft and an unconfirmed comment when the first activity page fails and reads again (ok → timeout → ok)', async () => {
    mount();
    await loaded();
    await waitFor(() => expect(entries()).toHaveLength(3), slow);
    nextError = { outcome: 'unknown' };
    await comment('확인 안 된 댓글');
    await within(region('activity')).findByRole('button', { name: '같은 요청 다시 보내기' }, slow);
    const key = writes[0]!.idempotencyKey;
    failFirst = true;
    fireEvent.click(within(region('activity')).getByRole('radio', { name: '댓글' }));
    expect(await within(region('activity')).findByText('조회 시간이 초과되었습니다', undefined, slow)).toBeTruthy();
    expect(within(region('activity')).getByRole('button', { name: '같은 요청 다시 보내기' })).toBeTruthy();
    failFirst = false;
    fireEvent.click(within(region('activity')).getByRole('radio', { name: '전체' }));
    await waitFor(() => expect(entries()).toHaveLength(3), slow);
    // The same composer survived both answers: its unconfirmed request still goes out under its first key.
    expect(within(region('activity')).getByRole('button', { name: '댓글 남기기' }).hasAttribute('disabled')).toBe(true);
    fireEvent.click(within(region('activity')).getByRole('button', { name: '같은 요청 다시 보내기' }));
    await waitFor(() => expect(entries().at(-1)!.textContent).toContain('확인 안 된 댓글'), slow);
    expect(writes.filter(write => write.action === 'logKnowledge.itemComment').every(write => write.idempotencyKey === key)).toBe(true);
  });

  it('pages older activity in front of the first page, oldest first', async () => {
    const rec = recOf(ITEM)!;
    for (const n of [1, 2, 3]) rec.activity.push({ kind: 'comment', id: `comment:old-${n}`, at: tick(), actorId: 'actor-bbbb-2222', body: `댓글 ${n}`, bodyRichContent: doc(`댓글 ${n}`) as never, correctsCommentId: null, references: [] });
    mount();
    await loaded();
    await waitFor(() => expect(entries()).toHaveLength(PAGE), slow);
    fireEvent.click(within(region('activity')).getByRole('button', { name: '이전 활동' }));
    await waitFor(() => expect(entries()).toHaveLength(6), slow);
    expect(entries().map(e => e.textContent)).toEqual([
      expect.stringContaining('r1'), expect.stringContaining('현장 로그에서 확인'), expect.stringContaining('r2'),
      expect.stringContaining('댓글 1'), expect.stringContaining('댓글 2'), expect.stringContaining('댓글 3'),
    ]);
    expect(within(region('activity')).queryByRole('button', { name: '이전 활동' })).toBeNull();
  });

  it('starts again from the first page when the server no longer accepts the cursor', async () => {
    const rec = recOf(ITEM)!;
    for (const n of [1, 2, 3]) rec.activity.push({ kind: 'comment', id: `comment:old-${n}`, at: tick(), actorId: 'actor-bbbb-2222', body: `댓글 ${n}`, bodyRichContent: doc(`댓글 ${n}`) as never, correctsCommentId: null, references: [] });
    mount();
    await loaded();
    await waitFor(() => expect(entries()).toHaveLength(PAGE), slow);
    const firstReads = () => queries.filter(q => q.endpoint === 'logKnowledge.itemActivity' && (q.params as ItemActivityParams).cursor === undefined).length;
    const before = firstReads();
    rejectCursor = true;
    fireEvent.click(within(region('activity')).getByRole('button', { name: '이전 활동' }));
    await waitFor(() => expect(firstReads()).toBeGreaterThan(before), slow);
    await waitFor(() => expect(within(region('activity')).queryByRole('button', { name: '이전 활동' })?.getAttribute('aria-busy')).toBeFalsy(), slow);
    expect(entries()).toHaveLength(PAGE);
    expect(within(region('activity')).queryByRole('alert')).toBeNull();
    fireEvent.click(within(region('activity')).getByRole('button', { name: '이전 활동' }));
    await waitFor(() => expect(entries()).toHaveLength(6), slow);
  });

  it('shows the hidden state, not an endless load, when an older page says the Item can no longer be read', async () => {
    const rec = recOf(ITEM)!;
    for (const n of [1, 2, 3]) rec.activity.push({ kind: 'comment', id: `comment:old-${n}`, at: tick(), actorId: 'actor-bbbb-2222', body: `댓글 ${n}`, bodyRichContent: doc(`댓글 ${n}`) as never, correctsCommentId: null, references: [] });
    mount();
    await loaded();
    await waitFor(() => expect(entries()).toHaveLength(PAGE), slow);
    hideOlder = true;
    fireEvent.click(within(region('activity')).getByRole('button', { name: '이전 활동' }));
    await waitFor(() => expect(region('activity').textContent).toContain('이 Item의 활동을 찾을 수 없거나 읽을 수 없습니다.'), slow);
    expect(within(region('activity')).queryAllByRole('listitem')).toHaveLength(0);
    expect(within(region('activity')).queryByRole('button', { name: '이전 활동' })).toBeNull();
  });

  it.each([
    ['forbidden', '이 Scope에 접근 권한이 없습니다', 0],
    ['too_large', '조회 범위가 너무 큽니다', PAGE],
  ] as const)('uses the SDK notice and removes the older activity control on %s', async (outcome, title, remaining) => {
    const rec = recOf(ITEM)!;
    for (const n of [1, 2]) rec.activity.push({ kind: 'comment', id: `comment:notice-${n}`, at: tick(), actorId: user.id, body: `댓글 ${n}`, bodyRichContent: doc(`댓글 ${n}`) as never, correctsCommentId: null, references: [] });
    mount();
    await loaded();
    await waitFor(() => expect(entries()).toHaveLength(PAGE), slow);
    const activity = within(region('activity'));
    olderRefusal = outcome;
    try {
      fireEvent.click(activity.getByRole('button', { name: '이전 활동' }));
      await activity.findByText(title);
    } finally {
      olderRefusal = null;
    }
    expect(activity.queryAllByRole('listitem')).toHaveLength(remaining);
    expect(activity.queryByRole('button', { name: '이전 활동' })).toBeNull();
    expect(activity.queryByRole('button', { name: '다시 시도' })).toBeNull();
  });

  it('shows a failed older page as loading again while its retry runs', async () => {
    const rec = recOf(ITEM)!;
    for (const n of [1, 2, 3]) rec.activity.push({ kind: 'comment', id: `comment:old-${n}`, at: tick(), actorId: 'actor-bbbb-2222', body: `댓글 ${n}`, bodyRichContent: doc(`댓글 ${n}`) as never, correctsCommentId: null, references: [] });
    mount();
    await loaded();
    await waitFor(() => expect(entries()).toHaveLength(PAGE), slow);
    failOlder = true;
    const older = () => within(region('activity')).getByRole('button', { name: '이전 활동' });
    fireEvent.click(older());
    await waitFor(() => expect(region('activity').textContent).toContain('이전 활동을 읽지 못했습니다.'), slow);
    let release!: () => void;
    holdOlder = new Promise(resolve => { release = resolve; });
    fireEvent.click(older());
    await waitFor(() => expect(older().getAttribute('aria-busy')).toBe('true'), slow);
    expect(region('activity').textContent).not.toContain('이전 활동을 읽지 못했습니다.');
    release();
    await waitFor(() => expect(entries()).toHaveLength(6), slow);
  });

  it('keeps Korean words whole in an assessment rationale (break-keep)', async () => {
    mount();
    await loaded();
    const text = await within(region('activity')).findByText('현장 로그에서 확인', {}, slow);
    // The SDK's one user-text rule carries `word-break: keep-all` (@ap/ui UI-02), in place of a hand-written `break-keep`.
    expect(text.className).toContain('user-text');
  });

  it('shows a file the server linked as «첨부 추가» with its name under 전체 (#3808 f)', async () => {
    recOf(ITEM)!.activity.push({ kind: 'attachment', id: 'attachment:f-1', at: tick(), actorId: 'actor-bbbb-2222', attachmentId: 'f-1', fileName: 'rows-0412.csv', sizeBytes: 2048, action: 'attached' });
    mount();
    await loaded();
    await waitFor(() => expect(entries()).toHaveLength(PAGE), slow);
    const last = entries().at(-1)!;
    for (const text of ['첨부 추가', 'rows-0412.csv']) expect(last.textContent).toContain(text);
  });

  it('offers 전체, 댓글, 이력 and 첨부 for an Item with a file, and 첨부 lists only the file entries (#3808 f2)', async () => {
    const rec = recOf(ITEM)!;
    rec.files = [FILE_A];
    rec.activity.push({ kind: 'attachment', id: `attachment:${FILE_A.id}`, at: tick(), actorId: FILE_A.uploadedBy, attachmentId: FILE_A.id, fileName: FILE_A.fileName, sizeBytes: FILE_A.sizeBytes, action: 'attached' });
    mount();
    await loaded();
    const filter = await within(region('activity')).findByRole('radiogroup', { name: '활동 필터' }, slow);
    expect(within(filter).getAllByRole('radio').map(r => r.textContent)).toEqual(['전체', '댓글', '이력', '첨부']);
    fireEvent.click(within(filter).getByRole('radio', { name: '첨부' }));
    await waitFor(() => expect(entries()).toHaveLength(1), slow);
    expect(entries()[0]!.textContent).toContain('첨부 추가');
    expect(entries()[0]!.textContent).toContain(FILE_A.fileName);
    expect(queries.filter(q => q.endpoint === 'logKnowledge.itemActivity').at(-1)!.params).toMatchObject({ categories: ['attachment'] });
  });

  describe('file names and sizes (#3808 f2a2)', () => {
    const citing = () => {
      const rec = recOf(ITEM)!;
      rec.files = [FILE_A, FILE_B];
      rec.revisions.at(-1)!.evidence = [
        { ordinal: 1, sourceKind: 'attachment', sourceOwner: 'platform', sourceRef: FILE_A.id, sourceVersion: null, contentHash: 'ab'.repeat(32), locator: '3-7', note: null, fileName: FILE_A.fileName, deleted: false },
        { ordinal: 2, sourceKind: 'attachment', sourceOwner: 'platform', sourceRef: FILE_B.id, sourceVersion: null, contentHash: 'cd'.repeat(32), locator: '3', note: null, fileName: 'gone-rows.csv', deleted: true },
      ];
    };
    const links = (name: string) => within(detailSection(name)).queryAllByRole('link');

    it('links each file name with the adapter’s download href, in «첨부» and uses a preview chip for a ranged evidence row', async () => {
      citing();
      const downloads = { ...adapter, fileDownloadHref: (id: string) => `/download/${id}` };
      window.history.replaceState(null, '', `/log/knowledge/items/${ITEM}?v=1`);
      render(treeWith({ registry, adapter: downloads, ui: <ItemDetail params={{ itemId: ITEM }} />, slot: true, slotLabel: '상세 패널' }));
      await loaded();
      expect(links('첨부').map(link => [link.textContent, link.getAttribute('href')])).toEqual([
        [FILE_A.fileName, `/download/${FILE_A.id}`], [FILE_B.fileName, `/download/${FILE_B.id}`],
      ]);
      expect(links('근거')).toEqual([]);
      expect(within(detailSection('근거')).getByRole('button', { name: `${FILE_A.fileName} · 3–7행` })).toBeTruthy();
      expect(detailSection('근거').textContent).toContain('삭제된 파일');
      expect(detailSection('근거').textContent).not.toContain('gone-rows.csv');
    });

    it('marks each file in «첨부» and on the cited evidence row with an icon, and names the evidence kind «첨부» (owner term)', async () => {
      citing();
      mount();
      await loaded();
      for (const row of within(detailSection('첨부')).getAllByRole('listitem')) expect(row.querySelector('svg.lucide-file')).not.toBeNull();
      const cited = within(detailSection('근거')).getAllByRole('listitem')[0]!;
      expect(cited.firstElementChild!.textContent).toBe('첨부');
      expect(cited.querySelector('svg.lucide-quote')).not.toBeNull();
    });

    it('shows the names as plain text where the adapter hands out no download, and each file’s size', async () => {
      citing();
      mount();
      await loaded();
      expect(links('첨부')).toEqual([]);
      expect(links('근거')).toEqual([]);
      expect(detailSection('근거').textContent).toContain(FILE_A.fileName);
      const rows = within(detailSection('첨부')).getAllByRole('listitem');
      expect(rows[0]!.textContent).toContain('18.0 KB');
      expect(rows[1]!.textContent).toContain('5.0 KB');
    });
  });

  it('names each uploader in every file row without a separate tab stop or id (#3764)', async () => {
    const FILE_C: ItemFile = { ...FILE_B, id: '0000000a-0000-4000-8000-000000000003', fileName: 'again.log', uploadedBy: FILE_A.uploadedBy };
    recOf(ITEM)!.files = [FILE_A, FILE_B, FILE_C];
    mount();
    await loaded();
    const rows = within(detailSection('첨부')).getAllByRole('listitem');
    for (const [index, label] of ['이름 확인 불가', '이름 확인 불가', '이름 확인 불가'].entries()) {
      const row = rows[index]!;
      const name = await within(row).findByText(label);
      expect(name.hasAttribute('tabindex')).toBe(false);
      expect(name.hasAttribute('title')).toBe(false);
      expect(name.hasAttribute('aria-describedby')).toBe(false);
      expect(row.textContent).not.toContain(index === 1 ? FILE_B.uploadedBy : FILE_A.uploadedBy);
      expect(row.textContent).not.toContain(index === 1 ? 'actor-aa' : 'actor-bb');
    }
  });

  it('lists the Item’s files in «첨부» right after 근거: name, time and uploader, never a hash or key (#3808 f2)', async () => {
    recOf(ITEM)!.files = [FILE_A, FILE_B];
    mount();
    await loaded();
    const files = detailSection('첨부');
    expect(files.querySelector('h3')!.textContent).toBe('첨부2');
    const rows = within(files).getAllByRole('listitem');
    expect(rows.map(row => row.querySelector('[title]')?.textContent)).toEqual([FILE_A.fileName, FILE_B.fileName]);
    expect((await within(rows[0]!).findByText('이름 확인 불가')).hasAttribute('title')).toBe(false);
    expect(rows[0]!.textContent).not.toContain('actor-bb');
    expect(rows[0]!.textContent).toMatch(/\d/);
    expect(detailSection('근거').compareDocumentPosition(files) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(files.compareDocumentPosition(detailSection('대상')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('has no «첨부» region for a reader of an Item without a file', async () => {
    session = reader;
    mount();
    await loaded();
    expect(detailSection('근거')).toBeTruthy();
    expect(within(document.querySelector<HTMLElement>('[data-detail-region="body"]')!).queryByRole('region', { name: '첨부' })).toBeNull();
  });

  it('shows an attachment evidence row as the file and its rows; a file no longer on the Item is «삭제된 파일», unnamed (#3808 f2)', async () => {
    const latest = recOf(ITEM)!.revisions.at(-1)!;
    latest.evidence = [
      { ordinal: 1, sourceKind: 'attachment', sourceOwner: 'platform', sourceRef: FILE_A.id, sourceVersion: null, contentHash: 'ab'.repeat(32), locator: 'Sheet1!3-7', note: '압력 급변', fileName: FILE_A.fileName, deleted: false },
      { ordinal: 2, sourceKind: 'attachment', sourceOwner: 'platform', sourceRef: FILE_B.id, sourceVersion: null, contentHash: 'cd'.repeat(32), locator: '3', note: null, fileName: 'gone-rows.csv', deleted: true },
    ];
    mount();
    await loaded();
    const [cited, gone] = within(detailSection('근거')).getAllByRole('listitem');
    const pairs = (row: HTMLElement) => within(row).getAllByRole('term').map(term => [term.textContent, term.nextElementSibling!.textContent]);
    expect(pairs(cited!)).toEqual([['파일', `${FILE_A.fileName} · Sheet1 · 3–7행`], ['메모', '압력 급변']]);
    expect(pairs(gone!)).toEqual([['파일', '삭제된 파일 · 3–3행']]);
    expect(detailSection('근거').textContent).not.toContain('gone-rows.csv');
    expect(detailSection('근거').textContent).not.toContain('ab'.repeat(32));
    expect(detailSection('근거').textContent).not.toContain(FILE_A.id);
  });

  it('offers only the 전체, 댓글 and 이력 filters (no 첨부)', async () => {
    mount();
    await loaded();
    const filter = await within(region('activity')).findByRole('radiogroup', { name: '활동 필터' }, slow);
    expect(within(filter).getAllByRole('radio').map(r => r.textContent)).toEqual(['전체', '댓글', '이력']);
  });

  it.each([
    ['an archived Item', ARCHIVED, publisher, '보관된 Item에는 댓글을 남길 수 없습니다. 활동은 계속 볼 수 있습니다.'],
    ['a caller without the comment right', ITEM, noView, '댓글을 남기려면 Item 조회 권한을 관리자에게 요청하세요.'],
  ] as const)('has no composer and says why for %s', async (_case, itemId, who, reason) => {
    session = who;
    mount(itemId);
    expect(await screen.findByText(reason, {}, slow)).toBeTruthy();
    expect(region('activity').textContent).toContain(reason);
    expect(within(region('activity')).queryByRole('textbox', { name: '댓글 작성' })).toBeNull();
    expect(within(region('activity')).queryByRole('button', { name: '댓글 남기기' })).toBeNull();
  });
});

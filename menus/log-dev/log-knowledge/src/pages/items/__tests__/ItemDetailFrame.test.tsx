// @vitest-environment jsdom
// 지식 Item 상세 on the shared item-detail frame (#3808): properties list, state-change controls, activity stream and comments.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { stubCompactTableGeometry } from '@ap/components/testing';
import { testAdapter, testSession } from '@ap/kernel/testing';
import type { ActionResponse, ApiResponse, FieldError, MenuAction, MenuQuery } from '@ap/contracts';
import { CATALOG_MANAGE_PERMISSION, ITEM_PUBLISH_PERMISSION, type ItemActivityEntry, type ItemActivityParams, type ItemDetail as ItemDetailData, type ItemRevision } from '../../../endpoints';
import ItemDetail from '../ItemDetail';
import { knowledgeRegistry, treeWith } from '../../test-support';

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
/** The fixture server pages activity by this many rows, so a short history already has an older page. */
const PAGE = 4;
let clock = 0;
const tick = () => new Date(Date.UTC(2026, 10, 1, 9, 0, 0) + (clock += 60_000)).toISOString();
type Rec = {
  id: string; itemNo: number; version: number; verification: string; processing: string; publication: 'published' | 'archived';
  revisions: ItemRevision[]; activity: ItemActivityEntry[];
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
let nextError: { outcome: 'invalid'; fieldErrors: FieldError[] } | { outcome: 'unknown' } | null = null;
/** The next cursor read answers `cursor_invalid` (expired, or another server instance). */
let rejectCursor = false;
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
  };
}
const KINDS = { comment: ['comment'], history: ['assessment', 'revision'], attachment: [] } as const;
/** The server's contract: the newest `PAGE` rows of the walk, returned oldest first, and a cursor for the page before them. */
function activityOf(p: ItemActivityParams) {
  const r = recOf(p.itemId);
  if (!r) return null;
  const kinds: readonly string[] = p.categories ? p.categories.flatMap(c => KINDS[c]) : ['comment', 'assessment', 'revision'];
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
    rec.activity.push({ kind: 'comment', id: `comment:c-${rec.activity.length}`, at: tick(), actorId: user.id, body, bodyRichContent: doc(body) as never, correctsCommentId: null });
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
    if (req.endpoint === 'logKnowledge.itemDetail') { const r = recOf(p.itemId); return ok(r ? detailOf(r, p.revisionNo) : null); }
    if (req.endpoint === 'logKnowledge.itemActivity' && p.cursor !== undefined && rejectCursor) {
      rejectCursor = false;
      return { ...ok(null), outcome: 'error', message: 'cursor_invalid' } as ApiResponse<never>;
    }
    if (req.endpoint === 'logKnowledge.itemActivity') return ok(activityOf(p));
    return ok({ rows: [], total: 0 });
  },
  menuAction: async (req: MenuAction) => { writes.push(req); return act$(req); },
  session: () => session,
});

let restoreGeometry: () => void;
beforeEach(() => { seed(); writes = []; queries = []; nextError = null; rejectCursor = false; session = publisher; restoreGeometry = stubCompactTableGeometry(); });
afterEach(() => { cleanup(); restoreGeometry(); vi.restoreAllMocks(); });

function mount(itemId = ITEM, search = '') {
  window.history.replaceState(null, '', `/log/knowledge/items/${itemId}?v=1${search}`);
  render(treeWith({ registry, adapter, ui: <ItemDetail params={{ itemId }} />, slot: true, slotLabel: '상세 패널' }));
}
const slow = { timeout: 8000 };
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
  it('declares the page regions and lists the properties in order with the SDK label–value list', async () => {
    mount();
    await loaded();
    const terms = within(region('properties')).getAllByRole('term').map(term => term.textContent);
    expect(terms).toEqual(['소유', '유형', '발행', '검증 상태', '처리 상태', '대상', '연결 Item', '리비전']);
    const values = within(region('properties')).getAllByRole('definition');
    expect(values[0]!.textContent).toContain('Alpha 100');
    expect(values[1]!.textContent).toBe('이상 사례');
    expect(values[2]!.textContent).toContain('발행됨');
    expect(values[2]!.textContent).toContain('r2');
    expect(values[3]!.textContent).toContain('관찰됨');
    expect(values[4]!.textContent).toContain('열림');
    expect(values[5]!.textContent).toContain('연결된 대상이 없습니다.');
    expect(within(values[6]!).getByRole('link', { name: 'KI-3' })).toBeTruthy();
    expect(within(values[7]!).getAllByRole('button').map(b => b.textContent)).toEqual([expect.stringContaining('r2'), expect.stringContaining('r1')]);
    // Body: the viewed Revision's blocks and its evidence; relations stay unrendered.
    const body = document.querySelector<HTMLElement>('[data-detail-region="body"]')!;
    expect(within(body).getByRole('region', { name: '관찰 사실' })).toBeTruthy();
    expect(within(body).getByRole('region', { name: '근거' }).textContent).toContain('MARS');
    expect(document.body.textContent).not.toContain('PM/START');
    // The publisher's action slot under the list.
    expect(within(region('properties')).getByRole('button', { name: '새 리비전' })).toBeTruthy();
    expect(trigger('검증 상태 변경')).toBeTruthy();
    expect(trigger('처리 상태 변경')).toBeTruthy();
  });

  it('«새 리비전» opens the existing revise drawer through the address', async () => {
    mount();
    await loaded();
    fireEvent.click(within(region('properties')).getByRole('button', { name: '새 리비전' }));
    await waitFor(() => expect(url().get('drawer')).toBe('revise'));
    expect(await screen.findByRole('heading', { name: '기술 Item 수정' }, slow)).toBeTruthy();
  });

  it('a reader sees the properties but no state controls and no 새 리비전', async () => {
    session = reader;
    mount();
    await loaded();
    expect(within(region('properties')).getAllByRole('term')).toHaveLength(8);
    expect(within(region('properties')).queryByRole('button', { name: /새 리비전|검증 상태 변경|처리 상태 변경/ })).toBeNull();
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
    fireEvent.click(within(region('properties')).getByRole('button', { name: /r1/ }));
    await act(async () => {});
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
    expect(await screen.findByRole('alertdialog', { name: '작성 중인 상태 변경을 버릴까요?' })).toBeTruthy();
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
    expect(await within(controlOf('검증 상태 변경')).findByText('다른 사람이 먼저 상태를 바꿨습니다. 새로 고친 뒤 다시 시도하세요.', {}, slow)).toBeTruthy();
    await waitFor(() => expect(detailReads().length).toBeGreaterThan(reads), slow);
    expect(rationale().value).toBe('충돌 뒤에도 남길 사유');
    await act(async () => {});
    send('검증됨');
    await waitFor(() => expect(writes).toHaveLength(2), slow);
    expect(writes[1]).toMatchObject({ action: 'logKnowledge.itemAssess', expectedVersion: '2', input: { rationale: '충돌 뒤에도 남길 사유' } });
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

  it('pages older activity in front of the first page, oldest first', async () => {
    const rec = recOf(ITEM)!;
    for (const n of [1, 2, 3]) rec.activity.push({ kind: 'comment', id: `comment:old-${n}`, at: tick(), actorId: 'actor-bbbb-2222', body: `댓글 ${n}`, bodyRichContent: doc(`댓글 ${n}`) as never, correctsCommentId: null });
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
    for (const n of [1, 2, 3]) rec.activity.push({ kind: 'comment', id: `comment:old-${n}`, at: tick(), actorId: 'actor-bbbb-2222', body: `댓글 ${n}`, bodyRichContent: doc(`댓글 ${n}`) as never, correctsCommentId: null });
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

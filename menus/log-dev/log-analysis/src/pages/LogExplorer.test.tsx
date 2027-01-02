// @vitest-environment jsdom
import { useState } from 'react';
import { act, cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { ScrollText } from 'lucide-react';
import { groupId, menuPermission, spaceId, type ApiResponse, type PlatformAdapter, type Session } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider, useMenuQuery, usePlatform } from '@ap/kernel';
import { memoryStorage, testAdapter, testSession, useLeaveRequest } from '@ap/kernel/testing';
import { stubCompactTableGeometry } from '@ap/components/testing';
import { DetailPanelSlotProvider, useDetailPanelSlotHost } from '@ap/ui';
import { manifests } from '../index';
import { investigationDetailEndpoint, investigationsEndpoint, type Investigation, type SourceRow, type SourceState } from '../endpoints';
import LogExplorer, { InvestigationScreen } from './LogExplorer';
import { RoundSourceView } from '../view';
import { HandoffOwnerFields } from './HandoffOwnerFields';
import { KnowledgeHandoffDialog } from './KnowledgeHandoffDialog';
import { recentSourcesReducer, RecordDrawer, SampleDialog } from './ExplorerPanels';
const id = '14730000-0000-4000-8000-000000000001';
const set = { sourceOwner: 'synthetic-ok', files: [{ fileRef: 'source-b', order: 1, sha256: 'b'.repeat(64) }] };
const row: SourceRow = { fileRef: 'source-b', fileOrder: 1, line: 1, text: '<script>private-source</script>', timestamp: '2026-11-08T09:00:01', truncated: false, timeReversal: true, synthetic: true };
const ok = <T,>(data: T): ApiResponse<T> => ({ outcome: 'ok', data, assessments: [], trust: null, correlationId: 'test' });
let sourceState: SourceState;
let deniedWindow: boolean;
let pause: boolean;
let recordsCursor: string | null;
let lastSignal: AbortSignal | undefined;
let pendingSource: ((value: ApiResponse<unknown>) => void) | null;
let investigation: Investigation;
let nextDetailRead: (() => Promise<ApiResponse<unknown>>) | undefined;
let restore: () => void;
const read = vi.fn<PlatformAdapter['menuQuery']>(async (request, signal) => {
  const base = { state: sourceState, synthetic: true, label: '합성', reason: null };
  if (request.endpoint === 'logExplorer.investigations') return ok({ rows: [{ ...investigation, evidenceCount: investigation.evidence.length }], total: 1 });
  if (request.endpoint === 'logExplorer.investigationDetail') {
    const deferred = nextDetailRead;
    nextDetailRead = undefined;
    return deferred ? deferred() : ok(structuredClone(investigation));
  }
  if (request.endpoint === 'logExplorer.records') { lastSignal = signal; if (pause) return new Promise(resolve => { pendingSource = resolve; }); return ok({ ...base, rows: ['ok', 'partial', 'truncated'].includes(sourceState) ? [row] : [], nextCursor: (request.params as { cursor: string | null }).cursor ? null : recordsCursor, partial: sourceState === 'partial', truncated: sourceState === 'truncated' }); }
  if (request.endpoint === 'logExplorer.window') return ok({ ...base, state: deniedWindow ? 'permission_denied' : sourceState, rows: deniedWindow ? [] : [row], truncated: false });
  if (request.endpoint === 'logExplorer.parsed') return ok({ ...base, extractedFields: { Module: 'private-field' }, parserIn: 'private-parser-in', parserOut: 'private-parser-out', truncated: false });
  return ok({ ...base, rows: [{ fileRef: 'source-b', startLine: 1, endLine: null, state: 'open', incomplete: true, synthetic: true }], nextCursor: null });
});
const write = vi.fn<PlatformAdapter['menuAction']>(async req => {
  const input = req.input as { ref: Investigation['evidence'][number]['ref'] };
  investigation = { ...investigation, version: '2', evidence: [{ ref: input.ref, state: { code: 'available' }, sourceAccess: 'unchecked' }] };
  return { outcome: 'ok', data: { version: '2' }, version: '2', fieldErrors: [], replayed: false, correlationId: 'test' };
});
function Slot() { const slot = useDetailPanelSlotHost(); return <aside aria-label="상세" ref={slot.ref} />; }
function HostFocusProbe() { const { pageParam } = usePlatform(); return <output data-testid="host-focus">{pageParam('focus') ?? ''}</output>; }
function HistoryLeaveProbe() {
  const request = useLeaveRequest();
  return request?.via === 'history' ? <button type="button" data-testid="stay-on-basket" onClick={request.cancel}>머무르기</button> : null;
}
function mount(body?: React.ReactNode, hostKeys: string[] = []) {
  const registry = createRegistry({ permissions: [menuPermission('explorer:investigate'), menuPermission('explorer:handoff')], spaces: [{ id: spaceId('log-dev'), label: { ko: '로그', en: 'Logs' }, description: { ko: '조사', en: 'Investigations' }, homeMenuId: 'log-explorer' }], groups: [{ id: groupId('logAnalysis'), label: { ko: '로그 분석', en: 'Log analysis' }, icon: ScrollText, space: spaceId('log-dev') }], menus: hostKeys.length ? manifests.map(m => ({ ...m, pageKeys: [...(m.pageKeys ?? []), ...hostKeys] })) : manifests });
  const session = testSession(['platform:view', menuPermission('explorer:investigate'), menuPermission('explorer:handoff')]);
  const adapter = testAdapter({ session: () => session, menuQuery: read, menuAction: write });
  return render(<I18nProvider><PlatformProvider registry={registry} adapter={adapter}><DetailPanelSlotProvider>{body ?? <LogExplorer params={{}} />}<Slot /></DetailPanelSlotProvider></PlatformProvider></I18nProvider>);
}
function mountWithSession(body: React.ReactNode, hostKeys: string[] = []) {
  const registry = createRegistry({ permissions: [menuPermission('explorer:investigate'), menuPermission('explorer:handoff')], spaces: [{ id: spaceId('log-dev'), label: { ko: '로그', en: 'Logs' }, description: { ko: '조사', en: 'Investigations' }, homeMenuId: 'log-explorer' }], groups: [{ id: groupId('logAnalysis'), label: { ko: '로그 분석', en: 'Log analysis' }, icon: ScrollText, space: spaceId('log-dev') }], menus: hostKeys.length ? manifests.map(m => ({ ...m, pageKeys: [...(m.pageKeys ?? []), ...hostKeys] })) : manifests });
  let session: Session = testSession(['platform:view', menuPermission('explorer:investigate'), menuPermission('explorer:handoff')]);
  const listeners = new Set<() => void>();
  const adapter = testAdapter({ session: () => session, menuQuery: read, menuAction: write, subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; } });
  const rendered = render(<I18nProvider><PlatformProvider registry={registry} adapter={adapter}><DetailPanelSlotProvider>{body}<Slot /></DetailPanelSlotProvider></PlatformProvider></I18nProvider>);
  return { ...rendered, changeSession(next: Session) { session = next; act(() => listeners.forEach(listener => listener())); } };
}
function ScopeSwitch() {
  const { setGlobal } = usePlatform();
  return <button onClick={() => setGlobal({ scopeId: 'SITE-B' })}>다른 Scope</button>;
}
async function openHistoryHandoff(target: '차수' | '지식 초안') {
  mount(<><LogExplorer params={{}} /><HistoryLeaveProbe /></>);
  fireEvent.click(await screen.findByRole('button', { name: /근거 위치 바구니 · / }));
  expect(new URLSearchParams(window.location.search).get('drawer')).toBe('basket');
  fireEvent.keyDown(await screen.findByRole('button', { name: '넘기기' }), { key: 'Enter' });
  fireEvent.keyDown(await screen.findByRole('menuitem', { name: target }), { key: 'Enter' });
}
async function stayAfterBasketBack() {
  window.history.back();
  const stay = await screen.findByTestId('stay-on-basket');
  await waitFor(() => expect(new URLSearchParams(window.location.search).get('drawer')).toBe('basket'));
  fireEvent.click(stay);
  expect(screen.queryByTestId('stay-on-basket')).toBeNull();
}
function mountWithoutInvestigationPermission(body: React.ReactNode, hostKeys: string[] = []) {
  const menus = hostKeys.length ? manifests.map(manifest => ({ ...manifest, pageKeys: [...(manifest.pageKeys ?? []), ...hostKeys] })) : manifests;
  const registry = createRegistry({ permissions: [menuPermission('explorer:investigate'), menuPermission('explorer:handoff')], spaces: [{ id: spaceId('log-dev'), label: { ko: '로그', en: 'Logs' }, description: { ko: '조사', en: 'Investigations' }, homeMenuId: 'log-explorer' }], groups: [{ id: groupId('logAnalysis'), label: { ko: '로그 분석', en: 'Log analysis' }, icon: ScrollText, space: spaceId('log-dev') }], menus });
  const session = testSession(['platform:view']);
  const adapter = testAdapter({ session: () => session, menuQuery: read, menuAction: write });
  return render(<I18nProvider><PlatformProvider registry={registry} adapter={adapter}><DetailPanelSlotProvider>{body}<Slot /></DetailPanelSlotProvider></PlatformProvider></I18nProvider>);
}
function DetailRefreshProbe() {
  const detail = useMenuQuery(investigationDetailEndpoint, { investigationId: id });
  return <button onClick={detail.refetch}>조사 재조회</button>;
}
function deferDetailRead() {
  let finish: (response: ApiResponse<unknown>) => void = () => { throw new Error('Detail read did not start'); };
  const response = new Promise<ApiResponse<unknown>>(resolve => { finish = resolve; });
  nextDetailRead = () => response;
  return async (reply: ApiResponse<unknown>) => {
    await waitFor(() => expect(nextDetailRead).toBeUndefined());
    await act(async () => finish(reply));
  };
}
const detailFailure = { ...ok(null), outcome: 'error', message: 'network_error', recovery: { retryable: true } } as const;
function detailRetry(container: Pick<typeof screen, 'findByRole'> = screen) {
  return container.findByRole('button', { name: '다시 시도' });
}
beforeEach(() => {
  restore = stubCompactTableGeometry(800);
  const storage = memoryStorage(); storage.setItem('platform:page-head-collapsed:log-explorer', 'false'); vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(new Proxy({ measureText: () => ({ width: 30 }) }, { get: (target, key) => key in target ? target[key as keyof typeof target] : () => undefined }) as unknown as CanvasRenderingContext2D);
  window.history.replaceState(null, '', '/log/explorer?v=1');
  read.mockClear(); write.mockClear(); sourceState = 'ok'; deniedWindow = false; pause = false; pendingSource = null; recordsCursor = null;
  nextDetailRead = undefined;
  investigation = { id, title: '합성 샘플', origin: 'standalone', roundId: null, status: 'open', version: '1', createdAt: '2026-11-08T00:00:00Z', updatedAt: '2026-11-08T00:00:00Z', sampleSet: set, sampleSetState: 'inline', canInvestigate: true, handoff: { round: true, knowledgeDraft: false }, filters: {}, evidence: [] };
});
afterEach(() => { cleanup(); restore(); vi.restoreAllMocks(); });
const refusedReads = [
  ['forbidden', '이 Scope에 접근 권한이 없습니다'],
  ['too_large', '조회 범위가 너무 큽니다'],
] as const;

describe('confirmed list + right drawer (#1473, synthetic)', () => {
  it('keeps the picker, source label and basket count visible in the body with the head collapsed', async () => {
    const storage = memoryStorage(); storage.setItem('platform:page-head-collapsed:log-explorer', 'true'); vi.stubGlobal('localStorage', storage);
    mount();
    const basket = await screen.findByRole('button', { name: '근거 위치 바구니 · 0' });
    expect(screen.getByRole('combobox', { name: '샘플 목록' }).classList.contains('h-8')).toBe(true);
    expect(await screen.findByText('합성 데이터')).toBeTruthy();
    expect(screen.getByText('1파일 · 파일 순서 → 줄 번호 · Top View 미연결').closest('[data-platform-page-content]')).toBeTruthy();
    const tools = basket.parentElement!;
    expect(tools.parentElement?.firstElementChild).toBe(tools);
    expect(tools.classList.contains('flex-nowrap')).toBe(true);
    fireEvent.click(await screen.findByRole('button', { name: 'source-b:1 상세' }));
    const add = await screen.findByRole('button', { name: '근거 위치 담기' });
    await waitFor(() => expect((add as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(add);
    expect(await screen.findByRole('button', { name: '근거 위치 바구니 · 1' })).toBeTruthy();
  });
  it.each(['empty list', 'missing investigation'])('offers creation without retry for %s', async state => {
    read.mockImplementationOnce(async () => ok({ rows: state === 'empty list' ? [] : [{ ...investigation, evidenceCount: 0 }], total: state === 'empty list' ? 0 : 1 }));
    if (state === 'missing investigation') read.mockImplementationOnce(async () => ok(null));
    mount();
    expect(await screen.findByText(state === 'empty list' ? '저장한 조사가 없습니다.' : '조사를 찾을 수 없습니다.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull();
    fireEvent.click(screen.getAllByRole('button', { name: '조사 만들기' }).at(-1)!);
    expect(await screen.findByRole('dialog', { name: '조사 만들기' })).toBeTruthy();
  });
  it('connects both view tabs to their panels and labels the active result', async () => {
    mount();
    await screen.findByRole('table', { name: '원본 이벤트 목록' });
    for (const name of ['원본', '시퀀스']) {
      const tab = screen.getByRole('tab', { name });
      const panel = document.getElementById(tab.getAttribute('aria-controls') ?? '');
      expect(panel?.getAttribute('role')).toBe('tabpanel');
      expect(panel?.getAttribute('aria-labelledby')).toBe(tab.id);
    }
    expect(screen.getByRole('tabpanel', { name: '원본' }).contains(screen.getByRole('table', { name: '원본 이벤트 목록' }))).toBe(true);
  });
  it('keeps selection across raw/sequence tabs and renders source text without executing HTML', async () => {
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'source-b:1 상세' }));
    expect(await screen.findByRole('heading', { name: '원문 줄' })).toBeTruthy();
    expect(document.querySelector('script')).toBeNull();
    fireEvent.keyDown(screen.getByRole('tab', { name: '시퀀스' }), { key: 'Enter' });
    await screen.findByRole('region', { name: '시퀀스' });
    expect(screen.getByText(/선택 source-b:1/)).toBeTruthy();
    fireEvent.keyDown(screen.getByRole('tab', { name: '원본' }), { key: 'Enter' });
    await screen.findByRole('button', { name: 'source-b:1 상세' });
    expect(screen.getByRole('heading', { name: '레코드 상세' })).toBeTruthy();
  });
  it('does not present verdict placeholders when the source has no verdict data', async () => {
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'source-b:1 상세' }));
    await screen.findByRole('heading', { name: '원문 줄' });
    for (const placeholder of ['판정 축', '미검증', '규칙 결과 연결 준비 중', '없음 · 미저장']) expect(screen.queryByText(placeholder)).toBeNull();
  });
  it('shows an export range and limit while keeping the unsupported transport disabled with a reason', async () => {
    mount(); await screen.findByRole('table', { name: '원본 이벤트 목록' });
    fireEvent.click(screen.getByRole('button', { name: '더보기' }));
    fireEvent.click(await screen.findByRole('button', { name: '현재 범위 내보내기…' }));
    const dialog = await screen.findByRole('dialog', { name: '현재 범위 내보내기' });
    expect(within(dialog).getByText(/행 10,000/)).toBeTruthy();
    fireEvent.change(within(dialog).getByLabelText('파일 순서 → 줄 번호 기준 첫 N행'), { target: { value: '10001' } });
    expect(within(dialog).getByRole('alert').textContent).toContain('1–10,000행');
    expect(within(dialog).getByText(/이 환경에서는 내보내기를 지원하지 않습니다\. 연결과 내보내기 권한이 필요합니다\./)).toBeTruthy();
    expect((within(dialog).getByRole('button', { name: '내보내기' }) as HTMLButtonElement).disabled).toBe(true);
  });
  it('shows an unsupported sequence without displaying a fabricated track result', async () => {
    sourceState = 'unsupported'; mount();
    fireEvent.keyDown(await screen.findByRole('tab', { name: '시퀀스' }), { key: 'Enter' });
    expect(await screen.findByText('시퀀스 미지원')).toBeTruthy();
    expect(screen.queryByRole('img', { name: /시퀀스/ })).toBeNull();
  });
  it('sequence table hides raw internal values and never repeats 불완전 or 파일 경계 (#4035 item 11)', async () => {
    investigation = { ...investigation, sampleSet: { sourceOwner: 'synthetic-ok', files: [{ fileRef: 'source-a', order: 1, sha256: 'a'.repeat(64) }, { fileRef: 'source-b', order: 2, sha256: 'b'.repeat(64) }] } };
    const normalRead = read.getMockImplementation()!;
    read.mockImplementation(async (request, signal) => request.endpoint === 'logExplorer.periods'
      ? ok({ state: 'ok', synthetic: true, label: '합성', reason: null, nextCursor: null, rows: [{ fileRef: 'source-a', startLine: 1, endLine: 150, state: 'period', incomplete: false, synthetic: true }, { fileRef: 'source-b', startLine: 1, endLine: null, state: 'incomplete', incomplete: true, synthetic: true }] })
      : normalRead(request, signal));
    mount();
    fireEvent.keyDown(await screen.findByRole('tab', { name: '시퀀스' }), { key: 'Enter' });
    const region = await screen.findByRole('region', { name: '시퀀스' });
    expect(region.textContent).not.toMatch(/\b(incomplete|period)\b/);
    fireEvent.click(within(region).getByRole('button', { name: '표로 보기' }));
    const table = within(region).getByRole('table');
    expect(table.textContent).not.toMatch(/\b(incomplete|period)\b/);
    const cells = within(table).getAllByRole('row').slice(1).map(r => within(r).getAllByRole('cell').map(c => c.textContent));
    expect(cells.map(c => [c[1], c[4]])).toEqual([['source-a:1', '기간 행'], ['source-b:1', '불완전 · 종료 미확인 · 파일 경계 이월']]);
    expect(table.querySelector('caption')!.textContent).toBe('파일 경계 · 2:1');
  });

  it('explains an unconfirmed end in sequence table view (#4038)', async () => {
    mount();
    fireEvent.keyDown(await screen.findByRole('tab', { name: '시퀀스' }), { key: 'Enter' });
    const region = await screen.findByRole('region', { name: '시퀀스' });
    fireEvent.click(within(region).getByRole('button', { name: '표로 보기' }));
    expect(within(region).getByText(/Source가 종료 줄을 제공하지 않은 기간은 «종료 미확인»으로 표시합니다/)).toBeTruthy();
  });

  it('shows the Kernel loading word while a source read is pending (#3761)', async () => {
    pause = true; mount();
    expect(await screen.findByText('불러오는 중…')).toBeTruthy();
  });
  it('aborts an in-flight source read and discards a late reply after cancellation', async () => {
    pause = true; mount();
    fireEvent.click(await screen.findByRole('button', { name: '조회 취소' }));
    expect(lastSignal?.aborted).toBe(true);
    await screen.findByText('조회를 취소했습니다.');
    await act(async () => { pendingSource?.(ok({ state: 'ok', rows: [row], nextCursor: null })); });
    expect(screen.queryByRole('table', { name: '원본 이벤트 목록' })).toBeNull();
  });
  it.each([['partial', '일부 결과'], ['truncated', '원문 잘림'], ['source_absent', '원본 없음'], ['permission_denied', '권한 철회']] as const)('shows %s as an answered state', async (state, label) => {
    sourceState = state; mount();
    expect(await screen.findByText(new RegExp(label))).toBeTruthy();
    if (state === 'source_absent' || state === 'permission_denied') expect(screen.queryByText(row.text)).toBeNull();
  });
  it('shows the read range in the table result line and pages the keyset cursor from the table footer (#2305)', async () => {
    recordsCursor = 'synthetic-cursor-1'; mount();
    const table = await screen.findByRole('region', { name: '원본 이벤트 목록' });
    // The result line reads «불러오는 중» until the records read settles (#2370).
    expect(await within(table).findByText('현재 읽은 범위 · 1행 · 요청당 최대 200행')).toBeTruthy();
    const cursors = () => read.mock.calls.filter(([r]) => r.endpoint === 'logExplorer.records').map(([r]) => (r.params as { cursor: string | null }).cursor);
    const previous = within(table).getByRole('button', { name: '이전 범위' }) as HTMLButtonElement;
    expect(previous.disabled).toBe(true);
    fireEvent.click(within(table).getByRole('button', { name: '다음 범위' }));
    await waitFor(() => expect(cursors().at(-1)).toBe('synthetic-cursor-1'));
    const pager = (name: string) => within(screen.getByRole('region', { name: '원본 이벤트 목록' })).getByRole('button', { name }) as HTMLButtonElement;
    await waitFor(() => expect(pager('이전 범위').disabled).toBe(false));
    expect(pager('다음 범위').disabled).toBe(true);
    fireEvent.click(pager('이전 범위'));
    await waitFor(() => expect(cursors().at(-1)).toBeNull());
    await waitFor(() => expect(pager('이전 범위').disabled).toBe(true));
    expect(pager('다음 범위').disabled).toBe(false);
  });
  it.each(['window', 'parsed'].flatMap(readName => [...refusedReads, ['empty', '조건에 맞는 결과가 없습니다'] as const].map(([outcome, title]) => ({ readName, outcome, title }))))(
    'shows the SDK $outcome state for the explorer $readName read', async ({ readName, outcome, title }) => {
      const normalRead = read.getMockImplementation()!;
      await read.withImplementation(async (request, signal) => request.endpoint === `logExplorer.${readName}`
        ? { ...ok(null), outcome } : normalRead(request, signal), async () => {
        const onClose = vi.fn();
        mount(<RecordDrawer investigation={investigation} set={set} selection={row} blocked={false} onDenied={vi.fn()} onClose={onClose} />);
        const drawer = within(screen.getByRole('complementary', { name: '상세' }));
        await drawer.findByText(title);
        expect(drawer.queryByRole('button', { name: /다시 시도/ })).toBeNull();
        if (outcome === 'forbidden') {
          expect(drawer.queryByText('private-field')).toBeNull();
          expect((drawer.getByRole('button', { name: '근거 위치 담기' }) as HTMLButtonElement).disabled).toBe(true);
        }
        fireEvent.click(drawer.getByRole('button', { name: '상세 닫기' }));
        expect(onClose).toHaveBeenCalled();
      });
    });
  it('hides parser text when the window read refuses source access', async () => {
    deniedWindow = true; mount();
    fireEvent.click(await screen.findByRole('button', { name: 'source-b:1 상세' }));
    await within(screen.getByRole('complementary', { name: '상세' })).findByText(/권한 철회/);
    expect(screen.queryByText('private-field')).toBeNull();
    expect(screen.queryByText('private-parser-in')).toBeNull();
    expect((screen.getByRole('button', { name: '근거 위치 담기' }) as HTMLButtonElement).disabled).toBe(true);
  });
  it('removes earlier raw rows when a later source read reports revoked access', async () => {
    deniedWindow = true; mount();
    fireEvent.click(await screen.findByRole('button', { name: 'source-b:1 상세' }));
    await within(screen.getByRole('complementary', { name: '상세' })).findByText(/권한 철회/);
    await waitFor(() => expect(screen.queryByRole('table', { name: '원본 이벤트 목록' })).toBeNull());
  });
  it('sends only a reference with expectedVersion and keeps handoff disabled with a reason', async () => {
    mount(); fireEvent.click(await screen.findByRole('button', { name: 'source-b:1 상세' }));
    const add = await screen.findByRole('button', { name: '근거 위치 담기' });
    await waitFor(() => expect((add as HTMLButtonElement).disabled).toBe(false)); fireEvent.click(add);
    await waitFor(() => expect(write).toHaveBeenCalled());
    expect(write.mock.calls[0][0]).toMatchObject({ expectedVersion: '1', input: { id, ref: { fileRef: 'source-b', line: 1, fileSha256: 'b'.repeat(64) } } });
    expect(JSON.stringify(write.mock.calls[0][0])).not.toContain('private-source');
    fireEvent.click(await screen.findByRole('button', { name: '근거 위치 바구니 · 1' }));
    fireEvent.keyDown(await screen.findByRole('button', { name: '넘기기' }), { key: 'Enter' });
    expect((await screen.findByRole('menuitem', { name: '차수 · 차수에서 시작한 조사만' })).getAttribute('aria-disabled')).toBe('true');
    expect(screen.getByText(/공식 FAIL·지식 발행은 별도 확정/)).toBeTruthy();
  });
  // A fresh key on an unknown outcome can create a second investigation.
  it('resends the same create request after an unknown answer instead of creating again', async () => {
    write.mockResolvedValueOnce({ outcome: 'unknown', data: null, version: null, fieldErrors: [], replayed: false, correlationId: 'lost', message: 'timeout' });
    write.mockResolvedValueOnce({ outcome: 'ok', data: { id: '14730000-0000-4000-8000-000000000009', version: '1' }, version: '1', fieldErrors: [], replayed: false, correlationId: 'again' });
    mount();
    fireEvent.click(await screen.findByRole('button', { name: '조사 만들기' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('조사 이름'), { target: { value: '새 조사' } });
    fireEvent.change(within(dialog).getByLabelText('Source 소유자'), { target: { value: 'synthetic-ok' } });
    fireEvent.change(within(dialog).getByLabelText(/파일 참조/), { target: { value: `source-b\t${'b'.repeat(64)}` } });
    fireEvent.click(within(dialog).getByRole('button', { name: '조사 만들기' }));
    fireEvent.click(await within(dialog).findByRole('button', { name: '같은 요청 다시 시도' }));
    await waitFor(() => expect(write).toHaveBeenCalledTimes(2));
    expect(write.mock.calls[1]![0].idempotencyKey).toBe(write.mock.calls[0]![0].idempotencyKey);
  });
  it('associates local title, owner and numbered file-line errors with their fields', async () => {
    mount();
    fireEvent.click(await screen.findByRole('button', { name: '조사 만들기' }));
    const dialog = await screen.findByRole('dialog', { name: '조사 만들기' });
    fireEvent.change(within(dialog).getByLabelText('Source 소유자'), { target: { value: 'bad\u0000owner' } });
    fireEvent.change(within(dialog).getByLabelText(/파일 참조/), { target: { value: `source-a\tbad\nsource-a\tbad` } });
    fireEvent.click(within(dialog).getByRole('button', { name: '조사 만들기' }));
    const title = within(dialog).getByLabelText('조사 이름');
    const owner = within(dialog).getByLabelText('Source 소유자');
    const files = within(dialog).getByLabelText(/파일 참조/);
    expect(title.getAttribute('aria-invalid')).toBe('true');
    expect(title.getAttribute('aria-describedby')).toBe('explorer-title-error');
    expect(within(dialog).getByText('조사 이름을 입력하세요.')).toBeTruthy();
    expect(owner.getAttribute('aria-invalid')).toBe('true');
    expect(owner.getAttribute('aria-describedby')).toBe('explorer-owner-error');
    expect(within(dialog).getByText('제어 문자를 포함할 수 없습니다.')).toBeTruthy();
    expect(files.getAttribute('aria-describedby')).toContain('explorer-files-line-1-sha256-error');
    expect(files.getAttribute('aria-describedby')).toContain('explorer-files-line-2-fileRef-error');
    expect(within(dialog).getByText('1행 SHA-256: 소문자 16진수 64자리로 입력하세요.')).toBeTruthy();
    expect(within(dialog).getByText('2행 파일 참조: 중복된 파일 참조입니다.')).toBeTruthy();
    expect(write).not.toHaveBeenCalled();
  });
  it('maps server sample fieldErrors back to the owner and numbered file lines', async () => {
    write.mockResolvedValueOnce({ outcome: 'invalid', data: null, version: null, fieldErrors: [
      { path: ['sampleSet', 'sourceOwner'], code: 'malformed' },
      { path: ['sampleSet', 'files', '1', 'fileRef'], code: 'duplicate' },
      { path: ['sampleSet', 'files', '1', 'sha256'], code: 'malformed' },
    ], replayed: false, correlationId: 'field-errors' });
    mount();
    fireEvent.click(await screen.findByRole('button', { name: '조사 만들기' }));
    const dialog = await screen.findByRole('dialog', { name: '조사 만들기' });
    fireEvent.change(within(dialog).getByLabelText('조사 이름'), { target: { value: '새 조사' } });
    fireEvent.change(within(dialog).getByLabelText('Source 소유자'), { target: { value: 'synthetic-absent' } });
    fireEvent.change(within(dialog).getByLabelText(/파일 참조/), { target: { value: `source-a\t${'a'.repeat(64)}\nsource-b\t${'b'.repeat(64)}` } });
    fireEvent.click(within(dialog).getByRole('button', { name: '조사 만들기' }));
    await waitFor(() => expect(within(dialog).getByText('형식을 확인해 주세요.')).toBeTruthy());
    const files = within(dialog).getByLabelText(/파일 참조/);
    expect(files.getAttribute('aria-describedby')).toContain('explorer-files-line-2-fileRef-error');
    expect(files.getAttribute('aria-describedby')).toContain('explorer-files-line-2-sha256-error');
    expect(within(dialog).getByText('2행 파일 참조: 중복된 파일 참조입니다.')).toBeTruthy();
    expect(within(dialog).getByText('2행 SHA-256: 소문자 16진수 64자리로 입력하세요.')).toBeTruthy();
  });
  it('accepts an unknown but well-formed source owner without a catalog lookup', async () => {
    write.mockResolvedValueOnce({ outcome: 'ok', data: { id: '14730000-0000-4000-8000-000000000009', version: '1' }, version: '1', fieldErrors: [], replayed: false, correlationId: 'created' });
    mount();
    fireEvent.click(await screen.findByRole('button', { name: '조사 만들기' }));
    const dialog = await screen.findByRole('dialog', { name: '조사 만들기' });
    fireEvent.change(within(dialog).getByLabelText('조사 이름'), { target: { value: '새 조사' } });
    fireEvent.change(within(dialog).getByLabelText('Source 소유자'), { target: { value: 'synthetic-absent' } });
    fireEvent.change(within(dialog).getByLabelText(/파일 참조/), { target: { value: `source-a\t${'a'.repeat(64)}` } });
    fireEvent.click(within(dialog).getByRole('button', { name: '조사 만들기' }));
    await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    expect(write.mock.calls[0]![0].input).toMatchObject({ sampleSet: { sourceOwner: 'synthetic-absent' } });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '조사 만들기' })).toBeNull());
  });
});

describe('start a Round investigation from its Source (#2543b)', () => {
  const roundId = '14750000-0000-4000-8000-000000000001';
  const createdId = '14730000-0000-4000-8000-000000000009';
  const view = (sampleSet = set) => mount(<><RoundSourceView roundId={roundId} sampleSet={sampleSet} /><HostFocusProbe /></>, ['sourceTab', 'sourceFocus', 'sourceDrawer']);

  it('creates a Round-origin investigation from the toolbar and disables the button while pending', async () => {
    type ActionEnvelope = Awaited<ReturnType<PlatformAdapter['menuAction']>>;
    let resolveWrite: (value: ActionEnvelope) => void = () => undefined;
    write.mockImplementationOnce(() => new Promise<ActionEnvelope>(resolve => { resolveWrite = resolve; }));
    view();
    const start = await screen.findByRole('button', { name: '이 차수에서 조사 시작' });
    fireEvent.click(start);
    await waitFor(() => expect(start.hasAttribute('disabled')).toBe(true));
    expect(write).toHaveBeenCalledTimes(1);
    expect(write.mock.calls[0]![0].input).toEqual({ title: '차수 조사 · source-b', origin: 'round', roundId });
    resolveWrite({ outcome: 'ok', data: { id: createdId, version: '1' }, version: '1', fieldErrors: [], replayed: false, correlationId: 'round-created' });
    await waitFor(() => expect(window.location.pathname).toBe(`/log-dev/log-explorer-view/${createdId}`));
  });

  it('keeps the default title within the create contract when the first fileRef is long', async () => {
    const sampleSet = { sourceOwner: 'synthetic-ok', files: [{ fileRef: 'source-'.repeat(40), order: 1, sha256: 'b'.repeat(64) }] };
    view(sampleSet);
    fireEvent.click(await screen.findByRole('button', { name: '이 차수에서 조사 시작' }));
    await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    const title = (write.mock.calls[0]![0].input as { title: string }).title;
    expect(title.startsWith('차수 조사 · source-')).toBe(true);
    expect(title.endsWith('…')).toBe(true);
    expect([...title].length).toBeLessThanOrEqual(200);
  });

  it('starts from the RecordDrawer and opens the selected file-order and line in the new investigation', async () => {
    window.history.replaceState(null, '', '/log/explorer?v=1&sourceFocus=1:1&sourceDrawer=record');
    write.mockResolvedValueOnce({ outcome: 'ok', data: { id: createdId, version: '1' }, version: '1', fieldErrors: [], replayed: false, correlationId: 'record-created' });
    view();
    expect(await screen.findByRole('heading', { name: '원문 줄' })).toBeTruthy();
    const startButtons = await screen.findAllByRole('button', { name: '이 차수에서 조사 시작' });
    fireEvent.click(startButtons.at(-1)!);
    await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    expect(write.mock.calls[0]![0].input).toEqual({ title: '차수 조사 · source-b', origin: 'round', roundId });
    await waitFor(() => {
      expect(window.location.pathname).toBe(`/log-dev/log-explorer-view/${createdId}`);
      expect(screen.getByTestId('host-focus').textContent).toBe('1:1');
    });
  });

  it('keeps the start action visible but disabled with its permission reason', async () => {
    mountWithoutInvestigationPermission(<RoundSourceView roundId={roundId} sampleSet={set} />, ['sourceTab', 'sourceFocus', 'sourceDrawer']);
    const starts = await screen.findAllByRole('button', { name: '이 차수에서 조사 시작' });
    expect(starts).toHaveLength(1);
    expect(starts[0]!.hasAttribute('disabled')).toBe(true);
    expect(screen.getByText('조사 쓰기 권한이 없습니다.')).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: 'source-b:1 상세' }));
    const drawerStarts = await screen.findAllByRole('button', { name: '이 차수에서 조사 시작' });
    expect(drawerStarts).toHaveLength(2);
    expect(drawerStarts.at(-1)!.hasAttribute('disabled')).toBe(true);
    expect(screen.getAllByText('조사 쓰기 권한이 없습니다.').length).toBeGreaterThan(0);
    expect(write).not.toHaveBeenCalled();
  });

  it('retries an unknown create with the same request and then navigates', async () => {
    write.mockResolvedValueOnce({ outcome: 'unknown', data: null, version: null, fieldErrors: [], replayed: false, correlationId: 'round-timeout', message: 'timeout' });
    write.mockResolvedValueOnce({ outcome: 'ok', data: { id: createdId, version: '1' }, version: '1', fieldErrors: [], replayed: false, correlationId: 'round-retry' });
    view();
    fireEvent.click(await screen.findByRole('button', { name: '이 차수에서 조사 시작' }));
    fireEvent.click(await screen.findByRole('button', { name: '같은 요청 다시 시도' }));
    await waitFor(() => expect(write).toHaveBeenCalledTimes(2));
    expect(write.mock.calls[1]![0].idempotencyKey).toBe(write.mock.calls[0]![0].idempotencyKey);
    expect(write.mock.calls[1]![0].input).toEqual(write.mock.calls[0]![0].input);
    await waitFor(() => expect(window.location.pathname).toBe(`/log-dev/log-explorer-view/${createdId}`));
  });

  it('reports a create permission refusal as a permission error', async () => {
    write.mockResolvedValueOnce({ outcome: 'forbidden', data: null, version: null, fieldErrors: [], replayed: false, correlationId: 'round-forbidden' });
    view();
    fireEvent.click(await screen.findByRole('button', { name: '이 차수에서 조사 시작' }));
    expect(await screen.findByText('조사 쓰기 권한이 없습니다.')).toBeTruthy();
    expect(screen.queryByText('차수를 찾을 수 없거나 열 수 없습니다.')).toBeNull();
  });

  it('drops an unknown retry and its notice when the session generation changes', async () => {
    write.mockResolvedValueOnce({ outcome: 'unknown', data: null, version: null, fieldErrors: [], replayed: false, correlationId: 'round-timeout', message: 'timeout' });
    write.mockResolvedValueOnce({ outcome: 'ok', data: { id: createdId, version: '1' }, version: '1', fieldErrors: [], replayed: false, correlationId: 'new-round' });
    const mounted = mountWithSession(<RoundSourceView roundId={roundId} sampleSet={set} />, ['sourceTab', 'sourceFocus', 'sourceDrawer']);
    fireEvent.click(await screen.findByRole('button', { name: '이 차수에서 조사 시작' }));
    expect(await screen.findByRole('button', { name: '같은 요청 다시 시도' })).toBeTruthy();
    expect(screen.getByText('응답을 받지 못했습니다. 생성 여부를 확인할 수 없어 같은 요청으로 다시 시도합니다.')).toBeTruthy();
    // A user change advances the adapter's session generation while preserving this mounted view.
    const session = testSession(['platform:view', menuPermission('explorer:investigate'), menuPermission('explorer:handoff')], { user: { id: 'u2' } });
    mounted.changeSession(session);
    expect(await screen.findByRole('button', { name: '이 차수에서 조사 시작' })).toBeTruthy();
    expect(screen.queryByText('응답을 받지 못했습니다. 생성 여부를 확인할 수 없어 같은 요청으로 다시 시도합니다.')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '이 차수에서 조사 시작' }));
    await waitFor(() => expect(write).toHaveBeenCalledTimes(2));
    expect(write.mock.calls[1]![0].idempotencyKey).not.toBe(write.mock.calls[0]![0].idempotencyKey);
    await waitFor(() => expect(window.location.pathname).toBe(`/log-dev/log-explorer-view/${createdId}`));
  });
});

describe('recent Sources in the create dialog (#2543b)', () => {
  const dialog = () => mount(<SampleDialog open onOpenChange={() => undefined} />);
  const summary = (id: string, title: string, origin: 'standalone' | 'round', status: 'open' | 'archived', updatedAt: string) => ({
    id, title, origin, roundId: origin === 'round' ? 'round-1' : null, status, version: '1', evidenceCount: 0,
    createdAt: updatedAt, updatedAt,
  });

  it.each(['investigations', 'investigationDetail'].flatMap(readName => [
    ...refusedReads,
    ['empty', readName === 'investigations' ? '최근 Source가 없습니다.' : '조건에 맞는 결과가 없습니다'] as const,
  ].map(([outcome, title]) => ({ readName, outcome, title }))))(
    'shows the SDK $outcome state in the saved Source picker ($readName)', async ({ readName, outcome, title }) => {
      const rows = [summary('recent-a', 'Source A', 'standalone', 'open', '2026-11-18T00:00:00Z')];
      await read.withImplementation(async request => request.endpoint === `logExplorer.${readName}`
        ? { ...ok(null), outcome } : ok({ rows, total: rows.length }), async () => {
        dialog();
        const picker = within(await screen.findByRole('dialog', { name: '조사 만들기' }));
        if (readName === 'investigationDetail') fireEvent.click(await picker.findByRole('button', { name: 'Source A' }));
        const notice = await picker.findByText(title);
        if (outcome === 'empty') expect(notice.closest('[role="status"]')).toBeTruthy();
        expect(picker.queryByRole('button', { name: '다시 시도' })).toBeNull();
        const directInput = picker.getByText('직접 입력');
        if (!directInput.closest('details')?.open) fireEvent.click(directInput);
        const owner = picker.getByLabelText('Source 소유자') as HTMLInputElement;
        fireEvent.change(owner, { target: { value: 'manual-owner' } });
        expect(owner.value).toBe('manual-owner');
      });
    });
  it('shows at most five open standalone investigations, newest updated first', async () => {
    const rows = [
      summary('oldest', 'Source 1', 'standalone', 'open', '2026-11-01T00:00:00Z'),
      summary('round', 'Round only', 'round', 'open', '2026-11-09T00:00:00Z'),
      summary('source-2', 'Source 2', 'standalone', 'open', '2026-11-02T00:00:00Z'),
      summary('archived', 'Archived source', 'standalone', 'archived', '2026-11-10T00:00:00Z'),
      summary('source-3', 'Source 3', 'standalone', 'open', '2026-11-03T00:00:00Z'),
      summary('source-4', 'Source 4', 'standalone', 'open', '2026-11-04T00:00:00Z'),
      summary('source-5', 'Source 5', 'standalone', 'open', '2026-11-05T00:00:00Z'),
      summary('source-6', 'Source 6', 'standalone', 'open', '2026-11-06T00:00:00Z'),
    ];
    await read.withImplementation(async request => request.endpoint === 'logExplorer.investigations' ? ok({ rows, total: rows.length }) : ok(null), async () => {
      dialog();
      expect(await screen.findByRole('button', { name: 'Source 6' })).toBeTruthy();
      const recent = screen.getAllByRole('button').filter(button => /^Source /.test(button.textContent ?? ''));
      expect(recent.map(button => button.textContent)).toEqual(['Source 6', 'Source 5', 'Source 4', 'Source 3', 'Source 2']);
      expect(screen.queryByRole('button', { name: 'Source 1' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Round only' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Archived source' })).toBeNull();
      expect(read.mock.calls.some(([request]) => request.endpoint === 'logExplorer.investigations' && (request.params as { status?: string }).status === 'open')).toBe(true);
    });
  });

  it('continues paging past Round investigations until it finds standalone Sources', async () => {
    const roundRows = Array.from({ length: 200 }, (_, index) => summary(`round-${index}`, `Round ${index}`, 'round', 'open', `2026-11-19T00:${String(Math.floor(index / 60)).padStart(2, '0')}:${String(index % 60).padStart(2, '0')}Z`));
    const sourceRows = Array.from({ length: 5 }, (_, index) => summary(`source-page-${index}`, `Source ${index + 1}`, 'standalone', 'open', `2026-11-${String(index + 1).padStart(2, '0')}T00:00:00Z`));
    await read.withImplementation(async request => {
      if (request.endpoint !== 'logExplorer.investigations') return ok(null);
      const page = (request.params as { page: number }).page;
      return ok({ rows: page === 0 ? roundRows : sourceRows, total: 205 });
    }, async () => {
      dialog();
      expect(await screen.findByRole('button', { name: 'Source 5' })).toBeTruthy();
      const recent = screen.getAllByRole('button').filter(button => /^Source /.test(button.textContent ?? ''));
      expect(recent.map(button => button.textContent)).toEqual(['Source 5', 'Source 4', 'Source 3', 'Source 2', 'Source 1']);
      expect(read.mock.calls.some(([request]) => request.endpoint === 'logExplorer.investigations' && (request.params as { page: number }).page === 1)).toBe(true);
    });
  });

  it('loads the selected Source detail into owner and ordered file fields, which remain editable', async () => {
    const rows = [summary('recent-1', 'Recent source', 'standalone', 'open', '2026-11-18T00:00:00Z')];
    const detail: Investigation = {
      ...investigation,
      id: 'recent-1',
      title: 'Recent source',
      sampleSet: { sourceOwner: 'source-owner', files: [
        { fileRef: 'second.log', order: 2, sha256: 'b'.repeat(64) },
        { fileRef: 'first.log', order: 1, sha256: 'a'.repeat(64) },
      ] },
    };
    await read.withImplementation(async request => {
      if (request.endpoint === 'logExplorer.investigations') return ok({ rows, total: rows.length });
      if (request.endpoint === 'logExplorer.investigationDetail') return ok(detail);
      return ok(null);
    }, async () => {
      dialog();
      fireEvent.click(await screen.findByRole('button', { name: 'Recent source' }));
      const owner = await screen.findByLabelText('Source 소유자') as HTMLInputElement;
      const files = await screen.findByLabelText(/파일 참조/) as HTMLTextAreaElement;
      expect(owner.value).toBe('source-owner');
      expect(files.value).toBe('first.log\t' + 'a'.repeat(64) + '\n' + 'second.log\t' + 'b'.repeat(64));
      fireEvent.change(owner, { target: { value: 'edited-owner' } });
      expect(owner.value).toBe('edited-owner');
      expect(read.mock.calls.some(([request]) => request.endpoint === 'logExplorer.investigationDetail' && (request.params as { investigationId: string }).investigationId === 'recent-1')).toBe(true);
    });
  });

  it.each(['sourceOwner', 'files'] as const)('drops revoked Source values and keeps the manually entered %s through refresh', async manual => {
    const rows = [summary('revoked', 'Revoked Source', 'standalone', 'open', '2026-11-18T00:00:00Z')];
    const privateFile = { fileRef: 'private.log', order: 1, sha256: 'a'.repeat(64) };
    const manualFile = { fileRef: 'typed.log', order: 1, sha256: 'c'.repeat(64) };
    const detail: Investigation = { ...investigation, id: 'revoked', sampleSet: { sourceOwner: 'private-owner', files: [privateFile] } };
    let refused = false;
    let finishRefresh!: (response: ApiResponse<unknown>) => void;
    function RefreshProbe() {
      const recent = useMenuQuery(investigationsEndpoint, { status: 'open', page: 0, pageSize: 200 });
      return <button onClick={recent.refetch}>Refresh Sources</button>;
    }
    await read.withImplementation(async request => {
      if (request.endpoint === 'logExplorer.investigationDetail') return refused ? { ...ok(null), outcome: 'forbidden' } : ok(detail);
      return refused ? new Promise(resolve => { finishRefresh = resolve; }) : ok({ rows, total: rows.length });
    }, async () => {
      mount(<><SampleDialog open onOpenChange={() => undefined} /><RefreshProbe /></>);
      const picker = within(await screen.findByRole('dialog', { name: '조사 만들기' }));
      const choice = await picker.findByRole('button', { name: 'Revoked Source' });
      fireEvent.click(choice);
      const owner = picker.getByLabelText('Source 소유자') as HTMLInputElement;
      const files = picker.getByLabelText(/파일 참조/) as HTMLTextAreaElement;
      await waitFor(() => expect(owner.value).toBe('private-owner'));
      expect(files.value).toBe(privateFile.fileRef + '\t' + privateFile.sha256);
      const title = picker.getByLabelText('조사 이름');
      fireEvent.change(title, { target: { value: 'Typed title' } });
      const typedFiles = manualFile.fileRef + '\t' + manualFile.sha256;
      if (manual === 'sourceOwner') fireEvent.change(owner, { target: { value: 'typed-owner' } });
      else fireEvent.change(files, { target: { value: files.value + '\n' + typedFiles } });
      refused = true;
      fireEvent.click(choice);
      fireEvent.click(screen.getByRole('button', { name: '버리기' }));
      await picker.findByText('이 Scope에 접근 권한이 없습니다');
      expect(owner.value).toBe(manual === 'sourceOwner' ? 'typed-owner' : '');
      expect(files.value).toBe(manual === 'files' ? typedFiles : '');
      expect(picker.queryByRole('button', { name: 'Revoked Source' })).toBeNull();

      // Refetch the shared list without changing the identity of the open form.
      fireEvent.click(screen.getByText('Refresh Sources'));
      await waitFor(() => expect(finishRefresh).toBeDefined());
      expect(picker.queryByRole('button', { name: 'Revoked Source' })).toBeNull();
      await act(async () => finishRefresh(ok({ rows, total: rows.length })));
      expect(picker.queryByRole('button', { name: 'Revoked Source' })).toBeNull();
      const submit = picker.getByRole('button', { name: '조사 만들기' });
      fireEvent.click(submit);
      expect(write).not.toHaveBeenCalled();
      if (manual === 'sourceOwner') fireEvent.change(files, { target: { value: typedFiles } });
      else fireEvent.change(owner, { target: { value: 'typed-owner' } });
      fireEvent.click(submit);
      await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
      expect(write.mock.calls[0]![0].input).toEqual({
        title: 'Typed title', origin: 'standalone', sampleSet: { sourceOwner: 'typed-owner', files: [manualFile] },
      });
    });
  });

  it.each(['missing', 'archived', 'round', 'without sample set'] as const)('withdraws copied values when a recent Source becomes %s', async change => {
    const sourceId = 'changed-source';
    const rows = [summary(sourceId, 'Changed Source', 'standalone', 'open', '2026-11-18T00:00:00Z')];
    const privateFile = { fileRef: 'private.log', order: 1, sha256: 'a'.repeat(64) };
    const detail: Investigation = { ...investigation, id: sourceId, sampleSet: { sourceOwner: 'private-owner', files: [privateFile] } };
    const changedDetails: Record<typeof change, Investigation | null> = {
      missing: null,
      archived: { ...detail, status: 'archived' },
      round: { ...detail, origin: 'round' },
      'without sample set': { ...detail, sampleSet: null },
    };
    const manualFile = { fileRef: 'typed.log', order: 1, sha256: 'c'.repeat(64) };
    const manualLine = manualFile.fileRef + '\t' + manualFile.sha256;
    let changed = false;
    function RefreshSource() {
      const source = useMenuQuery(investigationDetailEndpoint, { investigationId: sourceId });
      return <button onClick={source.refetch}>Refresh detail</button>;
    }
    await read.withImplementation(async request => {
      if (request.endpoint === 'logExplorer.investigations') return ok({ rows, total: rows.length });
      return ok(changed ? changedDetails[change] : detail);
    }, async () => {
      mount(<><SampleDialog open onOpenChange={() => undefined} /><RefreshSource /></>);
      const picker = within(await screen.findByRole('dialog', { name: '조사 만들기' }));
      const choice = await picker.findByRole('button', { name: 'Changed Source' });
      fireEvent.click(choice);
      const owner = picker.getByLabelText('Source 소유자') as HTMLInputElement;
      const files = picker.getByLabelText(/파일 참조/) as HTMLTextAreaElement;
      await waitFor(() => expect(owner.value).toBe('private-owner'));
      expect(files.value).toBe(privateFile.fileRef + '\t' + privateFile.sha256);
      fireEvent.change(picker.getByLabelText('조사 이름'), { target: { value: 'Typed title' } });
      fireEvent.change(files, { target: { value: files.value + '\n' + manualLine } });
      changed = true;
      fireEvent.click(change === 'missing' ? choice : screen.getByText('Refresh detail'));
      if (change === 'missing') fireEvent.click(screen.getByRole('button', { name: '버리기' }));
      await picker.findByText('선택한 Source를 불러오지 못했습니다. 직접 입력해 주세요.');
      expect(owner.value).toBe('');
      expect(files.value).toBe(manualLine);
      expect(picker.queryByRole('button', { name: 'Changed Source' })).toBeNull();

      const submit = picker.getByRole('button', { name: '조사 만들기' });
      fireEvent.click(submit);
      expect(write).not.toHaveBeenCalled();
      fireEvent.change(owner, { target: { value: 'typed-owner' } });
      fireEvent.click(submit);
      await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
      expect(write.mock.calls[0]![0].input).toEqual({
        title: 'Typed title', origin: 'standalone', sampleSet: { sourceOwner: 'typed-owner', files: [manualFile] },
      });
    });
  });

  it('drops an unknown create retry that arrives after its Source has been revoked', async () => {
    const rows = [summary('revoked', 'Revoked Source', 'standalone', 'open', '2026-11-18T00:00:00Z')];
    const detail: Investigation = { ...investigation, id: 'revoked', sampleSet: set };
    let refused = false;
    let finishWrite!: (response: Awaited<ReturnType<PlatformAdapter['menuAction']>>) => void;
    write.mockImplementationOnce(() => new Promise(resolve => { finishWrite = resolve; }));
    await read.withImplementation(async request => {
      if (request.endpoint === 'logExplorer.investigations') return ok({ rows, total: rows.length });
      return refused ? { ...ok(null), outcome: 'forbidden' } : ok(detail);
    }, async () => {
      dialog();
      const picker = within(await screen.findByRole('dialog', { name: '조사 만들기' }));
      const choice = await picker.findByRole('button', { name: 'Revoked Source' });
      fireEvent.click(choice);
      await waitFor(() => expect((picker.getByLabelText('Source 소유자') as HTMLInputElement).value).toBe(set.sourceOwner));
      fireEvent.change(picker.getByLabelText('조사 이름'), { target: { value: 'Typed title' } });
      fireEvent.click(picker.getByRole('button', { name: '조사 만들기' }));
      await waitFor(() => expect(finishWrite).toBeDefined());
      refused = true;
      fireEvent.click(choice);
      await picker.findByText('이 Scope에 접근 권한이 없습니다');
      await act(async () => finishWrite({ outcome: 'unknown', data: null, version: null, fieldErrors: [], replayed: false, correlationId: 'late-create' }));
      expect(picker.queryByRole('button', { name: '같은 요청 다시 시도' })).toBeNull();
      expect(picker.queryByText(/같은 요청으로 다시 시도합니다/)).toBeNull();
      fireEvent.click(picker.getByRole('button', { name: '조사 만들기' }));
      expect(write).toHaveBeenCalledTimes(1);
    });
  });

  it('clears the selected Source and its copied form fields when the dialog closes', async () => {
    const rows = [summary('recent-1', 'Recent source', 'standalone', 'open', '2026-11-18T00:00:00Z')];
    const detail: Investigation = { ...investigation, id: 'recent-1', sampleSet: { sourceOwner: 'source-owner', files: [{ fileRef: 'source.log', order: 1, sha256: 'a'.repeat(64) }] } };
    function ReopenableDialog() {
      const [open, setOpen] = useState(true);
      return <><button onClick={() => setOpen(true)}>다시 열기</button><SampleDialog open={open} onOpenChange={setOpen} /></>;
    }
    await read.withImplementation(async request => {
      if (request.endpoint === 'logExplorer.investigations') return ok({ rows, total: rows.length });
      if (request.endpoint === 'logExplorer.investigationDetail') return ok(detail);
      return ok(null);
    }, async () => {
      mount(<ReopenableDialog />);
      let dialog = await screen.findByRole('dialog', { name: '조사 만들기' });
      fireEvent.click(await within(dialog).findByRole('button', { name: 'Recent source' }));
      await waitFor(() => expect((screen.getByLabelText('Source 소유자') as HTMLInputElement).value).toBe('source-owner'));
      fireEvent.change(within(dialog).getByLabelText('조사 이름'), { target: { value: '작성 중' } });
      fireEvent.click(within(dialog).getByRole('button', { name: '취소' }));
      fireEvent.click(screen.getByRole('button', { name: '버리기' }));
      await waitFor(() => expect(screen.queryByRole('dialog', { name: '조사 만들기' })).toBeNull());
      fireEvent.click(screen.getByRole('button', { name: '다시 열기' }));
      dialog = await screen.findByRole('dialog', { name: '조사 만들기' });
      expect((within(dialog).getByLabelText('조사 이름') as HTMLInputElement).value).toBe('');
      expect((within(dialog).getByLabelText('Source 소유자') as HTMLInputElement).value).toBe('');
      expect((within(dialog).getByLabelText(/파일 참조/) as HTMLTextAreaElement).value).toBe('');
      expect((within(dialog).getByText('직접 입력').parentElement as HTMLDetailsElement).open).toBe(false);
    });
  });

  it('applies a Source prefill after a cached detail error is retried', async () => {
    const rows = [
      summary('recent-a', 'Source A', 'standalone', 'open', '2026-11-18T00:00:00Z'),
      summary('recent-b', 'Source B', 'standalone', 'open', '2026-11-17T00:00:00Z'),
    ];
    const detailA: Investigation = { ...investigation, id: 'recent-a', sampleSet: { sourceOwner: 'owner-a', files: [{ fileRef: 'a.log', order: 1, sha256: 'a'.repeat(64) }] } };
    const detailB: Investigation = { ...investigation, id: 'recent-b', sampleSet: { sourceOwner: 'owner-b', files: [{ fileRef: 'b.log', order: 1, sha256: 'b'.repeat(64) }] } };
    let detailACalls = 0;
    await read.withImplementation(async request => {
      if (request.endpoint === 'logExplorer.investigations') return ok({ rows, total: rows.length });
      if (request.endpoint === 'logExplorer.investigationDetail') {
        const selected = (request.params as { investigationId: string }).investigationId;
        if (selected === 'recent-a' && detailACalls++ === 0) return { outcome: 'error', data: null, assessments: [], trust: null, correlationId: 'cached-a-error', message: 'offline' };
        return ok(selected === 'recent-a' ? detailA : detailB);
      }
      return ok(null);
    }, async () => {
      dialog();
      const createDialog = await screen.findByRole('dialog', { name: '조사 만들기' });
      fireEvent.click(await within(createDialog).findByRole('button', { name: 'Source A' }));
      expect(await within(createDialog).findByRole('alert')).toBeTruthy();
      fireEvent.click(await within(createDialog).findByRole('button', { name: 'Source B' }));
      await waitFor(() => expect((screen.getByLabelText('Source 소유자') as HTMLInputElement).value).toBe('owner-b'));
      fireEvent.click(await within(createDialog).findByRole('button', { name: 'Source A' }));
      await waitFor(() => expect((screen.getByLabelText('Source 소유자') as HTMLInputElement).value).toBe('owner-a'));
    });
  });

  it('does not overwrite a user edit while the selected Source detail is loading', async () => {
    const rows = [summary('recent-1', 'Recent source', 'standalone', 'open', '2026-11-18T00:00:00Z')];
    const detail: Investigation = { ...investigation, id: 'recent-1', sampleSet: { sourceOwner: 'source-owner', files: [{ fileRef: 'source.log', order: 1, sha256: 'a'.repeat(64) }] } };
    let resolveDetail: (value: ApiResponse<unknown>) => void = () => undefined;
    await read.withImplementation(async request => {
      if (request.endpoint === 'logExplorer.investigations') return ok({ rows, total: rows.length });
      if (request.endpoint === 'logExplorer.investigationDetail') return new Promise<ApiResponse<unknown>>(resolve => { resolveDetail = resolve; });
      return ok(null);
    }, async () => {
      dialog();
      const createDialog = await screen.findByRole('dialog', { name: '조사 만들기' });
      fireEvent.click(await within(createDialog).findByRole('button', { name: 'Recent source' }));
      const owner = await screen.findByLabelText('Source 소유자') as HTMLInputElement;
      fireEvent.change(owner, { target: { value: 'manual-owner' } });
      await act(async () => { resolveDetail(ok(detail)); });
      await waitFor(() => expect(owner.value).toBe('manual-owner'));
    });
  });

  it('clears selected Source details on a session identity change', async () => {
    const rows = [summary('recent-1', 'Recent source', 'standalone', 'open', '2026-11-18T00:00:00Z')];
    const detail: Investigation = { ...investigation, id: 'recent-1', sampleSet: { sourceOwner: 'source-owner', files: [{ fileRef: 'source.log', order: 1, sha256: 'a'.repeat(64) }] } };
    await read.withImplementation(async request => {
      if (request.endpoint === 'logExplorer.investigations') return ok({ rows, total: rows.length });
      if (request.endpoint === 'logExplorer.investigationDetail') return ok(detail);
      return ok(null);
    }, async () => {
      const mounted = mountWithSession(<SampleDialog open onOpenChange={() => undefined} />);
      const createDialog = await screen.findByRole('dialog', { name: '조사 만들기' });
      fireEvent.click(await within(createDialog).findByRole('button', { name: 'Recent source' }));
      await waitFor(() => expect((screen.getByLabelText('Source 소유자') as HTMLInputElement).value).toBe('source-owner'));
      mounted.changeSession(testSession(['platform:view', menuPermission('explorer:investigate'), menuPermission('explorer:handoff')], { user: { id: 'u2' } }));
      await waitFor(() => expect((screen.getByLabelText('Source 소유자') as HTMLInputElement).value).toBe(''));
      expect((screen.getByLabelText(/파일 참조/) as HTMLTextAreaElement).value).toBe('');
    });
  });

  it('clears prefilled Source fields when the current Scope changes', async () => {
    const rows = [summary('recent-1', 'Recent source', 'standalone', 'open', '2026-11-18T00:00:00Z')];
    const detail: Investigation = { ...investigation, id: 'recent-1', sampleSet: { sourceOwner: 'source-owner', files: [{ fileRef: 'source.log', order: 1, sha256: 'a'.repeat(64) }] } };
    await read.withImplementation(async request => {
      if (request.endpoint === 'logExplorer.investigations') return ok({ rows, total: rows.length });
      if (request.endpoint === 'logExplorer.investigationDetail') return ok(detail);
      return ok(null);
    }, async () => {
      mount(<><SampleDialog open onOpenChange={() => undefined} /><ScopeSwitch /></>);
      const createDialog = await screen.findByRole('dialog', { name: '조사 만들기' });
      fireEvent.click(await within(createDialog).findByRole('button', { name: 'Recent source' }));
      await waitFor(() => expect((screen.getByLabelText('Source 소유자') as HTMLInputElement).value).toBe('source-owner'));
      fireEvent.click(screen.getByText('다른 Scope'));
      await waitFor(() => expect((screen.getByLabelText('Source 소유자') as HTMLInputElement).value).toBe(''));
      expect((screen.getByLabelText(/파일 참조/) as HTMLTextAreaElement).value).toBe('');
    });
  });

  it('replaces page 0, accepts only the next page, and ends on a short page', () => {
    const identity = 'user-1:revision-1:SITE-A';
    const initial = { identity, page: 0, rows: [], loaded: 0, status: 'idle' as const, processedPage: null, responseKey: null };
    const cachedSource = summary('cached-source', 'Cached source', 'standalone', 'open', '2026-11-18T00:00:00Z');
    const page0Rows = Array.from({ length: 200 }, (_, index) => summary(`round-${index}`, `Round ${index}`, 'round', 'open', '2026-11-19T00:00:00Z'));
    const cachedPage = recentSourcesReducer(initial, { type: 'page', identity, page: 0, responseKey: 'page-0-cached', rows: [cachedSource, ...page0Rows.slice(1)], total: 200 });
    expect(cachedPage).toMatchObject({ page: 0, loaded: 200, status: 'done' });

    const refreshedPage = recentSourcesReducer(cachedPage, { type: 'page', identity, page: 0, responseKey: 'page-0-refetched', rows: page0Rows, total: 201 });
    expect(refreshedPage).toMatchObject({ page: 1, loaded: 200, status: 'loading' });
    expect(refreshedPage.rows.some(row => row.id === 'cached-source')).toBe(false);
    expect(recentSourcesReducer(refreshedPage, { type: 'page', identity, page: 2, responseKey: 'out-of-order', rows: [], total: 201 })).toBe(refreshedPage);

    const shortPage = recentSourcesReducer(refreshedPage, { type: 'page', identity, page: 1, responseKey: 'page-1-short', rows: [summary('round-short', 'Short round page', 'round', 'open', '2026-11-17T00:00:00Z')], total: 1000 });
    expect(shortPage).toMatchObject({ page: 1, loaded: 201, status: 'done' });
    expect(recentSourcesReducer(shortPage, { type: 'page', identity, page: 2, responseKey: 'after-done', rows: [], total: 1000 })).toBe(shortPage);
  });

  it('discards completed page 1 and earlier choices when page 1 is re-read and refused', async () => {
    const prior = summary('prior', 'Earlier Source', 'standalone', 'open', '2026-11-18T00:00:00Z');
    const later = summary('later', 'Later Source', 'standalone', 'open', '2026-11-19T00:00:00Z');
    const rounds = Array.from({ length: 199 }, (_, index) => summary(`round-${index}`, `Round ${index}`, 'round', 'open', '2026-11-18T00:00:00Z'));
    let phase: 'readable' | 'refused' | 'refreshing' = 'readable';
    let finishRefresh!: (response: ApiResponse<unknown>) => void;
    function RefreshProbe() {
      const recent = useMenuQuery(investigationsEndpoint, { status: 'open', page: 1, pageSize: 200 });
      return <button onClick={recent.refetch}>Refresh page 1</button>;
    }
    await read.withImplementation(async request => {
      if ((request.params as { page: number }).page === 0) return ok({ rows: [prior, ...rounds], total: 201 });
      if (phase === 'readable') return ok({ rows: [later], total: 201 });
      if (phase === 'refused') return { ...ok(null), outcome: 'forbidden', correlationId: 'refused-page-one' };
      return new Promise(resolve => { finishRefresh = resolve; });
    }, async () => {
      mount(<><SampleDialog open onOpenChange={() => undefined} /><RefreshProbe /></>);
      const picker = within(await screen.findByRole('dialog', { name: '조사 만들기' }));
      await picker.findByRole('button', { name: 'Later Source' });
      expect(picker.getByRole('button', { name: 'Earlier Source' })).toBeTruthy();
      const refresh = screen.getByText('Refresh page 1');
      phase = 'refused';
      fireEvent.click(refresh);
      await picker.findByText('이 Scope에 접근 권한이 없습니다');
      expect(picker.queryAllByRole('button', { name: /Earlier Source|Later Source/ })).toHaveLength(0);
      phase = 'refreshing';
      fireEvent.click(refresh);
      await waitFor(() => expect(finishRefresh).toBeDefined());
      expect(picker.queryAllByRole('button', { name: /Earlier Source|Later Source/ })).toHaveLength(0);
      await act(async () => finishRefresh(ok({ rows: [], total: 0 })));
      expect(picker.queryAllByRole('button', { name: /Earlier Source|Later Source/ })).toHaveLength(0);
    });
  });

  it('opens direct entry when there are no recent Sources', async () => {
    await read.withImplementation(async request => request.endpoint === 'logExplorer.investigations' ? ok({ rows: [], total: 0 }) : ok(null), async () => {
      dialog();
      expect(await screen.findByLabelText('Source 소유자')).toBeTruthy();
      expect(screen.getByLabelText(/파일 참조/)).toBeTruthy();
      await waitFor(() => expect((screen.getByText('직접 입력').parentElement as HTMLDetailsElement).open).toBe(true));
    });
  });

  it('keeps direct entry usable while the recent list is loading', async () => {
    type QueryEnvelope = Awaited<ReturnType<PlatformAdapter['menuQuery']>>;
    const pendingList = new Promise<QueryEnvelope>(() => undefined);
    await read.withImplementation(async () => pendingList, async () => {
      dialog();
      fireEvent.click(await screen.findByText('직접 입력'));
      fireEvent.change(await screen.findByLabelText('Source 소유자'), { target: { value: 'manual-owner' } });
      fireEvent.change(screen.getByLabelText(/파일 참조/), { target: { value: 'manual.log\t' + 'c'.repeat(64) } });
      fireEvent.change(screen.getByLabelText('조사 이름'), { target: { value: 'Manual investigation' } });
      fireEvent.click(screen.getByRole('button', { name: '조사 만들기' }));
      await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
      expect(write.mock.calls[0]![0].input).toMatchObject({ title: 'Manual investigation', origin: 'standalone', sampleSet: { sourceOwner: 'manual-owner' } });
    });
  });

  it('keeps direct entry usable after the recent list fails', async () => {
    await read.withImplementation(async () => ({ outcome: 'error', data: null, assessments: [], trust: null, correlationId: 'recent-error', message: 'offline' }), async () => {
      dialog();
      expect(await screen.findByText('데이터를 불러오지 못했습니다')).toBeTruthy();
      fireEvent.click(screen.getByText('직접 입력'));
      expect(await screen.findByLabelText('Source 소유자')).toBeTruthy();
      expect(screen.getByLabelText(/파일 참조/)).toBeTruthy();
    });
  });
});

describe('Round evidence handoff dialog (#1474, confirmed prototype A)', () => {
  const ref = { fileRef: 'source-b', line: 1, fileSha256: 'b'.repeat(64) };
  const roundOf = (over: Partial<Investigation> = {}): Investigation => ({ ...investigation, origin: 'round', roundId: '14740000-0000-4000-8000-000000000001', sampleSetState: 'round', evidence: [{ ref, state: { code: 'available' }, sourceAccess: 'unchecked' }], ...over });
  const openMenu = async () => { fireEvent.click(await screen.findByRole('button', { name: /근거 위치 바구니 · / })); fireEvent.keyDown(await screen.findByRole('button', { name: '넘기기' }), { key: 'Enter' }); };
  it.each([
    ['standalone investigation', { origin: 'standalone' as const, roundId: null }, '차수 · 차수에서 시작한 조사만'],
    ['no handoff right', { handoff: { round: false, knowledgeDraft: false } }, '차수 · 넘기기 권한 없음'],
    ['empty basket', { evidence: [] }, '차수 · 담은 근거 위치 없음'],
    ['archived investigation', { status: 'archived' as const }, '차수 · 열린 조사만'],
  ])('keeps Round disabled with its reason: %s', async (_name, over, label) => {
    investigation = roundOf(over); mount(); await openMenu();
    expect((await screen.findByRole('menuitem', { name: label })).getAttribute('aria-disabled')).toBe('true');
    expect(screen.getByRole('menuitem', { name: '지식 초안 · 넘기기 권한 없음' }).getAttribute('aria-disabled')).toBe('true');
  });
  it('confirms with every basket reference and expectedVersion, shows the counts and returns focus to 넘기기', async () => {
    investigation = roundOf();
    write.mockResolvedValueOnce({ outcome: 'ok', data: { targetKind: 'round', targetId: investigation.roundId, handedOff: 2, alreadyAttached: 1, byStatus: { match: 2, hash_mismatch: 0, unresolved: 3 } }, version: '1', fieldErrors: [], replayed: false, correlationId: 'h' });
    mount(); await openMenu();
    fireEvent.keyDown(await screen.findByRole('menuitem', { name: '차수' }), { key: 'Enter' });
    const dialog = await screen.findByRole('alertdialog', { name: /차수에 근거 위치/ });
    expect(within(dialog).getByText('차수에 근거 위치 1개 넘기기')).toBeTruthy();
    expect(within(dialog).getByText('근거 위치 참조만 전달 · 공식 FAIL·기술 지식은 별도 확정')).toBeTruthy();
    expect(within(dialog).getByText('파일 참조 · 줄 번호 · 파일 해시만 전달 · 본문 없음')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: '참조 전달' }));
    await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    expect(write.mock.calls[0]![0]).toMatchObject({ action: 'logExplorer.evidenceHandoff', expectedVersion: '1', input: { id, refs: [ref], target: { kind: 'round', roundId: '14740000-0000-4000-8000-000000000001' } } });
    expect(await screen.findByText('차수에 2개 넘김 · 이미 있던 위치 1개 · 원본 없음 3개')).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('alertdialog', { name: /차수에 근거 위치/ })).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: '넘기기' })));
  });
  it.each([
    ['source_unavailable', '원본 연결을 확인할 수 없어 넘기지 못했습니다'],
    ['source_forbidden', '원본 접근 권한이 없습니다'],
    ['round_closed', '종료된 차수입니다'],
    ['not_in_sample_set', '차수의 샘플 목록에 없는 파일이 있습니다'],
    ['forbidden', '넘기기 권한이 없습니다'],
  ])('keeps the dialog open with the reason for %s', async (code, text) => {
    investigation = roundOf();
    write.mockResolvedValueOnce({ outcome: 'invalid', data: null, version: null, fieldErrors: [{ path: ['refs'], code }], replayed: false, correlationId: 'h' });
    mount(); await openMenu();
    fireEvent.keyDown(await screen.findByRole('menuitem', { name: '차수' }), { key: 'Enter' });
    fireEvent.click(within(await screen.findByRole('alertdialog', { name: /차수에 근거 위치/ })).getByRole('button', { name: '참조 전달' }));
    expect((await screen.findByRole('alert')).textContent).toBe(text);
    expect(screen.getByRole('alertdialog', { name: /차수에 근거 위치/ })).toBeTruthy();
  });
  it('explains a conflict and lets the person cancel', async () => {
    investigation = roundOf();
    write.mockResolvedValueOnce({ outcome: 'conflict', data: null, version: '3', fieldErrors: [], replayed: false, correlationId: 'h' });
    mount(); await openMenu();
    fireEvent.keyDown(await screen.findByRole('menuitem', { name: '차수' }), { key: 'Enter' });
    const dialog = await screen.findByRole('alertdialog', { name: /차수에 근거 위치/ });
    fireEvent.click(within(dialog).getByRole('button', { name: '참조 전달' }));
    expect((await within(dialog).findByRole('alert')).textContent).toBe('조사가 바뀌었습니다. 다시 열어 주세요');
    fireEvent.click(within(dialog).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog', { name: /차수에 근거 위치/ })).toBeNull());
  });
  const okCounts = { outcome: 'ok' as const, data: { targetKind: 'round' as const, targetId: 'r', handedOff: 2, alreadyAttached: 1, byStatus: { match: 2, hash_mismatch: 0, unresolved: 3 } }, version: '1', fieldErrors: [], replayed: false, correlationId: 'h' };
  const openDialog = async () => { mount(); await openMenu(); fireEvent.keyDown(await screen.findByRole('menuitem', { name: '차수' }), { key: 'Enter' }); return screen.findByRole('alertdialog', { name: /차수에 근거 위치/ }); };
  it.each(['pending result', 'held retry'] as const)('keeps the 차수 %s when staying after browser Back (#4038)', async stage => {
    investigation = roundOf();
    let release: (value: Awaited<ReturnType<PlatformAdapter['menuAction']>>) => void = () => undefined;
    write.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    await openHistoryHandoff('차수');
    const dialog = await screen.findByRole('alertdialog', { name: /차수에 근거 위치/ });
    fireEvent.click(within(dialog).getByRole('button', { name: '참조 전달' }));
    await within(dialog).findByRole('button', { name: '전달 중…' });
    if (stage === 'held retry') {
      await act(async () => release({ ...okCounts, outcome: 'unknown', data: null }));
      await within(dialog).findByRole('button', { name: '같은 요청 다시 시도' });
    }
    await stayAfterBasketBack();
    if (stage === 'pending result') {
      await act(async () => release(okCounts));
    } else {
      write.mockResolvedValueOnce(okCounts);
      fireEvent.click(within(dialog).getByRole('button', { name: '같은 요청 다시 시도' }));
      await waitFor(() => expect(write).toHaveBeenCalledTimes(2));
      expect(write.mock.calls[1]![0]).toEqual(write.mock.calls[0]![0]);
    }
    expect(await screen.findByText('차수에 2개 넘김 · 이미 있던 위치 1개 · 원본 없음 3개')).toBeTruthy();
  });
  it('cannot be dismissed while the request is pending', async () => {
    investigation = roundOf();
    let release: (value: Awaited<ReturnType<PlatformAdapter['menuAction']>>) => void = () => undefined;
    write.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    const dialog = await openDialog();
    fireEvent.click(within(dialog).getByRole('button', { name: '참조 전달' }));
    const cancel = await within(dialog).findByRole('button', { name: '취소' });
    await waitFor(() => expect((cancel as HTMLButtonElement).disabled).toBe(true));
    expect(within(dialog).getByRole('button', { name: '전달 중…' })).toBeTruthy();
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(screen.getByRole('alertdialog', { name: /차수에 근거 위치/ })).toBeTruthy();
    await act(async () => { release(okCounts); });
    await waitFor(() => expect(screen.queryByRole('alertdialog', { name: /차수에 근거 위치/ })).toBeNull());
  });
  it.each([
    ['unknown', '응답을 받지 못했습니다. 넘겨졌는지 확인할 수 없어 같은 요청으로 다시 시도합니다.'],
    ['error', '넘기지 못했습니다. 같은 요청으로 다시 시도하세요.'],
  ] as const)('resends the same request (same idempotency key) after %s', async (outcome, text) => {
    investigation = roundOf();
    write.mockResolvedValueOnce({ outcome, data: null, version: null, fieldErrors: [], replayed: false, correlationId: 'lost' });
    write.mockResolvedValueOnce(okCounts);
    const dialog = await openDialog();
    fireEvent.click(within(dialog).getByRole('button', { name: '참조 전달' }));
    expect((await within(dialog).findByRole('alert')).textContent).toBe(text);
    fireEvent.click(within(dialog).getByRole('button', { name: '같은 요청 다시 시도' }));
    await waitFor(() => expect(write).toHaveBeenCalledTimes(2));
    expect(write.mock.calls[1]![0].idempotencyKey).toBe(write.mock.calls[0]![0].idempotencyKey);
    expect(within(dialog).queryByRole('button', { name: '참조 전달' })).toBeNull();
    expect(await screen.findByText('차수에 2개 넘김 · 이미 있던 위치 1개 · 원본 없음 3개')).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('alertdialog', { name: /차수에 근거 위치/ })).toBeNull());
  });
});

describe('embedded read-only body (#1475, Round detail tab)', () => {
  const embedded = () => mount(<InvestigationScreen embedded picker={null} investigation={investigation} frame={({ children }) => <div className="flex h-full flex-col">{children}</div>} />);
  it('shows the Source table and the record drawer but offers no write: no saved conditions, no basket, no add-to-basket', async () => {
    embedded();
    fireEvent.click(await screen.findByRole('button', { name: 'source-b:1 상세' }));
    expect(await screen.findByRole('heading', { name: '원문 줄' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /근거 위치 바구니/ })).toBeNull();
    expect(screen.queryByRole('button', { name: '조건 저장' })).toBeNull();
    expect(screen.queryByRole('button', { name: '근거 위치 담기' })).toBeNull();
    expect(screen.queryByText('조사 쓰기 권한이 없습니다.')).toBeNull();
    expect(write).not.toHaveBeenCalled();
  });
  it('keeps the 원본 ↔ 시퀀스 switch and the selected line', async () => {
    embedded();
    fireEvent.click(await screen.findByRole('button', { name: 'source-b:1 상세' }));
    fireEvent.mouseDown(await screen.findByRole('tab', { name: '시퀀스' }), { button: 0 });
    fireEvent.click(screen.getByRole('tab', { name: '시퀀스' }));
    expect(await screen.findByText(/선택 source-b:1/)).toBeTruthy();
  });
  it('the saved screen still offers basket and save (embedded off by default)', async () => {
    mount();
    expect(await screen.findByRole('button', { name: '근거 위치 바구니 · 0' })).toBeTruthy();
  });
});

describe('RoundSourceView, the Round tab body the app injects (#1475)', () => {
  // The host route (the Round detail) declares these keys in its manifest; here the test route stands in for it.
  const view = () => mount(<RoundSourceView roundId="14750000-0000-4000-8000-000000000001" sampleSet={set} />, ['sourceTab', 'sourceFocus', 'sourceDrawer']);
  it('reads the Round\'s own sample list with no investigation row and no write', async () => {
    view();
    fireEvent.click(await screen.findByRole('button', { name: 'source-b:1 상세' }));
    expect(await screen.findByRole('heading', { name: '원문 줄' })).toBeTruthy();
    const records = read.mock.calls.map(([request]) => request).find(request => request.endpoint === 'logExplorer.records');
    expect((records?.params as { sampleSet: typeof set }).sampleSet).toEqual(set);
    expect(read.mock.calls.some(([request]) => request.endpoint === 'logExplorer.investigationDetail' || request.endpoint === 'logExplorer.investigations')).toBe(false);
    expect(screen.queryByRole('button', { name: /근거 위치 바구니|조건 저장|근거 위치 담기/ })).toBeNull();
    expect(write).not.toHaveBeenCalled();
  });
  it('opens a linked window with the Round binding even when search and Parser are unsupported', async () => {
    await read.withImplementation(async request => {
      if (request.endpoint === 'logExplorer.records' || request.endpoint === 'logExplorer.parsed') return ok({ state: 'unsupported', reason: 'capability_missing', rows: [], synthetic: false, label: null });
      if (request.endpoint === 'logExplorer.window') return ok({ state: 'ok', reason: null, rows: [row], truncated: false, synthetic: true, label: '합성' });
      throw new Error('unexpected_source_endpoint');
    }, async () => {
      window.history.replaceState(null, '', '/log/explorer?v=1&sourceFocus=1:1&sourceDrawer=record');
      view();
      expect(await screen.findByRole('heading', { name: '원문 줄' })).toBeTruthy();
      const request = read.mock.calls.map(([value]) => value).find(value => value.endpoint === 'logExplorer.window');
      expect(request?.params).toEqual({ sourceOwner: set.sourceOwner, fileRef: 'source-b', line: 1, before: 3, after: 3, roundId: '14750000-0000-4000-8000-000000000001' });
      expect(screen.getByText('<script>private-source</script>')).toBeTruthy();
    });
  });
  it('keeps its address keys apart from the host: sourceFocus and sourceDrawer, never tab, focus or drawer', async () => {
    view();
    fireEvent.click(await screen.findByRole('button', { name: 'source-b:1 상세' }));
    await screen.findByRole('heading', { name: '원문 줄' });
    const query = new URLSearchParams(window.location.search);
    expect(query.get('sourceFocus')).toBe('1:1');
    expect(query.get('sourceDrawer')).toBe('record');
    for (const key of ['tab', 'focus', 'drawer']) expect(query.has(key)).toBe(false);
    fireEvent.mouseDown(screen.getByRole('tab', { name: '시퀀스' }), { button: 0 });
    fireEvent.click(screen.getByRole('tab', { name: '시퀀스' }));
    await waitFor(() => expect(new URLSearchParams(window.location.search).get('sourceTab')).toBe('sequence'));
    expect(new URLSearchParams(window.location.search).has('tab')).toBe(false);
  });
});

describe('first-use investigation drafts (#4038)', () => {
  const baseRead = read.getMockImplementation()!;
  const baseWrite = write.getMockImplementation()!;
  const line = { fileRef: 'source-b', line: 1, fileSha256: 'b'.repeat(64) };
  const entry = (ref: typeof line): Investigation['evidence'][number] => ({ ref, state: { code: 'available' }, sourceAccess: 'unchecked' });
  const model = { id: '40380000-0000-4000-8000-000000000001', code: 'SYN-A', name: '합성 모델 A', active: true };
  const alternative = { ...model, id: '40380000-0000-4000-8000-000000000002', code: 'SYN-B', name: '합성 모델 B' };
  const draft = () => screen.findByRole('dialog', { name: '지식 초안으로 넘기기' });
  const modelPicker = (dialog: HTMLElement) => within(dialog).getByRole('combobox', { name: /소유 대상/ });
  const checkAnswer = (ref?: { fileRef: string; line: number }) =>
    ref
      ? ok({ state: 'ok', refs: [{ fileRef: ref.fileRef, line: ref.line, status: 'ok' }] })
      : ok({ state: 'ok', refs: investigation.evidence.map(({ ref: stored }) => ({ ...stored, status: 'ok' })) });
  const roundModelAnswer = (roundModel: typeof model | null = null) => ok({ roundModel });
  let answer: (ref?: { fileRef: string; line: number }) => ReturnType<typeof checkAnswer> | Promise<ReturnType<typeof checkAnswer>>;
  let roundAnswer: () => ReturnType<typeof roundModelAnswer> | Promise<ReturnType<typeof roundModelAnswer>>;
  beforeEach(() => {
    investigation.handoff.knowledgeDraft = true;
    answer = ref => checkAnswer(ref);
    roundAnswer = () => roundModelAnswer(null);
    read.mockImplementation(async (request, signal) => {
      if (request.endpoint === 'logExplorer.handoffCheck') return answer((request.params as { ref?: { fileRef: string; line: number } }).ref);
      if (request.endpoint === 'logExplorer.handoffRoundModel') return roundAnswer();
      if (request.endpoint === 'logExplorer.handoffModels') return ok({ rows: [alternative], total: 1 });
      if (request.endpoint === 'logExplorer.handoffDrafts') return ok({ rows: [] });
      return baseRead(request, signal);
    });
  });
  afterEach(() => { read.mockImplementation(baseRead); write.mockReset(); write.mockImplementation(baseWrite); });

  async function lineAction() {
    fireEvent.click(await screen.findByRole('button', { name: 'source-b:1 상세' }));
    return screen.findByRole('button', { name: '이 줄로 관찰 사실 쓰기' });
  }
  async function basketDraft() {
    investigation.evidence = [entry(line)];
    fireEvent.click(await screen.findByRole('button', { name: /근거 위치 바구니 ·/ }));
    fireEvent.keyDown(await screen.findByRole('button', { name: '넘기기' }), { key: 'Enter' });
    fireEvent.keyDown(await screen.findByRole('menuitem', { name: '지식 초안' }), { key: 'Enter' });
    return draft();
  }
  function round() {
    investigation.origin = 'round';
    investigation.roundId = '40380000-0000-4000-8000-000000000003';
  }
  async function chooseAlternative(dialog: HTMLElement) {
    fireEvent.click(modelPicker(dialog));
    fireEvent.click(await screen.findByRole('option', { name: /SYN-B/ }));
  }
  async function openLineDraft(body?: React.ReactNode) {
    mount(body);
    const action = await lineAction() as HTMLButtonElement;
    await waitFor(() => expect(action.disabled).toBe(false));
    fireEvent.click(action);
    return { action, dialog: await draft() };
  }
  it('opens a fresh line draft synchronously without writes, focuses Observation and shows the basket-on-save note (#4038 b)', async () => {
    const { dialog } = await openLineDraft();
    expect(write).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: '근거 위치 바구니 · 0', hidden: true })).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(within(dialog).getByLabelText(/관찰 사실/)));
    expect(within(dialog).getByText('저장하면 이 줄도 근거 위치 바구니에 담깁니다.')).toBeTruthy();
  });
  it.each(['permission', 'source'] as const)('explains disabled line actions after %s refusal', async failure => {
    if (failure === 'permission') investigation.handoff.knowledgeDraft = false;
    if (failure === 'source') {
      sourceState = 'source_absent';
      window.history.replaceState(null, '', '/log/explorer?v=1&drawer=record&focus=1%3A1');
    }
    mount();
    const action = await (failure === 'source' ? screen.findByRole('button', { name: '이 줄로 관찰 사실 쓰기' }) : lineAction()) as HTMLButtonElement;
    expect(action.disabled).toBe(true);
    await waitFor(() => expect(screen.getByText(failure === 'source' ? '원본 연결을 확인할 수 없습니다.' : '이 조사에서 초안을 작성할 권한이 없습니다.')).toBeTruthy());
    expect(write).not.toHaveBeenCalled();
  });
  it('cancels and navigates Back on a fresh line with zero action calls and leaves the basket unchanged (#4038 b)', async () => {
    const other = { ...line, line: 2 };
    investigation.evidence = [entry(other)];
    const { action, dialog } = await openLineDraft();
    fireEvent.click(within(dialog).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '지식 초안으로 넘기기' })).toBeNull());
    expect(write).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: '근거 위치 바구니 · 1' })).toBeTruthy();

    fireEvent.click(action);
    await draft();
    window.history.back();
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '지식 초안으로 넘기기' })).toBeNull());
    expect(write).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: '근거 위치 바구니 · 1' })).toBeTruthy();
  });
  it('reuses a held line without showing the fresh-line note, sends no add on save and sends nothing on cancel (#4038 b)', async () => {
    investigation.evidence = [entry(line)];
    const { action, dialog } = await openLineDraft();
    expect(within(dialog).queryByText('저장하면 이 줄도 근거 위치 바구니에 담깁니다.')).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '지식 초안으로 넘기기' })).toBeNull());
    expect(write).not.toHaveBeenCalled();

    fireEvent.click(action);
    const reopened = await draft();
    await chooseAlternative(reopened);
    fireEvent.change(within(reopened).getByLabelText(/제목/), { target: { value: '기존 줄 제목' } });
    fireEvent.change(within(reopened).getByLabelText(/관찰 사실/), { target: { value: '기존 줄 관찰' } });
    write.mockResolvedValueOnce({ outcome: 'ok', data: { targetKind: 'knowledgeDraft', targetId: 'd-held', handedOff: 1, draftVersion: '1' }, version: '1', fieldErrors: [], replayed: false, correlationId: 'held-save' });
    const submit = within(reopened).getByRole('button', { name: '새 초안으로 넘기기' }) as HTMLButtonElement;
    await waitFor(() => expect(submit.disabled).toBe(false));
    fireEvent.click(submit);
    await screen.findByText('새 초안에 1개 넘김');
    expect(write).toHaveBeenCalledTimes(1);
    expect(write.mock.calls[0]?.[0]).toMatchObject({ action: 'logExplorer.evidenceHandoff', expectedVersion: '1', input: { id, refs: [line] } });
    expect(write.mock.calls[0]?.[0].input).not.toHaveProperty('add');
    expect(screen.getByRole('button', { name: '근거 위치 바구니 · 1' })).toBeTruthy();
  });
  it('adds a fresh line and creates the draft in one evidenceHandoff call with add (#4038 b)', async () => {
    investigation.evidence = [entry({ ...line, line: 2 })];
    const { dialog } = await openLineDraft();
    await chooseAlternative(dialog);
    fireEvent.change(within(dialog).getByLabelText(/제목/), { target: { value: '합성 제목' } });
    fireEvent.change(within(dialog).getByLabelText(/관찰 사실/), { target: { value: '합성 관찰' } });
    write.mockImplementationOnce(async () => {
      investigation = { ...investigation, version: '2', evidence: [...investigation.evidence, entry(line)] };
      return { outcome: 'ok', data: { targetKind: 'knowledgeDraft', targetId: 'd-fresh', handedOff: 1, draftVersion: '1' }, version: '2', fieldErrors: [], replayed: false, correlationId: 'saved' };
    });
    const submit = within(dialog).getByRole('button', { name: '새 초안으로 넘기기' }) as HTMLButtonElement;
    await waitFor(() => expect(submit.disabled).toBe(false));
    expect(read.mock.calls.find(([request]) => request.endpoint === 'logExplorer.handoffCheck')?.[0].params).toEqual({ investigationId: id, ref: { fileRef: line.fileRef, line: line.line } });
    fireEvent.click(submit);
    await screen.findByText('새 초안에 1개 넘김');
    expect(write).toHaveBeenCalledTimes(1);
    expect(write.mock.calls[0]?.[0]).toMatchObject({ action: 'logExplorer.evidenceHandoff', expectedVersion: '1', input: { id, refs: [line], add: line } });
    await waitFor(() => expect(screen.getByRole('button', { name: '근거 위치 바구니 · 2' })).toBeTruthy());
  });
  it('preselects the verified Round model beyond the first picker page and allows changing it', async () => {
    round(); roundAnswer = () => roundModelAnswer(model); mount();
    const dialog = await basketDraft();
    expect(await within(dialog).findByText('차수에 연결된 모델을 먼저 골랐습니다.')).toBeTruthy();
    expect(modelPicker(dialog).textContent).toContain('SYN-A');
    await chooseAlternative(dialog);
    expect(modelPicker(dialog).textContent).toContain('SYN-B');
  });
  it('preselects the verified Round model without waiting for handoffCheck Source resolution (C1)', async () => {
    round();
    let releaseCheck: ((value: ReturnType<typeof checkAnswer>) => void) | null = null;
    answer = () => new Promise(resolve => { releaseCheck = resolve; });
    roundAnswer = () => roundModelAnswer(model);
    mount();
    const dialog = await basketDraft();
    expect(await within(dialog).findByText('차수에 연결된 모델을 먼저 골랐습니다.')).toBeTruthy();
    expect(modelPicker(dialog).textContent).toContain('SYN-A');
    expect(within(dialog).getByLabelText('근거 위치 확인 중')).toBeTruthy();
    await waitFor(() => expect(releaseCheck).not.toBeNull());
    await act(async () => { releaseCheck!(checkAnswer()); });
    await within(dialog).findByText(/넘길 1/);
  });
  it('keeps a manual model pick when the Round answer arrives late', async () => {
    round();
    let release: ((value: ReturnType<typeof roundModelAnswer>) => void) | null = null;
    roundAnswer = () => new Promise(resolve => { release = resolve; });
    mount();
    const dialog = await basketDraft();
    await waitFor(() => expect(release).not.toBeNull());
    await chooseAlternative(dialog);
    await act(async () => { release!(roundModelAnswer(model)); });
    await within(dialog).findByText(/넘길 1/);
    expect(modelPicker(dialog).textContent).toContain('SYN-B');
  });
  it('leaves the model empty and explains an unverifiable Round model', async () => {
    round(); roundAnswer = () => roundModelAnswer(null); mount();
    const dialog = await basketDraft();
    expect(await within(dialog).findByText('차수에 연결된 모델을 확인할 수 없습니다. 모델을 골라 주세요.')).toBeTruthy();
    expect(modelPicker(dialog).textContent).toContain('모델 선택');
  });
  it('leaves the model field unchanged for standalone investigations without calling handoffRoundModel', async () => {
    roundAnswer = () => roundModelAnswer(model); mount();
    const dialog = await basketDraft();
    await within(dialog).findByText(/넘길 1/);
    expect(modelPicker(dialog).textContent).toContain('모델 선택');
    expect(within(dialog).queryByText(/차수에 연결된 모델/)).toBeNull();
    expect(read.mock.calls.some(([request]) => request.endpoint === 'logExplorer.handoffRoundModel')).toBe(false);
  });
  it.each([
    ['basket', 'permission'], ['basket', 'Scope'], ['line', 'permission'], ['line', 'Scope'],
  ] as const)('clears the open %s draft and its restricted values on %s change', async (entryPoint, change) => {
    round(); roundAnswer = () => roundModelAnswer(model);
    investigation.evidence = [entry(line)];
    const mounted = mountWithSession(<><InvestigationScreen investigation={investigation} picker={null} /><ScopeSwitch /></>);
    const switchScope = screen.getByRole('button', { name: '다른 Scope' });
    if (entryPoint === 'line') {
      const action = await lineAction() as HTMLButtonElement;
      await waitFor(() => expect(action.disabled).toBe(false));
      fireEvent.click(action);
    } else {
      await basketDraft();
    }
    const dialog = await draft();
    await within(dialog).findByText('차수에 연결된 모델을 먼저 골랐습니다.');
    fireEvent.change(within(dialog).getByLabelText(/관찰 사실/), { target: { value: '합성 제한 관찰' } });
    if (change === 'Scope') fireEvent.click(switchScope);
    else mounted.changeSession(testSession(['platform:view', menuPermission('explorer:investigate')]));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '지식 초안으로 넘기기' })).toBeNull());
    expect(screen.queryByText(/SYN-A/)).toBeNull();
    expect(screen.queryByDisplayValue('합성 제한 관찰')).toBeNull();
    expect(write).not.toHaveBeenCalled();
  });

  it('shows a model code once when code equals name in the owner picker (Lead 1)', async () => {
    const sameCodeName = { id: '40380000-0000-4000-8000-000000000099', code: 'MX-300', name: 'MX-300', vendorName: '합성', active: true };
    round();
    roundAnswer = () => roundModelAnswer(sameCodeName);
    const previous = read.getMockImplementation()!;
    read.mockImplementation(async (request, signal) => {
      if (request.endpoint === 'logExplorer.handoffModels') return ok({ rows: [sameCodeName, alternative], total: 2 });
      return previous(request, signal);
    });
    mount();
    const dialog = await basketDraft();
    await within(dialog).findByText('차수에 연결된 모델을 먼저 골랐습니다.');
    expect(modelPicker(dialog).textContent).toBe('MX-300');
    expect(modelPicker(dialog).textContent).not.toContain('MX-300 · MX-300');
    fireEvent.click(modelPicker(dialog));
    expect((await screen.findByRole('option', { name: 'MX-300' })).textContent).toBe('MX-300');
    expect((await screen.findByRole('option', { name: /SYN-B/ })).textContent).toBe('SYN-B · 합성 모델 B');
  });

  it('evicts rendered raw, surrounding and parsed values on precheck source_forbidden with stable keys and ignores late replies (C2)', async () => {
    investigation.evidence = [entry(line)];
    let recordsCall = 0;
    let releaseLateRecords: ((value: ApiResponse<unknown>) => void) | null = null;
    const previous = read.getMockImplementation()!;
    read.mockImplementation(async (request, signal) => {
      if (request.endpoint === 'logExplorer.records') {
        recordsCall += 1;
        if (recordsCall === 1) {
          return ok({ state: 'ok', reason: null, synthetic: true, label: '합성', rows: [row], nextCursor: 'page-2', partial: false, truncated: false });
        }
        return new Promise(resolve => { releaseLateRecords = resolve; });
      }
      if (request.endpoint === 'logExplorer.parsed') {
        return ok({ state: 'ok', reason: null, synthetic: true, label: '합성', extractedFields: { Equipment: 'SECRET-EQ-1' }, parserIn: 'SECRET-PARSER-IN', parserOut: 'SECRET-PARSER-OUT', truncated: false });
      }
      if (request.endpoint === 'logExplorer.window') {
        return ok({
          state: 'ok', reason: null, synthetic: true, label: '합성', truncated: false,
          rows: [
            { fileRef: 'source-b', fileOrder: 1, line: 1, text: 'RAW-SECRET-TARGET', truncated: false, timestamp: null, timeReversal: false, synthetic: true },
            { fileRef: 'source-b', fileOrder: 1, line: 2, text: 'SURROUNDING-SECRET-LINE', truncated: false, timestamp: null, timeReversal: false, synthetic: true },
          ],
        });
      }
      if (request.endpoint === 'logExplorer.handoffCheck') return ok({ state: 'source_forbidden', refs: [] });
      return previous(request, signal);
    });
    mount();
    const action = await lineAction() as HTMLButtonElement;
    await screen.findByText('RAW-SECRET-TARGET');
    expect(screen.getByText(/SURROUNDING-SECRET-LINE/)).toBeTruthy();
    expect(screen.getByText('SECRET-EQ-1')).toBeTruthy();
    expect(screen.getByText('SECRET-PARSER-IN')).toBeTruthy();
    expect(screen.getByText('SECRET-PARSER-OUT')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '다음 범위' }));
    await waitFor(() => expect(releaseLateRecords).not.toBeNull());

    fireEvent.click(action);
    const dialog = await draft();
    await within(dialog).findByText('원본 접근 권한이 없어 넘길 수 없습니다.');
    expect(within(dialog).queryByText(/넘길 \d/)).toBeNull();
    expect((within(dialog).getByRole('button', { name: '새 초안으로 넘기기' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByText('RAW-SECRET-TARGET')).toBeNull();
    expect(screen.queryByText(/SURROUNDING-SECRET-LINE/)).toBeNull();
    expect(screen.queryByText('SECRET-EQ-1')).toBeNull();
    expect(screen.queryByText('SECRET-PARSER-IN')).toBeNull();
    expect(screen.queryByText('SECRET-PARSER-OUT')).toBeNull();

    fireEvent.click(within(dialog).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '지식 초안으로 넘기기' })).toBeNull());
    expect(screen.queryByText('RAW-SECRET-TARGET')).toBeNull();
    expect(screen.queryByText(/SURROUNDING-SECRET-LINE/)).toBeNull();
    expect(screen.queryByText('SECRET-EQ-1')).toBeNull();
    expect((screen.getByRole('button', { name: '이 줄로 관찰 사실 쓰기' }) as HTMLButtonElement).disabled).toBe(true);

    expect(releaseLateRecords).not.toBeNull();
    await act(async () => {
      releaseLateRecords!({
        ...ok({
          state: 'ok', reason: null, synthetic: true, label: '합성',
          rows: [{ ...row, line: 2, text: 'LATE-RECORD-SECRET' }],
          nextCursor: null, partial: false, truncated: false,
        }),
        correlationId: 'late-precheck-records',
      });
    });
    expect(screen.queryByText('LATE-RECORD-SECRET')).toBeNull();
    expect(screen.queryByText('RAW-SECRET-TARGET')).toBeNull();
  });

  it('evicts drawer Source values and drops precheck on save refs:source_forbidden and ignores a late older Source reply (C2)', async () => {
    investigation.evidence = [entry(line)];
    let recordsCall = 0;
    let releaseLateRecords: ((value: ApiResponse<unknown>) => void) | null = null;
    const previous = read.getMockImplementation()!;
    read.mockImplementation(async (request, signal) => {
      if (request.endpoint === 'logExplorer.records') {
        recordsCall += 1;
        if (recordsCall === 1) {
          return ok({ state: 'ok', reason: null, synthetic: true, label: '합성', rows: [row], nextCursor: 'page-2', partial: false, truncated: false });
        }
        return new Promise(resolve => { releaseLateRecords = resolve; });
      }
      if (request.endpoint === 'logExplorer.window') {
        return ok({
          state: 'ok', reason: null, synthetic: true, label: '합성', truncated: false,
          rows: [
            { fileRef: 'source-b', fileOrder: 1, line: 1, text: 'RAW-SAVE-SECRET', truncated: false, timestamp: null, timeReversal: false, synthetic: true },
            { fileRef: 'source-b', fileOrder: 1, line: 2, text: 'SURROUNDING-SAVE-SECRET', truncated: false, timestamp: null, timeReversal: false, synthetic: true },
          ],
        });
      }
      if (request.endpoint === 'logExplorer.parsed') {
        return ok({ state: 'ok', reason: null, synthetic: true, label: '합성', extractedFields: { Equipment: 'PARSED-SAVE-SECRET' }, parserIn: 'IN-SAVE', parserOut: 'OUT-SAVE', truncated: false });
      }
      return previous(request, signal);
    });
    mount();
    const action = await lineAction() as HTMLButtonElement;
    await screen.findByText('RAW-SAVE-SECRET');
    await screen.findByText('PARSED-SAVE-SECRET');
    await waitFor(() => expect(action.disabled).toBe(false));

    fireEvent.click(screen.getByRole('button', { name: '다음 범위' }));
    await waitFor(() => expect(releaseLateRecords).not.toBeNull());

    fireEvent.click(action);
    const dialog = await draft();
    await within(dialog).findByText(/넘길 1 · 제외 0/);
    await chooseAlternative(dialog);
    fireEvent.change(within(dialog).getByLabelText(/제목/), { target: { value: '합성 제목' } });
    fireEvent.change(within(dialog).getByLabelText(/관찰 사실/), { target: { value: '합성 관찰' } });
    write.mockResolvedValueOnce({
      outcome: 'invalid', data: null, version: null,
      fieldErrors: [{ path: ['refs'], code: 'source_forbidden' }],
      replayed: false, correlationId: 'save-source-forbidden',
    });
    fireEvent.click(within(dialog).getByRole('button', { name: '새 초안으로 넘기기' }));
    await within(dialog).findByText('원본 접근 권한이 없어 넘길 수 없습니다.');
    expect(within(dialog).queryByText(/넘길 1/)).toBeNull();
    expect(within(dialog).queryByText(/새 초안에 근거 위치/)).toBeNull();
    expect((within(dialog).getByRole('button', { name: '새 초안으로 넘기기' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByText('RAW-SAVE-SECRET')).toBeNull();
    expect(screen.queryByText(/SURROUNDING-SAVE-SECRET/)).toBeNull();
    expect(screen.queryByText('PARSED-SAVE-SECRET')).toBeNull();

    expect(releaseLateRecords).not.toBeNull();
    await act(async () => {
      releaseLateRecords!({
        ...ok({
          state: 'ok', reason: null, synthetic: true, label: '합성',
          rows: [{ ...row, line: 2, text: 'LATE-SAVE-RECORD-SECRET' }],
          nextCursor: null, partial: false, truncated: false,
        }),
        correlationId: 'late-save-records',
      });
    });
    expect(screen.queryByText('LATE-SAVE-RECORD-SECRET')).toBeNull();
    expect(screen.queryByText('RAW-SAVE-SECRET')).toBeNull();
  });

  it.each(['window', 'parsed'] as const)(
    'ignores a late %s reply delivered after its sibling drawer read reports permission_denied (C2)',
    async delayedRead => {
      let releaseDelayed: ((value: ApiResponse<unknown>) => void) | null = null;
      const previous = read.getMockImplementation()!;
      read.mockImplementation(async (request, signal) => {
        if (request.endpoint === `logExplorer.${delayedRead}`) {
          return new Promise(resolve => { releaseDelayed = resolve; });
        }
        if (request.endpoint === 'logExplorer.window') {
          return ok({ state: 'permission_denied', reason: 'source_denied', synthetic: false, label: null, rows: [], truncated: false });
        }
        if (request.endpoint === 'logExplorer.parsed') {
          return ok({ state: 'permission_denied', reason: 'source_denied', synthetic: false, label: null, extractedFields: null, parserIn: null, parserOut: null, truncated: false });
        }
        return previous(request, signal);
      });
      mount();
      const action = await lineAction() as HTMLButtonElement;
      await waitFor(() => expect(releaseDelayed).not.toBeNull());
      await waitFor(() => expect(action.disabled).toBe(true));

      await act(async () => {
        releaseDelayed!(
          delayedRead === 'window'
            ? ok({
              state: 'ok', reason: null, synthetic: true, label: '합성', truncated: false,
              rows: [{ fileRef: 'source-b', fileOrder: 1, line: 1, text: 'LATE-WINDOW-SECRET', truncated: false, timestamp: null, timeReversal: false, synthetic: true }],
            })
            : ok({
              state: 'ok', reason: null, synthetic: true, label: '합성', truncated: false,
              extractedFields: { Equipment: 'LATE-PARSED-SECRET' }, parserIn: 'LATE-IN-SECRET', parserOut: 'LATE-OUT-SECRET',
            }),
        );
      });
      expect(screen.queryByText('LATE-WINDOW-SECRET')).toBeNull();
      expect(screen.queryByText('LATE-PARSED-SECRET')).toBeNull();
      expect(screen.queryByText('LATE-IN-SECRET')).toBeNull();
      expect(screen.queryByText('LATE-OUT-SECRET')).toBeNull();
    },
  );

  it.each(['save handoff forbidden', 'save receiver forbidden', 'precheck handoff forbidden', 'roundModel handoff forbidden'] as const)(
    'drops suggested model, selected model and precheck on %s and ignores late replies (C2)',
    async mode => {
      round();
      investigation.evidence = [entry(line)];
      let releaseCheck: ((value: ApiResponse<unknown>) => void) | null = null;
      let releaseRoundModel: ((value: ApiResponse<unknown>) => void) | null = null;
      let releaseLateModels: ((value: ApiResponse<unknown>) => void) | null = null;
      let releaseLateDrafts: ((value: ApiResponse<unknown>) => void) | null = null;
      const previous = read.getMockImplementation()!;
      read.mockImplementation(async (request, signal) => {
        if (request.endpoint === 'logExplorer.handoffCheck') {
          if (mode === 'precheck handoff forbidden' || mode === 'roundModel handoff forbidden') {
            return new Promise(resolve => { releaseCheck = resolve; });
          }
          return checkAnswer();
        }
        if (request.endpoint === 'logExplorer.handoffRoundModel') {
          if (mode === 'precheck handoff forbidden' || mode === 'roundModel handoff forbidden') {
            return new Promise(resolve => { releaseRoundModel = resolve; });
          }
          return roundModelAnswer(model);
        }
        if (request.endpoint === 'logExplorer.handoffModels') {
          if (mode === 'precheck handoff forbidden' || mode === 'roundModel handoff forbidden') {
            return new Promise(resolve => { releaseLateModels = resolve; });
          }
          const page = Number((request.params as { page: number }).page);
          if (page === 0) return ok({ rows: [alternative], total: 25 });
          return new Promise(resolve => { releaseLateModels = resolve; });
        }
        if (request.endpoint === 'logExplorer.handoffDrafts') {
          return new Promise(resolve => { releaseLateDrafts = resolve; });
        }
        return previous(request, signal);
      });
      mount();
      const dialog = await basketDraft();
      if (mode === 'precheck handoff forbidden' || mode === 'roundModel handoff forbidden') {
        await waitFor(() => {
          expect(releaseCheck).not.toBeNull();
          expect(releaseRoundModel).not.toBeNull();
          expect(releaseLateModels).not.toBeNull();
          expect(releaseLateDrafts).not.toBeNull();
        });
        await act(async () => {
          if (mode === 'precheck handoff forbidden') releaseCheck!({ ...ok(null), outcome: 'forbidden' });
          else releaseRoundModel!({ ...ok(null), outcome: 'forbidden' });
        });
        await within(dialog).findByText('이 Scope에 접근 권한이 없습니다');
        await act(async () => {
          if (mode === 'precheck handoff forbidden') releaseRoundModel!(roundModelAnswer(model));
          else releaseCheck!(checkAnswer());
          releaseLateModels!(ok({ rows: [model, alternative], total: 2 }));
          releaseLateDrafts!(ok({ rows: [{ draftId: '40380000-0000-4000-8000-000000000077', title: 'LATE-DRAFT-SECRET', ownerLabel: 'MX-100', status: 'draft', evidenceCount: 1, version: '1', updatedAt: '2026-11-08T00:00:00.000Z' }] }));
        });
        expect(within(dialog).queryByText(/SYN-A/)).toBeNull();
        expect(within(dialog).queryByText(/SYN-B/)).toBeNull();
        expect(within(dialog).queryByText(/넘길 1/)).toBeNull();
        expect(modelPicker(dialog).textContent).toContain('모델 선택');
        fireEvent.click(modelPicker(dialog));
        expect(screen.queryByRole('option', { name: /SYN-A/ })).toBeNull();
        expect(screen.queryByRole('option', { name: /SYN-B/ })).toBeNull();
        fireEvent.click(modelPicker(dialog));
        fireEvent.keyDown(within(dialog).getByRole('tab', { name: '내 초안에 덧붙이기' }), { key: 'Enter' });
        expect(within(dialog).queryByText(/LATE-DRAFT-SECRET/)).toBeNull();
        expect((within(dialog).getByRole('button', { name: '내 초안에 덧붙이기' }) as HTMLButtonElement).disabled).toBe(true);
        return;
      }

      await within(dialog).findByText('차수에 연결된 모델을 먼저 골랐습니다.');
      expect(modelPicker(dialog).textContent).toContain('SYN-A');
      await chooseAlternative(dialog);
      expect(modelPicker(dialog).textContent).toContain('SYN-B');
      await within(dialog).findByText(/넘길 1 · 제외 0/);

      // Start an explicit page-1 model read while handoffDrafts is also in flight before submitting.
      fireEvent.click(modelPicker(dialog));
      fireEvent.click(await screen.findByRole('button', { name: '모델 더 보기' }));
      await waitFor(() => {
        expect(releaseLateModels).not.toBeNull();
        expect(releaseLateDrafts).not.toBeNull();
      });
      fireEvent.click(modelPicker(dialog));

      fireEvent.change(within(dialog).getByLabelText(/제목/), { target: { value: '합성 제목' } });
      fireEvent.change(within(dialog).getByLabelText(/관찰 사실/), { target: { value: '합성 관찰' } });
      write.mockResolvedValueOnce(
        mode === 'save handoff forbidden'
          ? { outcome: 'forbidden', data: null, version: null, fieldErrors: [], replayed: false, correlationId: 'save-handoff-forbidden' }
          : { outcome: 'invalid', data: null, version: null, fieldErrors: [{ path: ['target'], code: 'forbidden' }], replayed: false, correlationId: 'save-receiver-forbidden' },
      );
      fireEvent.click(within(dialog).getByRole('button', { name: '새 초안으로 넘기기' }));
      await within(dialog).findByText('넘기기 권한이 없습니다');
      expect(within(dialog).queryByText(/넘길 1/)).toBeNull();
      expect(within(dialog).queryByText(/차수에 연결된 모델을 먼저 골랐습니다/)).toBeNull();
      expect(modelPicker(dialog).textContent).not.toContain('SYN-A');
      expect(modelPicker(dialog).textContent).not.toContain('SYN-B');
      expect(modelPicker(dialog).textContent).toContain('모델 선택');
      expect((within(dialog).getByRole('button', { name: '새 초안으로 넘기기' }) as HTMLButtonElement).disabled).toBe(true);

      await act(async () => {
        releaseLateModels!(ok({ rows: [model, alternative], total: 25 }));
        releaseLateDrafts!(ok({ rows: [{ draftId: '40380000-0000-4000-8000-000000000077', title: 'LATE-DRAFT-SECRET', ownerLabel: 'MX-100', status: 'draft', evidenceCount: 1, version: '1', updatedAt: '2026-11-08T00:00:00.000Z' }] }));
      });
      expect(within(dialog).queryByText(/넘길 1/)).toBeNull();
      expect(modelPicker(dialog).textContent).not.toContain('SYN-A');
      expect(modelPicker(dialog).textContent).not.toContain('SYN-B');
      fireEvent.click(modelPicker(dialog));
      expect(screen.queryByRole('option', { name: /SYN-A/ })).toBeNull();
      expect(screen.queryByRole('option', { name: /SYN-B/ })).toBeNull();
      fireEvent.click(modelPicker(dialog));
      fireEvent.keyDown(within(dialog).getByRole('tab', { name: '내 초안에 덧붙이기' }), { key: 'Enter' });
      expect(within(dialog).queryByText(/LATE-DRAFT-SECRET/)).toBeNull();
    },
  );

  it.each(['save handoff forbidden', 'save receiver forbidden'] as const)(
    'ignores a late handoffRoundModel reply arriving after %s (C2)',
    async mode => {
      round();
      investigation.evidence = [entry(line)];
      let releaseLateRoundModel: ((value: ReturnType<typeof roundModelAnswer>) => void) | null = null;
      roundAnswer = () => new Promise(resolve => { releaseLateRoundModel = resolve; });
      mount();
      const dialog = await basketDraft();
      await waitFor(() => expect(releaseLateRoundModel).not.toBeNull());
      await chooseAlternative(dialog);
      await within(dialog).findByText(/넘길 1 · 제외 0/);
      fireEvent.change(within(dialog).getByLabelText(/제목/), { target: { value: '합성 제목' } });
      fireEvent.change(within(dialog).getByLabelText(/관찰 사실/), { target: { value: '합성 관찰' } });
      write.mockResolvedValueOnce(
        mode === 'save handoff forbidden'
          ? { outcome: 'forbidden', data: null, version: null, fieldErrors: [], replayed: false, correlationId: 'save-handoff-forbidden-rm' }
          : { outcome: 'invalid', data: null, version: null, fieldErrors: [{ path: ['target'], code: 'forbidden' }], replayed: false, correlationId: 'save-receiver-forbidden-rm' },
      );
      fireEvent.click(within(dialog).getByRole('button', { name: '새 초안으로 넘기기' }));
      await within(dialog).findByText('넘기기 권한이 없습니다');
      await act(async () => { releaseLateRoundModel!(roundModelAnswer(model)); });
      expect(within(dialog).queryByText(/차수에 연결된 모델/)).toBeNull();
      expect(modelPicker(dialog).textContent).not.toContain('SYN-A');
      expect(modelPicker(dialog).textContent).toContain('모델 선택');
    },
  );

  it.each(['committed', 'refused'] as const)('leaving during a pending fresh-line save reflects the basket state when returning (%s) (#4038 b)', async outcome => {
    function LeaveProbe() {
      const request = useLeaveRequest();
      return request?.via === 'history'
        ? <button type="button" data-testid="leave-pending-save" onClick={request.confirm}>변경 버리고 이동</button>
        : null;
    }
    let releaseSave: ((value: Awaited<ReturnType<PlatformAdapter['menuAction']>>) => void) | null = null;
    write.mockImplementationOnce(() => new Promise(resolve => { releaseSave = resolve; }));
    const { dialog } = await openLineDraft(<><LogExplorer params={{}} /><LeaveProbe /></>);
    await chooseAlternative(dialog);
    fireEvent.change(within(dialog).getByLabelText(/제목/), { target: { value: '합성 제목' } });
    fireEvent.change(within(dialog).getByLabelText(/관찰 사실/), { target: { value: '합성 관찰' } });
    const submit = within(dialog).getByRole('button', { name: '새 초안으로 넘기기' }) as HTMLButtonElement;
    await waitFor(() => expect(submit.disabled).toBe(false));
    fireEvent.click(submit);
    await waitFor(() => expect(releaseSave).not.toBeNull());

    window.history.back();
    fireEvent.click(await screen.findByTestId('leave-pending-save'));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '지식 초안으로 넘기기' })).toBeNull());

    await act(async () => {
      if (outcome === 'committed') {
        investigation = { ...investigation, version: '2', evidence: [entry(line)] };
        releaseSave!({ outcome: 'ok', data: { targetKind: 'knowledgeDraft', targetId: 'd-pending', handedOff: 1, draftVersion: '1' }, version: '2', fieldErrors: [], replayed: false, correlationId: 'pending-ok' });
      } else {
        releaseSave!({ outcome: 'invalid', data: null, version: null, fieldErrors: [{ path: ['refs', '0'], code: 'unresolved' }], replayed: false, correlationId: 'pending-refused' });
      }
    });

    const expectedCount = outcome === 'committed' ? 1 : 0;
    await waitFor(() => expect(screen.getByRole('button', { name: `근거 위치 바구니 · ${expectedCount}` })).toBeTruthy());
    expect(write).toHaveBeenCalledTimes(1);
  });

  it('allows closing a fresh-line dialog after an unknown save without sending any remove (#4038 b)', async () => {
    const { dialog } = await openLineDraft();
    await chooseAlternative(dialog);
    fireEvent.change(within(dialog).getByLabelText(/제목/), { target: { value: '합성 제목' } });
    fireEvent.change(within(dialog).getByLabelText(/관찰 사실/), { target: { value: '합성 관찰' } });
    write.mockResolvedValueOnce({ outcome: 'unknown', data: null, version: null, fieldErrors: [], replayed: false, correlationId: 'save-unknown' });
    fireEvent.click(within(dialog).getByRole('button', { name: '새 초안으로 넘기기' }));
    await within(dialog).findByRole('button', { name: '같은 요청 다시 시도' });
    const cancel = within(dialog).getByRole('button', { name: '취소' }) as HTMLButtonElement;
    expect(cancel.disabled).toBe(false);
    fireEvent.click(cancel);
    const confirm = await screen.findByRole('alertdialog', { name: '작성 중인 내용이 사라집니다. 닫을까요?' });
    expect(within(confirm).getByText('저장됐는지 확인하지 못했습니다. 초안 목록에서 확인한 뒤 다시 저장하세요')).toBeTruthy();
    fireEvent.click(within(confirm).getByRole('button', { name: '닫기' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '지식 초안으로 넘기기' })).toBeNull());
    expect(write).toHaveBeenCalledTimes(1);
  });

  it('retries the original fresh-line save after the basket advances (C8, C11)', async () => {
    const { dialog } = await openLineDraft();
    await chooseAlternative(dialog);
    fireEvent.change(within(dialog).getByLabelText(/제목/), { target: { value: '합성 제목' } });
    fireEvent.change(within(dialog).getByLabelText(/관찰 사실/), { target: { value: '합성 관찰' } });
    const submit = within(dialog).getByRole('button', { name: '새 초안으로 넘기기' }) as HTMLButtonElement;
    await waitFor(() => expect(submit.disabled).toBe(false));
    write.mockImplementationOnce(async () => {
      investigation = { ...investigation, version: '2', evidence: [entry(line)] };
      return { outcome: 'unknown', data: null, version: null, fieldErrors: [], replayed: false, correlationId: 'save-unknown' };
    });
    fireEvent.click(submit);
    const retry = await within(dialog).findByRole('button', { name: '같은 요청 다시 시도' });
    await waitFor(() => expect(screen.getByRole('button', { name: '근거 위치 바구니 · 1', hidden: true })).toBeTruthy());
    write.mockResolvedValueOnce({ outcome: 'ok', data: { targetKind: 'knowledgeDraft', targetId: 'same-draft', handedOff: 1, draftVersion: '1' }, version: '2', fieldErrors: [], replayed: true, correlationId: 'save-replayed' });
    fireEvent.click(retry);
    await screen.findByText('새 초안에 1개 넘김');
    expect(write).toHaveBeenCalledTimes(2);
    expect(write.mock.calls[1]?.[0]).toEqual(write.mock.calls[0]?.[0]);
  });

  it.each(['before', 'after'] as const)('refetches on reopen when the pre-commit refresh finishes %s reopening (C8)', async refreshFinishes => {
    const { action, dialog } = await openLineDraft();
    await chooseAlternative(dialog);
    fireEvent.change(within(dialog).getByLabelText(/제목/), { target: { value: '합성 제목' } });
    fireEvent.change(within(dialog).getByLabelText(/관찰 사실/), { target: { value: '합성 관찰' } });
    write.mockResolvedValueOnce({ outcome: 'unknown', data: null, version: null, fieldErrors: [], replayed: false, correlationId: 'save-unknown' });
    const previousRead = read.getMockImplementation()!;
    let releaseRefresh: (() => void) | undefined;
    read.mockImplementation(async (request, signal) => {
      if (request.endpoint !== 'logExplorer.investigationDetail' || releaseRefresh) return previousRead(request, signal);
      const preCommit = await previousRead(request, signal);
      return new Promise(resolve => { releaseRefresh = () => resolve(preCommit); });
    });
    fireEvent.click(within(dialog).getByRole('button', { name: '새 초안으로 넘기기' }));
    await within(dialog).findByRole('button', { name: '같은 요청 다시 시도' });
    await waitFor(() => expect(releaseRefresh).toBeDefined());
    fireEvent.click(within(dialog).getByRole('button', { name: '취소' }));
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '닫기' }));
    await waitFor(() => expect(screen.getByRole('button', { name: '근거 위치 바구니 · 0' })).toBeTruthy());
    if (refreshFinishes === 'before') await act(async () => releaseRefresh!());

    investigation = { ...investigation, version: '2', evidence: [entry(line)] };
    fireEvent.click(action);
    const reopened = await draft();
    if (refreshFinishes === 'after') await act(async () => releaseRefresh!());
    await waitFor(() => expect(screen.getByRole('button', { name: '근거 위치 바구니 · 1', hidden: true })).toBeTruthy());
    expect(within(reopened).queryByText('저장하면 이 줄도 근거 위치 바구니에 담깁니다.')).toBeNull();
    expect(write).toHaveBeenCalledTimes(1);
  });

  it('rechecks a new basket snapshot while keeping the in-progress text (C11)', async () => {
    function RefreshDetail() {
      const detail = useMenuQuery(investigationDetailEndpoint, { investigationId: id });
      return <button onClick={detail.refetch}>조사 갱신</button>;
    }
    const { dialog } = await openLineDraft(<><LogExplorer params={{}} /><RefreshDetail /></>);
    await chooseAlternative(dialog);
    const title = within(dialog).getByLabelText(/제목/);
    const observation = within(dialog).getByLabelText(/관찰 사실/);
    fireEvent.change(title, { target: { value: '합성 제목' } });
    fireEvent.change(observation, { target: { value: '합성 관찰' } });
    const submit = within(dialog).getByRole('button', { name: '새 초안으로 넘기기' }) as HTMLButtonElement;
    await waitFor(() => expect(submit.disabled).toBe(false));

    let releaseCheck: ((value: ReturnType<typeof checkAnswer>) => void) | undefined;
    answer = () => new Promise(resolve => { releaseCheck = resolve; });
    investigation = { ...investigation, version: '2', evidence: [entry(line)] };
    fireEvent.click(screen.getByText('조사 갱신'));
    await waitFor(() => expect(releaseCheck).toBeDefined());
    expect(submit.disabled).toBe(true);
    expect(observation).toHaveProperty('value', '합성 관찰');
    expect(title).toHaveProperty('value', '합성 제목');
    await act(async () => releaseCheck!(checkAnswer(line)));
    await waitFor(() => expect(submit.disabled).toBe(false));
    fireEvent.click(submit);
    await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    expect(write.mock.calls[0]?.[0]).toMatchObject({ expectedVersion: '2', input: { refs: [line], target: { title: '합성 제목', observation: '합성 관찰' } } });
    expect(write.mock.calls[0]?.[0].input).not.toHaveProperty('add');
  });

  it.each(['error', 'timeout'] as const)('keeps line-draft text on detail %s and submits only after the recovered basket is checked (C11)', async outcome => {
    mount();
    const action = await lineAction() as HTMLButtonElement;
    await waitFor(() => expect(action.disabled).toBe(false));
    const complete = deferDetailRead();
    fireEvent.click(action);
    const dialog = await draft();
    await chooseAlternative(dialog);
    const title = within(dialog).getByLabelText(/제목/);
    const observation = within(dialog).getByLabelText(/관찰 사실/);
    fireEvent.change(title, { target: { value: '합성 제목' } });
    fireEvent.change(observation, { target: { value: '합성 관찰' } });
    const submit = within(dialog).getByRole('button', { name: '새 초안으로 넘기기' }) as HTMLButtonElement;

    await complete(outcome === 'timeout' ? { ...ok(null), outcome } : detailFailure);
    const retry = await detailRetry(within(dialog));
    expect(title).toHaveProperty('value', '합성 제목');
    expect(observation).toHaveProperty('value', '합성 관찰');
    expect(submit.disabled).toBe(true);
    fireEvent.submit(submit.form!);
    expect(write).not.toHaveBeenCalled();

    let releaseCheck: ((value: ReturnType<typeof checkAnswer>) => void) | undefined;
    answer = () => new Promise(resolve => { releaseCheck = resolve; });
    investigation = { ...investigation, version: '2', evidence: [entry(line)] };
    fireEvent.click(retry);
    await waitFor(() => expect(releaseCheck).toBeDefined());
    expect(submit.disabled).toBe(true);
    await act(async () => releaseCheck!(checkAnswer(line)));
    await waitFor(() => expect(submit.disabled).toBe(false));
    fireEvent.click(submit);
    await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    expect(write.mock.calls[0]?.[0]).toMatchObject({ expectedVersion: '2', input: { refs: [line], target: { title: '합성 제목', observation: '합성 관찰' } } });
    expect(write.mock.calls[0]?.[0].input).not.toHaveProperty('add');
  });

  it.each(['forbidden', 'missing', 'permanent error', 'Scope', 'user', 'session', 'investigation'] as const)(
    'clears the retained draft immediately on %s (C11)', async boundary => {
      const otherId = '14730000-0000-4000-8000-000000000002';
      function SwitchInvestigation() {
        const [selected, setSelected] = useState(id);
        return <><LogExplorer params={{ investigationId: selected }} /><button onClick={() => setSelected(otherId)}>다른 조사</button></>;
      }
      const mounted = mountWithSession(<><SwitchInvestigation /><DetailRefreshProbe /><ScopeSwitch /></>);
      const action = await lineAction() as HTMLButtonElement;
      await waitFor(() => expect(action.disabled).toBe(false));
      const complete = deferDetailRead();
      fireEvent.click(action);
      const dialog = await draft();
      fireEvent.change(within(dialog).getByLabelText(/관찰 사실/), { target: { value: '비공개 관찰' } });
      await complete(detailFailure);
      const retry = await detailRetry(within(dialog));

      if (boundary === 'Scope') fireEvent.click(screen.getByText('다른 Scope'));
      else if (boundary === 'investigation') fireEvent.click(screen.getByText('다른 조사'));
      else if (boundary === 'user' || boundary === 'session') {
        mounted.changeSession(testSession(['platform:view', menuPermission('explorer:investigate'), menuPermission('explorer:handoff')], { user: { id: boundary === 'user' ? 'u2' : 'u1' } }));
      } else {
        const finishRetry = deferDetailRead();
        fireEvent.click(retry);
        let refusal = ok(null);
        if (boundary === 'forbidden') refusal = { ...refusal, outcome: 'forbidden' };
        if (boundary === 'permanent error') refusal = { ...refusal, outcome: 'error' };
        await finishRetry(refusal);
      }
      await waitFor(() => expect(screen.queryByDisplayValue('비공개 관찰')).toBeNull());
      expect(screen.queryByRole('dialog', { name: '지식 초안으로 넘기기' })).toBeNull();
      expect(screen.queryByText('조사를 다시 불러오면 저장할 수 있습니다.')).toBeNull();
      expect(write).not.toHaveBeenCalled();
    },
  );

  it('keeps basket handoff text and uses the recovered pointers and version (C11)', async () => {
    mount(<><LogExplorer params={{}} /><DetailRefreshProbe /></>);
    const dialog = await basketDraft();
    await chooseAlternative(dialog);
    const title = within(dialog).getByLabelText(/제목/);
    const observation = within(dialog).getByLabelText(/관찰 사실/);
    fireEvent.change(title, { target: { value: '바구니 제목' } });
    fireEvent.change(observation, { target: { value: '바구니 관찰' } });
    const submit = within(dialog).getByRole('button', { name: '새 초안으로 넘기기' }) as HTMLButtonElement;
    await waitFor(() => expect(submit.disabled).toBe(false));
    const complete = deferDetailRead();
    fireEvent.click(screen.getByText('조사 재조회'));
    await complete(detailFailure);
    const retry = await detailRetry(within(dialog));
    expect(title).toHaveProperty('value', '바구니 제목');
    expect(observation).toHaveProperty('value', '바구니 관찰');
    expect(submit.disabled).toBe(true);
    const replacement = { ...line, line: 2 };
    investigation = { ...investigation, version: '2', evidence: [entry(replacement)] };
    fireEvent.click(retry);
    await waitFor(() => expect(submit.disabled).toBe(false));
    fireEvent.click(submit);
    await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    expect(write.mock.calls[0]?.[0]).toMatchObject({ expectedVersion: '2', input: { refs: [replacement], target: { title: '바구니 제목', observation: '바구니 관찰' } } });
  });

  it('keeps the basket draft text and append target when recovery blocks handoff (C11)', async () => {
    const readBefore = read.getMockImplementation()!;
    read.mockImplementation((request, signal) => request.endpoint === 'logExplorer.handoffDrafts'
      ? Promise.resolve(ok({ rows: [{ draftId: model.id, title: '내 합성 초안', ownerLabel: model.code, status: 'draft', evidenceCount: 1, version: '1', updatedAt: investigation.updatedAt }] }))
      : readBefore(request, signal));
    mount(<><LogExplorer params={{}} /><DetailRefreshProbe /></>);
    const dialog = await basketDraft();
    const panel = within(dialog);
    const title = panel.getByLabelText(/제목/);
    const observation = panel.getByLabelText(/관찰 사실/);
    fireEvent.change(title, { target: { value: '바구니 제목' } });
    fireEvent.change(observation, { target: { value: '바구니 관찰' } });
    const append = '내 초안에 덧붙이기';
    fireEvent.keyDown(panel.getByRole('tab', { name: append }), { key: 'Enter' });
    const radio = await panel.findByRole('radio', { name: /내 합성 초안/ });
    fireEvent.click(radio);
    const submit = panel.getByRole('button', { name: append }) as HTMLButtonElement;
    await waitFor(() => expect(submit.disabled).toBe(false));

    for (const recovered of [
      { status: 'open', evidence: [], reason: '담은 근거 위치 없음' },
      { status: 'archived', evidence: [entry(line)], reason: '열린 조사만' },
    ] as const) {
      const complete = deferDetailRead();
      fireEvent.click(screen.getByText('조사 재조회'));
      await complete(detailFailure);
      investigation = { ...investigation, status: recovered.status, evidence: [...recovered.evidence], version: recovered.status === 'open' ? '2' : '3' };
      fireEvent.click(await detailRetry(panel));
      expect(await panel.findByText(recovered.reason)).toBeTruthy();
      expect(await draft()).toBe(dialog);
      expect(panel.getByLabelText(/제목/)).toBe(title);
      expect(title).toHaveProperty('value', '바구니 제목');
      expect(observation).toHaveProperty('value', '바구니 관찰');
      expect(radio.getAttribute('aria-checked')).toBe('true');
      expect(submit.disabled).toBe(true);
      fireEvent.submit(submit.form!);
      expect(write).not.toHaveBeenCalled();
    }
  });

  it('keeps a held-line draft but blocks save when the recovered investigation was archived (C11)', async () => {
    investigation.evidence = [entry(line)];
    const { dialog } = await openLineDraft(<><LogExplorer params={{}} /><DetailRefreshProbe /></>);
    await chooseAlternative(dialog);
    fireEvent.change(within(dialog).getByLabelText(/제목/), { target: { value: '합성 제목' } });
    fireEvent.change(within(dialog).getByLabelText(/관찰 사실/), { target: { value: '합성 관찰' } });
    const submit = within(dialog).getByRole('button', { name: '새 초안으로 넘기기' }) as HTMLButtonElement;
    await waitFor(() => expect(submit.disabled).toBe(false));
    const complete = deferDetailRead();
    fireEvent.click(screen.getByText('조사 재조회'));
    await complete(detailFailure);
    const retry = await detailRetry(within(dialog));
    investigation = { ...investigation, version: '2', status: 'archived' };
    fireEvent.click(retry);
    await waitFor(() => expect(within(dialog).queryByRole('button', { name: '다시 시도' })).toBeNull());
    expect(within(dialog).getByLabelText(/관찰 사실/)).toHaveProperty('value', '합성 관찰');
    expect(await within(dialog).findByText('열린 조사만')).toBeTruthy();
    expect(submit.disabled).toBe(true);
    fireEvent.submit(submit.form!);
    expect(write).not.toHaveBeenCalled();
  });

  it('keeps the pending Round handoff and confirms against the recovered basket (C11)', async () => {
    round();
    investigation.evidence = [entry(line)];
    mount(<><LogExplorer params={{}} /><DetailRefreshProbe /></>);
    fireEvent.click(await screen.findByRole('button', { name: /근거 위치 바구니 ·/ }));
    fireEvent.keyDown(await screen.findByRole('button', { name: '넘기기' }), { key: 'Enter' });
    fireEvent.keyDown(await screen.findByRole('menuitem', { name: '차수' }), { key: 'Enter' });
    const dialog = await screen.findByRole('alertdialog');
    const submit = within(dialog).getByRole('button', { name: '참조 전달' }) as HTMLButtonElement;
    const complete = deferDetailRead();
    fireEvent.click(screen.getByText('조사 재조회'));
    await complete(detailFailure);
    const retry = await detailRetry(within(dialog));
    expect(submit.disabled).toBe(true);
    const replacement = { ...line, line: 2 };
    investigation = { ...investigation, version: '2', evidence: [entry(replacement)] };
    fireEvent.click(retry);
    await waitFor(() => expect(submit.disabled).toBe(false));
    fireEvent.click(submit);
    await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    expect(write.mock.calls[0]?.[0]).toMatchObject({ expectedVersion: '2', input: { refs: [replacement] } });
  });

  it('keeps the create investigation form and pauses create until retry succeeds (C11)', async () => {
    mount(<><LogExplorer params={{}} /><DetailRefreshProbe /></>);
    await screen.findByRole('button', { name: /근거 위치 바구니 ·/ });
    fireEvent.click(screen.getByRole('button', { name: '조사 만들기' }));
    const dialog = await screen.findByRole('dialog', { name: '조사 만들기' });
    const fields = ['조사 이름', 'Source 소유자', /파일 참조/] as const;
    const values = ['새 조사', 'synthetic-ok', `source-b	${'b'.repeat(64)}`];
    fields.forEach((label, index) => fireEvent.change(within(dialog).getByLabelText(label), { target: { value: values[index] } }));
    const submit = within(dialog).getByRole('button', { name: '조사 만들기' }) as HTMLButtonElement;
    const complete = deferDetailRead();
    fireEvent.click(screen.getByText('조사 재조회'));
    await complete(detailFailure);
    const retry = await detailRetry(within(dialog));
    fields.forEach((label, index) => expect(within(dialog).getByLabelText(label)).toHaveProperty('value', values[index]));
    expect(submit.disabled).toBe(true);
    fireEvent.click(retry);
    await waitFor(() => expect(submit.disabled).toBe(false));
    fireEvent.click(submit);
    await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    expect(write.mock.calls[0]?.[0]).toMatchObject({ input: { title: '새 조사', sampleSet: set } });
  });

  it('keeps typed conditions and summary search and saves against the recovered version (C11)', async () => {
    mount(<><LogExplorer params={{}} /><DetailRefreshProbe /></>);
    const search = await screen.findByPlaceholderText('요약 검색');
    fireEvent.change(search, { target: { value: '검색어' } });
    fireEvent.keyDown(search, { key: 'Enter' });
    await openFilters();
    const filter = await screen.findByTestId('module');
    fireEvent.change(filter, { target: { value: 'Parser' } });
    const complete = deferDetailRead();
    fireEvent.click(screen.getByText('조사 재조회'));
    await complete(detailFailure);
    const retry = await detailRetry();
    expect(screen.getByPlaceholderText('요약 검색')).toHaveProperty('value', '검색어');
    await openFilters();
    expect(screen.getByTestId('module')).toHaveProperty('value', 'Parser');
    expect(screen.getByRole('button', { name: '조건 저장' })).toHaveProperty('disabled', true);
    investigation = { ...investigation, version: '2' };
    fireEvent.click(retry);
    await openFilters();
    const apply = screen.getByRole('button', { name: '적용' });
    await waitFor(() => expect(apply).toHaveProperty('disabled', false));
    fireEvent.click(apply);
    await openFilters();
    const submit = screen.getByRole('button', { name: '조건 저장' });
    await waitFor(() => expect(submit).toHaveProperty('disabled', false));
    fireEvent.click(submit);
    await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    expect(write.mock.calls[0]?.[0]).toMatchObject({ expectedVersion: '2', input: { filters: { module: 'Parser', text: '검색어' } } });
  });

  it('keeps unapplied edits when the successful retry returns different saved conditions (C11)', async () => {
    mount(<><LogExplorer params={{}} /><DetailRefreshProbe /></>);
    const search = await screen.findByPlaceholderText('요약 검색');
    fireEvent.change(search, { target: { value: '아직 적용하지 않은 검색어' } });
    await openFilters();
    fireEvent.change(await screen.findByTestId('module'), { target: { value: 'Parser' } });
    const complete = deferDetailRead();
    fireEvent.click(screen.getByText('조사 재조회'));
    await complete(detailFailure);

    investigation = { ...investigation, version: '2', filters: { event: 'start' } };
    fireEvent.click(await detailRetry());
    await waitFor(() => expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull());
    expect(screen.getByPlaceholderText('요약 검색')).toHaveProperty('value', '아직 적용하지 않은 검색어');
    await openFilters();
    expect(screen.getByTestId('module')).toHaveProperty('value', 'Parser');
    expect(screen.getByTestId('event')).toHaveProperty('value', 'start');
  });

  it('blocks reset and condition changes while a saved-conditions refresh has failed (C12)', async () => {
    mount();
    await openFilters();
    fireEvent.change(await screen.findByTestId('module'), { target: { value: 'Parser' } });
    fireEvent.click(screen.getByRole('button', { name: '적용' }));
    await openFilters();
    const save = screen.getByRole('button', { name: '조건 저장' });
    write.mockImplementationOnce(async () => {
      investigation = { ...investigation, version: '2', filters: { module: 'Parser' } };
      return { outcome: 'ok', data: { version: '2' }, version: '2', fieldErrors: [], replayed: false, correlationId: 'test' };
    });
    const complete = deferDetailRead();
    fireEvent.click(save);
    await complete(detailFailure);
    const retry = await detailRetry();

    const reset = screen.getByRole('button', { name: '초기화' });
    const filter = screen.getByTestId('module');
    const search = screen.getByPlaceholderText('요약 검색');
    expect(save.matches(':disabled')).toBe(true);
    expect(reset.matches(':disabled')).toBe(true);
    expect(filter.matches(':disabled')).toBe(true);
    expect(search.matches(':disabled')).toBe(true);
    fireEvent.click(reset);
    expect(filter).toHaveProperty('value', 'Parser');
    expect(new URLSearchParams(window.location.search).get('module')).toBe('Parser');

    fireEvent.click(retry);
    await openFilters();
    await waitFor(() => expect(reset.matches(':disabled')).toBe(false));
    expect(filter).toHaveProperty('value', 'Parser');
    expect(save.matches(':disabled')).toBe(false);
    expect(search.matches(':disabled')).toBe(false);
    expect(write).toHaveBeenCalledTimes(1);
  });

  it.each(['success', 'transient failure'] as const)('blocks Reset during a saved-conditions refresh before %s (C12)', async outcome => {
    mount();
    const trigger = await screen.findByRole('button', { name: /조회 조건/ });
    await openFilters();
    fireEvent.change(await screen.findByTestId('module'), { target: { value: 'Parser' } });
    fireEvent.click(screen.getByRole('button', { name: '적용' }));
    await openFilters();
    const save = screen.getByRole('button', { name: '조건 저장' });
    const reset = screen.getByRole('button', { name: '초기화' });
    const filter = screen.getByTestId('module');
    const search = await screen.findByPlaceholderText('요약 검색');
    write.mockImplementationOnce(async () => {
      investigation = { ...investigation, version: '2', filters: { module: 'Parser' } };
      return { outcome: 'ok', data: { version: '2' }, version: '2', fieldErrors: [], replayed: false, correlationId: 'test' };
    });
    const complete = deferDetailRead();
    fireEvent.click(save);
    await screen.findByText('조회 조건을 저장했습니다.');
    await waitFor(() => expect(nextDetailRead).toBeUndefined());

    const controlsWereDisabled = [save, reset, filter, search].map(control => control.matches(':disabled'));
    fireEvent.click(reset);
    const appliedDuringRefresh = trigger.textContent;
    const moduleDuringRefresh = new URLSearchParams(window.location.search).get('module');

    if (outcome === 'transient failure') {
      await complete(detailFailure);
      const retry = await detailRetry();
      const finishRetry = deferDetailRead();
      fireEvent.click(retry);
      await finishRetry(ok(investigation));
    } else {
      await complete(ok(investigation));
    }
    await openFilters();
    const recoveredSave = screen.getByRole('button', { name: '조건 저장' });
    await waitFor(() => expect(recoveredSave.matches(':disabled')).toBe(false));
    expect(trigger.textContent).toContain('Parser');
    expect(screen.getByTestId('module')).toHaveProperty('value', 'Parser');
    expect(screen.getByRole('button', { name: '초기화' }).matches(':disabled')).toBe(false);
    expect(screen.getByTestId('module').matches(':disabled')).toBe(false);
    expect(screen.getByPlaceholderText('요약 검색').matches(':disabled')).toBe(false);
    fireEvent.click(recoveredSave);
    await waitFor(() => expect(write).toHaveBeenCalledTimes(2));
    expect(write.mock.calls[1]?.[0]).toMatchObject({ expectedVersion: '2', input: { filters: { module: 'Parser' } } });
    expect(appliedDuringRefresh).toBe(trigger.textContent);
    expect(moduleDuringRefresh).toBe('Parser');
    expect(new URLSearchParams(window.location.search).get('module')).toBe('Parser');
    expect(controlsWereDisabled).toEqual([true, true, true, true]);
  });

  it('keeps typed conditions and restores popover interaction after a successful detail refresh (C12)', async () => {
    mount(<><LogExplorer params={{}} /><DetailRefreshProbe /></>);
    const search = await screen.findByPlaceholderText('요약 검색');
    fireEvent.change(search, { target: { value: '검색어' } });
    const trigger = screen.getByRole('button', { name: /조회 조건/ });
    await openFilters();
    const firstField = screen.getByLabelText('로그 타입');
    expect(document.activeElement).toBe(firstField);
    const filter = screen.getByTestId('module');
    fireEvent.change(filter, { target: { value: 'Parser' } });
    const apply = screen.getByRole('button', { name: '적용' });

    const complete = deferDetailRead();
    fireEvent.click(screen.getByText('조사 재조회'));
    await waitFor(() => expect(nextDetailRead).toBeUndefined());
    fireEvent.keyDown(filter, { key: 'Enter' });
    fireEvent.keyDown(search, { key: 'Enter' });
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(trigger.textContent).toContain('적용 조건 없음');
    expect(apply.matches(':disabled')).toBe(true);

    await complete(ok(investigation));
    await waitFor(() => expect(apply.matches(':disabled')).toBe(false));
    expect(screen.getByTestId('module')).toBe(filter);
    expect(filter).toHaveProperty('value', 'Parser');
    expect(search).toHaveProperty('value', '검색어');
    act(() => filter.focus());
    expect(document.activeElement).toBe(filter);
    fireEvent.keyDown(filter, { key: 'Escape' });
    await waitFor(() => expect(document.activeElement).toBe(trigger));
    await openFilters();
    expect(document.activeElement).toBe(screen.getByLabelText('로그 타입'));
    fireEvent.keyDown(screen.getByTestId('module'), { key: 'Enter' });
    expect(trigger.textContent).toContain('Module Parser');
  });

  it.each(['add', 'remove'] as const)('blocks evidence %s during failure and uses the recovered investigation (C11)', async operation => {
    const adding = operation === 'add';
    if (!adding) investigation.evidence = [entry(line)];
    mount(<><LogExplorer params={{}} /><DetailRefreshProbe /></>);
    const open = adding ? 'source-b:1 상세' : '근거 위치 바구니 · 1';
    fireEvent.click(await screen.findByRole('button', { name: open }));
    const name = adding ? '근거 위치 담기' : '빼기';
    const control = await screen.findByRole('button', { name });
    await waitFor(() => expect(control).toHaveProperty('disabled', false));
    const complete = deferDetailRead();
    fireEvent.click(screen.getByText('조사 재조회'));
    await complete(detailFailure);
    const retry = await detailRetry();
    expect(control).toHaveProperty('disabled', true);
    fireEvent.click(control);
    expect(write).not.toHaveBeenCalled();
    investigation = { ...investigation, version: '2' };
    fireEvent.click(retry);
    await waitFor(() => expect(control).toHaveProperty('disabled', false));
    fireEvent.click(control);
    await waitFor(() => expect(write).toHaveBeenCalledWith(expect.objectContaining({
      action: adding ? 'logExplorer.evidenceAdd' : 'logExplorer.evidenceRemove', expectedVersion: '2',
    })));
  });

  it('never restores a missing investigation when the next attempt fails transiently (C11)', async () => {
    mount(<><LogExplorer params={{}} /><DetailRefreshProbe /></>);
    await screen.findByRole('button', { name: '근거 위치 바구니 · 0' });
    const missing = deferDetailRead();
    fireEvent.click(screen.getByText('조사 재조회'));
    await missing(ok(null));
    await screen.findByText('조사를 찾을 수 없습니다.');
    const fail = deferDetailRead();
    fireEvent.click(screen.getByText('조사 재조회'));
    await fail(detailFailure);
    await detailRetry();
    expect(screen.queryByRole('button', { name: '근거 위치 바구니 · 0' })).toBeNull();
    expect(screen.queryByText('조사를 다시 불러오면 저장할 수 있습니다.')).toBeNull();
  });

  it('keeps the export range and format during a failed detail re-read (C11)', async () => {
    const scrollIntoView = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView');
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() });
    onTestFinished(() => {
      if (scrollIntoView) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', scrollIntoView);
      else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
    });
    mount(<><LogExplorer params={{}} /><DetailRefreshProbe /></>);
    await screen.findByRole('table', { name: '원본 이벤트 목록' });
    fireEvent.click(screen.getByRole('button', { name: '더보기' }));
    fireEvent.click(await screen.findByRole('button', { name: '현재 범위 내보내기…' }));
    const dialog = await screen.findByRole('dialog', { name: '현재 범위 내보내기' });
    fireEvent.change(within(dialog).getByLabelText('파일 순서 → 줄 번호 기준 첫 N행'), { target: { value: '321' } });
    fireEvent.click(within(dialog).getByRole('combobox'));
    fireEvent.click(await screen.findByRole('option', { name: 'JSONL' }));
    const complete = deferDetailRead();
    fireEvent.click(screen.getByText('조사 재조회'));
    await complete(detailFailure);
    fireEvent.click(await detailRetry(within(dialog)));
    await waitFor(() => expect(within(dialog).queryByRole('button', { name: '다시 시도' })).toBeNull());
    expect(within(dialog).getByLabelText('파일 순서 → 줄 번호 기준 첫 N행')).toHaveProperty('value', '321');
    expect(within(dialog).getByRole('combobox').textContent).toContain('JSONL');
  });

  it('uses the shared evidence capacity for basket counter and full-basket direct action block (C5)', async () => {
    investigation.evidence = Array.from({ length: 100 }, (_, i) => entry({ ...line, line: i + 2 }));
    mount();
    const action = await lineAction() as HTMLButtonElement;
    await waitFor(() => expect(screen.getByText('근거 위치 바구니가 가득 찼습니다.')).toBeTruthy());
    expect(action.disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: '근거 위치 바구니 · 100' }));
    expect(await screen.findByText('담은 근거 위치 100/100')).toBeTruthy();
  });

  it.each(['fresh', 'held'] as const)(
    'returns focus to «이 줄로 관찰 사실 쓰기» on cancel and uses the standard dirty-close copy (%s) (#4038 b)',
    async kind => {
      if (kind === 'held') investigation.evidence = [entry(line)];
      mount();
      const action = await lineAction() as HTMLButtonElement;
      await waitFor(() => expect(action.disabled).toBe(false));
      action.focus();
      expect(document.activeElement).toBe(action);
      fireEvent.click(action);
      const dialog = await draft();
      await waitFor(() => expect(document.activeElement).toBe(within(dialog).getByLabelText(/관찰 사실/)));
      fireEvent.change(within(dialog).getByLabelText(/관찰 사실/), { target: { value: '합성 관찰' } });
      fireEvent.click(within(dialog).getByRole('button', { name: '취소' }));
      const confirm = await screen.findByRole('alertdialog', { name: '작성 중인 내용이 사라집니다. 닫을까요?' });
      expect(within(confirm).getByText('닫으면 이 창에서 입력하거나 고른 내용이 사라집니다. 바구니에 담은 근거 위치는 그대로 남습니다.')).toBeTruthy();
      fireEvent.click(within(confirm).getByRole('button', { name: '닫기' }));
      await waitFor(() => expect(screen.queryByRole('dialog', { name: '지식 초안으로 넘기기' })).toBeNull());
      await waitFor(() => expect(document.activeElement).toBe(action));
      expect(write).not.toHaveBeenCalled();
    },
  );
});

describe('knowledge draft handoff (#1474c, confirmed A)', () => {
  const baseRead = read.getMockImplementation()!;
  const baseWrite = write.getMockImplementation()!;
  const modelId = '14740000-0000-4000-8000-000000000010';
  const draftId = '14740000-0000-4000-8000-000000000020';
  const refs = [1, 2, 3].map(line => ({ fileRef: 'source-b', line, fileSha256: 'b'.repeat(64) }));
  let check: { state: string; refs: { fileRef: string; line: number; status: string }[] };
  let draftCount: number;
  let checkFailed: boolean;
  let checkPaused: boolean;
  let releaseCheck: ((value: ApiResponse<unknown>) => void) | undefined;
  const sent = { outcome: 'ok' as const, data: { targetKind: 'knowledgeDraft', targetId: draftId, handedOff: 2, draftVersion: '8' }, version: '1', fieldErrors: [], replayed: false, correlationId: 'h' };
  beforeEach(() => {
    investigation = { ...investigation, handoff: { round: true, knowledgeDraft: true }, evidence: refs.map(ref => ({ ref, state: { code: 'available' }, sourceAccess: 'unchecked' })) };
    check = { state: 'ok', refs: refs.map((ref, i) => ({ fileRef: ref.fileRef, line: ref.line, status: ['ok', 'hash_mismatch', 'unresolved'][i]! })) };
    draftCount = 4; checkFailed = false; checkPaused = false; releaseCheck = undefined;
    read.mockImplementation(async (request, signal) => {
      if (request.endpoint === 'logExplorer.handoffCheck') {
        if (checkPaused) return new Promise(resolve => { releaseCheck = resolve; });
        if (checkFailed) return { ...ok(null), outcome: 'error', message: 'network_error', recovery: { retryable: true } };
        return ok(check);
      }
      if (request.endpoint === 'logExplorer.handoffModels') return ok({ rows: [{ id: modelId, code: 'MX-100', name: '식각 설비', vendorName: '제조사', active: true }], total: 1 });
      if (request.endpoint === 'logExplorer.handoffSoftware') return ok([{ id: `${modelId.slice(0, -1)}1`, name: '제어 SW', versionLabel: '3.2', active: true }]);
      if (request.endpoint === 'logExplorer.handoffDrafts') return ok({ rows: [{ draftId, title: '내 초안', ownerLabel: 'MX-100', status: 'draft', evidenceCount: draftCount, version: '7', updatedAt: '2026-11-08T00:00:00Z' }] });
      return baseRead(request, signal);
    });
  });
  afterEach(() => { read.mockImplementation(baseRead); write.mockReset(); write.mockImplementation(baseWrite); });
  async function menu() { mount(); fireEvent.click(await screen.findByRole('button', { name: /근거 위치 바구니 · / })); fireEvent.keyDown(await screen.findByRole('button', { name: '넘기기' }), { key: 'Enter' }); }
  async function open() { await menu(); fireEvent.keyDown(await screen.findByRole('menuitem', { name: '지식 초안' }), { key: 'Enter' }); return screen.findByRole('dialog', { name: '지식 초안으로 넘기기' }); }
  async function fill(dialog: HTMLElement) {
    fireEvent.click(await within(dialog).findByRole('combobox', { name: /소유 대상/ }));
    fireEvent.click(await screen.findByRole('option', { name: /MX-100/ }));
    fireEvent.change(within(dialog).getByLabelText(/제목/), { target: { value: '응답 지연' } });
    fireEvent.change(within(dialog).getByLabelText(/관찰 사실/), { target: { value: '시작 이후 지연을 관찰했습니다.' } });
    await within(dialog).findByText('넘길 2 · 제외 1 · 해시 불일치 1');
  }
  const primary = (d: HTMLElement, append = false) => within(d).getByRole('button', { name: append ? '내 초안에 덧붙이기' : '새 초안으로 넘기기' }) as HTMLButtonElement;
  it('closes the basket and clean knowledge dialog on browser Back without asking (#4038)', async () => {
    await openHistoryHandoff('지식 초안');
    await screen.findByRole('dialog', { name: '지식 초안으로 넘기기' });
    window.history.back();
    await waitFor(() => expect(new URLSearchParams(window.location.search).has('drawer')).toBe(false));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '지식 초안으로 넘기기' })).toBeNull());
    expect(screen.queryByTestId('stay-on-basket')).toBeNull();
    expect(screen.queryByRole('button', { name: '넘기기' })).toBeNull();
  });
  it('keeps an unsent knowledge draft when staying after browser Back (#4038)', async () => {
    await openHistoryHandoff('지식 초안');
    const dialog = await screen.findByRole('dialog', { name: '지식 초안으로 넘기기' });
    fireEvent.change(within(dialog).getByLabelText(/제목/), { target: { value: '작성 중' } });
    await stayAfterBasketBack();
    expect((within(dialog).getByLabelText(/제목/) as HTMLInputElement).value).toBe('작성 중');
  });
  it.each(['pending result', 'held retry'] as const)('keeps the knowledge %s when staying after browser Back (#4038)', async stage => {
    let release: (value: Awaited<ReturnType<PlatformAdapter['menuAction']>>) => void = () => undefined;
    write.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    await openHistoryHandoff('지식 초안');
    const dialog = await screen.findByRole('dialog', { name: '지식 초안으로 넘기기' });
    await fill(dialog);
    fireEvent.click(primary(dialog));
    await within(dialog).findByRole('button', { name: '전달 중…' });
    if (stage === 'held retry') {
      await act(async () => release({ ...sent, outcome: 'unknown', data: null }));
      await within(dialog).findByRole('button', { name: '같은 요청 다시 시도' });
    }
    await stayAfterBasketBack();
    expect((within(dialog).getByLabelText(/제목/) as HTMLInputElement).value).toBe('응답 지연');
    expect((within(dialog).getByLabelText(/관찰 사실/) as HTMLTextAreaElement).value).toBe('시작 이후 지연을 관찰했습니다.');
    if (stage === 'pending result') {
      await act(async () => release(sent));
    } else {
      write.mockResolvedValueOnce(sent);
      fireEvent.click(within(dialog).getByRole('button', { name: '같은 요청 다시 시도' }));
      await waitFor(() => expect(write).toHaveBeenCalledTimes(2));
      expect(write.mock.calls[1]![0]).toEqual(write.mock.calls[0]![0]);
    }
    expect(await screen.findByText('새 초안에 2개 넘김')).toBeTruthy();
  });
  it.each([
    [{ handoff: { round: true, knowledgeDraft: false } }, '넘기기 권한 없음'],
    [{ status: 'archived' as const }, '열린 조사만'],
    [{ evidence: [] }, '담은 근거 위치 없음'],
  ])('shows the disabled reason %s', async (over, reason) => {
    investigation = { ...investigation, ...over }; await menu();
    expect(screen.getByRole('menuitem', { name: `지식 초안 · ${reason}` }).getAttribute('aria-disabled')).toBe('true');
  });
  it.each(['standalone', 'round'] as const)('allows a %s investigation', async origin => { investigation.origin = origin; if (origin === 'round') investigation.roundId = modelId; await menu(); expect(screen.getByRole('menuitem', { name: '지식 초안' }).getAttribute('aria-disabled')).not.toBe('true'); });
  it('sends only eligible pointers, owner, title, observation and the investigation version; restores focus', async () => {
    write.mockResolvedValueOnce(sent);
    const dialog = await open(); await fill(dialog);
    fireEvent.click(within(dialog).getByText(/위치별 확인 결과/));
    expect(within(dialog).getByText('제외 · 원본 없음')).toBeTruthy();
    fireEvent.click(primary(dialog));
    await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    expect(write.mock.calls[0]![0]).toMatchObject({ expectedVersion: '1', input: { id, refs: refs.slice(0, 2), target: { kind: 'knowledgeDraft', mode: 'create', owner: { modelId }, title: '응답 지연', observation: '시작 이후 지연을 관찰했습니다.' } } });
    expect(await screen.findByText('새 초안에 2개 넘김')).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: '넘기기' })));
  });
  it('appends using the selected draft id and version', async () => {
    write.mockResolvedValueOnce(sent);
    const dialog = await open();
    fireEvent.keyDown(within(dialog).getByRole('tab', { name: '내 초안에 덧붙이기' }), { key: 'Enter' });
    fireEvent.click(await within(dialog).findByRole('radio', { name: /내 초안/ }));
    fireEvent.click(primary(dialog, true));
    await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    expect(write.mock.calls[0]![0].input).toMatchObject({ target: { kind: 'knowledgeDraft', mode: 'append', draftId, draftExpectedVersion: '7' }, refs: refs.slice(0, 2) });
    expect(await screen.findByText('내 초안에 근거 위치 2개를 전달했습니다. 이미 있던 위치는 더해지지 않습니다.')).toBeTruthy();
  });
  it('keeps the append target selected through a failed detail re-read (C11)', async () => {
    mount(<><LogExplorer params={{}} /><DetailRefreshProbe /></>);
    fireEvent.click(await screen.findByRole('button', { name: /근거 위치 바구니 · / }));
    fireEvent.keyDown(await screen.findByRole('button', { name: '넘기기' }), { key: 'Enter' });
    fireEvent.keyDown(await screen.findByRole('menuitem', { name: '지식 초안' }), { key: 'Enter' });
    const dialog = await screen.findByRole('dialog', { name: '지식 초안으로 넘기기' });
    fireEvent.keyDown(within(dialog).getByRole('tab', { name: '내 초안에 덧붙이기' }), { key: 'Enter' });
    const target = await within(dialog).findByRole('radio', { name: /내 초안/ });
    fireEvent.click(target);
    const submit = primary(dialog, true);
    await waitFor(() => expect(submit.disabled).toBe(false));
    const complete = deferDetailRead();
    fireEvent.click(screen.getByText('조사 재조회'));
    await complete(detailFailure);
    const retry = await detailRetry(within(dialog));
    expect(target.getAttribute('aria-checked')).toBe('true');
    expect(submit.disabled).toBe(true);
    investigation = { ...investigation, version: '2' };
    fireEvent.click(retry);
    await waitFor(() => expect(submit.disabled).toBe(false));
    fireEvent.click(submit);
    await waitFor(() => expect(write).toHaveBeenCalledWith(expect.objectContaining({
      expectedVersion: '2', input: expect.objectContaining({ target: { kind: 'knowledgeDraft', mode: 'append', draftId, draftExpectedVersion: '7' } }),
    })));
  });

  it('requires owner, title and observation with the confirmed reason', async () => {
    const dialog = await open(); await within(dialog).findByText(/넘길 2/);
    expect(primary(dialog).disabled).toBe(true);
    expect(within(dialog).getByText('소유 대상·제목·관찰 사실을 모두 입력하세요.')).toBeTruthy();
  });
  it.each(['source_forbidden', 'source_unavailable'])('blocks %s', async state => {
    check = { state, refs: [] }; const dialog = await open();
    expect(await within(dialog).findByText(state === 'source_forbidden' ? '원본 접근 권한이 없어 넘길 수 없습니다.' : '원본 연결을 확인할 수 없어 넘길 수 없습니다.')).toBeTruthy();
    expect(primary(dialog).disabled).toBe(true);
  });
  it.each(['handoffCheck', 'handoffDrafts', 'handoffModels', 'handoffSoftware'].flatMap(readName => [
    ...refusedReads,
    ['empty', { handoffCheck: '조건에 맞는 결과가 없습니다', handoffDrafts: '덧붙일 내 초안이 없습니다.', handoffModels: '결과가 없습니다', handoffSoftware: '이 모델에 활성 SW 버전이 없습니다' }[readName]!] as const,
  ].map(([outcome, title]) => ({ readName, outcome, title }))))(
    'shows the SDK $outcome state for $readName inside the handoff dialog', async ({ readName, outcome, title }) => {
      const normalRead = read.getMockImplementation()!;
      await read.withImplementation(async (request, signal) => request.endpoint === `logExplorer.${readName}`
        ? { ...ok(null), outcome } : normalRead(request, signal), async () => {
        const dialog = await open();
        const panel = within(dialog);
        if (readName === 'handoffDrafts') fireEvent.keyDown(panel.getByRole('tab', { name: '내 초안에 덧붙이기' }), { key: 'Enter' });
        if (readName === 'handoffSoftware') {
          fireEvent.click(await panel.findByRole('combobox', { name: /소유 대상/ }));
          fireEvent.click(await screen.findByRole('option', { name: /MX-100/ }));
          fireEvent.click(panel.getByRole('radio', { name: 'SW 버전' }));
        }
        await panel.findByText(title);
        expect(panel.queryByRole('button', { name: '다시 시도' })).toBeNull();
        if (readName !== 'handoffCheck') expect(panel.getByText(/넘길 2 · 제외 1/)).toBeTruthy();
        expect(panel.getByRole('tab', { name: '새 초안' })).toBeTruthy();
      });
    });
  it('retries a failed check', async () => {
    checkFailed = true; const dialog = await open();
    await within(dialog).findByText('데이터를 불러오지 못했습니다');
    checkFailed = false; fireEvent.click(within(dialog).getByRole('button', { name: '다시 시도' }));
    expect(await within(dialog).findByText('넘길 2 · 제외 1 · 해시 불일치 1')).toBeTruthy();
  });
  it('keeps confirm disabled while the check loads', async () => {
    checkPaused = true; const dialog = await open();
    expect(primary(dialog).disabled).toBe(true); expect(within(dialog).getByLabelText('근거 위치 확인 중')).toBeTruthy();
    await act(async () => releaseCheck?.(ok(check)));
    expect(await within(dialog).findByText(/넘길 2/)).toBeTruthy();
  });
  it('blocks when every pointer is excluded', async () => {
    check.refs = check.refs.map(r => ({ ...r, status: 'unresolved' })); const dialog = await open();
    expect(await within(dialog).findByText('넘길 근거 위치가 없습니다.')).toBeTruthy(); expect(primary(dialog).disabled).toBe(true);
  });
  it('blocks new drafts above 20 without trimming', async () => {
    investigation.evidence = Array.from({ length: 21 }, (_, i) => ({ ref: { ...refs[0]!, line: i + 1 }, state: { code: 'available' }, sourceAccess: 'unchecked' }));
    check.refs = investigation.evidence.map(({ ref }) => ({ fileRef: ref.fileRef, line: ref.line, status: 'ok' }));
    const dialog = await open();
    expect(await within(dialog).findByText('초안 근거는 20개까지입니다 (21/20)')).toBeTruthy(); expect(primary(dialog).disabled).toBe(true); expect(write).not.toHaveBeenCalled();
  });
  it('allows the server to deduplicate an uncertain append above the estimated cap', async () => {
    draftCount = 19; const dialog = await open(); fireEvent.keyDown(within(dialog).getByRole('tab', { name: '내 초안에 덧붙이기' }), { key: 'Enter' });
    fireEvent.click(await within(dialog).findByRole('radio', { name: /내 초안/ }));
    expect(await within(dialog).findByText(/최대 21\/20/)).toBeTruthy(); expect(primary(dialog, true).disabled).toBe(false);
    write.mockResolvedValueOnce({ ...sent, outcome: 'invalid', data: null, fieldErrors: [{ path: ['refs'], code: 'too_many' }] });
    fireEvent.click(primary(dialog, true));
    expect((await within(dialog).findByRole('alert')).textContent).toContain('초안 근거는 20개까지입니다');
  });
  it.each(['draft', 'refs'])('blocks append only when %s alone exceeds 20', async over => {
    if (over === 'draft') draftCount = 21;
    else {
      investigation.evidence = Array.from({ length: 21 }, (_, i) => ({ ref: { ...refs[0]!, line: i + 1 }, state: { code: 'available' }, sourceAccess: 'unchecked' }));
      check.refs = investigation.evidence.map(({ ref }) => ({ fileRef: ref.fileRef, line: ref.line, status: 'ok' }));
    }
    const dialog = await open(); fireEvent.keyDown(within(dialog).getByRole('tab', { name: '내 초안에 덧붙이기' }), { key: 'Enter' });
    fireEvent.click(await within(dialog).findByRole('radio', { name: /내 초안/ }));
    expect(primary(dialog, true).disabled).toBe(true); expect(write).not.toHaveBeenCalled();
  });
  it.each(['model', 'software'])('retains a paged %s label and payload across tabs', async kind => {
    const previous = read.getMockImplementation()!;
    const models = Array.from({ length: 21 }, (_, i) => ({ id: `model-${i}`, code: `MX-${i}`, name: `모델 ${i}`, active: true }));
    const software = Array.from({ length: 21 }, (_, i) => ({ id: `software-${i}`, versionLabel: `v${i}`, name: '제어 SW', active: true }));
    read.mockImplementation(async (request, signal) => {
      if (request.endpoint === 'logExplorer.handoffModels') { const page = Number((request.params as { page: number }).page); return ok({ rows: models.slice(page * 20, (page + 1) * 20), total: models.length }); }
      if (request.endpoint === 'logExplorer.handoffSoftware') return ok(software);
      return previous(request, signal);
    });
    write.mockResolvedValueOnce(sent);
    const dialog = await open();
    fireEvent.click(within(dialog).getByRole('combobox', { name: /소유 대상/ }));
    fireEvent.click(await screen.findByRole('button', { name: '모델 더 보기' }));
    await waitFor(() => expect(read.mock.calls.some(([r]) => r.endpoint === 'logExplorer.handoffModels' && (r.params as { page: number }).page === 1)).toBe(true));
    fireEvent.click(await screen.findByRole('option', { name: 'MX-20 · 모델 20' }));
    if (kind === 'software') {
      fireEvent.click(within(dialog).getByRole('radio', { name: 'SW 버전' }));
      const picker = await within(dialog).findByRole('combobox', { name: 'SW 버전' });
      expect(picker.textContent).toContain('모델을 고른 뒤 SW 버전 선택');
      fireEvent.click(picker);
      fireEvent.click(await screen.findByRole('button', { name: 'SW 버전 더 보기' }));
      fireEvent.click(await screen.findByRole('option', { name: 'v20 · 제어 SW' }));
    }
    fireEvent.change(within(dialog).getByLabelText(/제목/), { target: { value: '선택 유지' } });
    fireEvent.change(within(dialog).getByLabelText(/관찰 사실/), { target: { value: '관찰 사실' } });
    fireEvent.keyDown(within(dialog).getByRole('tab', { name: '내 초안에 덧붙이기' }), { key: 'Enter' });
    expect(within(dialog).queryByRole('combobox', { name: /소유 대상/ })).toBeNull();
    fireEvent.keyDown(within(dialog).getByRole('tab', { name: '새 초안' }), { key: 'Enter' });
    expect(within(dialog).getByRole('combobox', { name: /소유 대상/ }).textContent).toContain('MX-20 · 모델 20');
    if (kind === 'software') expect(within(dialog).getByRole('combobox', { name: 'SW 버전' }).textContent).toContain('v20 · 제어 SW');
    fireEvent.click(primary(dialog));
    await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    expect(write.mock.calls[0]![0].input).toMatchObject({ target: { owner: kind === 'model' ? { modelId: 'model-20' } : { softwareId: 'software-20' } } });
  });
  it('exposes required controls and linked hints', async () => {
    const dialog = await open();
    for (const control of [within(dialog).getByRole('combobox', { name: /소유 대상/ }), within(dialog).getByLabelText(/제목/), within(dialog).getByLabelText(/관찰 사실/)]) {
      expect(control.getAttribute('aria-required')).toBe('true');
      const ids = control.getAttribute('aria-describedby')?.split(' ') ?? [];
      expect(ids.length).toBeGreaterThan(0);
      for (const hint of ids) expect(document.getElementById(hint)?.textContent).toBeTruthy();
    }
  });
  it('keeps input and shows the amber conflict callout with a list refresh', async () => {
    write.mockResolvedValueOnce({ ...sent, outcome: 'invalid', data: null, fieldErrors: [{ path: ['expectedVersion'], code: 'conflict' }] });
    const dialog = await open(); await fill(dialog); fireEvent.click(primary(dialog));
    expect(await within(dialog).findByText('초안 버전 충돌')).toBeTruthy();
    expect((within(dialog).getByLabelText(/제목/) as HTMLInputElement).value).toBe('응답 지연');
    fireEvent.click(within(dialog).getByRole('button', { name: '목록 다시 확인' }));
    await waitFor(() => expect(read.mock.calls.filter(([r]) => r.endpoint === 'logExplorer.handoffDrafts').length).toBe(2));
  });
  describe('append version conflict (#3930)', () => {
    const versionConflict = { ...sent, outcome: 'invalid' as const, data: null, fieldErrors: [{ path: ['expectedVersion'], code: 'conflict' }] };
    const draftRow = { draftId, title: '내 초안', ownerLabel: 'MX-100', status: 'draft', evidenceCount: 4, version: '7', updatedAt: '2026-11-08T00:00:00Z' };
    const otherRow = { ...draftRow, draftId: `${draftId.slice(0, -1)}1`, title: '다른 초안', version: '3' };
    const conflictTitle = '초안 버전 충돌';
    const listRequests = () => read.mock.calls.filter(([request]) => request.endpoint === 'logExplorer.handoffDrafts').length;
    const tab = (dialog: HTMLElement, name: '새 초안' | '내 초안에 덧붙이기') => fireEvent.keyDown(within(dialog).getByRole('tab', { name }), { key: 'Enter' });
    const title = (dialog: HTMLElement) => (within(dialog).getByLabelText(/제목/) as HTMLInputElement).value;
    const observation = (dialog: HTMLElement) => (within(dialog).getByLabelText(/관찰 사실/) as HTMLTextAreaElement).value;
    const reload = (dialog: HTMLElement) => fireEvent.click(within(dialog).getByRole('button', { name: '목록 다시 확인' }));
    /** The first list answer is `first`; each later read takes the next reply. */
    function answerLists(first: ApiResponse<unknown>, ...later: (ApiResponse<unknown> | Promise<ApiResponse<unknown>>)[]) {
      const normalRead = read.getMockImplementation()!;
      const replies = [first, ...later];
      read.mockImplementation(async (request, signal) => {
        if (request.endpoint !== 'logExplorer.handoffDrafts') return normalRead(request, signal);
        const reply = replies.shift();
        if (!reply) throw new Error('Unexpected draft list request');
        return reply;
      });
    }
    /** Fills the new draft, then sends an append that the server refuses for its version. */
    async function conflicted() {
      write.mockResolvedValueOnce(versionConflict);
      const dialog = await open();
      await fill(dialog);
      tab(dialog, '내 초안에 덧붙이기');
      fireEvent.click(await within(dialog).findByRole('radio', { name: /내 초안/ }));
      fireEvent.click(primary(dialog, true));
      await within(dialog).findByText(conflictTitle);
      return dialog;
    }
    async function createStillWorks(dialog: HTMLElement) {
      tab(dialog, '새 초안');
      expect(within(dialog).queryByText(conflictTitle)).toBeNull();
      expect(title(dialog)).toBe('응답 지연');
      expect(observation(dialog)).toBe('시작 이후 지연을 관찰했습니다.');
      expect(primary(dialog).disabled).toBe(false);
      write.mockResolvedValueOnce(sent);
      fireEvent.click(primary(dialog));
      expect(await screen.findByText('새 초안에 2개 넘김')).toBeTruthy();
      expect(write.mock.calls.at(-1)![0].input).toMatchObject({ target: { mode: 'create', owner: { modelId }, title: '응답 지연', observation: '시작 이후 지연을 관찰했습니다.' } });
    }

    it('focuses the callout and lets a new draft be created', async () => {
      const dialog = await conflicted();
      await waitFor(() => expect(document.activeElement).toBe(within(dialog).getByText(conflictTitle).closest('[role="alert"]')));
      expect(primary(dialog, true).disabled).toBe(true);
      await createStillWorks(dialog);
    });
    it('shows the conflict again on return to append without taking focus from the form', async () => {
      const dialog = await conflicted();
      tab(dialog, '새 초안');
      const field = within(dialog).getByLabelText(/제목/);
      field.focus();
      fireEvent.change(field, { target: { value: '고친 제목' } });
      expect(within(dialog).queryByText(conflictTitle)).toBeNull();
      expect(document.activeElement).toBe(field);
      const append = within(dialog).getByRole('tab', { name: '내 초안에 덧붙이기' });
      append.focus();
      tab(dialog, '내 초안에 덧붙이기');
      expect(within(dialog).getByText(conflictTitle)).toBeTruthy();
      expect(document.activeElement).toBe(append);
      expect(primary(dialog, true).disabled).toBe(true);
    });
    it.each(refusedReads)('withdraws the drafts on a %s list, sends no further request and keeps the new draft', async (outcome, stateTitle) => {
      answerLists(ok({ rows: [draftRow] }), { ...ok(null), outcome });
      const dialog = await conflicted();
      const panel = within(dialog);
      expect(panel.getByText(/기존 4/)).toBeTruthy();
      reload(dialog);
      expect(await panel.findByText(stateTitle)).toBeTruthy();
      expect(panel.queryByRole('radio', { name: /내 초안/ })).toBeNull();
      expect(panel.queryByText(/기존 4/)).toBeNull();
      expect(panel.queryByRole('button', { name: '목록 다시 확인' })).toBeNull();
      expect(panel.queryByRole('button', { name: '다시 시도' })).toBeNull();
      expect(primary(dialog, true).disabled).toBe(true);
      expect(listRequests()).toBe(2);
      await createStillWorks(dialog);
      expect(listRequests()).toBe(2);
    });
    it('keeps the conflict until the newer list arrives, then appends with its version', async () => {
      let release: (value: ApiResponse<unknown>) => void = () => undefined;
      answerLists(ok({ rows: [draftRow] }), new Promise<ApiResponse<unknown>>(resolve => { release = resolve; }));
      const dialog = await conflicted();
      const panel = within(dialog);
      reload(dialog);
      await waitFor(() => expect(listRequests()).toBe(2));
      expect(panel.getByText(conflictTitle)).toBeTruthy();
      expect(panel.queryByRole('radio', { name: /내 초안/ })).toBeNull();
      expect(panel.queryByText(/기존 4/)).toBeNull();
      expect(primary(dialog, true).disabled).toBe(true);
      await act(async () => release(ok({ rows: [{ ...draftRow, version: '8' }] })));
      expect(panel.queryByText(conflictTitle)).toBeNull();
      const next = panel.getByRole('radio', { name: /내 초안/ });
      expect(next.getAttribute('aria-checked')).toBe('false');
      fireEvent.click(next);
      write.mockResolvedValueOnce(sent);
      fireEvent.click(primary(dialog, true));
      await waitFor(() => expect(write).toHaveBeenCalledTimes(2));
      expect(write.mock.calls[1]![0].input).toMatchObject({ target: { mode: 'append', draftId, draftExpectedVersion: '8' } });
    });
    it('blocks only the draft that conflicted, so another one can be picked', async () => {
      answerLists(ok({ rows: [draftRow, otherRow] }));
      const dialog = await conflicted();
      const panel = within(dialog);
      fireEvent.click(panel.getByRole('radio', { name: /다른 초안/ }));
      expect(panel.queryByText(conflictTitle)).toBeNull();
      expect(primary(dialog, true).disabled).toBe(false);
      fireEvent.click(panel.getByRole('radio', { name: /내 초안/ }));
      expect(panel.getByText(conflictTitle)).toBeTruthy();
      expect(primary(dialog, true).disabled).toBe(true);
    });
    it.each(['pending', 'retryable error'] as const)('keeps refused drafts withdrawn while the next read is %s', async next => {
      const normalRead = read.getMockImplementation()!;
      let list: () => ApiResponse<unknown> | Promise<ApiResponse<unknown>> = () => ok({ rows: [draftRow] });
      read.mockImplementation(async (request, signal) => request.endpoint === 'logExplorer.handoffDrafts' ? list() : normalRead(request, signal));
      const listeners = new Set<() => void>();
      const registry = createRegistry({ permissions: [menuPermission('explorer:investigate'), menuPermission('explorer:handoff')], spaces: [{ id: spaceId('log-dev'), label: { ko: '로그', en: 'Logs' }, description: { ko: '조사', en: 'Investigations' }, homeMenuId: 'log-explorer' }], groups: [{ id: groupId('logAnalysis'), label: { ko: '로그 분석', en: 'Log analysis' }, icon: ScrollText, space: spaceId('log-dev') }], menus: manifests });
      let session = testSession(['platform:view', menuPermission('explorer:investigate'), menuPermission('explorer:handoff')]);
      const adapter = testAdapter({ session: () => session, menuQuery: read, menuAction: write, subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; } });
      render(<I18nProvider><PlatformProvider registry={registry} adapter={adapter}><KnowledgeHandoffDialog investigation={investigation} onClose={() => undefined} onDone={() => undefined} /></PlatformProvider></I18nProvider>);
      const reread = (reply: typeof list) => { list = reply; session = structuredClone(session); act(() => listeners.forEach(listener => listener())); };
      const dialog = await screen.findByRole('dialog', { name: '지식 초안으로 넘기기' });
      const panel = within(dialog);
      await fill(dialog);
      tab(dialog, '내 초안에 덧붙이기');
      fireEvent.click(await panel.findByRole('radio', { name: /내 초안/ }));
      expect(await panel.findByText(/기존 4/)).toBeTruthy();
      reread(() => ({ ...ok(null), outcome: 'forbidden' }));
      await panel.findByText(refusedReads[0][1]);
      const before = listRequests();
      reread(next === 'pending' ? () => new Promise(() => undefined) : () => detailFailure);
      await waitFor(() => expect(listRequests()).toBeGreaterThan(before));
      if (next === 'retryable error') await panel.findByRole('button', { name: '다시 시도' });
      await panel.findByText(/넘길 2/);
      expect(panel.queryByRole('radio', { name: /내 초안/ })).toBeNull();
      expect(panel.queryByText(/기존 4/)).toBeNull();
      tab(dialog, '새 초안');
      expect(title(dialog)).toBe('응답 지연');
      expect(primary(dialog).disabled).toBe(false);
      tab(dialog, '내 초안에 덧붙이기');
      reread(() => ok({ rows: [draftRow] }));
      expect((await panel.findByRole('radio', { name: /내 초안/ })).getAttribute('aria-checked')).toBe('false');
      expect(panel.queryByText(/기존 4/)).toBeNull();
    });
    it('offers Retry on a retryable list error and resolves the conflict with the answer it brings', async () => {
      answerLists(ok({ rows: [draftRow] }), detailFailure, ok({ rows: [{ ...draftRow, version: '8' }] }));
      const dialog = await conflicted();
      reload(dialog);
      const again = await within(dialog).findByRole('button', { name: '다시 시도' });
      expect(within(dialog).getByText(conflictTitle)).toBeTruthy();
      expect(within(dialog).queryByRole('radio', { name: /내 초안/ })).toBeNull();
      fireEvent.click(again);
      expect(await within(dialog).findByRole('radio', { name: /내 초안/ })).toBeTruthy();
      expect(within(dialog).queryByText(conflictTitle)).toBeNull();
      expect(listRequests()).toBe(3);
    });
    const alertOf = (dialog: HTMLElement) => within(dialog).getByText(conflictTitle).closest<HTMLElement>('[role="alert"]')!;
    const draftList = (dialog: HTMLElement) => within(dialog).getByRole('region', { name: '내 초안 목록' });
    /** Settles only the held answer, then lets the dialog's focus trap run. Returns every element that took focus meanwhile. */
    async function focusedDuring(change: () => void) {
      const focused: EventTarget[] = [];
      const record = (event: FocusEvent) => { focused.push(event.target!); };
      document.addEventListener('focusin', record);
      await act(async () => change());
      await act(async () => { await new Promise(resolve => setTimeout(resolve)); });
      document.removeEventListener('focusin', record);
      return focused;
    }
    function heldList() {
      let release!: (value: ApiResponse<unknown>) => void;
      return { reply: new Promise<ApiResponse<unknown>>(resolve => { release = resolve; }), release: (value: ApiResponse<unknown>) => release(value) };
    }
    const terminalAnswers = [
      { name: 'good', answer: ok({ rows: [{ ...draftRow, version: '8' }] }) },
      ...refusedReads.map(([outcome]) => ({ name: outcome, answer: { ...ok(null), outcome } })),
    ];

    it.each(['error', 'timeout'] as const)('shows the list Retry as the only recovery action on a retryable %s', async outcome => {
      const held = heldList();
      answerLists(ok({ rows: [draftRow] }), { ...detailFailure, outcome }, held.reply);
      const dialog = await conflicted();
      const panel = within(dialog);
      expect(panel.getByRole('button', { name: '목록 다시 확인' })).toBeTruthy();
      reload(dialog);
      const again = await panel.findByRole('button', { name: '다시 시도' });
      expect(panel.getByText(conflictTitle)).toBeTruthy();
      expect(panel.queryByRole('button', { name: '목록 다시 확인' })).toBeNull();
      fireEvent.click(again);
      await waitFor(() => expect(listRequests()).toBe(3));
      expect((panel.getByRole('button', { name: '목록 다시 확인' }) as HTMLButtonElement).disabled).toBe(true);
      expect(panel.queryByRole('button', { name: '다시 시도' })).toBeNull();
      await act(async () => held.release(ok({ rows: [draftRow] })));
    });
    it.each(terminalAnswers)('moves focus from the removed conflict to the draft list on a $name answer', async ({ answer }) => {
      const held = heldList();
      answerLists(ok({ rows: [draftRow] }), held.reply);
      const dialog = await conflicted();
      reload(dialog);
      await waitFor(() => expect(listRequests()).toBe(2));
      expect(document.activeElement).toBe(alertOf(dialog));
      const focused = await focusedDuring(() => held.release(answer));
      expect(within(dialog).queryByText(conflictTitle)).toBeNull();
      expect(document.activeElement).toBe(draftList(dialog));
      expect(focused).toEqual([draftList(dialog)]);
    });
    it('keeps a new conflict focused in StrictMode, then moves focus to the draft list on a good answer', async () => {
      // The app host mounts in StrictMode, which replays ref cleanups while the element stays in the page.
      configure({ reactStrictMode: true });
      onTestFinished(() => configure({ reactStrictMode: false }));
      const held = heldList();
      let reply: () => ApiResponse<unknown> | Promise<ApiResponse<unknown>> = () => ok({ rows: [draftRow] });
      const normalRead = read.getMockImplementation()!;
      read.mockImplementation(async (request, signal) => request.endpoint === 'logExplorer.handoffDrafts' ? reply() : normalRead(request, signal));
      const dialog = await conflicted();
      await act(async () => { await new Promise(resolve => setTimeout(resolve)); });
      expect(document.activeElement).toBe(alertOf(dialog));
      reply = () => held.reply;
      const before = listRequests();
      reload(dialog);
      await waitFor(() => expect(listRequests()).toBeGreaterThan(before));
      expect(document.activeElement).toBe(alertOf(dialog));
      const focused = await focusedDuring(() => held.release(ok({ rows: [{ ...draftRow, version: '8' }] })));
      expect(within(dialog).queryByText(conflictTitle)).toBeNull();
      expect(document.activeElement).toBe(draftList(dialog));
      expect(focused).toEqual([draftList(dialog)]);
    });
    it.each(terminalAnswers)('leaves focus on a tab when a $name answer removes the conflict', async ({ answer }) => {
      const held = heldList();
      answerLists(ok({ rows: [draftRow] }), held.reply);
      const dialog = await conflicted();
      reload(dialog);
      await waitFor(() => expect(listRequests()).toBe(2));
      const append = within(dialog).getByRole('tab', { name: '내 초안에 덧붙이기' });
      append.focus();
      const focused = await focusedDuring(() => held.release(answer));
      expect(within(dialog).queryByText(conflictTitle)).toBeNull();
      expect(document.activeElement).toBe(append);
      expect(focused).toEqual([]);
    });
    it('moves focus from the activated list Retry to the draft list and keeps it there', async () => {
      const held = heldList();
      answerLists(ok({ rows: [draftRow] }), detailFailure, held.reply);
      const dialog = await conflicted();
      reload(dialog);
      const again = await within(dialog).findByRole('button', { name: '다시 시도' });
      again.focus();
      const focused = await focusedDuring(() => fireEvent.click(again));
      expect(listRequests()).toBe(3);
      expect(again.isConnected).toBe(false);
      expect(document.activeElement).toBe(draftList(dialog));
      expect(focused).toEqual([draftList(dialog)]);
      expect(await focusedDuring(() => held.release(ok({ rows: [draftRow] })))).toEqual([]);
      expect(document.activeElement).toBe(draftList(dialog));
    });
    // Safari does not focus a clicked button, so the click arrives while focus is still elsewhere.
    it.each(['다시 시도', '목록 다시 확인'])('leaves focus on a tab when «%s» is clicked without taking focus', async name => {
      const held = heldList();
      const fromList = name === '다시 시도';
      answerLists(ok({ rows: [draftRow] }), ...(fromList ? [detailFailure] : []), held.reply);
      const dialog = await conflicted();
      await waitFor(() => expect(document.activeElement).toBe(alertOf(dialog)));
      if (fromList) reload(dialog);
      const button = await within(dialog).findByRole('button', { name });
      const append = within(dialog).getByRole('tab', { name: '내 초안에 덧붙이기' });
      append.focus();
      const before = listRequests();
      const focused = await focusedDuring(() => fireEvent.click(button));
      expect(listRequests()).toBe(before + 1);
      expect(document.activeElement).toBe(append);
      expect(focused).toEqual([]);
      await act(async () => held.release(ok({ rows: [draftRow] })));
    });
  });
  it('keeps the same request ready to send after an unknown answer without checking the evidence again (#3930)', async () => {
    write.mockResolvedValueOnce({ ...sent, outcome: 'unknown', data: null });
    const dialog = await open(); await fill(dialog);
    checkPaused = true;
    fireEvent.click(primary(dialog));
    const again = await within(dialog).findByRole('button', { name: '같은 요청 다시 시도' }) as HTMLButtonElement;
    expect(again.disabled).toBe(false);
    expect(read.mock.calls.filter(([r]) => r.endpoint === 'logExplorer.handoffCheck').length).toBe(1);
  });
  it('refetches the check after an unresolved race', async () => {
    write.mockResolvedValueOnce({ ...sent, outcome: 'invalid', data: null, fieldErrors: [{ path: ['refs', '0'], code: 'unresolved' }] });
    const dialog = await open(); await fill(dialog); fireEvent.click(primary(dialog));
    expect(await within(dialog).findByText('원본을 찾을 수 없는 위치가 생겼습니다. 다시 확인합니다.')).toBeTruthy();
    await waitFor(() => expect(read.mock.calls.filter(([r]) => r.endpoint === 'logExplorer.handoffCheck').length).toBe(2));
  });
  it.each(['title', 'observation', 'target.modelId', 'refs'])('shows a server field refusal for %s', async path => {
    write.mockResolvedValueOnce({ ...sent, outcome: 'invalid', data: null, fieldErrors: [{ path: path.split('.'), code: path === 'refs' ? 'too_many' : 'required' }] });
    const dialog = await open(); await fill(dialog); fireEvent.click(primary(dialog));
    expect((await within(dialog).findByRole('alert')).textContent).toContain(path === 'refs' ? '초안 근거는 20개까지입니다' : path === 'title' ? '제목을 입력하세요.' : path === 'observation' ? '관찰 사실을 입력하세요.' : '소유 대상을 선택하세요.');
  });
  it.each(['title', 'observation', 'target.title', 'target.observation', 'target.owner.modelId', 'target.owner.softwareId', 'target.draftId'])('links and focuses Korean field guidance for %s', async path => {
    write.mockResolvedValueOnce({ ...sent, outcome: 'invalid', data: null, fieldErrors: [{ path: path.split('.'), code: 'not_found' }] });
    const dialog = await open(); await fill(dialog);
    if (path.endsWith('softwareId')) { fireEvent.click(within(dialog).getByRole('radio', { name: 'SW 버전' })); fireEvent.click(within(dialog).getByRole('combobox', { name: 'SW 버전' })); fireEvent.click(await screen.findByRole('option', { name: /3.2/ })); }
    const append = path.endsWith('draftId');
    if (append) { fireEvent.keyDown(within(dialog).getByRole('tab', { name: '내 초안에 덧붙이기' }), { key: 'Enter' }); fireEvent.click(await within(dialog).findByRole('radio', { name: /내 초안/ })); }
    fireEvent.click(primary(dialog, append));
    const alert = await within(dialog).findByRole('alert');
    expect(alert.textContent).not.toContain(path);
    await waitFor(() => expect(document.activeElement?.getAttribute('aria-invalid')).toBe('true'));
    const descriptions = document.activeElement?.getAttribute('aria-describedby')?.split(' ') ?? [];
    expect(descriptions.some(id => document.getElementById(id)?.textContent === alert.textContent)).toBe(true);
  });
  it.each(['required', 'too_long', 'malformed', 'not_found', 'unmapped'])('never exposes raw paths or %s codes', async code => {
    write.mockResolvedValueOnce({ ...sent, outcome: 'invalid', data: null, fieldErrors: [{ path: ['target', 'title'], code }] });
    const dialog = await open(); await fill(dialog); fireEvent.click(primary(dialog));
    const alert = await within(dialog).findByRole('alert');
    expect(alert.textContent).not.toMatch(/target|title|required|too_long|malformed|not_found|unmapped/);
    if (code === 'unmapped') expect(alert.textContent).toBe('입력을 확인한 뒤 다시 시도하세요.');
  });
  it('shows a refusal on its field only, keeping the alert for screen readers', async () => {
    write.mockResolvedValueOnce({ ...sent, outcome: 'invalid', data: null, fieldErrors: [{ path: ['title'], code: 'too_long' }] });
    const dialog = await open(); await fill(dialog); fireEvent.click(primary(dialog));
    expect((await within(dialog).findByRole('alert')).className).toContain('sr-only');
  });
  it('focuses the first invalid control in form order', async () => {
    write.mockResolvedValueOnce({ ...sent, outcome: 'invalid', data: null, fieldErrors: [{ path: ['observation'], code: 'required' }, { path: ['title'], code: 'too_long' }] });
    const dialog = await open(); await fill(dialog); fireEvent.click(primary(dialog));
    await waitFor(() => expect(document.activeElement).toBe(within(dialog).getByLabelText(/제목/)));
  });
  it('focuses an actionable alert for an unmapped general refusal', async () => {
    write.mockResolvedValueOnce({ ...sent, outcome: 'invalid', data: null, fieldErrors: [{ path: ['private', 'path'], code: 'unknown_code' }] });
    const dialog = await open(); await fill(dialog); fireEvent.click(primary(dialog));
    const alert = await within(dialog).findByRole('alert');
    expect(alert.textContent).toBe('입력을 확인한 뒤 다시 시도하세요.');
    await waitFor(() => expect(document.activeElement).toBe(alert));
  });
  it('focuses the conflict alert when the draft version is refused', async () => {
    write.mockResolvedValueOnce({ ...sent, outcome: 'invalid', data: null, fieldErrors: [{ path: ['expectedVersion'], code: 'conflict' }] });
    const dialog = await open(); await fill(dialog); fireEvent.click(primary(dialog));
    const alert = await within(dialog).findByRole('alert');
    expect(alert.textContent).toContain('초안 버전 충돌');
    await waitFor(() => expect(document.activeElement).toBe(alert));
  });
  it.each(['browse targets', 'clear the title'])('closes without warning after users %s and keeps the basket (#4038)', async scenario => {
    const dialog = await open();
    const panel = within(dialog);
    if (scenario === 'browse targets') {
      fireEvent.click(panel.getByRole('radio', { name: 'SW 버전' }));
      fireEvent.keyDown(panel.getByRole('tab', { name: '내 초안에 덧붙이기' }), { key: 'Enter' });
      await panel.findByRole('radio', { name: /내 초안/ });
    } else {
      const title = panel.getByLabelText(/제목/);
      fireEvent.change(title, { target: { value: '작성 중' } });
      fireEvent.change(title, { target: { value: '' } });
    }
    fireEvent.click(panel.getByRole('button', { name: '취소' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.queryByRole('dialog', { name: '지식 초안으로 넘기기' })).toBeNull();
    for (const { fileRef, line } of refs) expect(screen.getByRole('button', { name: `${fileRef}:${line}` })).toBeTruthy();
    expect(write).not.toHaveBeenCalled();
  });
  it.each(['model', 'existing draft'])('warns when closing would lose the selected %s (#4038)', async target => {
    const dialog = await open();
    const panel = within(dialog);
    if (target === 'model') {
      fireEvent.click(panel.getByRole('combobox', { name: /소유 대상/ }));
      fireEvent.click(await screen.findByRole('option', { name: /MX-100/ }));
    } else {
      fireEvent.keyDown(panel.getByRole('tab', { name: '내 초안에 덧붙이기' }), { key: 'Enter' });
      fireEvent.click(await panel.findByRole('radio', { name: /내 초안/ }));
    }
    fireEvent.click(panel.getByRole('button', { name: '취소' }));
    const confirmation = await screen.findByRole('alertdialog');
    expect(within(confirmation).getByText(/바구니에 담은 근거 위치는 그대로 남습니다/)).toBeTruthy();
  });
  it.each(['cancel', 'escape', 'x'])('asks before dirty close via %s', async how => {
    const dialog = await open(); fireEvent.change(within(dialog).getByLabelText(/제목/), { target: { value: '작성 중' } });
    if (how === 'escape') fireEvent.keyDown(dialog, { key: 'Escape' });
    else fireEvent.click(within(dialog).getByRole('button', { name: how === 'x' ? '닫기' : '취소' }));
    const ask = await screen.findByRole('alertdialog', { name: '작성 중인 내용이 사라집니다. 닫을까요?' });
    fireEvent.click(within(ask).getByRole('button', { name: '계속 작성' }));
    expect((within(dialog).getByLabelText(/제목/) as HTMLInputElement).value).toBe('작성 중');
    fireEvent.click(within(dialog).getByRole('button', { name: '취소' }));
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '닫기' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '지식 초안으로 넘기기' })).toBeNull());
  });
  it('cannot dismiss while pending', async () => {
    let release: (value: typeof sent) => void = () => undefined;
    write.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    const dialog = await open(); await fill(dialog); fireEvent.click(primary(dialog));
    await waitFor(() => expect((within(dialog).getByRole('button', { name: '취소' }) as HTMLButtonElement).disabled).toBe(true));
    fireEvent.keyDown(dialog, { key: 'Escape' }); fireEvent.click(within(dialog).getByRole('button', { name: '닫기' }));
    expect(screen.queryByRole('alertdialog')).toBeNull(); expect(screen.getByRole('dialog', { name: '지식 초안으로 넘기기' })).toBeTruthy();
    await act(async () => release(sent)); await waitFor(() => expect(screen.queryByRole('dialog', { name: '지식 초안으로 넘기기' })).toBeNull());
  });
  it.each(['unknown', 'error'] as const)('retries the identical request after %s', async outcome => {
    write.mockResolvedValueOnce({ ...sent, outcome, data: null }); write.mockResolvedValueOnce(sent);
    const dialog = await open(); await fill(dialog); fireEvent.click(primary(dialog));
    fireEvent.click(await within(dialog).findByRole('button', { name: '같은 요청 다시 시도' }));
    await waitFor(() => expect(write).toHaveBeenCalledTimes(2));
    expect(write.mock.calls[1]![0]).toEqual(write.mock.calls[0]![0]);
  });
});

describe('minor bundle regressions (#2056)', () => {
  it('uses the returned version for consecutive basket removals before a detail refresh', async () => {
    investigation.evidence = [1, 2].map(line => ({ ref: { fileRef: 'source-b', line, fileSha256: 'b'.repeat(64) }, state: { code: 'available' as const }, sourceAccess: 'unchecked' as const }));
    mount(<InvestigationScreen investigation={investigation} picker={null} />);
    fireEvent.click(await screen.findByRole('button', { name: '근거 위치 바구니 · 2' }));
    fireEvent.click((await screen.findAllByRole('button', { name: '빼기' }))[0]!);
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('근거 위치를 뺐습니다.'));
    fireEvent.click(screen.getAllByRole('button', { name: '빼기' })[1]!);
    await waitFor(() => expect(write).toHaveBeenCalledTimes(2));
    expect(write.mock.calls[1]![0].expectedVersion).toBe('2');
  });
  it('refuses a half-filled Context condition before applying or saving it', async () => {
    mount(<InvestigationScreen investigation={investigation} picker={null} frame={({ children }) => <>{children}</>} />); await screen.findByRole('button', { name: '근거 위치 바구니 · 0' });
    await openFilters();
    fireEvent.change(await screen.findByLabelText('Context 키'), { target: { value: 'job' } });
    expect((screen.getByRole('button', { name: '적용' }) as HTMLButtonElement).disabled).toBe(true);
    expect(await screen.findByRole('alert')).toBeTruthy();
  });
  it('clears successful creation inputs when the dialog is reopened', async () => {
    mount(); fireEvent.click(await screen.findByRole('button', { name: '조사 만들기' }));
    let dialog = await screen.findByRole('dialog', { name: '조사 만들기' });
    fireEvent.change(within(dialog).getByLabelText('조사 이름'), { target: { value: '새 조사' } });
    fireEvent.change(within(dialog).getByLabelText('Source 소유자'), { target: { value: 'synthetic-ok' } });
    fireEvent.change(within(dialog).getByLabelText(/파일 참조/), { target: { value: `source-b\t${'b'.repeat(64)}` } });
    write.mockResolvedValueOnce({ outcome: 'ok', data: { id, version: '1' }, version: '1', fieldErrors: [], replayed: false, correlationId: 'test' });
    fireEvent.click(within(dialog).getByRole('button', { name: '조사 만들기' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: '조사 만들기' }));
    dialog = await screen.findByRole('dialog');
    expect((within(dialog).getByLabelText('조사 이름') as HTMLInputElement).value).toBe('');
    expect((within(dialog).getByLabelText('Source 소유자') as HTMLInputElement).value).toBe('');
    expect((within(dialog).getByLabelText(/파일 참조/) as HTMLInputElement).value).toBe('');
  });
});

it('resets local Source filters when the host changes Round (#2056)', async () => {
  function SwitchingRound() {
    const [round, setRound] = useState('14750000-0000-4000-8000-000000000001');
    return <><button onClick={() => setRound('14750000-0000-4000-8000-000000000002')}>다음 Round</button><RoundSourceView roundId={round} sampleSet={set} /></>;
  }
  mount(<SwitchingRound />, ['sourceTab', 'sourceFocus', 'sourceDrawer', 'sourceLogType', 'sourceModule', 'sourceEvent', 'sourceContextKey', 'sourceContextValue', 'sourceText']);
  await openFilters();
  fireEvent.change(screen.getByLabelText('Module'), { target: { value: 'module-a' } });
  fireEvent.click(screen.getByRole('button', { name: '적용' }));
  await waitFor(() => expect(read.mock.calls.filter(([r]) => r.endpoint === 'logExplorer.records').at(-1)?.[0].params).toMatchObject({ query: { module: 'module-a' } }));
  fireEvent.click(screen.getByRole('button', { name: '다음 Round' }));
  await waitFor(() => expect(read.mock.calls.filter(([r]) => r.endpoint === 'logExplorer.records').at(-1)?.[0].params).toMatchObject({ query: {} }));
  await openFilters();
  expect((screen.getByLabelText('Module') as HTMLInputElement).value).toBe('');
});

// The editor is always editable on open; only the applied values survive a remount.
const openFilters = async () => { const trigger = await screen.findByRole('button', { name: /조회 조건/ }); if (trigger.getAttribute('aria-expanded') !== 'true') fireEvent.click(trigger); };

it('opens editable fields in one click, then Escape closes and returns focus to the trigger', async () => {
  mount();
  const trigger = await screen.findByRole('button', { name: /조회 조건/ });
  fireEvent.click(trigger);
  const firstField = await screen.findByLabelText('로그 타입');
  expect(document.activeElement).toBe(firstField);
  expect(screen.queryByRole('button', { name: /조회 조건.*접기/ })).toBeNull();
  fireEvent.keyDown(firstField, { key: 'Escape' });
  await waitFor(() => expect(screen.queryByLabelText('로그 타입')).toBeNull());
  expect(document.activeElement).toBe(trigger);
  fireEvent.click(trigger);
  expect(await screen.findByLabelText('로그 타입')).toBeTruthy();
});

it('shows applied field/value pairs and a pending-edit mark in the closed trigger', async () => {
  mount();
  const trigger = await screen.findByRole('button', { name: /조회 조건/ });
  fireEvent.click(trigger);
  fireEvent.change(await screen.findByLabelText('Module'), { target: { value: 'module-a' } });
  expect(trigger.textContent).toContain('미적용 변경');
  fireEvent.click(screen.getByRole('button', { name: '적용' }));
  await waitFor(() => expect(screen.queryByLabelText('Module')).toBeNull());
  expect(trigger.textContent).toContain('Module module-a');
  expect(trigger.textContent).not.toContain('미적용 변경');
});

it('applies a filter on Enter, stores it in the URL and restores it after remount', async () => {
  const mounted = mount();
  await openFilters();
  const module = await screen.findByLabelText('Module');
  fireEvent.change(module, { target: { value: 'module-a' } });
  fireEvent.keyDown(module, { key: 'Enter' });
  await waitFor(() => expect(read.mock.calls.filter(([r]) => r.endpoint === 'logExplorer.records').at(-1)?.[0].params).toMatchObject({ query: { module: 'module-a' } }));
  expect(new URLSearchParams(window.location.search).get('module')).toBe('module-a');
  expect(write).not.toHaveBeenCalled();
  mounted.unmount();
  mount();
  await openFilters();
  expect((await screen.findByLabelText('Module') as HTMLInputElement).value).toBe('module-a');
  await waitFor(() => expect(read.mock.calls.filter(([r]) => r.endpoint === 'logExplorer.records').at(-1)?.[0].params).toMatchObject({ query: { module: 'module-a' } }));
});

it('does not apply a composing Enter in a filter field', async () => {
  mount();
  await openFilters();
  const module = await screen.findByLabelText('Module');
  fireEvent.change(module, { target: { value: 'module-a' } });
  fireEvent.keyDown(module, { key: 'Enter', isComposing: true });
  expect(new URLSearchParams(window.location.search).has('module')).toBe(false);
  await waitFor(() => expect(read.mock.calls.filter(([r]) => r.endpoint === 'logExplorer.records').at(-1)?.[0].params).toMatchObject({ query: {} }));
  fireEvent.keyDown(module, { key: 'Enter' });
  await waitFor(() => expect(read.mock.calls.filter(([r]) => r.endpoint === 'logExplorer.records').at(-1)?.[0].params).toMatchObject({ query: { module: 'module-a' } }));
});

it('commits table search text alone and writes its text page key', async () => {
  mount();
  await openFilters();
  fireEvent.change(await screen.findByLabelText('Module'), { target: { value: 'draft-module' } });
  const search = await screen.findByPlaceholderText('요약 검색');
  fireEvent.change(search, { target: { value: 'needle' } });
  fireEvent.keyDown(search, { key: 'Enter' });
  await waitFor(() => expect(read.mock.calls.filter(([r]) => r.endpoint === 'logExplorer.records').at(-1)?.[0].params).toMatchObject({ query: { text: 'needle' } }));
  const params = new URLSearchParams(window.location.search);
  expect(params.get('text')).toBe('needle');
  expect(params.has('module')).toBe(false);
});

it('restores a single Context URL key into draft only and keeps apply disabled', async () => {
  window.history.replaceState(null, '', '/log/explorer?v=1&contextKey=job');
  mount();
  await openFilters();
  expect((await screen.findByLabelText('Context 키') as HTMLInputElement).value).toBe('job');
  expect((screen.getByLabelText('Context 값') as HTMLInputElement).value).toBe('');
  expect(screen.getByRole('alert').textContent).toContain('Context 키와 값을 함께 입력하세요.');
  expect((screen.getByRole('button', { name: '적용' }) as HTMLButtonElement).disabled).toBe(true);
  await waitFor(() => expect(read.mock.calls.filter(([r]) => r.endpoint === 'logExplorer.records').at(-1)?.[0].params).toMatchObject({ query: {} }));
  expect(new URLSearchParams(window.location.search).get('contextKey')).toBe('job');
});

it('rejects an overlong filter page key without rewriting the URL or reading records', async () => {
  const tooLong = 'm'.repeat(101);
  window.history.replaceState(null, '', `/log/explorer?v=1&module=${tooLong}`);
  mount();
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(read.mock.calls.some(([r]) => r.endpoint === 'logExplorer.records')).toBe(false);
  expect(new URLSearchParams(window.location.search).get('module')).toBe(tooLong);
});

it('reports an unknown basket write as unconfirmed rather than failed (#2056)', async () => {
  investigation.evidence = [{ ref: { fileRef: 'source-b', line: 1, fileSha256: 'b'.repeat(64) }, state: { code: 'available' }, sourceAccess: 'unchecked' }];
  mount(<InvestigationScreen investigation={investigation} picker={null} />);
  fireEvent.click(await screen.findByRole('button', { name: '근거 위치 바구니 · 1' }));
  write.mockResolvedValueOnce({ outcome: 'unknown', data: null, version: null, fieldErrors: [], replayed: false, correlationId: 'test' });
  fireEvent.click((await screen.findAllByRole('button', { name: '빼기' }))[0]!);
  await waitFor(() => expect(screen.getByRole('status').textContent).toContain('응답을 받지 못했습니다. 근거 위치 삭제 여부를 다시 확인하세요.'));
});

it.each(['empty list', 'missing investigation'])('hides create investigation CTA and explains write permission for %s without explorer:investigate (#4037 6-01)', async state => {
  read.mockImplementationOnce(async () => ok({ rows: state === 'empty list' ? [] : [{ ...investigation, evidenceCount: 0 }], total: state === 'empty list' ? 0 : 1 }));
  if (state === 'missing investigation') read.mockImplementationOnce(async () => ok(null));
  mountWithoutInvestigationPermission(<LogExplorer params={{}} />);
  expect(await screen.findByText(state === 'empty list' ? '저장한 조사가 없습니다.' : '조사를 찾을 수 없습니다.')).toBeTruthy();
  expect(screen.queryByRole('button', { name: '조사 만들기' })).toBeNull();
  expect(screen.getByText('자신의 조사만 열 수 있습니다. 새 조사를 만들려면 조사 쓰기 권한이 필요합니다.')).toBeTruthy();
  expect(screen.queryByText(/조사 만들기로 새 조사를 시작하세요/)).toBeNull();
});

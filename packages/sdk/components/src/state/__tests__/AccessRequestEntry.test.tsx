import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { House } from 'lucide-react';
import { useState, useSyncExternalStore, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider, PlatformProvider, createRegistry, useMenuQuery, type AccessRequestSlot, type AccessRequestState, type QueryState } from '@ap/kernel';
import { memoryStorage, noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { defineEndpoint, groupId, spaceId, type ApiResponse, type MenuQuery, type PermissionRequestTarget, type ScopeCheck, type ScopeOption, type Session } from '@ap/contracts';
import { Dialog as UiDialog, DialogContent, DialogDescription, DialogTitle } from '@ap/ui';
import { PlatformPage } from '../../archetypes/PlatformPage';
import { QueryView } from '../../StateView';
import { useRegisterContextEditorFocus } from '../../filters/QueryBarStatus';
import { AccessRequestEntry, scopeRequestTarget, useAccessRequestSlot } from '../AccessRequestEntry';
import { FilterEditorForm } from '../../table/filterEditor';

// Synthetic site and room names only (ADR-0151).
const registry = createRegistry({
  spaces: [testSpace()],
  groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
  menus: [{ id: 'home', group: groupId('overview'), primary: true, label: { ko: '홈', en: 'Home' }, description: { ko: '', en: '' }, path: '/', icon: House, permission: 'platform:view', requiresScope: true, context: { ...noContext, roomNames: 'reference' }, pageType: 'overview', features: { export: false, savedView: false, annotate: false, compare: false }, pageKeys: [] }],
});

/** The fake server read: the user's own pending requests. A place is pending when the fake says so for its exact target. */
let pendingTargets: PermissionRequestTarget[] = [];
let pendingAnswer: 'known' | 'unknown' | 'checking' | 'error' = 'known';
const retrySpy = vi.fn();
const dialogs: { target: PermissionRequestTarget; returnTo: string }[] = [];
const fakeSlot: AccessRequestSlot = {
  supportsExactTarget: true,
  Pending: ({ target, children }: { target: PermissionRequestTarget; children: (state: AccessRequestState) => ReactNode }) => {
    if (pendingAnswer === 'checking') return <>{children({ pending: null, statusHref: null, read: 'checking' })}</>;
    if (pendingAnswer === 'error') return <>{children({ pending: null, statusHref: null, read: 'error', retry: retrySpy })}</>;
    const pending = pendingAnswer === 'unknown' ? null : pendingTargets.some(row => JSON.stringify(row) === JSON.stringify(target));
    return <>{children({ pending, statusHref: pending ? '/permission-requests?id=req-1' : null })}</>;
  },
  Dialog: ({ target, returnTo, open, onOpenChange }) => {
    if (!open) return null;
    dialogs.push({ target, returnTo });
    return <div role="dialog" aria-label="fake request dialog">{JSON.stringify(target)}<button type="button" onClick={() => onOpenChange(false)}>close</button></div>;
  },
};

const endpoint = defineEndpoint<{ reply: ApiResponse<unknown> }, unknown>({
  id: 'home.denied', menuId: 'home', paramKeys: { reply: true }, permission: 'platform:view', requiresScope: true,
  context: {}, kinds: [], mergeTimeDomain: false,
});
const replyByParams = async (request: MenuQuery) => (request.params as { reply: ApiResponse<unknown> }).reply;
function adapterFor(session: Session, validateScope: () => Promise<ScopeCheck>) {
  return testAdapter({ session: () => session, validateScope, menuQuery: replyByParams });
}
function ResultWidget({ query, name }: { query: QueryState<unknown>; name: string }) {
  return <QueryView query={useMenuQuery(endpoint, { reply: query.response! })} widgetName={name}>{() => <p>ok</p>}</QueryView>;
}
const requestable = (scopes: readonly ScopeOption[] = []): Session => ({ ...testSession(['platform:view'], { scopes }), requestableScopes: [{ id: 'SITE-C', label: 'SITE-C', totalRooms: 4 }] });
const forbiddenCheck = async (): Promise<ScopeCheck> => ({ status: 'forbidden', grantedRooms: [] });

const forbiddenResponse: ApiResponse<unknown> = { outcome: 'forbidden', data: null, assessments: [], trust: null, correlationId: 'fixture', recovery: { deniedScope: { kind: 'site', site: 'SITE-B' } } };
const forbiddenQuery: QueryState<unknown> = { status: 'done', response: forbiddenResponse, refetch: vi.fn(), missing: [], completedAt: null };
const partial = [{ id: 'SITE-B', label: 'SITE-B', grantedRooms: 2, totalRooms: 5 }];
const full = [{ id: 'SITE-B', label: 'SITE-B', grantedRooms: 2, totalRooms: 2 }];

beforeEach(() => { vi.stubGlobal('localStorage', memoryStorage()); pendingTargets = []; pendingAnswer = 'known'; dialogs.length = 0; retrySpy.mockReset(); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('scopeRequestTarget: the room place target (ADR-0154 decision 5: room names only from the field)', () => {
  it.each([
    ['no room chosen', null, { kind: 'site', site: 'SITE-B' }],
    ['explicit empty choice', [], { kind: 'site', site: 'SITE-B' }],
    ['only granted rooms chosen', ['RB1'], { kind: 'site', site: 'SITE-B' }],
    ['a deep-linked ungranted room', ['RB1', 'RB4'], { kind: 'site_room', site: 'SITE-B', room: 'RB4' }],
    ['the first ungranted room of several', ['RB5', 'RB4'], { kind: 'site_room', site: 'SITE-B', room: 'RB5' }],
  ] as const)('%s', (_, roomNames, expected) => {
    expect(scopeRequestTarget('SITE-B', roomNames === null ? null : [...roomNames], ['RB1', 'RB2'])).toEqual(expected);
  });
});

// L-03 (#3764): a menu's own permission denial asks for a capability, not a site, so it needs the app's slot whatever the session's Scope data.
describe('useAccessRequestSlot: the app request slot for a menu', () => {
  let seen: AccessRequestSlot | null | undefined;
  function Probe() { seen = useAccessRequestSlot(); return null; }
  const renderProbe = (session: Session, slot?: AccessRequestSlot) => render(<I18nProvider><PlatformProvider adapter={adapterFor(session, forbiddenCheck)} registry={registry} slots={slot ? { accessRequest: slot } : undefined}><Probe /></PlatformProvider></I18nProvider>);
  beforeEach(() => { seen = undefined; });

  it.each([
    ['a session from the grant table', requestable()],
    ['a session without Scope request data', testSession(['platform:view'])],
  ])('returns the app slot for %s', (_, session) => {
    renderProbe(session, fakeSlot);
    expect(seen).toBe(fakeSlot);
  });

  it('returns null when the app injects no slot', () => {
    renderProbe(requestable());
    expect(seen).toBeNull();
  });
});

// L-03 (#3764): a permission target has no in-place dialog; the entry follows the app's form link like the shell's menu denial card.
describe('AccessRequestEntry kind="link"', () => {
  const permissionTarget: PermissionRequestTarget = { kind: 'permission', permission: 'platform:view' };
  const linkSlot = (state: AccessRequestState): AccessRequestSlot => ({
    Pending: ({ children }) => <>{children(state)}</>,
    Dialog: ({ open, target, returnTo }) => { dialogMounts += 1; if (open) dialogs.push({ target, returnTo }); return null; },
  });
  let dialogMounts = 0;
  const messages: (string | undefined)[] = [];
  const renderEntry = (state: AccessRequestState) => render(<I18nProvider><PlatformProvider adapter={adapterFor(testSession(['platform:view']), forbiddenCheck)} registry={registry}>
    <AccessRequestEntry kind="link" slot={linkSlot(state)} target={permissionTarget}>
      {(_shown, action, request) => { messages.push(request.readMessage); return <div data-testid="card">{action}</div>; }}
    </AccessRequestEntry>
  </PlatformProvider></I18nProvider>);
  beforeEach(() => { messages.length = 0; dialogMounts = 0; });

  it('offers the app form link and never renders a dialog', () => {
    renderEntry({ pending: false, statusHref: null, requestHref: '/permission-requests?v=1&capability=x' });
    expect(within(screen.getByTestId('card')).getByRole('link', { name: '권한 요청' })).toHaveAttribute('href', '/permission-requests?v=1&capability=x');
    expect(within(screen.getByTestId('card')).queryByRole('button')).toBeNull();
    expect(dialogMounts).toBe(0);
    expect(messages.at(-1)).toBeUndefined();
  });

  it('keeps a busy, inert request in place and says so while the read is checking', () => {
    renderEntry({ pending: null, statusHref: null, read: 'checking' });
    const busy = within(screen.getByTestId('card')).getByRole('button', { name: '권한 요청' });
    expect(busy).toHaveAttribute('aria-busy', 'true');
    fireEvent.click(busy);
    expect(dialogs).toEqual([]);
    expect(messages.at(-1)).toBe('요청 상태를 확인하는 중입니다.');
  });

  it('offers retry and no request when the read failed, and says why', () => {
    const retry = vi.fn();
    renderEntry({ pending: null, statusHref: null, read: 'error', retry });
    const card = within(screen.getByTestId('card'));
    expect(card.queryByRole('button', { name: '권한 요청' })).toBeNull();
    expect(card.queryByRole('link')).toBeNull();
    fireEvent.click(card.getByRole('button', { name: '다시 시도' }));
    expect(retry).toHaveBeenCalledTimes(1);
    expect(messages.at(-1)).toBe('요청 상태를 확인하지 못했습니다.');
  });

  it('offers no request after a failed read even when the slot kept a form link', () => {
    renderEntry({ pending: null, statusHref: null, requestHref: '/permission-requests?v=1&capability=x', read: 'error', retry: vi.fn() });
    const card = within(screen.getByTestId('card'));
    expect(card.queryByRole('link')).toBeNull();
    expect(card.queryByRole('button', { name: '권한 요청' })).toBeNull();
    expect(card.getByRole('button', { name: '다시 시도' })).toBeInTheDocument();
  });

  it('never offers the request-status address as the request', () => {
    renderEntry({ pending: false, statusHref: '/permission-requests?v=1&mine=1' });
    expect(within(screen.getByTestId('card')).queryByRole('link')).toBeNull();
    expect(within(screen.getByTestId('card')).queryByRole('button', { name: '권한 요청' })).toBeNull();
  });
});

describe('place (c): the Scope forbidden gate', () => {
  const renderGate = (session: Session, slot?: AccessRequestSlot) => render(<I18nProvider><PlatformProvider adapter={adapterFor(session, forbiddenCheck)} registry={registry} slots={slot ? { accessRequest: slot } : undefined}>
    <PlatformPage><p>page body</p></PlatformPage>
  </PlatformProvider></I18nProvider>);

  it('without the slot shows only the Scope denial', async () => {
    window.history.replaceState(null, '', '/?v=1&scopeId=SITE-C');
    renderGate(requestable());
    expect(await screen.findByText('이 Scope에 접근 권한이 없습니다')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toBe('현재 권한으로는 이 Scope를 볼 수 없습니다.');
    expect(screen.queryByRole('button', { name: '권한 요청' })).toBeNull();
  });

  it('uses the shared denial card and suppresses the legacy dialog for a null request href', async () => {
    window.history.replaceState(null, '', '/?v=1&scopeId=SITE-C');
    renderGate(requestable(), {
      ...fakeSlot,
      Pending: ({ children }) => <>{children({ pending: false, statusHref: null, requestHref: null })}</>,
    });
    const heading = await screen.findByRole('heading', { name: '이 Scope에 접근 권한이 없습니다' });
    const card = heading.closest('[data-state="blocked_not_requestable"]');
    expect(card).not.toBeNull();
    expect(within(card as HTMLElement).getByText('현재 권한으로는 이 Scope를 볼 수 없습니다.')).toBeTruthy();
    expect(within(card as HTMLElement).queryByText(/관리자에게 요청하세요/)).toBeNull();
    expect(screen.queryByRole('button', { name: '권한 요청' })).toBeNull();
    expect(dialogs).toHaveLength(0);
  });

  it('with the slot but a session without requestableScopes shows only the Scope denial', async () => {
    window.history.replaceState(null, '', '/?v=1&scopeId=SITE-C');
    renderGate(testSession(['platform:view']), fakeSlot);
    expect(await screen.findByRole('heading', { name: '이 Scope에 접근 권한이 없습니다' })).toBeTruthy();
    expect(screen.getByRole('status').textContent).toBe('현재 권한으로는 이 Scope를 볼 수 없습니다.');
    expect(screen.queryByRole('button', { name: '권한 요청' })).toBeNull();
  });

  it('with the slot offers the request, prefilled with the site, and opens the dialog in place without changing the address', async () => {
    window.history.replaceState(null, '', '/?v=1&scopeId=SITE-C');
    renderGate(requestable(), fakeSlot);
    expect(await screen.findByText('운영자에게 권한을 요청하세요.')).toBeTruthy();
    const before = window.location.href;
    fireEvent.click(screen.getByRole('button', { name: '권한 요청' }));
    expect(screen.getByRole('dialog', { name: 'fake request dialog' })).toBeTruthy();
    expect(dialogs.at(-1)?.target).toEqual({ kind: 'site', site: 'SITE-C' });
    // returnTo is the blocked screen's app-relative address (the Kernel's `url`), never a new URL key.
    expect(dialogs.at(-1)?.returnTo).toBe('/mars/home?v=1&scopeId=SITE-C');
    expect(window.location.href).toBe(before);
    fireEvent.click(screen.getByRole('button', { name: 'close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('renders the shared pending state, missing labels, and status action, including on remount', async () => {
    window.history.replaceState(null, '', '/?v=1&scopeId=SITE-C');
    const slot: AccessRequestSlot = { ...fakeSlot, Pending: ({ children }) => <>{children({
      pending: true, statusHref: '/permission-requests?id=req-1', requestHref: null,
      missing: { permission: 'Site 조회', system: 'Power BI' },
    })}</> };
    for (let mount = 0; mount < 2; mount++) {
      const view = renderGate(requestable(), slot);
      const action = await screen.findByRole('link', { name: '내 권한 요청 보기' });
      const card = action.closest<HTMLElement>('[data-request-status="pending"]')!;
      expect(within(card).getByRole('status')).toHaveTextContent('보낸 권한 요청을 검토하고 있습니다.');
      expect(within(card).getByText('Site 조회 · Power BI')).toBeTruthy();
      expect(within(card).queryByText('검토 중')).toBeNull();
      expect(within(card).getAllByRole('link')).toEqual([action]);
      expect(action).toHaveAttribute('href', '/permission-requests?id=req-1');
      expect(action).toHaveClass('border-border-subtle');
      expect(screen.queryByRole('button', { name: '권한 요청' })).toBeNull();
      view.unmount();
    }
  });

  it('an unknown pending state (loading or failed read) draws the plain request entry', async () => {
    window.history.replaceState(null, '', '/?v=1&scopeId=SITE-C');
    pendingAnswer = 'unknown';
    renderGate(requestable(), fakeSlot);
    expect(await screen.findByRole('button', { name: '권한 요청' })).toBeTruthy();
    expect(screen.queryByText('검토 중')).toBeNull();
  });

  it('when the grant arrives on the next session snapshot the focused entry leaves and focus goes to the page body (06 §26)', async () => {
    window.history.replaceState(null, '', '/?v=1&scopeId=SITE-C');
    let current = requestable();
    let granted = false;
    const listeners = new Set<() => void>();
    const adapter = testAdapter({
      session: () => current,
      validateScope: async () => granted ? { status: 'valid', grantedRooms: ['RC1'] } : { status: 'forbidden', grantedRooms: [] },
      subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    });
    render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry} slots={{ accessRequest: fakeSlot }}><PlatformPage><p>page body</p></PlatformPage></PlatformProvider></I18nProvider>);
    const button = await screen.findByRole('button', { name: '권한 요청' });
    button.focus();
    granted = true;
    current = { user: current.user, scopes: [{ id: 'SITE-C', label: 'SITE-C', grantedRooms: 1, totalRooms: 1 }], requestableScopes: [] };
    act(() => listeners.forEach(listener => listener()));
    expect(await screen.findByText('page body')).toBeTruthy();
    expect(document.activeElement?.hasAttribute('data-platform-page-content')).toBe(true);
  });
});

describe('place (e): access request for the denied target in a query reply', () => {
  const renderPage = (session: Session, slot?: AccessRequestSlot, q = forbiddenQuery, contextBar?: ReactNode) => render(<I18nProvider><PlatformProvider adapter={adapterFor(session, async () => ({ status: 'valid', grantedRooms: ['RB1', 'RB2'] }))} registry={registry} slots={{ accessRequest: slot, contextBar }}>
    <PlatformPage>
      <ResultWidget query={q} name="Widget A" />
      <ResultWidget query={q} name="Widget B" />
    </PlatformPage>
  </PlatformProvider></I18nProvider>);

  it('without the slot groups the widgets without an access-request banner', async () => {
    window.history.replaceState(null, '', '/?v=1&scopeId=SITE-B');
    const focusConditions = vi.fn();
    function Conditions() {
      useRegisterContextEditorFocus(focusConditions);
      return <button type="button">Context editor</button>;
    }
    const view = renderPage(requestable(partial), undefined, forbiddenQuery, <Conditions />);
    fireEvent.click(await screen.findByRole('button', { name: '조건 열기' }));
    expect(focusConditions).toHaveBeenCalledExactlyOnceWith(undefined);
    expect(await screen.findAllByText('위 안내 참고(권한 없음)')).toHaveLength(2);
    expect(view.container.querySelectorAll('[data-outcome-banner]')).toHaveLength(1);
    expect(view.container.querySelector('[data-access-request]')).toBeNull();
    expect(screen.queryByRole('button', { name: '권한 요청' })).toBeNull();
  });

  it('omits Open conditions for a mounted bar without an opener', async () => {
    window.history.replaceState(null, '', '/?v=1&scopeId=SITE-B');
    renderPage(requestable(partial), undefined, forbiddenQuery, <div>Custom conditions bar</div>);
    expect(await screen.findByText('Custom conditions bar')).toBeTruthy();
    expect(await screen.findByRole('group', { name: '위젯 상태 요약' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '조건 열기' })).toBeNull();
  });

  it('removes Open conditions when the registered editor unmounts', async () => {
    window.history.replaceState(null, '', '/?v=1&scopeId=SITE-B');
    function Editor() {
      useRegisterContextEditorFocus(() => {});
      return null;
    }
    function CustomBar() {
      const [registered, setRegistered] = useState(true);
      return <><button type="button" onClick={() => setRegistered(false)}>Remove editor</button>{registered && <Editor />}</>;
    }
    renderPage(requestable(partial), undefined, forbiddenQuery, <CustomBar />);
    expect(await screen.findByRole('button', { name: '조건 열기' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Remove editor' }));
    expect(screen.queryByRole('button', { name: '조건 열기' })).toBeNull();
  });

  it('on a fully granted Scope forbidden widgets still group (a capability matter, not a Scope target)', async () => {
    window.history.replaceState(null, '', '/?v=1&scopeId=SITE-B');
    const view = renderPage(requestable(full), fakeSlot, { ...forbiddenQuery, response: { ...forbiddenResponse, recovery: undefined } });
    expect(await screen.findAllByText('위 안내 참고(권한 없음)')).toHaveLength(2);
    expect(view.container.querySelectorAll('[data-outcome-banner]')).toHaveLength(1);
    expect(view.container.querySelector('[data-access-request]')).toBeNull();
  });

  it('draws one strip for two forbidden widgets, prefilled with the room from the reply', async () => {
    window.history.replaceState(null, '', '/?v=1&scopeId=SITE-B&roomNames=RB3');
    const q = { ...forbiddenQuery, response: { ...forbiddenResponse, recovery: { deniedScope: { kind: 'site_room' as const, site: 'SITE-B', room: 'RB4' } } } };
    const view = renderPage(requestable(partial), fakeSlot, q);
    const banner = await screen.findByRole('group', { name: '위젯 상태 요약' });
    expect(view.container.querySelectorAll('[data-outcome-banner]')).toHaveLength(1);
    expect(banner).toHaveTextContent('SITE-B / RB4');
    expect(screen.queryByText('검토 중')).toBeNull();
    expect(within(banner).queryByRole('status')).toBeNull();
    for (const name of ['Widget A', 'Widget B']) {
      expect(screen.getByRole('group', { name })).toHaveTextContent('위 안내 참고(권한 없음)');
    }
    expect(screen.getAllByRole('button', { name: '권한 요청' })).toHaveLength(1);
    fireEvent.click(within(banner).getByRole('button', { name: '권한 요청' }));
    expect(dialogs.at(-1)?.target).toEqual({ kind: 'site_room', site: 'SITE-B', room: 'RB4' });
  });

  it('keeps separate summaries per forbidden evidence group instead of merging counts (#1994 C2)', async () => {
    window.history.replaceState(null, '', '/?v=1&scopeId=SITE-B');
    const qOne: QueryState<unknown> = { ...forbiddenQuery, response: { ...forbiddenResponse, message: 'one' } };
    const qTwo: QueryState<unknown> = { ...forbiddenQuery, response: { ...forbiddenResponse, message: 'two' } };
    const view = render(<I18nProvider><PlatformProvider adapter={adapterFor(requestable(partial), async () => ({ status: 'valid', grantedRooms: ['RB1', 'RB2'] }))} registry={registry} slots={{ accessRequest: fakeSlot }}>
      <PlatformPage>
        <ResultWidget query={qOne} name="Widget A" />
        <ResultWidget query={qOne} name="Widget B" />
        <ResultWidget query={qTwo} name="Widget C" />
        <ResultWidget query={qTwo} name="Widget D" />
      </PlatformPage>
    </PlatformProvider></I18nProvider>);
    await waitFor(() => expect(screen.getAllByRole('group', { name: '위젯 상태 요약' })).toHaveLength(2));
    const idA = screen.getByRole('group', { name: 'Widget A' }).getAttribute('aria-describedby')!;
    const idB = screen.getByRole('group', { name: 'Widget B' }).getAttribute('aria-describedby')!;
    const idC = screen.getByRole('group', { name: 'Widget C' }).getAttribute('aria-describedby')!;
    const idD = screen.getByRole('group', { name: 'Widget D' }).getAttribute('aria-describedby')!;
    expect(idA).toBeTruthy();
    expect(idC).toBeTruthy();
    expect(idA).toBe(idB);
    expect(idC).toBe(idD);
    expect(idA).not.toBe(idC);
    const summaryOne = document.getElementById(idA)!;
    const summaryTwo = document.getElementById(idC)!;
    expect(summaryOne).toHaveTextContent('Widget A');
    expect(summaryOne).toHaveTextContent('Widget B');
    expect(summaryOne).not.toHaveTextContent('Widget C');
    expect(summaryTwo).toHaveTextContent('Widget C');
    expect(summaryTwo).toHaveTextContent('Widget D');
    expect(summaryTwo).not.toHaveTextContent('Widget A');
    for (const name of ['Widget A', 'Widget B', 'Widget C', 'Widget D']) {
      expect(screen.getByRole('group', { name })).toHaveTextContent('위 안내 참고(권한 없음)');
    }
    expect(screen.getAllByRole('button', { name: '권한 요청' })).toHaveLength(2);
    const announcer = view.container.querySelector('[data-outcome-announcer="polite"]')!;
    expect(announcer.textContent).not.toContain('위젯 4개');
    expect(within(announcer as HTMLElement).getAllByText('위젯 2개가 같은 이유로 열리지 않았습니다.')).toHaveLength(2);
  });

  it('with the slot but a session without requestableScopes groups the widgets without an access-request banner', async () => {
    window.history.replaceState(null, '', '/?v=1&scopeId=SITE-B');
    const view = renderPage(testSession(['platform:view'], { scopes: partial }), fakeSlot);
    expect(await screen.findAllByText('위 안내 참고(권한 없음)')).toHaveLength(2);
    expect(view.container.querySelectorAll('[data-outcome-banner]')).toHaveLength(1);
    expect(view.container.querySelector('[data-access-request]')).toBeNull();
    expect(screen.queryByRole('button', { name: '권한 요청' })).toBeNull();
  });

  it('puts a single forbidden response and its request inside the named widget', async () => {
    window.history.replaceState(null, '', '/?v=1&scopeId=SITE-B');
    const view = render(<I18nProvider><PlatformProvider adapter={adapterFor(requestable(partial), async () => ({ status: 'valid', grantedRooms: ['RB1', 'RB2'] }))} registry={registry} slots={{ accessRequest: fakeSlot }}>
      <PlatformPage><ResultWidget query={forbiddenQuery} name="Widget A" /></PlatformPage>
    </PlatformProvider></I18nProvider>);
    const widget = await screen.findByRole('group', { name: 'Widget A' });
    expect(within(widget).getByRole('button', { name: '권한 요청' })).toBeTruthy();
    expect(view.container.querySelectorAll('[data-outcome-banner]')).toHaveLength(0);
    expect(screen.getAllByRole('button', { name: '권한 요청' })).toHaveLength(1);
  });

  it('a refused filter-options read names its list in the filter editor and keeps the request for the denied site, without a footer', async () => {
    window.history.replaceState(null, '', '/?v=1&scopeId=SITE-B');
    function OptionsEditor() {
      const query = useMenuQuery(endpoint, { reply: forbiddenResponse });
      if (!query.response) return null;
      const field = { id: 'vendor', label: '설비사', spec: { kind: 'enum' as const, options: [] }, pinned: true, pinRank: 0, origin: 'field' as const, optionsAnswer: { response: query.response, retry: query.refetch } };
      return <FilterEditorForm field={field} active={undefined} lang="ko" onApply={() => {}} titleId="editor-title" />;
    }
    render(<I18nProvider><PlatformProvider adapter={adapterFor(requestable(partial), async () => ({ status: 'valid', grantedRooms: ['RB1', 'RB2'] }))} registry={registry} slots={{ accessRequest: fakeSlot }}>
      <PlatformPage><OptionsEditor /></PlatformPage>
    </PlatformProvider></I18nProvider>);
    expect(await screen.findByText('설비사 목록을 볼 권한이 없습니다')).toBeTruthy();
    expect(screen.queryByText('이 Scope에 접근 권한이 없습니다')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '권한 요청' }));
    expect(dialogs.at(-1)?.target).toEqual({ kind: 'site', site: 'SITE-B' });
    expect(screen.queryByRole('button', { name: '적용' })).toBeNull();
    expect(screen.queryByRole('button', { name: '지우기' })).toBeNull();
  });

  it('when the last forbidden widget disappears the banner is gone and the focused entry hands focus to the page body', async () => {
    window.history.replaceState(null, '', '/?v=1&scopeId=SITE-B');
    const adapter = adapterFor(requestable(partial), async () => ({ status: 'valid', grantedRooms: ['RB1', 'RB2'] }));
    const okQuery: QueryState<unknown> = { ...forbiddenQuery, response: { ...forbiddenResponse, outcome: 'ok' } };
    const tree = (query: QueryState<unknown>) => <I18nProvider><PlatformProvider adapter={adapter} registry={registry} slots={{ accessRequest: fakeSlot }}>
      <PlatformPage><ResultWidget query={query} name="Widget A" /></PlatformPage>
    </PlatformProvider></I18nProvider>;
    const view = render(tree(forbiddenQuery));
    const button = await screen.findByRole('button', { name: '권한 요청' });
    button.focus();
    view.rerender(tree(okQuery));
    await vi.waitFor(() => { if (view.container.querySelector('[data-access-request]')) throw new Error('request entry still there'); });
    expect(screen.queryByRole('button', { name: '권한 요청' })).toBeNull();
    expect(document.activeElement?.hasAttribute('data-platform-page-content')).toBe(true);
  });

  it.each([
    ['the last forbidden widget disappears', null],
    ['the owner page is disposed', null],
    ['the last forbidden widget disappears', 'dialog'],
    ['the last forbidden widget disappears', 'alertdialog'],
  ] as const)('focus the user moved outside the entry and its open dialog stays there when %s (unrelated %s; review C3)', async (removal, container) => {
    window.history.replaceState(null, '', '/?v=1&scopeId=SITE-B');
    const adapter = adapterFor(requestable(partial), async () => ({ status: 'valid', grantedRooms: ['RB1', 'RB2'] }));
    const okQuery: QueryState<unknown> = { ...forbiddenQuery, response: { ...forbiddenResponse, outcome: 'ok' } };
    const tree = (query: QueryState<unknown>, page: boolean) => <I18nProvider><PlatformProvider adapter={adapter} registry={registry} slots={{ accessRequest: fakeSlot }}>
      {page ? <PlatformPage><ResultWidget query={query} name="Widget A" /></PlatformPage> : null}
    </PlatformProvider></I18nProvider>;
    const outside = document.createElement('button');
    outside.textContent = 'outside';
    const host = container === null ? outside : Object.assign(document.createElement('div'), { role: container });
    if (host !== outside) { host.setAttribute('role', container ?? ''); host.append(outside); }
    document.body.append(host);
    try {
      const view = render(tree(forbiddenQuery, true));
      fireEvent.click(await screen.findByRole('button', { name: '권한 요청' }));
      expect(screen.getByRole('dialog', { name: 'fake request dialog' })).toBeTruthy();
      outside.focus();
      const blurs: string[] = [];
      outside.addEventListener('blur', () => blurs.push(document.activeElement?.tagName ?? 'none'));
      view.rerender(removal === 'the owner page is disposed' ? tree(forbiddenQuery, false) : tree(okQuery, true));
      await vi.waitFor(() => { if (view.container.querySelector('[data-access-request]')) throw new Error('request entry still there'); });
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
      expect(blurs).toEqual([]);
      expect(document.activeElement).toBe(outside);
    } finally { host.remove(); }
  });

  it('an unknown pending state (loading or failed read) draws the plain request entry in the banner', async () => {
    window.history.replaceState(null, '', '/?v=1&scopeId=SITE-B');
    pendingAnswer = 'unknown';
    renderPage(requestable(partial), fakeSlot);
    expect(await screen.findByRole('button', { name: '권한 요청' })).toBeTruthy();
    expect(screen.queryByText('검토 중')).toBeNull();
  });

  it('reads the pending state from the server data, the same after a remount', async () => {
    window.history.replaceState(null, '', '/?v=1&scopeId=SITE-B');
    pendingTargets = [{ kind: 'site', site: 'SITE-B' }];
    for (let mount = 0; mount < 2; mount++) {
      const view = renderPage(requestable(partial), fakeSlot);
      expect(await screen.findByText('검토 중')).toBeTruthy();
      expect(screen.getByRole('link', { name: '요청 상태' })).toBeTruthy();
      view.unmount();
    }
  });
});

// The real @ap/ui Dialog as the slot's Dialog (portal + autofocus), with a pending state the test flips: the focus paths the fake dialog cannot reach.
describe('focus ownership with the real dialog (portal + autofocus)', () => {
  const store = { pending: false, listeners: new Set<() => void>() };
  const setPending = (pending: boolean) => { store.pending = pending; act(() => store.listeners.forEach(listener => listener())); };
  const realSlot: AccessRequestSlot = {
    supportsExactTarget: true,
    Pending: ({ children }: { target: PermissionRequestTarget; children: (state: AccessRequestState) => ReactNode }) => {
      const pending = useSyncExternalStore(listener => { store.listeners.add(listener); return () => { store.listeners.delete(listener); }; }, () => store.pending);
      return <>{children({ pending, statusHref: pending ? '/permission-requests?id=req-1' : null })}</>;
    },
    Dialog: ({ open, onOpenChange }) => <UiDialog open={open} onOpenChange={onOpenChange}>
      <DialogContent><DialogTitle>request</DialogTitle><DialogDescription>request dialog</DialogDescription><button type="button">inner</button></DialogContent>
    </UiDialog>,
  };
  beforeEach(() => { store.pending = false; });
  const listeners = new Set<() => void>();
  const swapAdapter = (initial: Session, later: Session, validateScope: () => Promise<ScopeCheck>) => {
    let current = initial;
    listeners.clear();
    return { adapter: testAdapter({ session: () => current, validateScope, menuQuery: replyByParams, subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; } }), swap: () => { current = later; act(() => listeners.forEach(listener => listener())); } };
  };
  const openDialog = async (name = '권한 요청') => {
    const trigger = await screen.findByRole('button', { name });
    expect(trigger).not.toHaveAttribute('href');
    fireEvent.click(trigger);
    const dialog = await screen.findByRole('dialog');
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    return dialog;
  };
  const onPageFallback = () => document.activeElement?.hasAttribute('data-platform-page-content') === true;
  const granted = (scopes: readonly ScopeOption[]): Session => ({ ...testSession(['platform:view'], { scopes }), requestableScopes: [] });

  it('pending replaces the opener while the dialog is open: closing returns focus to the status action', async () => {
    window.history.replaceState(null, '', '/?v=1&scopeId=SITE-C');
    render(<I18nProvider><PlatformProvider adapter={adapterFor(requestable(), forbiddenCheck)} registry={registry} slots={{ accessRequest: realSlot }}><PlatformPage><p>page body</p></PlatformPage></PlatformProvider></I18nProvider>);
    const dialog = await openDialog();
    setPending(true);
    fireEvent.keyDown(dialog, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(screen.getByRole('link', { name: '내 권한 요청 보기' })).toHaveFocus());
  });

  it('place (c): the gate is removed by a session swap while the dialog holds focus → focus goes to the page body', async () => {
    window.history.replaceState(null, '', '/?v=1&scopeId=SITE-C');
    let valid = false;
    const { adapter, swap } = swapAdapter(requestable(), granted([{ id: 'SITE-C', label: 'SITE-C', grantedRooms: 1, totalRooms: 1 }]), async () => valid ? { status: 'valid', grantedRooms: ['RC1'] } : { status: 'forbidden', grantedRooms: [] });
    render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry} slots={{ accessRequest: realSlot }}><PlatformPage><p>page body</p></PlatformPage></PlatformProvider></I18nProvider>);
    await openDialog();
    valid = true;
    swap();
    expect(await screen.findByText('page body')).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(onPageFallback()).toBe(true));
  });

  it('place (e): the banner is removed by a session swap while the dialog holds focus → focus goes to the page body', async () => {
    window.history.replaceState(null, '', '/?v=1&scopeId=SITE-B');
    const { adapter, swap } = swapAdapter(requestable([{ id: 'SITE-B', label: 'SITE-B', grantedRooms: 2, totalRooms: 5 }]), granted([{ id: 'SITE-B', label: 'SITE-B', grantedRooms: 2, totalRooms: 2 }]), async () => ({ status: 'valid', grantedRooms: ['RB1', 'RB2'] }));
    const view = render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry} slots={{ accessRequest: realSlot }}><PlatformPage>
      <ResultWidget query={forbiddenQuery} name="Widget A" />
    </PlatformPage></PlatformProvider></I18nProvider>);
    await openDialog();
    swap();
    await waitFor(() => expect(view.container.querySelector('[data-access-request]')).toBeNull());
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(onPageFallback()).toBe(true));
  });
});

describe('request state unknown (#1933): checking and error', () => {
  const gate = (slot: AccessRequestSlot = fakeSlot) => render(<I18nProvider><PlatformProvider adapter={adapterFor(requestable(), forbiddenCheck)} registry={registry} slots={{ accessRequest: slot }}>
    <PlatformPage><p>page body</p></PlatformPage>
  </PlatformProvider></I18nProvider>);
  const banner = (slot: AccessRequestSlot = fakeSlot) => render(<I18nProvider><PlatformProvider adapter={adapterFor(requestable(partial), async () => ({ status: 'valid', grantedRooms: ['RB1', 'RB2'] }))} registry={registry} slots={{ accessRequest: slot }}>
    <PlatformPage><ResultWidget query={forbiddenQuery} name="Widget A" /></PlatformPage>
  </PlatformProvider></I18nProvider>);

  it('place (c) while checking: the request button keeps its place, busy and inert, and the body says why (no live role)', async () => {
    window.history.replaceState(null, '', '/?v=1&scopeId=SITE-C');
    pendingAnswer = 'checking';
    gate();
    expect(await screen.findByText('요청 상태를 확인하는 중입니다.')).toBeTruthy();
    const button = screen.getByRole('button', { name: '권한 요청' });
    expect(button.getAttribute('aria-disabled')).toBe('true');
    expect(button.getAttribute('aria-busy')).toBe('true');
    expect(button.closest('[data-access-request]')?.getAttribute('data-access-request')).toBe('checking');
    fireEvent.click(button);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByText('검토 중')).toBeNull();
  });

  it.each([
    ['checking', '/requests?new=1'],
    ['dialog', '/requests?new=1'],
    ['checking', null],
  ] as const)('hands off Scope focus from %s when the settled request URL is %s', async (initial, settledHref) => {
    window.history.replaceState(null, '', '/?v=1&scopeId=SITE-C');
    let startRead: () => void = () => {};
    let finish: () => void = () => {};
    const Pending: AccessRequestSlot['Pending'] = ({ children }) => {
      const [phase, setPhase] = useState<'dialog' | 'checking' | 'settled'>(initial);
      startRead = () => setPhase('checking');
      finish = () => setPhase('settled');
      switch (phase) {
        case 'dialog': return <>{children({ pending: false, statusHref: null })}</>;
        case 'checking': return <>{children({ pending: null, statusHref: null, requestHref: '/requests?new=1', read: 'checking' })}</>;
        case 'settled': return <>{children({ pending: false, statusHref: null, requestHref: settledHref })}</>;
      }
    };
    gate({ ...fakeSlot, Pending });
    const busy = await screen.findByRole('button', { name: '권한 요청' });
    busy.focus();
    if (initial === 'dialog') act(startRead);
    expect(busy).toHaveAttribute('aria-busy', 'true');
    expect(busy).toHaveFocus();
    act(finish);
    if (settledHref) {
      const link = screen.getByRole('link', { name: '권한 요청' });
      expect(link).toHaveAttribute('href', settledHref);
      expect(link).toHaveFocus();
    } else {
      expect(screen.getByRole('status').closest('[data-platform-page-content]')).toHaveFocus();
    }
  });

  it('place (c) after a failed read: says so, offers 다시 시도, and the request button still opens the dialog', async () => {
    window.history.replaceState(null, '', '/?v=1&scopeId=SITE-C');
    pendingAnswer = 'error';
    gate();
    expect(await screen.findByText('요청 상태를 확인하지 못했습니다. 이미 요청했다면 중복으로 접수되지 않습니다.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    expect(retrySpy).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: '권한 요청' }));
    expect(screen.getByRole('dialog', { name: 'fake request dialog' })).toBeTruthy();
  });

  it('a retry keeps the failure layout and a busy 다시 시도 while the read runs, then settles on the new answer', async () => {
    window.history.replaceState(null, '', '/?v=1&scopeId=SITE-C');
    let phase: 'error' | 'checking' | 'known' = 'error';
    const listeners = new Set<() => void>();
    const bump = () => { for (const listener of listeners) listener(); };
    const slot: AccessRequestSlot = {
      Pending: ({ children }: { target: PermissionRequestTarget; children: (state: AccessRequestState) => ReactNode }) => {
        const current = useSyncExternalStore(listener => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => phase);
        if (current === 'checking') return <>{children({ pending: null, statusHref: null, read: 'checking' })}</>;
        if (current === 'error') return <>{children({ pending: null, statusHref: null, read: 'error', retry: () => { phase = 'checking'; bump(); } })}</>;
        return <>{children({ pending: true, statusHref: '/permission-requests?id=req-1' })}</>;
      },
      Dialog: () => null,
    };
    gate(slot);
    const retry = await screen.findByRole('button', { name: '다시 시도' });
    retry.focus();
    fireEvent.click(retry);
    await waitFor(() => expect(screen.getByRole('button', { name: '다시 시도' }).getAttribute('aria-busy')).toBe('true'));
    expect(screen.getByRole('button', { name: '다시 시도' })).toBe(retry);
    expect(document.activeElement).toBe(retry);
    act(() => { phase = 'known'; bump(); });
    expect(await screen.findByRole('link', { name: '내 권한 요청 보기' })).toHaveAttribute('href', '/permission-requests?id=req-1');
  });

  it('keeps the failure sentence in the body while a retry runs, and focus stays on the pressed 다시 시도 (#1933 review C4)', async () => {
    window.history.replaceState(null, '', '/?v=1&scopeId=SITE-C');
    let phase: 'error' | 'checking' | 'plain' = 'error';
    const listeners = new Set<() => void>();
    const bump = () => { for (const listener of listeners) listener(); };
    const slot: AccessRequestSlot = {
      Pending: ({ children }: { target: PermissionRequestTarget; children: (state: AccessRequestState) => ReactNode }) => {
        const current = useSyncExternalStore(listener => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => phase);
        if (current === 'checking') return <>{children({ pending: null, statusHref: null, read: 'checking' })}</>;
        if (current === 'error') return <>{children({ pending: null, statusHref: null, read: 'error', retry: () => { phase = 'checking'; bump(); } })}</>;
        return <>{children({ pending: null, statusHref: null })}</>;
      },
      Dialog: () => null,
    };
    gate(slot);
    const retry = await screen.findByRole('button', { name: '다시 시도' });
    fireEvent.click(retry);
    await waitFor(() => expect(screen.getByRole('button', { name: '다시 시도' }).getAttribute('aria-busy')).toBe('true'));
    expect(screen.getByText('요청 상태를 확인하지 못했습니다. 이미 요청했다면 중복으로 접수되지 않습니다.')).toBeTruthy();
    expect(screen.queryByText('요청 상태를 확인하는 중입니다.')).toBeNull();
    // The read settles into the plain entry: the retry button is gone and the focus it held goes to the request button (review C2).
    retry.focus();
    act(() => { phase = 'plain'; bump(); });
    await waitFor(() => expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull());
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '권한 요청' }));
  });

  it('the request button is the same element while checking turns into error, so its focus stays (#1933 review C2)', async () => {
    window.history.replaceState(null, '', '/?v=1&scopeId=SITE-C');
    let phase: 'checking' | 'error' = 'checking';
    const listeners = new Set<() => void>();
    const bump = () => { for (const listener of listeners) listener(); };
    const slot: AccessRequestSlot = {
      Pending: ({ children }: { target: PermissionRequestTarget; children: (state: AccessRequestState) => ReactNode }) => {
        const current = useSyncExternalStore(listener => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => phase);
        return <>{children(current === 'checking' ? { pending: null, statusHref: null, read: 'checking' } : { pending: null, statusHref: null, read: 'error', retry: () => {} })}</>;
      },
      Dialog: () => null,
    };
    gate(slot);
    const button = await screen.findByRole('button', { name: '권한 요청' });
    button.focus();
    act(() => { phase = 'error'; bump(); });
    await screen.findByRole('button', { name: '다시 시도' });
    expect(screen.getByRole('button', { name: '권한 요청' })).toBe(button);
    expect(document.activeElement).toBe(button);
  });

  it('place (e) banner while checking keeps the request button busy and says why', async () => {
    window.history.replaceState(null, '', '/?v=1&scopeId=SITE-B');
    pendingAnswer = 'checking';
    banner();
    expect(await screen.findByText('요청 상태를 확인하는 중입니다.', undefined, { timeout: 5000 })).toBeTruthy();
    const button = screen.getByRole('button', { name: '권한 요청' });
    expect(button.getAttribute('aria-disabled')).toBe('true');
    expect(fireEvent.click(button)).toBe(false);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('place (e) banner after a failed read says so shortly, offers 다시 시도 and keeps the request button usable', async () => {
    window.history.replaceState(null, '', '/?v=1&scopeId=SITE-B');
    pendingAnswer = 'error';
    banner();
    expect(await screen.findByText('요청 상태를 확인하지 못했습니다.', undefined, { timeout: 5000 })).toBeTruthy();
    expect(screen.getByRole('button', { name: '다시 시도' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '권한 요청' }).getAttribute('aria-disabled')).toBeNull();
  });
});

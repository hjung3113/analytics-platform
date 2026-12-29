import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { House } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addressStateId, groupId, SHARE_SNAPSHOT_TTL_MS, spaceId, type AddressStateStore, type MenuViewPanels, type PanelInstance, type ShareSnapshotStore } from '@ap/contracts';
import { PlatformPage } from '@ap/components';
import { createBasePathLocation, createRegistry, I18nProvider, PlatformProvider, useSavedViewPanels, useSavedViewSupport } from '@ap/kernel';
import * as kernelHost from '@ap/kernel/host';
import { PaneQueryDraftProvider, PaneScreenProvider, useHostPlatform } from '@ap/kernel/host';
import { memoryStorage, noContext, testAdapter, testSession, testSpace, useToastsForTest } from '@ap/kernel/testing';
import { GlobalContextBar } from '../GlobalContextBar';

const menu = (id: string, over: { context: typeof noContext; query?: { mode: 'live' } | { mode: 'apply'; required: { context: ['time'] } } }) => ({
  id, group: groupId('overview'), primary: id === 'live', label: { ko: id, en: id }, description: { ko: '', en: '' }, path: `/${id}`, icon: House, permission: 'platform:view' as const,
  requiresScope: false, pageType: 'analysis' as const, features: { export: false, savedView: false, annotate: false, compare: false }, pageKeys: ['grain'], ...over,
});
const registry = createRegistry({
  spaces: [testSpace({ homeMenuId: 'live' })],
  groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
  menus: [
    menu('live', { context: { ...noContext, time: 'apply', roomNames: 'apply' }, query: { mode: 'live' } }),
    { ...menu('query', { context: { ...noContext, time: 'apply', roomNames: 'apply' }, query: { mode: 'apply', required: { context: ['time'] } } }) },
  ],
});
const session = testSession(['platform:view']);
const adapter = testAdapter({ session: () => session, validateScope: async () => ({ status: 'valid', scopeId: 'MEM', grantedRooms: ['PHOTO'] }) });
let platform: ReturnType<typeof useHostPlatform>;
function Probe() {
  platform = useHostPlatform();
  const toasts = useToastsForTest();
  return <ul data-testid="toasts">{toasts.map(toast => <li key={toast.id}>{toast.tone}:{toast.text}</li>)}</ul>;
}
const SUCCESS_CONDITIONS = '현재 적용된 조건의 링크를 복사했습니다. 편집 중인 변경은 제외됩니다.';
const SUCCESS_MENU = '조건 없는 메뉴 주소를 복사했습니다.';
const toasts = () => screen.getByTestId('toasts').textContent ?? '';
const selection = Array.from({ length: 130 }, (_, index) => `SYNTH-EQP-${String(index).padStart(4, '0')}`);

function withSelection(href: string) {
  const url = new URL(href, window.location.origin);
  for (const id of selection) url.searchParams.append('selectedEquipmentIds', id);
  expect(url.href.length).toBeGreaterThan(4_000);
  return url.pathname + url.search;
}

function mount(path: string) {
  window.history.replaceState(null, '', path);
  return render(<I18nProvider><PlatformProvider registry={registry} adapter={adapter}><Probe /><GlobalContextBar /></PlatformProvider></I18nProvider>);
}
function clipboard(write: (text: string) => Promise<void>) {
  const writeText = vi.fn(write);
  Object.defineProperty(window, 'isSecureContext', { configurable: true, value: true });
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  return writeText;
}
const main = () => screen.getByRole('button', { name: '현재 조건 공유' });
const chevron = () => screen.getByRole('button', { name: '링크 복사 방식 선택' });

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  localStorage.setItem('platform:lang', 'ko');
  localStorage.setItem('platform:query-bar-collapsed:v1:u1:query', 'false'); /* these tests drive the open editor; the arrival default is pinned in QueryBar.test.tsx (#1892) */
});
afterEach(() => {
  cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals();
  Reflect.deleteProperty(window, 'isSecureContext'); Reflect.deleteProperty(navigator, 'clipboard');
});

describe.each([
  ['live bar', '/mars/live'],
  ['query bar', '/mars/query'],
])('ShareControl in the %s', (_name, path) => {
  const url = `${path}?v=1&scopeId=MEM&roomNames=PHOTO&from=2026-09-25T09:00:00&to=2026-09-26T09:00:00&grain=day&returnTo=%2Forigin&variant=b&x=1`;

  it('copies the address only after its put is acknowledged', async () => {
    const user = userEvent.setup();
    const writeText = clipboard(async () => undefined);
    let acknowledge!: () => void;
    const put = vi.fn<AddressStateStore['put']>(href => new Promise(resolve => {
      acknowledge = () => resolve({ ok: true, value: { id: addressStateId(href) } });
    }));
    window.history.replaceState(null, '', url);
    render(<I18nProvider><PlatformProvider registry={registry} adapter={adapter} addressMode="state"
      addressStates={{ put, open: vi.fn() }}><Probe /><GlobalContextBar /></PlatformProvider></I18nProvider>);
    await user.click(chevron());
    await user.click(screen.getByRole('menuitem', { name: /^주소 복사/ }));
    await waitFor(() => expect(put).toHaveBeenCalled());
    expect(screen.getByText('주소를 저장하는 중입니다…')).toBeInTheDocument();
    expect(writeText).not.toHaveBeenCalled();
    act(acknowledge);
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(window.location.href));
    expect(new URL(window.location.href).searchParams.get('s')).toMatch(/^[0-9A-Za-z]{16}$/);
  });

  it('shows the failed copy feedback and can retry a refused put', async () => {
    const user = userEvent.setup();
    const writeText = clipboard(async () => undefined);
    let refuse!: () => void;
    const put = vi.fn<AddressStateStore['put']>()
      .mockImplementationOnce(() => new Promise(resolve => { refuse = () => resolve({ ok: false, reason: 'conflict' }); }))
      .mockImplementation(async href => ({ ok: true, value: { id: addressStateId(href) } }));
    window.history.replaceState(null, '', url);
    render(<I18nProvider><PlatformProvider registry={registry} adapter={adapter} addressMode="state"
      addressStates={{ put, open: vi.fn() }}><Probe /><GlobalContextBar /></PlatformProvider></I18nProvider>);
    await user.click(chevron());
    await user.click(screen.getByRole('menuitem', { name: /^주소 복사/ }));
    await waitFor(() => expect(put).toHaveBeenCalled());
    act(refuse);
    const failure = await screen.findByRole('dialog', { name: '주소를 복사하지 못했습니다.' });
    expect(writeText).not.toHaveBeenCalled();
    await user.click(within(failure).getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(window.location.href));
  });

  it('is a named group with the exact button names, and the main button is described by the applied-only rule', () => {
    mount(url);
    const group = screen.getByRole('group', { name: '링크 복사' });
    expect(within(group).getByRole('button', { name: '현재 조건 공유' })).toHaveTextContent('현재 조건 공유');
    expect(main()).toHaveAccessibleDescription('적용된 조건의 링크를 복사합니다. 편집 중인 변경은 제외합니다.');
    expect(within(group).getByRole('button', { name: '링크 복사 방식 선택' })).toBeVisible();
    expect(screen.queryByRole('button', { name: '링크 복사' })).toBeNull();
  });

  it('main button copies the applied conditions without returnTo/variant/extras; success only after the write', async () => {
    let release: (() => void) | undefined;
    const writeText = clipboard(() => new Promise<void>(resolve => { release = resolve; }));
    mount(url);
    await waitFor(() => expect(platform.scope.status).toBe('valid'));
    fireEvent.click(main());
    expect(writeText).toHaveBeenCalledTimes(1);
    fireEvent.click(main()); // duplicate activation while pending
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(toasts()).toBe('');
    const written = new URL(String(writeText.mock.calls[0]?.[0]));
    expect(written.pathname).toBe(path);
    expect(written.searchParams.get('v')).toBe('1');
    expect(written.searchParams.get('grain')).toBe('day');
    expect(written.searchParams.get('scopeId')).toBe('MEM');
    for (const key of ['returnTo', 'variant', 'x']) expect(written.searchParams.has(key)).toBe(false);
    act(() => release?.());
    await waitFor(() => expect(toasts()).toContain(`info:${SUCCESS_CONDITIONS}`));
    expect(main()).not.toHaveAttribute('aria-disabled');
  });

  it('menu item copies the bare path and says so; the main button is not changed to the last choice', async () => {
    const user = userEvent.setup();
    const writeText = clipboard(async () => {});
        mount(url);
    await user.click(chevron());
    const items = screen.getAllByRole('menuitem');
    expect(items.map(item => item.textContent)).toEqual([
      '현재 조건 공유적용된 조건의 링크를 복사합니다. 편집 중인 변경은 제외합니다.',
      '메뉴 주소 복사조건 없이 메뉴 주소만 복사합니다.',
    ]);
    await user.click(screen.getByRole('menuitem', { name: '메뉴 주소 복사' }));
    await waitFor(() => expect(toasts()).toContain(`info:${SUCCESS_MENU}`));
    expect(writeText).toHaveBeenCalledWith(window.location.origin + path);
    expect(main()).toHaveTextContent('현재 조건 공유');
  });

  it('keyboard: Enter/Space on the chevron opens without copying, arrows + Enter select once, Escape closes to the chevron without copying', async () => {
    const user = userEvent.setup();
    const writeText = clipboard(async () => {});
        mount(url);
    chevron().focus();
    await user.keyboard('{Enter}');
    expect(await screen.findByRole('menu')).toBeVisible();
    expect(writeText).not.toHaveBeenCalled();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    expect(chevron()).toHaveFocus();
    expect(writeText).not.toHaveBeenCalled();
    await user.keyboard(' ');
    await screen.findByRole('menu');
    await user.keyboard('{ArrowDown}{ArrowDown}{Enter}');
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    expect(String(writeText.mock.calls[0]?.[0])).not.toContain('?');
    main().focus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(2));
  });

  it('a refused write shows the intent-specific failure, the exact link in a read-only field and a retry — never the address-bar advice', async () => {
    const writeText = clipboard(async () => { throw new DOMException('denied', 'NotAllowedError'); });
    mount(url);
    fireEvent.click(main());
    const field = await screen.findByRole('textbox', { name: '복사할 링크' });
    expect(field).toHaveAttribute('readonly');
    expect(field).toHaveValue(String(writeText.mock.calls[0]?.[0]));
    expect(toasts()).toContain('warning:현재 조건 링크를 복사하지 못했습니다.');
    expect(toasts()).not.toContain('주소창');
    expect(toasts()).not.toContain(SUCCESS_CONDITIONS);
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(2));
  });

  it('Retry copies the retained link A, never a rebuilt B, and the field always equals what is copied', async () => {
    const writeText = clipboard(async () => { throw new DOMException('denied', 'NotAllowedError'); });
    mount(url);
    fireEvent.click(main());
    const field = await screen.findByRole('textbox', { name: '복사할 링크' });
    const linkA = String(writeText.mock.calls[0]?.[0]);
    expect(field).toHaveValue(linkA);
    act(() => { window.history.pushState(null, '', url.replace('grain=day', 'grain=week')); window.dispatchEvent(new PopStateEvent('popstate')); });
    await waitFor(() => expect(screen.queryByRole('textbox', { name: '복사할 링크' })).toBeNull());
    for (const call of writeText.mock.calls) expect(String(call[0])).toBe(linkA);
    expect(writeText).toHaveBeenCalledTimes(1);
  });

  it('Retry on an unchanged state writes exactly the retained link', async () => {
    const writeText = clipboard(async () => { throw new DOMException('denied', 'NotAllowedError'); });
    mount(url);
    fireEvent.click(main());
    const field = await screen.findByRole('textbox', { name: '복사할 링크' });
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(2));
    expect(writeText.mock.calls[1]?.[0]).toBe(writeText.mock.calls[0]?.[0]);
    await waitFor(() => expect(screen.getByRole('textbox', { name: '복사할 링크' })).toHaveValue(String(writeText.mock.calls[1]?.[0])));
    expect(field).toBeDefined();
  });

  it('closing the failure overlay returns focus to the initiating control (Escape, Close, Retry; main and chevron)', async () => {
    const user = userEvent.setup();
    clipboard(async () => { throw new DOMException('denied', 'NotAllowedError'); });
    mount(url);
    fireEvent.click(main());
    await screen.findByRole('textbox', { name: '복사할 링크' });
    await user.keyboard('{Escape}');
    await waitFor(() => expect(main()).toHaveFocus());
    fireEvent.click(main());
    await screen.findByRole('textbox', { name: '복사할 링크' });
    await user.click(screen.getByRole('button', { name: '닫기' }));
    await waitFor(() => expect(main()).toHaveFocus());
    await user.click(chevron());
    await user.click(screen.getByRole('menuitem', { name: '메뉴 주소 복사' }));
    await screen.findByRole('textbox', { name: '복사할 링크' });
    await user.keyboard('{Escape}');
    await waitFor(() => expect(chevron()).toHaveFocus());
    await user.click(chevron());
    await user.click(screen.getByRole('menuitem', { name: '메뉴 주소 복사' }));
    await screen.findByRole('textbox', { name: '복사할 링크' });
    await user.click(screen.getByRole('button', { name: '닫기' }));
    await waitFor(() => expect(chevron()).toHaveFocus());
  });

  it('a completed Retry returns focus to the initiating control', async () => {
    const user = userEvent.setup();
    let fail = true;
    clipboard(async () => { if (fail) throw new DOMException('denied', 'NotAllowedError'); });
    mount(url);
    fireEvent.click(main());
    await screen.findByRole('textbox', { name: '복사할 링크' });
    fail = false;
    await user.click(screen.getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(screen.queryByRole('textbox', { name: '복사할 링크' })).toBeNull());
    await waitFor(() => expect(main()).toHaveFocus());
  });

  it('a refused menu write names the menu intent and offers the bare address', async () => {
    const user = userEvent.setup();
    clipboard(async () => { throw new Error('denied'); });
        mount(url);
    await user.click(chevron());
    await user.click(screen.getByRole('menuitem', { name: '메뉴 주소 복사' }));
    expect(await screen.findByRole('textbox', { name: '복사할 링크' })).toHaveValue(window.location.origin + path);
    expect(toasts()).toContain('warning:메뉴 주소를 복사하지 못했습니다.');
  });

  it('an over-long conditions link is refused: message, no write, no link field, menu copy still works', async () => {
    const user = userEvent.setup();
    const writeText = clipboard(async () => {});
    mount(withSelection(`${path}?v=1&scopeId=MEM&roomNames=PHOTO&from=2026-09-25T09:00:00&to=2026-09-26T09:00:00`));
    fireEvent.click(main());
    await waitFor(() => expect(toasts()).toContain('warning:조건 링크가 너무 길어 복사하지 못했습니다. 조건을 줄인 뒤 다시 시도하세요.'));
    expect(writeText).not.toHaveBeenCalled();
    expect(screen.queryByRole('textbox', { name: '복사할 링크' })).toBeNull();
    expect(toasts()).not.toContain('info:');
    await user.click(chevron());
    await user.click(screen.getByRole('menuitem', { name: '메뉴 주소 복사' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
  });
});

describe('QueryBar sharing', () => {
  it('copies the applied state only while the draft has unapplied changes, and says so in the status slot', async () => {
    const writeText = clipboard(async () => {});
    mount('/mars/query?v=1&scopeId=MEM&roomNames=PHOTO&from=2026-09-25T09:00:00&to=2026-09-26T09:00:00');
    await waitFor(() => expect(platform.scope.status).toBe('valid'));
    fireEvent.click(screen.getByRole('button', { name: '최근 7일' }));
    expect(screen.getByText(/^미적용 변경 \d+개 · 공유에서 제외$/)).toBeVisible();
    fireEvent.click(main());
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    const written = new URL(String(writeText.mock.calls[0]?.[0]));
    expect(written.searchParams.get('from')).toBe('2026-09-25T09:00:00');
    expect(written.searchParams.get('to')).toBe('2026-09-26T09:00:00');
  });

  it('says the query was never applied and shares only the actual applied state', async () => {
    const writeText = clipboard(async () => {});
    mount('/mars/query?v=1&scopeId=MEM');
    await waitFor(() => expect(platform.scope.status).toBe('valid'));
    expect(screen.getByText('아직 조회 조건을 적용하지 않았습니다.')).toBeVisible();
    fireEvent.click(main());
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    expect(new URL(String(writeText.mock.calls[0]?.[0])).searchParams.has('from')).toBe(false);
  });
});


describe('short condition sharing (#1869)', () => {
  const BASE_PATH = '/platform';
  const START = '/mars/query?v=1&scopeId=MEM&from=2026-09-25T09%3A00%3A00&to=2026-09-26T09%3A00%3A00&roomNames=PHOTO';
  const LONG = withSelection(START);
  const SNAPSHOT_ID = '0123456789AbCdEf';
  const DAY_MS = 24 * 60 * 60 * 1_000;
  const shortUrl = () => `${window.location.origin}${BASE_PATH}/share/${SNAPSHOT_ID}`;
  const SUCCESS = '조건이 길어 짧은 링크로 복사했습니다. 공유한 시점의 조건이 고정되고, 1일 뒤 만료됩니다.';
  const SUCCESS_DEFAULT = '조건이 길어 짧은 링크로 복사했습니다. 공유한 시점의 조건이 고정되고, 30일 뒤 만료됩니다.';
  const FAILED = '짧은 링크를 만들지 못했습니다. 조건 링크도 너무 길어 복사하지 않았습니다. 잠시 뒤 다시 시도하세요.';
  const EXPIRED = '짧은 링크가 만료되었습니다. 현재 조건 공유를 다시 선택해 새 링크를 복사하세요.';

  function mountWithStore(issue: ShareSnapshotStore['issue'], path = LONG, liveRegistry?: typeof registry) {
    const location = createBasePathLocation(BASE_PATH);
    window.history.replaceState(null, '', BASE_PATH + path);
    let notify: (() => void) | undefined;
    const activeAdapter = testAdapter({
      session: () => session, validateScope: adapter.validateScope,
      subscribe: listener => { notify = listener; return () => { notify = undefined; }; },
    });
    const store: ShareSnapshotStore = {
      issue, open: async () => ({ ok: false, reason: 'unavailable' }), revoke: async () => ({ ok: false, reason: 'unavailable' }),
    };
    render(<I18nProvider><PlatformProvider registry={liveRegistry ?? registry} adapter={activeAdapter} location={location} shareSnapshots={store}
      slots={liveRegistry ? { contextBar: <GlobalContextBar /> } : undefined}>
      <Probe />{liveRegistry ? <PlatformPage><p>Live menu</p></PlatformPage> : <GlobalContextBar />}
    </PlatformProvider></I18nProvider>);
    return () => act(() => notify?.());
  }

  function mockIssue() {
    return vi.fn<ShareSnapshotStore['issue']>().mockImplementation(async () => ({
      ok: true, value: { id: SNAPSHOT_ID, expiresAt: Date.now() + 60_000 },
    }));
  }

  function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason: unknown) => void;
    const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
    return { promise, resolve, reject };
  }

  it.each([
    ['ko', '조회 조건 펼치기', '현재 조건 공유', '선택한 칸의 화면과 적용된 조건을 담은 링크를 복사했습니다.', SUCCESS + ' 선택한 칸의 화면 링크입니다.'],
    ['en', 'Expand query conditions', 'Share current conditions', 'Copied a link to the selected pane’s screen and applied conditions.', 'The conditions were long, so a short link was copied. It keeps the conditions as shared and expires in 1 day. This link opens the selected pane’s screen.'],
  ] as const)('reports pane scope for full and short links from the expanded bar in %s', async (lang, expand, share, fullNotice, shortNotice) => {
    localStorage.setItem('platform:lang', lang);
    const writeText = clipboard(async () => {});
    const issue = mockIssue();
    const store: ShareSnapshotStore = { issue, open: vi.fn(), revoke: vi.fn() };
    const mountPane = (href: string) => {
      const pane = { menuId: 'query', params: {}, query: new URL(href, window.location.origin).search };
      return render(<I18nProvider><PlatformProvider registry={registry} adapter={adapter} shareSnapshots={store}>
        <Probe /><PaneQueryDraftProvider screens={{ p1: pane }}>
          <PaneScreenProvider paneId="p1" screen={pane} onChange={() => {}} onLeave={() => {}}><GlobalContextBar /></PaneScreenProvider>
        </PaneQueryDraftProvider>
      </PlatformProvider></I18nProvider>);
    };
    const copy = () => {
      fireEvent.click(screen.getByRole('button', { name: expand }));
      fireEvent.click(screen.getByRole('button', { name: share }));
    };
    const full = mountPane(START);
    copy();
    await waitFor(() => expect(writeText).toHaveBeenCalledExactlyOnceWith(window.location.origin + START));
    const fullText = toasts();
    full.unmount();
    mountPane(LONG);
    copy();
    await waitFor(() => expect(toasts()).toContain(shortNotice));
    expect(issue).toHaveBeenCalledExactlyOnceWith({ menuId: 'query', href: LONG });
    expect(writeText).toHaveBeenLastCalledWith(`${window.location.origin}/share/${SNAPSHOT_ID}`);
    expect(fullText).toContain(fullNotice);
  });

  it('keeps copying v1 links that fit, even with a store', async () => {
    const writeText = clipboard(async () => {});
    const issue = mockIssue();
    mountWithStore(issue, START);
    fireEvent.click(main());
    await waitFor(() => expect(toasts()).toContain(`info:${SUCCESS_CONDITIONS}`));
    expect(writeText).toHaveBeenCalledWith(window.location.origin + BASE_PATH + START);
    expect(issue).not.toHaveBeenCalled();
  });

  it('issues from the app-relative applied link and copies the short link under the deployment base path', async () => {
    const writeText = clipboard(async () => {});
    const issue = mockIssue();
    mountWithStore(issue, LONG + '&returnTo=%2Forigin&variant=b');
    fireEvent.click(main());
    await waitFor(() => expect(toasts()).toContain(`info:${SUCCESS}`));
    expect(issue).toHaveBeenCalledExactlyOnceWith({ menuId: 'query', href: LONG });
    expect(writeText).toHaveBeenCalledExactlyOnceWith(shortUrl());
  });

  it.each(['unavailable', 'conflict', 'invalid', 'forbidden'] as const)('warns without copying or opening a fallback on %s', async reason => {
    const writeText = clipboard(async () => {});
    mountWithStore(vi.fn<ShareSnapshotStore['issue']>().mockResolvedValue({ ok: false, reason, detail: 'private issue detail' }));
    fireEvent.click(main());
    await waitFor(() => expect(toasts()).toBe(`warning:${FAILED}`));
    expect(writeText).not.toHaveBeenCalled();
    expect(screen.queryByRole('textbox', { name: '복사할 링크' })).toBeNull();
  });

  it('keeps the refused short link available and retries copying the exact link', async () => {
    const issue = mockIssue();
    const writeText = clipboard(async () => { throw new DOMException('denied', 'NotAllowedError'); });
    mountWithStore(issue);
    fireEvent.click(main());
    expect(await screen.findByRole('textbox', { name: '복사할 링크' })).toHaveValue(shortUrl());
    expect(screen.getByRole('textbox', { name: '복사할 링크' })).toHaveAttribute('readonly');
    writeText.mockResolvedValue(undefined);
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(toasts()).toContain(`info:${SUCCESS}`));
    expect(writeText.mock.calls).toEqual([[shortUrl()], [shortUrl()]]);
    expect(issue).toHaveBeenCalledOnce();
  });

  it('warns when a short link expires during the clipboard write and directs the user to share again', async () => {
    const at = Date.now();
    const now = vi.spyOn(Date, 'now').mockReturnValue(at);
    const copied = deferred<void>();
    const writeText = clipboard(() => copied.promise);
    mountWithStore(mockIssue());
    fireEvent.click(main());
    await waitFor(() => expect(writeText).toHaveBeenCalledExactlyOnceWith(shortUrl()));
    expect(toasts()).toBe('');

    now.mockReturnValue(at + 60_000);
    await act(async () => { copied.resolve(); });

    expect(toasts()).toBe(`warning:${EXPIRED}`);
    expect(screen.queryByRole('textbox', { name: '복사할 링크' })).toBeNull();
  });

  it('keeps the field when a short-link write is refused at expiry, and Retry copies a renewed link', async () => {
    const at = Date.now();
    const now = vi.spyOn(Date, 'now').mockReturnValue(at);
    const renewedId = 'fedcba9876543210';
    const issue = mockIssue().mockResolvedValueOnce({ ok: true, value: { id: SNAPSHOT_ID, expiresAt: at + 60_000 } })
      .mockResolvedValueOnce({ ok: true, value: { id: renewedId, expiresAt: at + SHARE_SNAPSHOT_TTL_MS } });
    const refused = deferred<void>();
    const writeText = clipboard(() => refused.promise);
    mountWithStore(issue);
    fireEvent.click(main());
    await waitFor(() => expect(writeText).toHaveBeenCalledExactlyOnceWith(shortUrl()));

    now.mockReturnValue(at + 60_000);
    await act(async () => { refused.reject(new DOMException('denied', 'NotAllowedError')); });

    expect(toasts()).toBe('warning:짧은 링크를 복사하지 못했고, 그사이 링크가 만료되었습니다. 다시 시도를 누르면 새 링크를 복사합니다.');
    expect(screen.getByRole('textbox', { name: '복사할 링크' })).toHaveValue(shortUrl());
    writeText.mockResolvedValue(undefined);
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));

    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(2));
    expect(writeText).toHaveBeenNthCalledWith(2, `${window.location.origin}${BASE_PATH}/share/${renewedId}`);
  });

  it('keeps the held-panel notice from the start of the short-link write and reports days left at completion', async () => {
    const at = Date.now();
    const now = vi.spyOn(Date, 'now').mockReturnValue(at);
    let held = true;
    vi.spyOn(kernelHost, 'useHoldsPanels').mockReturnValue(() => held);
    const copied = deferred<void>();
    const writeText = clipboard(() => copied.promise);
    mountWithStore(async () => ({ ok: true, value: { id: SNAPSHOT_ID, expiresAt: at + 3 * DAY_MS } }));
    fireEvent.click(main());
    await waitFor(() => expect(writeText).toHaveBeenCalledExactlyOnceWith(shortUrl()));

    held = false;
    now.mockReturnValue(at + 30 * 60 * 60 * 1_000);
    await act(async () => { copied.resolve(); });

    expect(toasts()).toBe('info:조건이 길어 짧은 링크로 복사했습니다. 공유한 시점의 조건이 고정되고, 2일 뒤 만료됩니다. 선택 유지 중인 패널은 저장해야 전달됩니다.');
  });

  it('writes a new short URL when retrying an expired short link from the read-only field', async () => {
    const at = Date.now();
    const now = vi.spyOn(Date, 'now').mockReturnValue(at);
    const renewedId = 'fedcba9876543210';
    const issue = mockIssue().mockResolvedValueOnce({ ok: true, value: { id: SNAPSHOT_ID, expiresAt: at + 60_000 } })
      .mockResolvedValueOnce({ ok: true, value: { id: renewedId, expiresAt: at + SHARE_SNAPSHOT_TTL_MS } });
    const writeText = clipboard(async () => {});
    writeText.mockRejectedValueOnce(new DOMException('denied', 'NotAllowedError'));
    mountWithStore(issue);
    fireEvent.click(main());
    expect(await screen.findByRole('textbox', { name: '복사할 링크' })).toHaveValue(shortUrl());

    now.mockReturnValue(at + 60_000);
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));

    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(2));
    expect(writeText).toHaveBeenNthCalledWith(2, `${window.location.origin}${BASE_PATH}/share/${renewedId}`);
    expect(issue).toHaveBeenNthCalledWith(2, { menuId: 'query', href: LONG });
    await waitFor(() => expect(toasts()).toContain(`info:${SUCCESS_DEFAULT}`));
  });

  it('reports 30 days on a fresh default-TTL link and the remaining days when it is shared again', async () => {
    const at = Date.now();
    const now = vi.spyOn(Date, 'now').mockReturnValue(at);
    const writeText = clipboard(async () => {});
    const issue = mockIssue().mockResolvedValue({ ok: true, value: { id: SNAPSHOT_ID, expiresAt: at + SHARE_SNAPSHOT_TTL_MS } });
    mountWithStore(issue);
    fireEvent.click(main());
    await waitFor(() => expect(toasts()).toBe(`info:${SUCCESS_DEFAULT}`));

    now.mockReturnValue(at + 4 * DAY_MS);
    fireEvent.click(main());

    await waitFor(() => expect(toasts()).toContain('26일 뒤 만료됩니다.'));
    expect(writeText.mock.calls).toEqual([[shortUrl()], [shortUrl()]]);
    expect(issue).toHaveBeenCalledOnce();
  });

  it('closes the short fallback when the applied conditions change', async () => {
    clipboard(async () => { throw new DOMException('denied', 'NotAllowedError'); });
    mountWithStore(mockIssue());
    fireEvent.click(main());
    await screen.findByRole('textbox', { name: '복사할 링크' });
    act(() => { platform.navigate(LONG + '&grain=hour'); });
    await waitFor(() => expect(screen.queryByRole('textbox', { name: '복사할 링크' })).toBeNull());
  });

  it('offers the refused short link from the folded bar when the issue started in the expanded bar', async () => {
    const issued = deferred<Awaited<ReturnType<ShareSnapshotStore['issue']>>>();
    clipboard(async () => { throw new DOMException('denied', 'NotAllowedError'); });
    mountWithStore(() => issued.promise);
    fireEvent.click(main());
    fireEvent.click(screen.getByRole('button', { name: '조회 조건 접기' }));
    expect(screen.queryByRole('button', { name: '현재 조건 공유' })).toBeNull();

    await act(async () => { issued.resolve({ ok: true, value: { id: SNAPSHOT_ID, expiresAt: Date.now() + 60_000 } }); });
    expect(await screen.findByRole('textbox', { name: '복사할 링크' })).toHaveValue(shortUrl());
    fireEvent.click(screen.getByRole('button', { name: '닫기' }));
    await waitFor(() => expect(screen.getByRole('button', { name: '조회 조건 동작' })).toHaveFocus());
  });

  it.each(['copied', 'refused'] as const)('issues from a live eqv:focus bar carrying an unused selection, with the clipboard %s', async outcome => {
    const issued = deferred<Awaited<ReturnType<ShareSnapshotStore['issue']>>>();
    const issue = vi.fn(() => issued.promise);
    const writeText = clipboard(async () => {
      if (outcome === 'refused') throw new DOMException('denied', 'NotAllowedError');
    });
    const liveMenuId = 'eqv:focus';
    const livePath = '/tools/eqv-focus';
    const liveRegistry = createRegistry({
      spaces: registry.spaces,
      groups: [...registry.groups, { id: groupId('tools'), label: { ko: '도구', en: 'Tools' }, icon: House, space: null }],
      menus: [...registry.menus, { ...menu(liveMenuId, { context: { ...noContext, time: 'apply' }, query: { mode: 'live' } }), group: groupId('tools'), path: livePath, primary: true }],
    });
    const href = withSelection(`${livePath}?v=1&from=2026-09-25T09:00:00&to=2026-09-26T09:00:00`);
    mountWithStore(issue, href, liveRegistry);
    const trigger = screen.getByRole('button', { name: '조회 조건 동작' });
    fireEvent.click(trigger);
    const actions = await screen.findByRole('dialog', { name: '조회 조건 동작' });
    fireEvent.click(within(actions).getByRole('button', { name: '현재 조건 공유' }));
    expect(issue).toHaveBeenCalledExactlyOnceWith({ menuId: liveMenuId, href });
    fireEvent.keyDown(actions, { key: 'Escape' });
    await waitFor(() => expect(actions).not.toBeInTheDocument());

    await act(async () => { issued.resolve({ ok: true, value: { id: SNAPSHOT_ID, expiresAt: Date.now() + 60_000 } }); });
    expect(writeText).toHaveBeenCalledExactlyOnceWith(shortUrl());
    if (outcome === 'copied') {
      expect(toasts()).toContain(`info:${SUCCESS}`);
      return;
    }
    expect(await screen.findByRole('textbox', { name: '복사할 링크' })).toHaveValue(shortUrl());
    fireEvent.click(screen.getByRole('button', { name: '닫기' }));
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it('reuses a live snapshot when the same conditions are shared again from the folded menu', async () => {
    const user = userEvent.setup();
    const writeText = clipboard(async () => {});
    const issue = mockIssue();
    mountWithStore(issue);
    fireEvent.click(main());
    await waitFor(() => expect(toasts()).toContain(`info:${SUCCESS}`));
    await user.click(screen.getByRole('button', { name: '조회 조건 접기' }));
    await user.click(screen.getByRole('button', { name: '조회 조건 동작' }));
    await user.click(screen.getByRole('menuitem', { name: '현재 조건 공유' }));
    await waitFor(() => expect(writeText.mock.calls).toEqual([[shortUrl()], [shortUrl()]]));
    expect(issue).toHaveBeenCalledOnce();
  });

  it('issues a fresh snapshot after the memoized snapshot expires', async () => {
    const writeText = clipboard(async () => {});
    const issue = mockIssue();
    const now = vi.spyOn(Date, 'now');
    const at = Date.now();
    now.mockReturnValue(at);
    mountWithStore(issue);
    fireEvent.click(main());
    await waitFor(() => expect(toasts()).toContain(`info:${SUCCESS}`));
    now.mockReturnValue(at + 60_001);
    fireEvent.click(main());
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(2));
    expect(issue).toHaveBeenCalledTimes(2);
  });

  it('clears the memo after a same-user session change', async () => {
    const writeText = clipboard(async () => {});
    const issue = mockIssue();
    const changeSession = mountWithStore(issue);
    fireEvent.click(main());
    await waitFor(() => expect(toasts()).toContain(`info:${SUCCESS}`));
    changeSession();
    fireEvent.click(main());
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(2));
    expect(issue).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['Scope', LONG.replace('scopeId=MEM', 'scopeId=FDRY')],
    ['menu', LONG.replace('/mars/query', '/mars/live')],
  ])('clears the memo after leaving and returning to the same %s', async (_boundary, away) => {
    const writeText = clipboard(async () => {});
    const issue = mockIssue();
    mountWithStore(issue);
    fireEvent.click(main());
    await waitFor(() => expect(writeText).toHaveBeenCalledOnce());
    act(() => { platform.navigate(away); });
    act(() => { platform.navigate(LONG); });
    fireEvent.click(main());
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(2));
    expect(issue).toHaveBeenCalledTimes(2);
  });

  it('drops a pending issue response after a session change', async () => {
    const writeText = clipboard(async () => {});
    const issued = deferred<Awaited<ReturnType<ShareSnapshotStore['issue']>>>();
    const changeSession = mountWithStore(() => issued.promise);
    fireEvent.click(main());
    changeSession();
    await act(async () => { issued.resolve({ ok: true, value: { id: SNAPSHOT_ID, expiresAt: Date.now() + 60_000 } }); });
    expect(writeText).not.toHaveBeenCalled();
    expect(toasts()).toBe('');
  });

  it('stays busy across issuance and clipboard writing and blocks duplicate clicks', async () => {
    const issued = deferred<Awaited<ReturnType<ShareSnapshotStore['issue']>>>();
    const copied = deferred<void>();
    const writeText = clipboard(() => copied.promise);
    const issue = vi.fn(() => issued.promise);
    mountWithStore(issue);
    fireEvent.click(main());
    expect(main()).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(main());
    expect(issue).toHaveBeenCalledOnce();
    expect(writeText).not.toHaveBeenCalled();
    await act(async () => { issued.resolve({ ok: true, value: { id: SNAPSHOT_ID, expiresAt: Date.now() + 60_000 } }); });
    expect(writeText).toHaveBeenCalledOnce();
    expect(main()).toHaveAttribute('aria-disabled', 'true');
    expect(toasts()).toBe('');
    fireEvent.click(main());
    expect(writeText).toHaveBeenCalledOnce();
    await act(async () => { copied.resolve(); });
    expect(main()).not.toHaveAttribute('aria-disabled');
    expect(toasts()).toContain(`info:${SUCCESS}`);
  });

  // Slice check I-01: the folded menu and the live actions popover can close while the issue is pending, so the pending issue must stay visible and announced.
  const ISSUING = '짧은 링크를 만드는 중입니다…';
  const issuingStatus = () => document.querySelector('[data-share-issuing-status]');
  const spinner = (button: HTMLElement) => button.querySelector('svg.animate-spin');
  const resolveIssued = (issued: ReturnType<typeof deferred<Awaited<ReturnType<ShareSnapshotStore['issue']>>>>) =>
    act(async () => { issued.resolve({ ok: true, value: { id: SNAPSHOT_ID, expiresAt: Date.now() + 60_000 } }); });

  it('marks the expanded main button busy in place and announces the pending issue', async () => {
    clipboard(async () => {});
    const issued = deferred<Awaited<ReturnType<ShareSnapshotStore['issue']>>>();
    mountWithStore(() => issued.promise);
    const region = issuingStatus();
    expect(region).toHaveAttribute('aria-live', 'polite');
    expect(region).toHaveTextContent('');
    expect(spinner(main())).toBeNull();
    fireEvent.click(main());
    expect(main()).toHaveAttribute('aria-busy', 'true');
    expect(main()).toHaveAccessibleName('현재 조건 공유');
    expect(spinner(main())).not.toBeNull();
    expect(issuingStatus()).toBe(region);
    expect(region).toHaveTextContent(ISSUING);
    await resolveIssued(issued);
    await waitFor(() => expect(toasts()).toContain(`info:${SUCCESS}`));
    expect(main()).not.toHaveAttribute('aria-busy');
    expect(spinner(main())).toBeNull();
    expect(issuingStatus()).toBe(region);
    expect(region).toHaveTextContent('');
  });

  it('keeps the pending issue on the folded overflow trigger after its menu closes, and issues once', async () => {
    clipboard(async () => {});
    const issued = deferred<Awaited<ReturnType<ShareSnapshotStore['issue']>>>();
    const issue = vi.fn(() => issued.promise);
    mountWithStore(issue);
    fireEvent.click(screen.getByRole('button', { name: '조회 조건 접기' }));
    const user = userEvent.setup();
    const overflow = screen.getByRole('button', { name: '조회 조건 동작' });
    const region = issuingStatus();
    expect(spinner(overflow)).toBeNull();
    await user.click(overflow);
    await user.click(screen.getByRole('menuitem', { name: '현재 조건 공유' }));
    expect(screen.queryByRole('menu')).toBeNull();
    expect(overflow).toHaveAttribute('aria-busy', 'true');
    expect(spinner(overflow)).not.toBeNull();
    expect(issuingStatus()).toBe(region);
    expect(region).toHaveTextContent(ISSUING);
    await user.click(overflow);
    expect(screen.getByRole('menuitem', { name: '현재 조건 공유' })).toHaveAttribute('aria-disabled', 'true');
    await user.keyboard('{Escape}');
    expect(issue).toHaveBeenCalledOnce();
    await resolveIssued(issued);
    await waitFor(() => expect(toasts()).toContain(`info:${SUCCESS}`));
    expect(overflow).not.toHaveAttribute('aria-busy');
    expect(spinner(overflow)).toBeNull();
    expect(issuingStatus()).toBe(region);
    expect(region).toHaveTextContent('');
  });

  it('keeps the pending issue on the live actions trigger after its popover closes', async () => {
    clipboard(async () => {});
    const issued = deferred<Awaited<ReturnType<ShareSnapshotStore['issue']>>>();
    mountWithStore(() => issued.promise, withSelection('/mars/live?v=1&from=2026-09-25T09:00:00&to=2026-09-26T09:00:00'), registry);
    const trigger = screen.getByRole('button', { name: '조회 조건 동작' });
    const region = issuingStatus();
    expect(spinner(trigger)).toBeNull();
    fireEvent.click(trigger);
    const actions = await screen.findByRole('dialog', { name: '조회 조건 동작' });
    fireEvent.click(within(actions).getByRole('button', { name: '현재 조건 공유' }));
    fireEvent.keyDown(actions, { key: 'Escape' });
    await waitFor(() => expect(actions).not.toBeInTheDocument());
    expect(trigger).toHaveAttribute('aria-busy', 'true');
    expect(spinner(trigger)).not.toBeNull();
    expect(issuingStatus()).toBe(region);
    expect(region).toHaveTextContent(ISSUING);
    await resolveIssued(issued);
    await waitFor(() => expect(toasts()).toContain(`info:${SUCCESS}`));
    expect(trigger).not.toHaveAttribute('aria-busy');
    expect(spinner(trigger)).toBeNull();
    expect(issuingStatus()).toBe(region);
    expect(region).toHaveTextContent('');
  });
});

it('copies applied conditions directly from the folded overflow without a second trigger', async () => {
  const user = userEvent.setup();
  const writeText = clipboard(async () => {});
  mount('/mars/query?v=1&scopeId=MEM&roomNames=PHOTO&from=2026-09-25T09:00:00&to=2026-09-26T09:00:00');
  await waitFor(() => expect(platform.scope.status).toBe('valid'));
  await user.click(screen.getByRole('button', { name: '조회 조건 접기' }));
  expect(screen.queryByRole('button', { name: '현재 조건 공유' })).toBeNull();
  const overflow = screen.getByRole('button', { name: '조회 조건 동작' });
  await user.click(overflow);
  await user.click(screen.getByRole('menuitem', { name: '현재 조건 공유' }));
  expect(writeText).toHaveBeenCalledTimes(1);
  expect(new URL(String(writeText.mock.calls[0]?.[0])).searchParams.get('roomNames')).toBe('PHOTO');
  await waitFor(() => expect(overflow).toHaveFocus());
});

// #2862: held panel values never reach the address, so the conditions link says how to pass them on.
describe('ShareControl with held panels (#2862)', () => {
  const viewRegistry = createRegistry({
    spaces: [testSpace({ homeMenuId: 'live' })],
    groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
    menus: [
      menu('live', { context: { ...noContext, time: 'apply' }, query: { mode: 'live' } }),
      { ...menu('query', { context: { ...noContext, time: 'apply' }, query: { mode: 'apply', required: { context: ['time'] } } }), savedViews: 'screen' as const, features: { export: false, savedView: true, annotate: false, compare: false } },
    ],
  });
  const source: PanelInstance = { id: 'trend', source: { kind: 'declared', panel: 'trend' }, inputs: [], outputs: [{ key: 'room', dimension: 'room', shape: 'set' }] };
  const panelsWith = (mode: 'hold' | 'follow'): MenuViewPanels => ({ version: 1, instances: [source, {
    id: 'table', source: { kind: 'declared', panel: 'table' }, outputs: [],
    inputs: [mode === 'hold' ? { key: 'room', from: 'trend.room', mode, value: { shape: 'set', values: ['PHOTO'] } } : { key: 'room', from: 'trend.room', mode }],
  }] });
  function Screen({ panels }: { panels: MenuViewPanels }) {
    useSavedViewSupport({ menuId: 'query', menuSchemaVersion: 1, contextKeys: [], pageKeys: [] });
    useSavedViewPanels({ value: panels, onOpen: () => {} });
    return null;
  }
  it.each([
    ['hold', `${SUCCESS_CONDITIONS} 선택 유지 중인 패널은 저장해야 전달됩니다.`],
    ['follow', SUCCESS_CONDITIONS],
  ] as const)('a %s panel copies with the matching notice', async (mode, notice) => {
    const writeText = clipboard(async () => {});
    window.history.replaceState(null, '', '/mars/query?v=1&scopeId=MEM&from=2026-09-25T09:00:00&to=2026-09-26T09:00:00');
    render(<I18nProvider><PlatformProvider registry={viewRegistry} adapter={adapter}><Probe /><Screen panels={panelsWith(mode)} /><GlobalContextBar /></PlatformProvider></I18nProvider>);
    await waitFor(() => expect(platform.scope.status).toBe('valid'));
    fireEvent.click(main());
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(toasts()).toBe(`info:${notice}`));
  });

  it('shares the live line from context actions with the held-panel notice and an applied-only URL', async () => {
    const writeText = clipboard(async () => {});
    // The Registry permits held-panel registration only on Apply menus. Supply the host signal at the share-control seam.
    vi.spyOn(kernelHost, 'useHoldsPanels').mockReturnValue(() => true);
    const path = '/mars/live?v=1&scopeId=MEM&from=2026-09-25T09:00:00&to=2026-09-26T09:00:00';
    window.history.replaceState(null, '', path);
    render(<I18nProvider><PlatformProvider registry={viewRegistry} adapter={adapter} slots={{ contextBar: <GlobalContextBar /> }}>
      <Probe />
      <PlatformPage><p>Live menu</p></PlatformPage>
    </PlatformProvider></I18nProvider>);
    await waitFor(() => expect(platform.scope.status).toBe('valid'));
    fireEvent.click(screen.getByRole('button', { name: '조회 조건 동작' }));
    fireEvent.click(within(await screen.findByRole('dialog', { name: '조회 조건 동작' })).getByRole('button', { name: '현재 조건 공유' }));
    const expected = new URL(path, location.origin);
    await waitFor(() => expect(writeText).toHaveBeenCalledOnce());
    const copied = new URL(writeText.mock.calls[0]![0]);
    expect(copied.pathname).toBe(expected.pathname);
    expect(Object.fromEntries(copied.searchParams)).toEqual(Object.fromEntries(expected.searchParams));
    await waitFor(() => expect(toasts()).toBe(`info:${SUCCESS_CONDITIONS} 선택 유지 중인 패널은 저장해야 전달됩니다.`));
  });
});

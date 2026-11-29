import { lazy } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { groupId, type ShareSnapshotStore } from '@ap/contracts';
import { PanelWorkspace, PlatformPage } from '@ap/components';
import { createRegistry, I18nProvider, PlatformLink, PlatformProvider } from '@ap/kernel';
import * as kernelHost from '@ap/kernel/host';
import { memoryStorage, noContext, testAdapter, testMenu, testSession, testSpace } from '@ap/kernel/testing';
import { GlobalContextBar } from '../../context/GlobalContextBar';
import { AppShell } from '../../frame/AppShell';
import { RouteOutlet } from '../RouteOutlet';

const group = groupId('overview');
const reportGroup = groupId('analytics');
const space = testSpace({ homeMenuId: 'report' });
const ENTRY = '/share/0123456789AbCdEf';
const DESTINATION = '/mars/report?v=1&tag=synthetic-condition';
const ISSUED_AT = Date.UTC(2026, 10, 29, 5, 30);
const opened = { menuId: 'report', href: DESTINATION, issuedAt: ISSUED_AT, expiresAt: ISSUED_AT + 60_000 };
const CLOSED_TITLE = '이 공유 링크는 열 수 없습니다.';
const ERROR_TITLE = '공유 링크를 불러오지 못했습니다.';
const NOTICE = /^공유된 조건입니다/;
const report = testMenu({ id: 'report', group: reportGroup, path: '/report', label: { ko: '보고서', en: 'Report' }, pageKeys: ['tag'],
  component: lazy(async () => ({ default: () => <PlatformPage><PlatformLink href="/">홈으로 이동</PlatformLink></PlatformPage> })) });
const registry = createRegistry({
  spaces: [space],
  groups: [
    { id: group, label: { ko: '개요', en: 'Overview' }, icon: House, space: null },
    { id: reportGroup, label: { ko: '분석', en: 'Analytics' }, icon: House, space: space.id },
  ],
  platformHomeMenuId: 'home',
  menus: [
    testMenu({ component: lazy(async () => ({ default: () => <PlatformPage><PlatformLink href={DESTINATION}>보고서 열기</PlatformLink></PlatformPage> })) }),
    report,
  ],
});
const adapter = testAdapter({ session: () => session });
const session = testSession(['platform:view']);

function mount(open: ShareSnapshotStore['open'], path = ENTRY, host = registry, { contextBar = false } = {}) {
  window.history.replaceState(null, '', path);
  const store: ShareSnapshotStore = {
    open, issue: async () => ({ ok: false, reason: 'unavailable' }), revoke: async () => ({ ok: false, reason: 'unavailable' }),
  };
  const rendered = render(<I18nProvider><PlatformProvider registry={host} adapter={adapter} shareSnapshots={store} slots={contextBar ? { contextBar: <GlobalContextBar /> } : undefined}>
    <AppShell><RouteOutlet /></AppShell>
  </PlatformProvider></I18nProvider>);
  Object.defineProperty(screen.getByRole('main'), 'scrollTo', { value: vi.fn() });
  return rendered;
}

const openReport: ShareSnapshotStore['open'] = async () => ({ ok: true, value: opened });

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  localStorage.setItem('platform:lang', 'ko');
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.useRealTimers(); });

describe('share arrival screen', () => {
  it('shows the screen loading state while the store is opening the link', () => {
    mount(() => new Promise(() => {}));
    expect(within(screen.getByRole('main')).getByRole('status')).toHaveAttribute('aria-busy', 'true');
    expect(document.title).toBe('공유 링크');
  });

  it('shows only the general unavailable state and can navigate home', async () => {
    mount(async () => ({ ok: false, reason: 'unavailable' }), ENTRY + '?tag=synthetic-condition');
    const card = within(screen.getByRole('main'));
    expect(await card.findByText(CLOSED_TITLE)).toBeVisible();
    expect(card.getByText('만료되었거나 폐기되었거나 권한이 없습니다.')).toBeVisible();
    expect(card.queryByText(/synthetic-condition|0123456789AbCdEf/)).toBeNull();
    fireEvent.click(card.getByRole('link', { name: '홈으로' }));
    expect(await card.findByRole('heading', { name: '홈' })).toBeVisible();
    expect(card.queryByText(CLOSED_TITLE)).toBeNull();
  });

  it.each(['openable', 'denied'] as const)('respects a %s space home when the host has no platform home', async access => {
    const host = createRegistry({
      spaces: [space],
      groups: [{ id: reportGroup, label: { ko: '분석', en: 'Analytics' }, icon: House, space: space.id }],
      menus: [{ ...report, primary: true, permission: access === 'openable' ? 'platform:view' : 'console:access' }],
    });
    mount(async () => ({ ok: false, reason: 'unavailable' }), ENTRY, host);
    const main = within(screen.getByRole('main'));
    expect(await main.findByText(CLOSED_TITLE)).toBeVisible();
    if (access === 'denied') {
      expect(main.queryByRole('link', { name: '홈으로' })).toBeNull();
    } else {
      const home = main.getByRole('link', { name: '홈으로' });
      expect(home).toHaveAttribute('href', '/mars/report?v=1');
      fireEvent.click(home);
      expect(await main.findByRole('heading', { name: '보고서' })).toBeVisible();
    }
  });

  it('shows the retry action on an open error and retries through the kernel', async () => {
    const open = vi.fn<ShareSnapshotStore['open']>()
      .mockRejectedValueOnce(new Error('synthetic-condition'))
      .mockImplementationOnce(openReport);
    mount(open);
    const card = within(screen.getByRole('main'));
    expect(await card.findByText(ERROR_TITLE)).toBeVisible();
    expect(card.getByRole('status')).toHaveClass('bg-accent-warn-soft');
    expect(card.getByText('잠시 뒤 다시 시도하세요.')).toBeVisible();
    expect(card.queryByText('synthetic-condition')).toBeNull();
    fireEvent.click(card.getByRole('button', { name: '다시 시도' }));
    expect(await card.findByRole('heading', { name: '보고서' })).toBeVisible();
    expect(open).toHaveBeenCalledTimes(2);
    expect(card.queryByText(ERROR_TITLE)).toBeNull();
  });

  it('renders no share content when the kernel reports done', () => {
    vi.spyOn(kernelHost, 'useShareArrival').mockReturnValue({ kind: 'done' });
    mount(openReport);
    expect(screen.getByRole('main').textContent).toBe('');
  });
});

describe('share destination notice', () => {
  it('renders the formatted instant in the page title region', async () => {
    vi.stubEnv('TZ', 'Asia/Seoul');
    vi.setSystemTime(ISSUED_AT + 1_000);
    mount(openReport);
    const title = await screen.findByRole('heading', { name: '보고서' });
    const notice = screen.getByText(NOTICE);
    expect(notice).toHaveTextContent('공유된 조건입니다 · 11월 29일 14:30 기준 · 내 권한으로 다시 조회했습니다.');
    expect(title.closest('[data-page-sticky-header]')).toContainElement(notice);
    expect(title.compareDocumentPosition(notice) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(window.location.pathname + window.location.search).toBe(DESTINATION);
  });

  it('focuses the destination title with no tooltip before the first Tab', async () => {
    mount(openReport);
    fireEvent.pointerMove(screen.getByRole('main'), { pointerType: 'mouse' });
    expect(await screen.findByRole('heading', { name: '보고서' })).toHaveFocus();
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it('restores every id of an over-limit v1 selection after arrival', async () => {
    const ids = Array.from({ length: 130 }, (_, index) => `SYNTH-EQP-${String(index).padStart(4, '0')}`);
    const target = new URL(DESTINATION, window.location.origin);
    for (const id of ids) target.searchParams.append('selectedEquipmentIds', id);
    expect(target.href.length).toBeGreaterThan(4_000);
    mount(async () => ({ ok: true, value: { ...opened, href: target.pathname + target.search } }));
    await screen.findByText(NOTICE);
    expect(new URLSearchParams(window.location.search).getAll('selectedEquipmentIds')).toEqual(ids);
  });

  it.each(['inline', 'workspace'] as const)('keeps the notice above the %s Apply bar while scrolling and toggling the editor', async mode => {
    const host = createRegistry({
      spaces: [space],
      groups: [{ id: reportGroup, label: { ko: '분석', en: 'Analytics' }, icon: House, space: space.id }],
      menus: [{ ...report, primary: true, pageType: 'analysis', context: { ...noContext, time: 'apply' }, query: { mode: 'apply', required: { context: ['time'] } },
        component: lazy(async () => ({ default: () => <PlatformPage layout={mode === 'workspace' ? 'fill' : 'flow'}>
          {mode === 'workspace' && <PanelWorkspace persistKey="share-test" label={{ ko: '작업 영역', en: 'Workspace' }} initialPreset="default" initialMode="stack"
            presets={[{ id: 'default', label: { ko: '기본', en: 'Default' }, layout: { type: 'group', panels: ['chart'] } }]}
            panels={[{ id: 'chart', primary: true, title: { ko: '차트', en: 'Chart' }, render: () => <p>Chart</p> }]} />}
          <div style={{ minHeight: 1_800 }}>Scrollable report</div>
        </PlatformPage> })) }],
    });
    const titleHeight = 108;
    const barHeight = 48;
    const resize = new Set<() => void>();
    vi.stubGlobal('ResizeObserver', class {
      constructor(private callback: ResizeObserverCallback) {}
      private notify = () => this.callback([], this as unknown as ResizeObserver);
      observe(target: Element) { if (target.hasAttribute('data-page-sticky-header')) resize.add(this.notify); }
      unobserve() {}
      disconnect() { resize.delete(this.notify); }
    });
    const measure = HTMLElement.prototype.getBoundingClientRect;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.hasAttribute('data-page-sticky-header')) return new DOMRect(0, 0, 900, titleHeight);
      if (this.hasAttribute('data-query-bar')) return new DOMRect(0, titleHeight, 900, barHeight);
      return measure.call(this);
    });
    localStorage.setItem('platform:query-bar-collapsed:v1:u1:report', 'true');
    const href = `${DESTINATION}&from=2026-09-25T09:00:00&to=2026-09-26T09:00:00`;
    const { unmount } = mount(async () => ({ ok: true, value: { ...opened, href } }), ENTRY, host, { contextBar: true });
    const notice = await screen.findByText(NOTICE);
    const main = screen.getByRole('main');
    const page = notice.closest<HTMLElement>('[data-platform-page]')!;
    const bar = () => page.querySelector<HTMLElement>('[data-query-bar]')!;
    expect(bar().querySelector('[data-workspace-query-row]') !== null).toBe(mode === 'workspace');
    main.scrollTop = 300;
    fireEvent.scroll(main);
    const checkChrome = (sticky: boolean) => {
      act(() => resize.forEach(notify => notify()));
      expect(bar().classList.contains('top-[var(--page-query-sticky-top,50px)]')).toBe(sticky);
      expect(page.style.getPropertyValue('--page-query-sticky-top')).toBe(`${titleHeight}px`);
      expect(page.style.getPropertyValue('--page-sticky-offset')).toBe(`${titleHeight + (sticky ? barHeight : 0)}px`);
      expect(notice).toBeVisible();
    };
    checkChrome(true);
    fireEvent.click(screen.getByRole('button', { name: '조회 조건 펼치기' }));
    expect(screen.getByRole('button', { name: '조회 조건 접기' })).toBeVisible();
    checkChrome(mode === 'workspace');
    unmount();
    mount(openReport, href, host, { contextBar: true });
    const body = await screen.findByText('Scrollable report');
    expect(body.closest<HTMLElement>('[data-platform-page]')!.style.getPropertyValue('--page-query-sticky-top')).toBe('');
  });

  it('clears the notice when leaving and reopening the same menu', async () => {
    mount(openReport);
    await screen.findByText(NOTICE);
    fireEvent.click(screen.getByRole('link', { name: '홈으로 이동' }));
    expect(screen.queryByText(NOTICE)).toBeNull();
    fireEvent.click(await screen.findByRole('link', { name: '보고서 열기' }));
    expect(await screen.findByRole('heading', { name: '보고서' })).toBeVisible();
    expect(screen.queryByText(NOTICE)).toBeNull();
  });

  it('keeps the restored conditions after reload and clears the notice', async () => {
    const { unmount } = mount(openReport);
    await screen.findByText(NOTICE);
    const destination = window.location.pathname + window.location.search;
    unmount();
    const open = vi.fn(openReport);
    mount(open, destination);
    expect(await screen.findByRole('heading', { name: '보고서' })).toBeVisible();
    expect(window.location.pathname + window.location.search).toBe(DESTINATION);
    expect(screen.queryByText(NOTICE)).toBeNull();
    expect(open).not.toHaveBeenCalled();
  });
});

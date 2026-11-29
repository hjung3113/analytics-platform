import { lazy } from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { formatInstant, groupId, type ShareSnapshotStore } from '@ap/contracts';
import { PlatformPage } from '@ap/components';
import { createRegistry, I18nProvider, PlatformLink, PlatformProvider } from '@ap/kernel';
import * as kernelHost from '@ap/kernel/host';
import { memoryStorage, testAdapter, testMenu, testSession, testSpace } from '@ap/kernel/testing';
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
const registry = createRegistry({
  spaces: [space],
  groups: [
    { id: group, label: { ko: '개요', en: 'Overview' }, icon: House, space: null },
    { id: reportGroup, label: { ko: '분석', en: 'Analytics' }, icon: House, space: space.id },
  ],
  platformHomeMenuId: 'home',
  menus: [
    testMenu({ component: lazy(async () => ({ default: () => <PlatformPage><PlatformLink href={DESTINATION}>보고서 열기</PlatformLink></PlatformPage> })) }),
    testMenu({ id: 'report', group: reportGroup, path: '/report', label: { ko: '보고서', en: 'Report' }, pageKeys: ['tag'],
      component: lazy(async () => ({ default: () => <PlatformPage><PlatformLink href="/">홈으로 이동</PlatformLink></PlatformPage> })) }),
  ],
});
const adapter = testAdapter({ session: () => session });
const session = testSession(['platform:view']);

function mount(open: ShareSnapshotStore['open'], path = ENTRY) {
  window.history.replaceState(null, '', path);
  const store: ShareSnapshotStore = {
    open, issue: async () => ({ ok: false, reason: 'unavailable' }), revoke: async () => ({ ok: false, reason: 'unavailable' }),
  };
  const rendered = render(<I18nProvider><PlatformProvider registry={registry} adapter={adapter} shareSnapshots={store}>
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
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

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
    mount(openReport);
    const title = await screen.findByRole('heading', { name: '보고서' });
    const notice = screen.getByText(NOTICE);
    expect(notice).toHaveTextContent(`공유된 조건입니다 · ${formatInstant(ISSUED_AT, 'ko')} 기준 · 내 권한으로 다시 조회했습니다.`);
    expect(title.closest('[data-page-sticky-header]')).toContainElement(notice);
    expect(title.compareDocumentPosition(notice) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(window.location.pathname + window.location.search).toBe(DESTINATION);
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

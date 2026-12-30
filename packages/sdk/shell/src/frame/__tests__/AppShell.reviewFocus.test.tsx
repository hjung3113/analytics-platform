import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { House } from 'lucide-react';
import { useContext, useState, type ComponentType, type ContextType } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { contextCapabilities, groupId, spaceId } from '@ap/contracts';
import { PlatformPage } from '@ap/components';
import { I18nProvider, PlatformProvider, createRegistry } from '@ap/kernel';
import { useHostPlatform } from '@ap/kernel/host';
import { memoryStorage, testAdapter, testSavedView, testSession, testSpace } from '@ap/kernel/testing';
import { useFocusHome } from '@ap/ui';
import { AppShell } from '../AppShell';
import { RouteOutlet } from '../../routing/RouteOutlet';
import { OpenApprovalReview } from '../../saved-view/approvalReview';
import { REVIEW_PARTS } from '../../saved-view/reviewParts';

let host: ReturnType<typeof useHostPlatform>;
let openReview: ContextType<typeof OpenApprovalReview>;
let setControlShown: (shown: boolean) => void;

function First() {
  host = useHostPlatform();
  openReview = useContext(OpenApprovalReview);
  const [shown, setShown] = useState(true);
  setControlShown = setShown;
  return (
    <PlatformPage>
      <div {...useFocusHome<HTMLDivElement>()} data-testid="panel">
        {shown && <button type="button">panel work</button>}
      </div>
    </PlatformPage>
  );
}

const entry = {
  id: 'first',
  path: '/mars/first',
  group: groupId('g'),
  label: { ko: '메뉴 first', en: 'first' },
  description: { ko: '', en: '' },
  icon: House,
  component: First as unknown as React.LazyExoticComponent<ComponentType<{ params: Record<string, string> }>>,
  permission: 'platform:view' as const,
  requiresScope: false,
  context: contextCapabilities({ time: 'apply' }),
  pageType: 'overview' as const,
  features: { export: false, savedView: false, annotate: false, compare: false, board: true },
  pageKeys: [],
  primary: true,
};

const registry = createRegistry({
  spaces: [testSpace({ homeMenuId: 'first' })],
  groups: [{ id: groupId('g'), label: { ko: '그룹', en: 'G' }, icon: House, space: spaceId('mars') }],
  menus: [entry],
});

const session = testSession(['platform:view']);
const mount = () => render(
  <I18nProvider>
    <PlatformProvider adapter={testAdapter({ session: () => session })} registry={registry} mainTabs>
      <AppShell><RouteOutlet /></AppShell>
    </PlatformProvider>
  </I18nProvider>,
);

const nextFrame = () => new Promise<void>(resolve => { requestAnimationFrame(() => { resolve(); }); });
const twoFrames = () => act(async () => { await nextFrame(); await nextFrame(); });

function openCurrentReview() {
  const view = testSavedView({ id: 'v1', kind: 'menu-view', menuId: 'first', page: [], chartOptions: {}, layout: null, panels: [], context: {} } as never) as never;
  act(() => {
    openReview!({
      proposal: { view, reason: '검토 사유' },
      requester: 'u9',
      origin: { visit: host.visit, entry: host.appliedUrl },
      parts: REVIEW_PARTS,
      frame: { scope: 'MEM', canDecide: true, canApprove: true, canWithdraw: false, onAction: async () => ({ ok: true as const, value: null }) },
    });
  });
}

beforeEach(() => {
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: vi.fn() });
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  vi.stubGlobal('innerWidth', 1440);
  window.history.replaceState(null, '', '/mars/first?v=1');
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

it('keeps the panel focus home when a control gets focus after review close and a read removes it before the frame', async () => {
  mount();
  await screen.findByRole('button', { name: 'panel work' });
  openCurrentReview();
  const closeBtn = within(screen.getByRole('region', { name: '승인 검토' })).getByRole('button', { name: /닫기/ });
  closeBtn.focus();
  fireEvent.click(closeBtn);

  const work = screen.getByRole('button', { name: 'panel work' });
  work.focus();
  act(() => { setControlShown(false); });
  await act(async () => { await Promise.resolve(); });
  const panel = screen.getByTestId('panel');
  expect(document.activeElement === panel).toBe(true);

  await twoFrames();
  expect(document.activeElement === panel).toBe(true);
  expect(document.activeElement === document.getElementById('platform-main')).toBe(false);
});

it('gives focus to main when the review closes and its own button is lost', async () => {
  mount();
  await screen.findByRole('button', { name: 'panel work' });
  openCurrentReview();
  const closeBtn = within(screen.getByRole('region', { name: '승인 검토' })).getByRole('button', { name: /닫기/ });
  closeBtn.focus();
  fireEvent.click(closeBtn);

  await twoFrames();
  expect(document.activeElement === document.getElementById('platform-main')).toBe(true);
});

it('the open review keeps the focus of a control of its own that goes away', async () => {
  mount();
  await screen.findByRole('button', { name: 'panel work' });
  openCurrentReview();
  const panel = screen.getByRole('complementary', { name: '승인 검토' });
  const control = panel.appendChild(document.createElement('button'));
  control.focus();
  control.remove();
  await waitFor(() => { expect(document.activeElement === panel).toBe(true); });
  await twoFrames();
  expect(document.activeElement === panel).toBe(true);
});

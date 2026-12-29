import { useLayoutEffect } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { groupId } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry, usePageParam, usePlatformSelector, type PlatformSlots } from '@ap/kernel';
import { memoryStorage, noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { RouteOutlet } from '../../routing/RouteOutlet';
import { AppShell } from '../AppShell';

const space = testSpace({ homeMenuId: 'fanout' });
const group = groupId('fanout');
const label = { ko: 'Fanout', en: 'Fanout' };
const renders = { page: 0, condition: 0, notifications: 0 };
type Actions = { setPage: (patch: { page: string }) => void; setGlobal: (patch: { roomNames: string[] }) => void };
let write: Actions | undefined;

function Condition() {
  renders.condition++;
  return <output aria-label="Condition">{usePlatformSelector(platform => platform.global.roomNames?.join(',') ?? '')}</output>;
}

function Page() {
  renders.page++;
  return <><output aria-label="Page">{usePageParam('page')}</output><Condition /></>;
}

function Controls() {
  const actions = usePlatformSelector(platform => ({ setPage: platform.setPage, setGlobal: platform.setGlobal }));
  useLayoutEffect(() => { write = actions; }, [actions]);
  return null;
}

const registry = createRegistry({
  spaces: [space],
  groups: [{ id: group, label, icon: House, space: space.id }],
  menus: [{
    id: 'fanout', group, label, description: label, icon: House, path: '/fanout',
    primary: true, permission: 'platform:view', requiresScope: false,
    context: { ...noContext, roomNames: 'apply' }, pageType: 'management',
    features: { export: false, savedView: false, annotate: false, compare: false }, pageKeys: ['page'],
    ...{ component: Page } as Record<string, unknown>,
  }],
});

const session = testSession(['platform:view']);
const adapter = testAdapter({ session: () => session });
const slots: PlatformSlots = {
  notifications: {
    menuId: 'fanout',
    UnreadCount({ children }) { renders.notifications++; return <>{children(0)}</>; },
    Recent: () => null,
  },
};
const originalScroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollTo');

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: vi.fn() });
  window.history.replaceState(null, '', '/mars/fanout?v=1&page=2');
  write = undefined;
});
afterEach(() => {
  cleanup();
  if (originalScroll) Object.defineProperty(HTMLElement.prototype, 'scrollTo', originalScroll);
  else Reflect.deleteProperty(HTMLElement.prototype, 'scrollTo');
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function mount() {
  render(<I18nProvider><PlatformProvider registry={registry} adapter={adapter} slots={slots}>
    <Controls /><AppShell><RouteOutlet /></AppShell>
  </PlatformProvider></I18nProvider>);
  expect(write).toBeDefined();
  return write as Actions;
}

it('updates the Condition reader without rendering the route page or its other address reader', () => {
  const controls = mount();
  const before = { ...renders };
  act(() => controls.setGlobal({ roomNames: ['SYNTHETIC'] }));
  expect(screen.getByLabelText('Condition')).toHaveTextContent('SYNTHETIC');
  expect(renders.page).toBe(before.page);
  expect(renders.condition).toBe(before.condition + 1);
});

it('keeps the page, Condition reader and rail notifications settled while the sidebar toggles', () => {
  mount();
  const before = { ...renders };
  expect(before.notifications).toBeGreaterThan(0);
  fireEvent.click(screen.getByRole('button', { name: '사이드바 접기' }));
  expect(document.querySelector('[data-sidebar-toggle="true"][aria-expanded="false"]')).not.toBeNull();
  expect(renders).toEqual(before);
});

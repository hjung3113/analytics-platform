import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { House } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider, PlatformProvider, createRegistry, type PlatformMenuEntry, type PlatformSlots } from '@ap/kernel';
import { memoryStorage, noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { PlatformPage } from '@ap/components';
import { groupId, spaceId, type ClientErrorReport } from '@ap/contracts';
import { AppShell } from '../../frame/AppShell';
import { ShellBoundary } from '../../frame/ShellBoundary';
import { reloadApp } from '../../frame/reload';
import { RouteOutlet } from '../../routing/RouteOutlet';
import type * as BoardPaneModule from '../BoardPane';
import type * as BoardScreenModule from '../BoardScreen';
// RouteOutlet loads the board lazily (#821); evaluate it up front so a short settle does not race a cold dynamic import.
import '../BoardHost';
import { legacyBoard, legacySheet, seedLegacy } from '../__fixtures__/legacyBoard';
import { resetBoardPresentationForTests, useBoardDisplay, useBoardPresentation } from '../boardPresentation';

// #4641: the board has no menu, so a failure there showed a trace number no log held, or no number at all. Only the failing part is replaced.
const fail = vi.hoisted(() => ({ pane: false, inMenu: false, board: null as Error | null }));
vi.mock('../BoardPane', async importOriginal => {
  const actual = await importOriginal<typeof BoardPaneModule>();
  return { ...actual, BoardPane: (props: Parameters<typeof actual.BoardPane>[0]) => { if (fail.pane) throw new Error('fixture pane frame failure'); return <actual.BoardPane {...props} />; } };
});
vi.mock('../BoardScreen', async importOriginal => {
  const actual = await importOriginal<typeof BoardScreenModule>();
  return { ...actual, BoardScreen: (props: Parameters<typeof actual.BoardScreen>[0]) => { if (fail.board) throw fail.board; return <actual.BoardScreen {...props} />; } };
});
vi.mock('../../frame/reload', () => ({ reloadApp: vi.fn() }));

const features = { export: false, savedView: false, annotate: false, compare: false, board: true };
function MenuPart() { if (fail.inMenu) throw new Error('fixture menu part failure'); return null; }
const entry = (id: string, path: string) => ({
  id, group: groupId('equipment'), label: { ko: id, en: id }, description: { ko: '', en: '' }, path, icon: House, permission: 'platform:view' as const,
  requiresScope: false, context: noContext, pageType: 'analysis' as const, query: { mode: 'live' as const }, features, pageKeys: [],
  component: (() => <PlatformPage><p>{id} body</p><ShellBoundary><MenuPart /></ShellBoundary></PlatformPage>) as unknown as PlatformMenuEntry['component'],
});
const registry = createRegistry({
  spaces: [testSpace({ homeMenuId: 'home' })],
  groups: [{ id: groupId('equipment'), label: { ko: '그룹', en: 'Group' }, icon: House, space: spaceId('mars') }],
  menus: [{ ...entry('home', '/'), primary: true }, entry('inside', '/inside')],
});

let reports: ClientErrorReport[] = [];
function Probe() {
  const board = useBoardPresentation();
  const { floating } = useBoardDisplay();
  return <button type="button" data-floating={floating} onClick={() => board.toWindow('')}>probe-window</button>;
}
function mountBoard(before?: string, slots?: PlatformSlots) {
  seedLegacy(legacyBoard([legacySheet('a', { panes: [{ menuId: 'inside', params: {}, query: '' }] })]));
  if (before === undefined) window.history.replaceState(null, '', '/board?v=1');
  else { window.history.replaceState(null, '', before); window.history.pushState(null, '', '/board?v=1'); }
  const session = { ...testSession(['platform:view']), requestableScopes: [{ id: 'SITE-C', label: 'SITE-C', totalRooms: 4 }] };
  const adapter = testAdapter({ session: () => session, reportClientError: async report => { reports.push(report); return { accepted: true }; } });
  return render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry} slots={slots}><Probe /><AppShell><RouteOutlet /></AppShell></PlatformProvider></I18nProvider>);
}
const SHOWN = /client-[0-9a-f-]{36}/;
const shownId = async () => SHOWN.exec((await screen.findByText(SHOWN, {}, { timeout: 10_000 })).textContent ?? '')?.[0];

beforeEach(() => {
  reports = [];
  fail.pane = false; fail.inMenu = false; fail.board = null;
  vi.mocked(reloadApp).mockClear();
  resetBoardPresentationForTests();
  vi.stubGlobal('localStorage', memoryStorage()); vi.stubGlobal('sessionStorage', memoryStorage());
  vi.spyOn(console, 'error').mockImplementation(() => {});
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: vi.fn() });
  // jsdom has no layout: the dock draws a pane only once its container reports a size.
  vi.stubGlobal('ResizeObserver', class {
    constructor(private readonly callback: ResizeObserverCallback) {}
    observe(target: Element) {
      const contentRect = { width: 900, height: 600, top: 0, left: 0, right: 900, bottom: 600, x: 0, y: 0 };
      this.callback([{ target, contentRect } as ResizeObserverEntry], this as unknown as ResizeObserver);
    }
    unobserve() {}
    disconnect() {}
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); window.history.replaceState(null, '', '/'); });

describe('a board failure is recorded under the number the person sees (#4641)', { timeout: 60_000 }, () => {
  it('a pane frame that fails', async () => {
    fail.pane = true;
    mountBoard();
    const id = await shownId();
    expect(reports).toEqual([{ correlationId: id, menuId: 'board', spaceId: null, path: '/board', name: 'Error' }]);
  });

  it('a part of the menu inside a pane stays that menu\'s failure', async () => {
    fail.inMenu = true;
    mountBoard();
    await waitFor(() => expect(reports).toHaveLength(1));
    expect(reports[0]).toMatchObject({ menuId: 'inside', path: '/mars/inside' });
  });

  // The board's Context bar reads the selected pane's screen, but the board draws it.
  it('the board\'s own Scope list is the board\'s failure, not the selected pane\'s', async () => {
    const Broken = () => { throw new Error('fixture request row failure'); };
    mountBoard(undefined, { accessRequest: { Pending: Broken, Dialog: () => null } });
    await screen.findByText('inside body', {}, { timeout: 10_000 });
    const row = document.querySelector<HTMLElement>('[data-board-context-row]')!;
    const trigger = within(row).getByRole('button', { name: /^Scope:/ });
    act(() => { trigger.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 })); });
    await waitFor(() => expect(reports).toEqual([{ correlationId: expect.stringMatching(SHOWN), menuId: 'board', spaceId: null, path: '/board', name: 'Error' }]));
  });

  it('a rail part that fails beside the open board is not recorded as the board\'s', async () => {
    const Broken = () => { throw new Error('fixture notifications failure'); };
    mountBoard(undefined, { notifications: { menuId: 'inside', UnreadCount: ({ children }) => <>{children(0)}</>, Recent: Broken } });
    await screen.findByText('inside body', {}, { timeout: 10_000 });
    const bell = screen.getAllByRole('button', { name: 'inside' }).find(button => button.getAttribute('aria-haspopup') === 'dialog')!;
    fireEvent.click(bell);
    expect(await within(await screen.findByRole('dialog', { name: 'inside' })).findByRole('button', { name: '다시 시도' })).toBeInTheDocument();
    expect(reports).toEqual([]);
  });

  it('the whole open board: the number, a retry that brings the board back, and the way home', async () => {
    fail.board = new Error('fixture board failure');
    mountBoard();
    const id = await shownId();
    expect(reports).toEqual([{ correlationId: id, menuId: 'board', spaceId: null, path: '/board', name: 'Error' }]);
    expect(screen.getByRole('link', { name: '홈' })).toBeInTheDocument();
    fail.board = null;
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(screen.queryByText(SHOWN)).toBeNull());
    expect(await screen.findByRole('heading', { name: '분석 보드' })).toBeInTheDocument();
    expect(reloadApp).not.toHaveBeenCalled();
  });

  it('a stale board chunk reloads the app on retry', async () => {
    fail.board = new TypeError('Failed to fetch dynamically imported module: /assets/board.js');
    mountBoard();
    await shownId();
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    expect(reloadApp).toHaveBeenCalledTimes(1);
  });

  // The board stays a window over any address: its failure is the board's own, never the screen's behind it, and never a number no log holds.
  describe.each([
    ['a menu', '/mars/inside?v=1'], ['an address of no screen', '/nowhere/fixture'], ['a share link', '/share/abc'],
  ])('as a window over %s', (_name, behind) => {
    it.each(['board', 'pane'] as const)('a %s that fails again on retry', async part => {
      if (part === 'board') fail.board = new Error('fixture board failure'); else fail.pane = true;
      mountBoard(behind);
      const first = await shownId();
      await act(async () => { fireEvent.click(screen.getByText('probe-window')); });
      await act(async () => { window.history.back(); });
      await waitFor(() => expect(window.location.pathname).toBe(behind.split('?')[0]));
      await waitFor(() => expect(screen.getByText('probe-window')).toHaveAttribute('data-floating', 'true'));
      reports = [];
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: '다시 시도' })); });
      await waitFor(() => expect(screen.queryByText(new RegExp(first ?? ''))).toBeNull());
      const id = await shownId();
      expect(reports).toEqual([{ correlationId: id, menuId: 'board', spaceId: null, path: '/board', name: 'Error' }]);
    });
  });
});

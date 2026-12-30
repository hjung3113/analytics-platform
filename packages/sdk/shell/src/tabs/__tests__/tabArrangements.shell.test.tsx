import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { StrictMode, useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { House } from 'lucide-react';
import { contextCapabilities, groupId, spaceId } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry } from '@ap/kernel';
import type { PaneScreen, Place } from '@ap/kernel/host';
import { testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import type { LayoutNode, Sheet } from '../../board/boardModel';
import { TabDock, draw, ready as dockReady } from '../../frame/TabDock';
import { MAIN_PANE } from '../../frame/sideSplit';
import { liveTabsKey } from '../liveTabsSession';
import { eachTabsApp, go, main, open, session, settle, start } from './test-support';

/** Real Shell, Kernel, and TabDock integration checks for addressed arrangement reports (#4523 A2). */
const installResizeObserver = (width = 1200) => {
  vi.stubGlobal('ResizeObserver', class {
    constructor(private readonly callback: ResizeObserverCallback) {}
    observe(target: Element) { this.callback([{ target, contentRect: { width, height: 700, top: 0, left: 0, right: width, bottom: 700, x: 0, y: 0 } } as ResizeObserverEntry], this as unknown as ResizeObserver); }
    unobserve() {}
    disconnect() {}
  });
};

const readSplitShare = () => {
  const basis = document.querySelector<HTMLElement>('[data-board-window-area]')!.style.getPropertyValue('--split-basis');
  const match = basis.match(/\*\s*([0-9.]+)\)$/);
  return match ? Math.round(Number(match[1]) * 1000) / 10 : NaN;
};

const readStoredSheet = () => {
  const raw = sessionStorage.getItem(liveTabsKey(`${window.location.origin}/ ${session.user.id}`));
  if (!raw) return null;
  const parsed = JSON.parse(raw) as { board: { sheets: Sheet[] } };
  return parsed.board.sheets.find(sheet => sheet.id === main.tab) ?? null;
};

const attachPointerCapture = (element: HTMLElement) => {
  let captured: number | null = null;
  element.setPointerCapture = vi.fn((id: number) => { captured = id; });
  element.hasPointerCapture = vi.fn((id: number) => captured === id);
  element.releasePointerCapture = vi.fn((id: number) => {
    if (captured !== id) return;
    captured = null;
    firePointer(element, 'lostpointercapture', 0, id);
  });
  return { get captured() { return captured; } };
};

const firePointer = (element: HTMLElement, name: string, clientX: number, pointerId = 7) => {
  const event = new MouseEvent(name, { bubbles: true, button: 0, buttons: name === 'pointerup' ? 0 : 1, clientX });
  Object.defineProperty(event, 'pointerId', { value: pointerId });
  fireEvent(element, event);
};

describe('splitter drag and focus across Back/Forward in the real Shell and Kernel', () => {
  eachTabsApp();
  // track = 1224 - 24 = 1200px, so PANE_MIN_WIDTH (340px) gives bounds [28.3%, 71.7%], allowing 30% and 70%.
  beforeEach(() => { installResizeObserver(1224); });

  it('ends a drag when Back restores A/B, stores 40 on A/C, keeps A/B at 70, and ignores further moves', async () => {
    await start('/mars/a?v=1');
    await act(async () => { main.setSide({ menuId: 'b', params: {}, query: '?v=1' }); });
    await settle();
    const splitter = await screen.findByRole('separator', { name: '두 화면 너비 조절' });
    // Set A/B to 70% (50 + 4 * 5) and wait for WindowTabs to store it.
    for (let i = 0; i < 4; i += 1) fireEvent.keyDown(splitter, { key: 'ArrowRight' });
    await waitFor(() => { expect(readStoredSheet()?.tree).toMatchObject({ type: 'branch', sizes: [70, 30] }); });
    expect(readSplitShare()).toBe(70);

    // Replace B with C (inherits 70%), then set A/C to 30% (70 - 8 * 5).
    await act(async () => { main.setSide({ menuId: 'c', params: {}, query: '?v=1' }); });
    await settle();
    expect(readSplitShare()).toBe(70);
    for (let i = 0; i < 8; i += 1) fireEvent.keyDown(splitter, { key: 'ArrowLeft' });
    await settle();
    expect(readSplitShare()).toBe(30);

    // Drag A/C splitter from 30% to 40% (track = 1224 - 24 = 1200px -> +120px = +10%).
    const capture = attachPointerCapture(splitter);
    firePointer(splitter, 'pointerdown', 300);
    firePointer(splitter, 'pointermove', 420);
    await settle();
    expect(readSplitShare()).toBe(40);

    // Go Back while pointer is still down -> restores A/B at 70%, ends drag, releases pointer capture.
    await go(() => { window.history.back(); });
    expect(capture.captured).toBeNull();
    expect(readSplitShare()).toBe(70);
    expect(readStoredSheet()?.tree).toMatchObject({ type: 'branch', sizes: [70, 30] });

    // More pointer moves before release and the release itself change nothing.
    firePointer(splitter, 'pointermove', 550);
    firePointer(splitter, 'pointerup', 550);
    await settle();
    expect(readSplitShare()).toBe(70);
    expect(readStoredSheet()?.tree).toMatchObject({ type: 'branch', sizes: [70, 30] });

    // Forward restores A/C at 40%.
    await go(() => { window.history.forward(); });
    expect(readSplitShare()).toBe(40);
  });

  it('keeps the splitter mounted and keeps keyboard focus on it across Back, whatever screen comes', async () => {
    await start('/mars/a?v=1');
    // Two different path values of the same menu 'item' get distinct side ids.
    await act(async () => { main.setSide({ menuId: 'item', params: { itemId: '1' }, query: '?v=1' }); });
    await settle();
    const splitter = await screen.findByRole('separator', { name: '두 화면 너비 조절' });
    const side1 = main.sides[0].id;
    for (let i = 0; i < 4; i += 1) fireEvent.keyDown(splitter, { key: 'ArrowRight' });
    await waitFor(() => { expect(readStoredSheet()?.tree).toMatchObject({ type: 'branch', sizes: [70, 30] }); });
    expect(readSplitShare()).toBe(70);

    await act(async () => { main.setSide({ menuId: 'item', params: { itemId: '2' }, query: '?v=1' }); });
    await settle();
    expect(main.sides[0].id).not.toBe(side1);
    for (let i = 0; i < 8; i += 1) fireEvent.keyDown(splitter, { key: 'ArrowLeft' });
    await settle();
    expect(readSplitShare()).toBe(30);

    // Focus the splitter by keyboard, then go Back.
    act(() => { splitter.focus(); });
    expect(document.activeElement).toBe(splitter);
    await go(() => { window.history.back(); });
    expect(screen.getByRole('separator', { name: '두 화면 너비 조절' })).toBe(splitter);
    expect(document.activeElement).toBe(splitter);
    expect(readSplitShare()).toBe(70);

    // The same with a different menu 'c': the splitter is in no cell, so no returning screen asks for the focus.
    await act(async () => { main.setSide({ menuId: 'c', params: {}, query: '?v=1' }); });
    await settle();
    act(() => { splitter.focus(); });
    await go(() => { window.history.back(); });
    expect(screen.getByRole('separator', { name: '두 화면 너비 조절' })).toBe(splitter);
    expect(main.sides[0].id).toBe(side1);
    expect(document.activeElement).toBe(splitter);
  });

  it('draws a single side with newline id x\\ny instead of loading after a set with side ids x and y', async () => {
    await start('/mars/a?v=1');
    // Start the tab list so WindowTabs records open tabs and their sets.
    await open('b');
    const screenB: PaneScreen = { menuId: 'b', params: {}, query: '?v=1' };
    const screenC: PaneScreen = { menuId: 'c', params: {}, query: '?v=1' };
    await act(async () => { main.open('nl-tab', '/mars/a?v=1', { side: [{ id: 'x', screen: screenB }, { id: 'y', screen: screenC }] }); });
    await waitFor(() => { expect(readStoredSheet()?.panes.map(p => p.id)).toEqual([expect.any(String), 'x', 'y']); });
    // Switch away, then activate 'nl-tab' with one side whose id is 'x\ny'.
    await act(async () => { main.open('other-tab', '/mars/b?v=1'); });
    await settle();
    await act(async () => { main.activate('nl-tab', '/mars/a?v=1', [{ id: 'x\ny', screen: screenC }]); });
    await settle();

    expect(document.querySelector('[data-pane-loading]')).toBeNull();
    const sideCard = document.getElementById('platform-side-x\ny');
    expect(sideCard).not.toBeNull();
    expect(sideCard!.hidden).toBe(false);
  });
});

describe('TabDock reports nothing on its own when given another sheet (rule 5)', () => {
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

  const page = (id: string, primary = false) => ({
    id, path: `/m/${id}`, group: groupId('g'), label: { ko: id, en: id }, description: { ko: '', en: '' }, icon: House,
    component: (() => null) as unknown as React.LazyExoticComponent<React.ComponentType<{ params: Record<string, string> }>>,
    permission: 'platform:view' as const, requiresScope: false, context: contextCapabilities({ time: 'apply' }), pageType: 'management' as const,
    features: { export: false, savedView: false, annotate: false, compare: false, board: true }, pageKeys: [], ...(primary ? { primary: true } : {}),
  });
  const registry = createRegistry({
    spaces: [testSpace({ homeMenuId: 'a' })],
    groups: [{ id: groupId('g'), label: { ko: 'G', en: 'G' }, icon: House, space: spaceId('mars') }],
    menus: [page('a', true), page('b'), page('c')],
  });
  const s = (menuId: string): PaneScreen => ({ menuId, params: {}, query: '' });
  const group = (...panes: string[]): LayoutNode => ({ type: 'group', panes, active: panes[0] });
  const branch = (dir: 'row' | 'column', sizes: number[], ...children: LayoutNode[]): LayoutNode => ({ type: 'branch', dir, sizes, children });
  const mkSheet = (id: string, panes: [string, string][], tree: LayoutNode): Sheet => ({
    id, name: '', panes: panes.map(([pid, menu]) => ({ id: pid, screen: s(menu), previous: null })), selectedPaneId: panes[0][0], tree,
  });

  it('calls onArrange zero times when a panel leaves, a panel comes, or another tab sheet is given', async () => {
    installResizeObserver(1200);
    await dockReady();
    const onArrange = vi.fn();

    const sheet3 = mkSheet('t1', [['p0', 'a'], ['p1', 'b'], ['p2', 'c']], branch('row', [40, 60], group('p0'), branch('column', [50, 50], group('p1'), group('p2'))));
    const sheet2 = mkSheet('t1', [['p0', 'a'], ['p1', 'b']], branch('column', [35, 65], group('p0'), group('p1')));
    const sheetOther = mkSheet('t2', [['q0', 'a'], ['q1', 'b'], ['q2', 'c']], branch('row', [30, 70], group('q0', 'q1'), group('q2')));

    const dockSession = testSession(['platform:view']);
    const adapter = testAdapter({ session: () => dockSession });
    const noop = () => {};

    function Harness({ sheet, address = sheet }: { sheet: Sheet; address?: Sheet }) {
      const area = useRef<HTMLDivElement>(null);
      const shownTab = useRef<string | null>(sheet.id);
      const restoreFocus = useRef<Place | null>(null);
      shownTab.current = sheet.id;
      const menus = address.panes.map((p, i) => ({ pane: i === 0 ? MAIN_PANE : p.id, menuId: p.screen!.menuId }));
      const ids = sheet.panes.map((pane, index) => index === 0 ? MAIN_PANE : pane.id);
      const layout = draw({ sheet, paneIds: ids }, { width: 1200, height: 700 }, null, null, MAIN_PANE);
      const drawing = { sheet, ids, layout, requested: null, working: 'main' as const };
      return <StrictMode><I18nProvider><PlatformProvider adapter={adapter} registry={registry}>
        <div ref={area}>
          <TabDock tab={sheet.id} shownTab={shownTab} drawing={drawing} menus={menus} working="main" hidden={false}
            restoreFocus={restoreFocus} onMaximized={noop} onArrange={onArrange} onWork={noop} onClose={(_, onWritten) => { onWritten?.(); }} />
        </div>
      </PlatformProvider></I18nProvider></StrictMode>;
    }

    const view = render(<Harness sheet={sheet3} />);
    await waitFor(() => { expect(document.querySelectorAll('[data-pane-dock] [data-tab-panel-id]')).toHaveLength(3); });
    await settle();
    expect(onArrange).not.toHaveBeenCalled();

    // Delete writes the address first. The dock can give focus away once its sheet loses the pane.
    const closing = document.querySelector<HTMLElement>('[data-pane-dock] [data-tab-panel-id="p2"]')!;
    closing.focus();
    fireEvent.keyDown(closing, { key: 'Delete' });
    view.rerender(<Harness sheet={sheet3} address={sheet2} />);
    expect(document.querySelectorAll('[data-pane-dock] [data-tab-panel-id]')).toHaveLength(3);
    expect(document.activeElement).toBe(closing);
    expect(onArrange).not.toHaveBeenCalled();

    // Panel leaves (3 -> 2 stacked)
    view.rerender(<Harness sheet={sheet2} />);
    await waitFor(() => { expect(document.querySelectorAll('[data-pane-dock] [data-tab-panel-id]')).toHaveLength(2); });
    await settle();
    expect(onArrange).not.toHaveBeenCalled();

    // Panel comes (2 -> 3)
    view.rerender(<Harness sheet={sheet3} />);
    await waitFor(() => { expect(document.querySelectorAll('[data-pane-dock] [data-tab-panel-id]')).toHaveLength(3); });
    await settle();
    expect(onArrange).not.toHaveBeenCalled();

    // Another tab sheet
    view.rerender(<Harness sheet={sheetOther} />);
    await waitFor(() => { expect(document.querySelector('[data-pane-dock] [data-tab-panel-id="q2"]')).toBeTruthy(); });
    await settle();
    expect(onArrange).not.toHaveBeenCalled();
  });
});

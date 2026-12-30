import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { groupId, type MenuView } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider } from '@ap/kernel';
import { SavedViewPreview } from '@ap/kernel/host';
import { testAdapter, testMenu, testSavedView, testSpace } from '@ap/kernel/testing';
import { DockLayout } from '../DockLayout';
import type { DockNode } from '../schema';
import { group, installResizeObserver, row } from './harness';

import { mockNativeBounds, nativeAt, nativeBody, nativeTab } from './nativeDragHarness';

const observer = installResizeObserver();
beforeAll(() => { observer.resize(900, 600); });
afterAll(() => { observer.restore(); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const panels = ['a', 'b', 'c'].map(id => ({ id, title: `패널 ${id}`, render: () => <p>content {id}</p> }));
const tabA11y = (id: string) => (id === 'a' ? { description: '편집 대상', keyShortcuts: 'Shift+F10' } : undefined);
let setLayout: (next: DockNode) => void = () => {};
let setMaximized: (next: string | null) => void = () => {};
function Host() {
  const [layout, set] = useState<DockNode>(row([50, 50], group(['a', 'b'], 'a'), group(['c'])));
  const [maximized, maximize] = useState<string | null>(null);
  setLayout = set;
  setMaximized = maximize;
  return <DockLayout panels={panels} layout={layout} maximizedPanelId={maximized} onLayoutChange={set} onActivate={() => {}} onMaximizedChange={() => {}}
    separatorLabel={() => 'sep'} label="테스트 배치" minPanelSize={{ width: 20, height: 20 }} tabA11y={tabA11y} />;
}

it('classifies line overflow when a preview changes tabs at the last observed width', async () => {
  const menu = testMenu();
  const space = testSpace();
  const registry = createRegistry({ spaces: [space], groups: [{ id: groupId('overview'), space: space.id, label: menu.label, icon: menu.icon }], menus: [menu] });
  const view = testSavedView({ id: 'review', kind: 'menu-view', menuId: menu.id, menuSchemaVersion: 1, page: [], chartOptions: {}, layout: null, panels: null }) as MenuView;
  const layout = row([50, 50], group(['a', 'b'], 'a'), group(['c']));
  const { container } = render(<I18nProvider><PlatformProvider registry={registry} adapter={testAdapter()}>
    <SavedViewPreview view={view} href="/" readOnly>
      <DockLayout panels={panels.map(panel => ({ ...panel, minWidth: panel.id === 'b' ? 800 : 200 }))}
        layout={layout} onLayoutChange={vi.fn()} separatorLabel={() => 'sep'} label="읽기 전용 배치" />
    </SavedViewPreview>
  </PlatformProvider></I18nProvider>);
  const b = await screen.findByRole('tab', { name: '패널 b' });
  const line = container.querySelector('[data-dock-split]')!;
  expect(line).not.toHaveAttribute('data-dock-scrolls');
  fireEvent.click(b);
  expect(b).toHaveAttribute('aria-selected', 'true');
  expect(line).toHaveAttribute('data-dock-scrolls');
  fireEvent.click(screen.getByRole('tab', { name: '패널 a' }));
  expect(line).not.toHaveAttribute('data-dock-scrolls');
});

it.each([['click', 142], ['Tab keyup', 0]] as const)('a clipped read-only preview group on %s: the line stands at %i', async (gesture, left) => {
  const menu = testMenu();
  const space = testSpace();
  const registry = createRegistry({ spaces: [space], groups: [{ id: groupId('overview'), space: space.id, label: menu.label, icon: menu.icon }], menus: [menu] });
  const view = testSavedView({ id: 'review', kind: 'menu-view', menuId: menu.id, menuSchemaVersion: 1, page: [], chartOptions: {}, layout: null, panels: null }) as MenuView;
  const { container } = render(<I18nProvider><PlatformProvider registry={registry} adapter={testAdapter()}>
    <SavedViewPreview view={view} href="/" readOnly>
      <DockLayout panels={panels} layout={row([50, 50], group(['a', 'b']), group(['c']))} onLayoutChange={vi.fn()}
        separatorLabel={() => 'sep'} label="읽기 전용 배치" minPanelSize={{ width: 220, height: 150 }} />
    </SavedViewPreview>
  </PlatformProvider></I18nProvider>);
  const tab = await screen.findByRole('tab', { name: '패널 c' });
  observer.resize(306, 400);
  const line = container.querySelector<HTMLElement>('[data-dock-scrolls]')!;
  Object.defineProperties(line, { clientWidth: { value: 306 }, scrollWidth: { value: 448 } });
  vi.spyOn(line, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 306, 400));
  vi.spyOn(tab.closest('[data-dock-group]')!, 'getBoundingClientRect').mockReturnValue(new DOMRect(228, 0, 220, 400));
  if (gesture === 'click') fireEvent.click(tab);
  else {
    act(() => tab.focus());
    fireEvent.keyUp(tab, { key: 'Tab' });
  }
  expect(line.scrollLeft).toBe(left);
});

it.each(['click', 'ArrowRight'])('reads the line of a preview after the wider tab chosen by %s is drawn', async gesture => {
  const menu = testMenu();
  const space = testSpace();
  const registry = createRegistry({ spaces: [space], groups: [{ id: groupId('overview'), space: space.id, label: menu.label, icon: menu.icon }], menus: [menu] });
  const view = testSavedView({ id: 'review', kind: 'menu-view', menuId: menu.id, menuSchemaVersion: 1, page: [], chartOptions: {}, layout: null, panels: null }) as MenuView;
  const { container } = render(<I18nProvider><PlatformProvider registry={registry} adapter={testAdapter()}>
    <SavedViewPreview view={view} href="/" readOnly>
      <DockLayout panels={panels.map(panel => ({ ...panel, minWidth: panel.id === 'b' ? 800 : 200 }))}
        layout={row([50, 50], group(['c']), group(['a', 'b'], 'a'))} onLayoutChange={vi.fn()} separatorLabel={() => 'sep'} label="읽기 전용 배치" />
    </SavedViewPreview>
  </PlatformProvider></I18nProvider>);
  const b = await screen.findByRole('tab', { name: '패널 b' });
  const line = container.querySelector<HTMLElement>('[data-dock-split]')!;
  observer.resize(900, 400);
  Object.defineProperties(line, { clientWidth: { value: 900 }, scrollWidth: { value: 1000 } });
  vi.spyOn(line, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 900, 400));
  vi.spyOn(b.closest('[data-dock-group]')!, 'getBoundingClientRect').mockReturnValue(new DOMRect(204, 0, 796, 400));
  expect(line).not.toHaveAttribute('data-dock-scrolls');
  if (gesture === 'click') fireEvent.click(b);
  else {
    const a = screen.getByRole('tab', { name: '패널 a' });
    act(() => a.focus());
    fireEvent.keyDown(a, { key: gesture });
  }
  expect(b).toHaveAttribute('aria-selected', 'true');
  expect(line.scrollLeft).toBe(100);
});

it('switches read-only preview tabs by pointer and keyboard without writing', async () => {
  const menu = testMenu();
  const space = testSpace();
  const registry = createRegistry({ spaces: [space], groups: [{ id: groupId('overview'), space: space.id, label: menu.label, icon: menu.icon }], menus: [menu] });
  const view = testSavedView({ id: 'review', kind: 'menu-view', menuId: menu.id, menuSchemaVersion: 1, page: [], chartOptions: {}, layout: null, panels: null }) as MenuView;
  const layout = row([50, 50], group(['a', 'b'], 'a'), group(['c']));
  const write = vi.fn();
  render(<I18nProvider><PlatformProvider registry={registry} adapter={testAdapter()}>
    <SavedViewPreview view={view} href="/" readOnly>
      <DockLayout panels={panels} layout={layout} onLayoutChange={write} onActivate={write} onPanelDelete={write}
        separatorLabel={() => 'sep'} label="읽기 전용 배치" />
    </SavedViewPreview>
  </PlatformProvider></I18nProvider>);
  await screen.findByRole('tab', { name: '패널 a', selected: true });
  const address = window.location.href;
  // user-event treats every descendant of a disabled fieldset as disabled, including the engine's div tabs.
  fireEvent.click(screen.getByRole('tab', { name: '패널 b', selected: false }));
  // Dockview can expose the selected tab before the panel and focus finish updating.
  const b = await waitFor(() => {
    const tab = screen.getByRole('tab', { name: '패널 b', selected: true });
    expect(screen.getByText('content b')).toBeVisible();
    expect(screen.getByText('content b').closest('[inert]')).toBeNull();
    expect(tab).toHaveFocus();
    return tab;
  });
  fireEvent.keyDown(b, { key: 'ArrowLeft' });
  const a = await waitFor(() => {
    const tab = screen.getByRole('tab', { name: '패널 a', selected: true });
    expect(screen.getByText('content a')).toBeVisible();
    expect(screen.getByText('content a').closest('[inert]')).toBeNull();
    expect(tab).toHaveFocus();
    return tab;
  });
  fireEvent.keyDown(a, { key: 'Delete' });
  expect(a).toBeInTheDocument();
  expect(write).not.toHaveBeenCalled();
  expect(layout).toEqual(row([50, 50], group(['a', 'b'], 'a'), group(['c'])));
  expect(window.location.href).toBe(address);
});


describe('dock tab aria-description vs. the moment the tab can be found (#777)', () => {
  it('puts both accessibility attributes on the tab in the same commit that replaces it', async () => {
    render(<I18nProvider><Host /></I18nProvider>);
    const before = await screen.findByRole('tab', { name: '패널 a' });
    expect(before).toHaveAttribute('aria-description', '편집 대상');
    act(() => { setLayout(row([50, 50], group(['a']), group(['b', 'c'], 'b'))); });
    expect(document.querySelectorAll('[role="tablist"]')).toHaveLength(2);
    expect(before).not.toBeInTheDocument();
    const tab = screen.getByRole('tab', { name: '패널 a' });
    expect(tab).toHaveAttribute('aria-description', '편집 대상');
    expect(tab).toHaveAttribute('aria-keyshortcuts', 'Shift+F10');
  });
});

describe('dock tab extras after the renderer moves a tab (#777)', () => {
  const moves: [string, () => void][] = [
    ['into another group', () => {
      const body = nativeBody('c');
      fireEvent.dragStart(nativeTab('a'));
      const box = body.getBoundingClientRect();
      expect(nativeAt(body, 'drop', box.left + box.width / 2, box.top + box.height / 2)).toBe(true);
      expect(nativeTab('a').closest('[data-dock-group]')).toBe(nativeTab('c').closest('[data-dock-group]'));
    }],
    ['to a new position in its own group', () => {
      fireEvent.dragStart(nativeTab('a'));
      const b = nativeTab('b');
      const box = b.getBoundingClientRect();
      expect(nativeAt(b, 'drop', box.right - 1, box.top + box.height / 2)).toBe(true);
      expect(nativeTab('b').nextElementSibling).toBe(nativeTab('a'));
    }],
    ['into a new split', () => {
      const body = nativeBody('c');
      fireEvent.dragStart(nativeTab('a'));
      const box = body.getBoundingClientRect();
      expect(nativeAt(body, 'drop', box.left + box.width / 2, box.bottom - 1)).toBe(true);
      expect(document.querySelectorAll('[data-dock-group]')).toHaveLength(3);
    }],
    ['across a maximize and its restore', () => {
      act(() => { setMaximized('a'); });
      expect(screen.queryByRole('tab', { name: '패널 c' })).not.toBeInTheDocument();
      act(() => { setMaximized(null); });
      expect(screen.getByRole('tab', { name: '패널 c' })).toBeInTheDocument();
    }],
  ];
  it.each(moves)('an accepted native move %s leaves the tab with both attributes', async (_name, move) => {
    render(<I18nProvider><Host /></I18nProvider>);
    const before = await screen.findByRole('tab', { name: '패널 a' });
    await waitFor(() => { expect(before).toHaveAttribute('aria-description', '편집 대상'); });
    mockNativeBounds();
    move();
    await waitFor(() => {
      const tab = screen.getByRole('tab', { name: '패널 a' });
      expect(tab).toHaveAttribute('aria-description', '편집 대상');
      expect(tab).toHaveAttribute('aria-keyshortcuts', 'Shift+F10');
    });
  });
});

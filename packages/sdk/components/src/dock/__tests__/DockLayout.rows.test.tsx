import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { groupId, type MenuView } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider } from '@ap/kernel';
import { SavedViewPreview } from '@ap/kernel/host';
import { testAdapter, testMenu, testSavedView, testSpace } from '@ap/kernel/testing';
import { Profiler } from 'react';
import { column, fitFixture, group, installResizeObserver, row, stackFixture } from './harness';
import { DockLayout, DockLayoutBase } from '../DockLayout';
import { resizeBranchBoundary } from '../engine/edit';
import { nodeAt, type StackRow } from '../engine/tree';
import { layoutAddress, layoutPath } from '../engineModel';
import type { DockEdit, DockRows } from '../dockTypes';
import type { DockNode } from '../schema';

import { drawnBounds } from './drawnBounds';
import { mockNativeBounds, nativeAt, nativeBody, nativeGroup, nativeHandle, nativeTab } from './nativeDragHarness';

const observer = installResizeObserver();
beforeAll(() => {
  observer.resize(900, 600);
  Element.prototype.setPointerCapture = vi.fn();
  // jsdom has no PointerEvent: without one the pointer coordinates of a fired event are lost.
  if (typeof window.PointerEvent === 'undefined') window.PointerEvent = class extends MouseEvent { pointerId = 1; } as unknown as typeof PointerEvent;
});
afterAll(() => { observer.restore(); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const IDS = ['a', 'b', 'c'];
const panels = IDS.map(id => ({ id, title: `패널 ${id}`, render: () => <div>content {id}</div> }));
const label = ({ dir, before, after }: { dir: string; before: string[]; after: string[] }) => `${dir}:${before.join(',')}|${after.join(',')}`;
const ready = async () => { await screen.findAllByRole('tab'); await waitFor(() => { expect(document.querySelectorAll('.dv-groupview').length).toBeGreaterThan(0); }); };
const dropStrip = () => document.querySelector<HTMLElement>('[data-dock-drop-below]');
const startTabDrag = () => fireEvent.dragStart(nativeTab('a'));

function mountRows(layout: DockNode, rows: Partial<DockRows> | null = {}, onEdit = vi.fn<(edit: DockEdit) => void>()) {
  const onHeightsChange = vi.fn();
  const full: DockRows | undefined = rows ? { heights: [300, 400], minimums: [200, 200], maximum: 700, ...rows } : undefined;
  const view = render(<I18nProvider><DockLayoutBase panels={panels} layout={full ? stackFixture(layout) : fitFixture(layout)} onEdit={edit => {
    onEdit(edit);
    if (edit.kind === 'resizeRow') onHeightsChange(edit.heights);
  }} separatorLabel={label} label="행 배치" minPanelSize={{ width: 20, height: 20 }} rows={full} /></I18nProvider>);
  return { ...view, onHeightsChange };
}

describe('DockLayout without row props (the board and every other host)', () => {
  it('resizes the Board boundary after flattening a same-direction branch', async () => {
    const onLayoutChange = vi.fn();
    const layout = row([50, 50], row([50, 50], group(['a']), group(['b'])), group(['c']));
    render(<I18nProvider><DockLayout panels={panels} layout={layout} onLayoutChange={onLayoutChange}
      separatorLabel={label} label="Board" minPanelSize={{ width: 20, height: 20 }} /></I18nProvider>);
    await ready();
    const separator = screen.getByRole('separator', { name: 'row:b|c' });
    separator.focus();
    await userEvent.keyboard('{ArrowRight}');
    expect(onLayoutChange).toHaveBeenCalledOnce();
    expect(onLayoutChange).toHaveBeenCalledWith(row([25, 28.75, 46.25], group(['a']), group(['b']), group(['c'])));
  });

  it('draws an empty dock when the public tree has no decodable panels', async () => {
    const onLayoutChange = vi.fn();
    render(<I18nProvider><DockLayout panels={panels} layout={group([])} onLayoutChange={onLayoutChange}
      separatorLabel={label} label="Board" /></I18nProvider>);
    await waitFor(() => expect(document.querySelector('[data-panel-workspace-renderer]')).toBeInTheDocument());
    expect(screen.queryByRole('tab')).toBeNull();
    expect(screen.queryByRole('separator')).toBeNull();
    expect(onLayoutChange).not.toHaveBeenCalled();
  });

  it('shows no row mode: no row wrapper, no drop strip, and the top-level separator steps 5% with a percent value', async () => {
    const onLayoutChange = vi.fn();
    render(<I18nProvider><DockLayout panels={panels} layout={column([50, 50], group(['a']), group(['c']))} onLayoutChange={onLayoutChange} separatorLabel={label} label="행 배치" minPanelSize={{ width: 20, height: 20 }} /></I18nProvider>);
    await ready();
    expect(document.querySelector('[data-dock-rows]')).toBeNull();
    expect(document.querySelector('[data-dock-drop-below]')).toBeNull();
    const separator = screen.getByRole('separator');
    expect(separator).toHaveAttribute('aria-valuenow', '50');
    separator.focus();
    await userEvent.keyboard('{ArrowDown}');
    expect(onLayoutChange).toHaveBeenLastCalledWith(expect.objectContaining({ sizes: [55, 45] }));
  });
});

it('reports a workspace keyboard resize in integer units at the layout address', async () => {
  const onEdit = vi.fn();
  const root = row([3, 7, 10], group(['a']), group(['b']), group(['c']));
  render(<I18nProvider><DockLayoutBase panels={panels} layout={{ mode: 'fit', root }}
    onEdit={onEdit} separatorLabel={label} label="배치" minPanelSize={{ width: 20, height: 20 }} /></I18nProvider>);
  await ready();
  const first = screen.getAllByRole('separator')[0]!;
  expect(first).toHaveAttribute('aria-valuenow', '30');
  first.focus();
  await userEvent.keyboard('{ArrowRight}');
  expect(onEdit).toHaveBeenLastCalledWith(expect.objectContaining({
    kind: 'resizeBoundary', path: { row: 0, path: [] }, index: 0, delta: 25000,
  }));
});

it('keeps engine drag enabled in fit mode and cancels native dragstart on an owned docked tab', async () => {
  render(<I18nProvider><DockLayoutBase
    layout={fitFixture(row([50, 50], group(['a', 'b']), group(['c'])))}
    panels={[...panels, { id: 'd', title: 'd', render: () => <p>d</p> }]}
    floating={{ panels: [{ panelId: 'd', x: 20, y: 40, width: 300, height: 220 }], onDismissPeek: vi.fn() }}
    pointerMove={{ project: () => null, scope: {} }}
    onEdit={vi.fn()} separatorLabel={label} label="Fit" />
  </I18nProvider>);
  await ready();
  const dockedTab = screen.getByRole('tab', { name: '패널 a' });
  const floatingTab = screen.getByRole('tab', { name: 'd' });
  const strip = dockedTab.closest('.dv-tabs-and-actions-container')!.querySelector('.dv-void-container')!;
  const cancelled = (source: Element) => {
    const event = new Event('dragstart', { bubbles: true, cancelable: true });
    // Observe the capture guard before the browser drag reaches the group.
    source.addEventListener('dragstart', native => native.stopImmediatePropagation(), { capture: true, once: true });
    fireEvent(source, event);
    return event.defaultPrevented;
  };
  expect(dockedTab).toHaveAttribute('draggable', 'false');
  expect(strip).toHaveAttribute('draggable', 'true');
  expect(floatingTab).toHaveAttribute('draggable', 'true');
  expect(cancelled(dockedTab)).toBe(true);
  expect(cancelled(strip)).toBe(false);
  expect(cancelled(floatingTab)).toBe(false);
});

it.each([
  { pointerType: 'mouse', expectedPresses: 1 },
  { pointerType: 'touch', expectedPresses: 0 },
  { pointerType: 'pen', expectedPresses: 0 },
])('passes an owned $pointerType press to the tab and document $expectedPresses time(s)', async ({ pointerType, expectedPresses }) => {
  render(<I18nProvider><DockLayoutBase
    layout={fitFixture(row([50, 50], group(['a', 'b']), group(['c'])))}
    panels={panels} pointerMove={{ project: () => null, scope: {} }}
    onEdit={vi.fn()} separatorLabel={label} label="Fit" />
  </I18nProvider>);
  await ready();
  const dockedTab = screen.getByRole('tab', { name: '패널 a' });
  const enginePress = vi.fn();
  const outsidePress = vi.fn();
  const press = new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, pointerType });
  // The jsdom PointerEvent shim inherits MouseEvent and ignores pointerType in its init data.
  Object.defineProperty(press, 'pointerType', { value: pointerType });
  dockedTab.addEventListener('pointerdown', enginePress, { once: true });
  document.addEventListener('pointerdown', outsidePress);
  try {
    fireEvent(dockedTab, press);
    expect(press.defaultPrevented).toBe(true);
    expect(enginePress).toHaveBeenCalledTimes(expectedPresses);
    expect(outsidePress).toHaveBeenCalledTimes(expectedPresses);
  } finally {
    document.removeEventListener('pointerdown', outsidePress);
  }
});

it('clears a fit group landing preview on dragend', async () => {
  render(<I18nProvider><DockLayoutBase layout={fitFixture(row([50, 50], group(['a', 'b']), group(['c'])))}
    panels={panels} pointerMove={{ project: () => null, scope: {} }}
    onEdit={vi.fn()} separatorLabel={label} label="Fit" /></I18nProvider>);
  await ready();
  const source = nativeHandle('a');
  const content = nativeBody('c');
  const root = mockNativeBounds();
  fireEvent.dragStart(source);
  expect(nativeAt(content, 'dragover', 380, 180)).toBe(true);
  const preview = root.querySelector('[data-dock-native-target]')!;
  expect(preview).not.toHaveAttribute('hidden');
  fireEvent.dragEnd(source);
  expect(preview).toHaveAttribute('hidden');

});

it.each([
  { shape: 'single-row', rowIndex: 0, leading: [], screenPath: [0], drawingPath: [0, 0] },
  { shape: 'multi-row', rowIndex: 1, leading: [{ node: group(['d']) as StackRow['node'], px: 240 }], screenPath: [1, 0], drawingPath: [1, 0] },
])('resizes a nested branch and round-trips both coordinates in $shape stack', async ({ rowIndex, leading, screenPath, drawingPath }) => {
  const root: StackRow['node'] = {
    type: 'branch', dir: 'row', sizes: [7, 3], children: [
      { type: 'branch', dir: 'column', sizes: [1, 1], children: [group(['a']), group(['b'])] },
      group(['c']),
    ],
  };
  const layout = { mode: 'stack' as const, rows: [...leading, { node: root, px: 400 }] };
  const heights = layout.rows.map(item => item.px);
  const branchEdit = vi.fn<(edit: Extract<DockEdit, { kind: 'resizeBoundary' }>) => void>();
  render(<I18nProvider><DockLayoutBase layout={layout}
    panels={[...panels, { id: 'd', title: 'd', render: () => <p>d</p> }]}
    rows={{ heights, minimums: heights.map(() => 200), maximum: 700 }}
    onEdit={edit => { if (edit.kind === 'resizeBoundary') branchEdit(edit); }}
    separatorLabel={label} label="Stack" minPanelSize={{ width: 20, height: 20 }} /></I18nProvider>);
  await ready();
  const separator = screen.getByRole('separator', { name: 'column:a|b' });
  separator.focus();
  await userEvent.keyboard('{ArrowDown}');
  expect(branchEdit).toHaveBeenCalledOnce();
  const edit = branchEdit.mock.calls[0]![0];
  expect(edit.path).toEqual({ row: rowIndex, path: [0] });
  expect(layoutAddress(layout, screenPath, 'screen')).toEqual(edit.path);
  expect(layoutPath(layout, edit.path, 'screen')).toEqual(screenPath);
  expect(layoutAddress(layout, drawingPath, 'drawing')).toEqual(edit.path);
  expect(layoutPath(layout, edit.path, 'drawing')).toEqual(drawingPath);
  const next = resizeBranchBoundary(layout, edit.path, edit.index, edit.delta, edit.minimums);
  expect(next.mode).toBe('stack');
  if (next.mode !== 'stack') throw new Error('Expected stack');
  expect(nodeAt(next.rows[rowIndex]!.node, [0])).toMatchObject({ sizes: [550000, 450000] });
  expect(next.rows[rowIndex]!.node).toMatchObject({ sizes: [7, 3] });
  expect(next.rows[rowIndex]!.px).toBe(400);
  expect(next.rows.slice(0, rowIndex)).toEqual(leading);
});

it('keeps the preview selectable with sashes, drag and floating edits disabled', async () => {
  const menu = testMenu();
  const space = testSpace();
  const registry = createRegistry({ spaces: [space], groups: [{ id: groupId('overview'), space: space.id, label: menu.label, icon: menu.icon }], menus: [menu] });
  const view = testSavedView({ id: 'review', kind: 'menu-view', menuId: menu.id, menuSchemaVersion: 1, page: [], chartOptions: {}, layout: null, panels: null }) as MenuView;
  const edit = vi.fn();
  render(<I18nProvider><PlatformProvider registry={registry} adapter={testAdapter()}>
    <SavedViewPreview view={view} href="/" readOnly>
      <DockLayoutBase layout={fitFixture(row([50, 50], group(['a', 'b']), group(['c'])))}
        panels={[...panels, { id: 'd', title: 'd', render: () => <p>d</p> }]}
        floating={{ panels: [{ panelId: 'd', x: 20, y: 40, width: 300, height: 220 }], onDismissPeek: vi.fn() }}
        onEdit={edit} separatorLabel={label} label="Preview" />
    </SavedViewPreview>
  </PlatformProvider></I18nProvider>);
  await ready();
  expect(screen.queryByRole('separator')).toBeNull();
  const float = document.querySelector<HTMLElement>('[data-dock-floating="d"]')!;
  expect(float).toBeInTheDocument();
  expect(float.querySelector('[data-dock-float-handle], [data-dock-float-resize]')).toBeNull();
  expect(screen.getAllByRole('tab').every(tab => tab.getAttribute('draggable') === 'false')).toBe(true);
  const bounds = drawnBounds(float, 900, 600);
  for (const [x, y] of [[bounds.x + 12, bounds.y + 12], [bounds.x + bounds.width - 2, bounds.y + bounds.height - 2]] as const) {
    fireEvent.pointerDown(float, { button: 0, clientX: x, clientY: y, pointerId: 1 });
    fireEvent.pointerMove(document, { clientX: x + 32, clientY: y + 24, pointerId: 1 });
    fireEvent.pointerUp(document, { clientX: x + 32, clientY: y + 24, pointerId: 1 });
    expect(drawnBounds(float, 900, 600)).toEqual(bounds);
  }
  expect(edit).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('tab', { name: '패널 b', selected: false }));
  expect(await screen.findByRole('tab', { name: '패널 b', selected: true })).toHaveFocus();
  expect(edit).not.toHaveBeenCalled();
});

describe('DockLayout rows (workspace stack mode)', () => {
  it('is as tall as its rows and has one px separator per row, the last one under the last row', async () => {
    mountRows(column([40, 60], group(['a']), group(['c'])));
    await ready();
    const wrapper = document.querySelector<HTMLElement>('[data-dock-rows]')!;
    expect(wrapper.style.getPropertyValue('--dock-rows-height')).toBe('700px');
    const separators = screen.getAllByRole('separator');
    expect(separators).toHaveLength(2);
    expect(separators.map(item => item.getAttribute('aria-valuenow'))).toEqual(['300', '400']);
    expect(separators.map(item => item.getAttribute('aria-valuemin'))).toEqual(['200', '200']);
    expect(separators.map(item => item.getAttribute('aria-valuemax'))).toEqual(['700', '700']);
    expect(separators.every(item => item.getAttribute('aria-orientation') === 'horizontal')).toBe(true);
    expect(separators.map(item => item.getAttribute('aria-label'))).toEqual(['column:a|c', 'column:c|']);
  });

  it.each<[string, string, number, number[]]>([
    ['ArrowDown grows the row 24px', '{ArrowDown}', 0, [324, 400]],
    ['ArrowUp shrinks it 24px', '{ArrowUp}', 0, [276, 400]],
    ['Home goes to the row minimum', '{Home}', 0, [200, 400]],
    ['End goes to the visible-area maximum', '{End}', 0, [700, 400]],
    ['the last boundary resizes the last row', '{ArrowDown}', 1, [300, 424]],
    ['ArrowUp never goes under the minimum', '{ArrowUp}{ArrowUp}{ArrowUp}{ArrowUp}', 0, [276, 400]],
  ])('%s', async (_name, keys, index, expected) => {
    const { onHeightsChange } = mountRows(column([40, 60], group(['a']), group(['c'])));
    await ready();
    screen.getAllByRole('separator')[index]!.focus();
    await userEvent.keyboard(keys);
    expect(onHeightsChange).toHaveBeenCalled();
    expect(onHeightsChange.mock.calls[0]![0]).toEqual(expected);
  });

  it('a row taller than the maximum keeps its value as the maximum and can still shrink', async () => {
    const { onHeightsChange } = mountRows(column([40, 60], group(['a']), group(['c'])), { heights: [900, 400] });
    await ready();
    const separator = screen.getAllByRole('separator')[0]!;
    expect(separator).toHaveAttribute('aria-valuemax', '900');
    separator.focus();
    await userEvent.keyboard('{ArrowDown}');
    expect(onHeightsChange).not.toHaveBeenCalled();
    await userEvent.keyboard('{ArrowUp}');
    expect(onHeightsChange.mock.calls[0]![0]).toEqual([876, 400]);
  });

  it('pointer drag previews only the row above during move, commits once on release, and stops after release', async () => {
    const { onHeightsChange } = mountRows(column([40, 60], group(['a']), group(['c'])));
    await ready();
    const separator = screen.getAllByRole('separator')[0]!;
    const lastSeparator = screen.getAllByRole('separator')[1]!;
    const surface = document.querySelector<HTMLElement>('[data-panel-workspace-renderer]')!;
    const surfaceHeight = () => Number.parseFloat(surface.style.height || surface.style.getPropertyValue('--dock-rows-box'));
    const box = (el: HTMLElement) => drawnBounds(el, 900, surfaceHeight());
    const at = (clientY: number) => ({ clientY, button: 0, pointerId: 1 });
    fireEvent.pointerDown(separator, at(100));
    fireEvent.pointerMove(separator, at(130));
    await act(async () => { await new Promise<void>(resolve => requestAnimationFrame(() => resolve())); });
    expect(separator).toHaveAttribute('aria-valuenow', '330');
    expect(box(nativeGroup('a')).height).toBe(330);
    expect(box(nativeGroup('c')).height).toBe(400);
    expect(box(nativeGroup('c')).y).toBe(338);
    expect(box(lastSeparator).y + 6).toBe(738);
    fireEvent.pointerMove(separator, at(-50));
    await act(async () => { await new Promise<void>(resolve => requestAnimationFrame(() => resolve())); });
    expect(separator).toHaveAttribute('aria-valuenow', '200');
    expect(box(nativeGroup('a')).height).toBe(200);
    expect(box(nativeGroup('c')).height).toBe(400);
    expect(box(nativeGroup('c')).y).toBe(208);
    expect(box(lastSeparator).y + 6).toBe(608);
    expect(onHeightsChange).not.toHaveBeenCalled();
    fireEvent.pointerUp(separator, at(-50));
    await waitFor(() => expect(onHeightsChange).toHaveBeenCalledExactlyOnceWith([200, 400]));
    fireEvent.pointerMove(separator, at(300));
    expect(onHeightsChange).toHaveBeenCalledTimes(1);
  });

  it.each(['blur', 'pointercancel'] as const)('cancels a held row drag on %s and restores committed geometry and ARIA value', async event => {
    const { onHeightsChange } = mountRows(column([40, 60], group(['a']), group(['c'])));
    await ready();
    const separator = screen.getAllByRole('separator')[0]!;
    const surface = document.querySelector<HTMLElement>('[data-panel-workspace-renderer]')!;
    const dock = separator.closest<HTMLElement>('[data-dock-layout]')!;
    const at = (clientY: number) => ({ clientY, button: 0, pointerId: 1 });
    fireEvent.pointerDown(separator, at(100));
    fireEvent.pointerMove(separator, at(160));
    await act(async () => { await new Promise<void>(resolve => requestAnimationFrame(() => resolve())); });
    expect(separator).toHaveAttribute('aria-valuenow', '360');
    expect(surface.style.height).toBe('768px');
    expect(dock).toHaveAttribute('data-dock-resizing');
    if (event === 'blur') fireEvent.blur(window);
    else fireEvent.pointerCancel(window, at(160));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 25)); });
    expect(separator).toHaveAttribute('aria-valuenow', '300');
    expect(surface.style.height).toBe('');
    expect(dock).not.toHaveAttribute('data-dock-resizing');
    expect(onHeightsChange).not.toHaveBeenCalled();
  });

  it('cancels a released-unsettled row drag if the dock unmounts before settle fires', async () => {
    const { onHeightsChange, unmount } = mountRows(column([40, 60], group(['a']), group(['c'])));
    await ready();
    const separator = screen.getAllByRole('separator')[0]!;
    const at = (clientY: number) => ({ clientY, button: 0, pointerId: 1 });
    fireEvent.pointerDown(separator, at(100));
    fireEvent.pointerMove(separator, at(160));
    fireEvent.pointerUp(separator, at(160));
    unmount();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 25)); });
    expect(onHeightsChange).not.toHaveBeenCalled();
  });

  it('a single-group layout has its one row separator; nested boundaries inside a row stay percent', async () => {
    const single = mountRows(group(['a', 'b', 'c']), { heights: [500], minimums: [200] });
    await ready();
    expect(screen.getAllByRole('separator')).toHaveLength(1);
    expect(screen.getByRole('separator')).toHaveAttribute('aria-valuenow', '500');
    single.unmount();
    const layout = stackFixture(column([50, 50], row([50, 50], group(['a']), group(['b'])), group(['c'])));
    const edit = vi.fn<(edit: DockEdit) => void>();
    const draw = (current: typeof layout) => <I18nProvider><DockLayoutBase layout={current} panels={panels} onEdit={edit}
      rows={{ heights: [300, 400], minimums: [200, 200], maximum: 700 }} label="Stack" separatorLabel={label}
      minPanelSize={{ width: 20, height: 20 }} /></I18nProvider>;
    const view = render(draw(layout));
    await ready();
    const separators = screen.getAllByRole('separator');
    expect(separators).toHaveLength(3);
    const inside = separators.find(item => item.getAttribute('aria-orientation') === 'vertical')!;
    expect(inside).toHaveAttribute('aria-valuenow', '50');
    expect(inside.getAttribute('aria-valuemax')).toBe('97');
    inside.focus();
    await userEvent.keyboard('{End}');
    const resize = edit.mock.calls.at(-1)?.[0];
    if (resize?.kind !== 'resizeBoundary') throw new Error('Expected a keyboard resize');
    const resized = resizeBranchBoundary(layout, resize.path, resize.index, resize.delta, resize.minimums);
    if (resized.mode !== 'stack') throw new Error('Expected stack rows');
    view.rerender(draw(resized));
    const before = drawnBounds(nativeGroup('a'), 900, 708);
    const after = drawnBounds(nativeGroup('b'), 900, 708);
    expect(after.width).toBeGreaterThanOrEqual(20);
    expect(after.width).toBeLessThan(30);
    expect(Math.round((before.width + 4) / (before.width + after.width + 8) * 100)).toBe(97);
  });

  it('the strip under the last row appears only with a drop handler, and refuses a foreign tab, a whole group and a drag that is not a panel', async () => {
    const onDropBelow = vi.fn();
    const without = mountRows(column([40, 60], group(['a']), group(['c'])));
    await ready();
    startTabDrag();
    expect(dropStrip()).toBeNull();
    without.unmount();
    for (const kind of ['group', 'foreign', 'untracked']) {
      mountRows(column([40, 60], group(['a']), group(['c'])), { dropBelowLabel: '여기에 놓으면 아래에 새 줄' }, onDropBelow);
      await ready();
      const foreign = kind === 'foreign' ? mountRows(group(['b']), null) : undefined;
      const source = kind === 'group' ? nativeHandle('a') : foreign?.container.querySelector('[data-tab-panel-id="b"]') ?? document.body;
      startTabDrag();
      const strip = dropStrip()!;
      expect(strip).toBeInTheDocument();
      // The original tab can disconnect before the old strip receives the new drag.
      const tab = nativeTab('a');
      const parent = tab.parentElement!;
      if (kind !== 'group') tab.remove();
      fireEvent.dragStart(source);
      const over = new Event('dragover', { bubbles: true, cancelable: true });
      const drop = new Event('drop', { bubbles: true, cancelable: true });
      fireEvent(strip, over);
      fireEvent(strip, drop);
      expect(over.defaultPrevented).toBe(false);
      expect(drop.defaultPrevented).toBe(false);
      expect(strip).not.toHaveAttribute('data-dock-drop-accepted');
      fireEvent.dragEnd(source);
      if (!tab.isConnected) parent.append(tab);
      cleanup();
    }
    expect(onDropBelow).not.toHaveBeenCalled();
  });

  it('is drawn gap-inclusive: the box adds the engine gap between top-level rows, so each row keeps its own px (--dock-rows-height stays the px sum)', async () => {
    mountRows(column([40, 60], group(['a']), group(['c'])));
    await ready();
    const wrapper = document.querySelector<HTMLElement>('[data-dock-rows]')!;
    expect(wrapper.style.getPropertyValue('--dock-rows-height')).toBe('700px');
    expect(wrapper.style.getPropertyValue('--dock-rows-box')).toBe('708px');
  });

  it.each([{ px: [300] }, { px: [300, 500] }, { px: [1000, 200, 200] }])('draws the exact stored stack heights $px (#3531)', async ({ px }) => {
    const groups = IDS.slice(0, px.length).map((id) => group([id]));
    const total = px.reduce((sum, height) => sum + height, 0);
    const layout = groups.length === 1 ? groups[0]! : column(px.map((height) => height / total * 100), ...groups);
    mountRows(layout, { heights: px, minimums: px.map(() => 200) });
    await ready();
    // Three rows cannot split two 8px gaps into whole tracks (#4044, gap 8): each row stays within 1px of its stored height.
    await waitFor(() => {
      const drawn = IDS.slice(0, px.length).map(id => drawnBounds(nativeGroup(id), 900, total + (px.length - 1) * 8).height);
      expect(drawn).toHaveLength(px.length);
      drawn.forEach((height, index) => { expect(Math.abs(height - px[index]!)).toBeLessThan(1); });
    });
  });

  it('switches off the sashes of its own grid only: a layout nested in a panel keeps its pointer sashes', async () => {
    const onInnerLayout = vi.fn();
    const nested = [{ id: 'x', title: '안쪽 x', render: () => <div>x</div> }, { id: 'y', title: '안쪽 y', render: () => <div>y</div> }];
    const outer = [{ id: 'a', title: '패널 a', render: () => <DockLayout panels={nested} layout={column([50, 50], group(['x']), group(['y']))} onLayoutChange={onInnerLayout} separatorLabel={label} label="안쪽" minPanelSize={{ width: 20, height: 20 }} /> }, panels[1]!];
    render(<I18nProvider><DockLayoutBase panels={outer} layout={stackFixture(column([50, 50], group(['a']), group(['b'])))} onEdit={vi.fn()} separatorLabel={label} label="행 배치" minPanelSize={{ width: 20, height: 20 }} rows={{ heights: [300, 400], minimums: [200, 200], maximum: 700 }} /></I18nProvider>);
    await waitFor(() => { expect(document.querySelectorAll('[data-dock-rows] [data-dock-panel="a"] .dv-groupview').length).toBeGreaterThan(0); });
    expect(document.querySelectorAll('[data-dock-row-separator]')).toHaveLength(2);
    const sashes = [...document.querySelectorAll('[data-dock-separator]:not([data-dock-row-separator])')];
    expect(sashes).toHaveLength(1);
    const [inner] = sashes;
    expect(inner!.closest('[data-dock-panel="a"]')).toBeInTheDocument();
    fireEvent.pointerDown(inner!, { button: 0, pointerId: 1, clientY: 200 });
    fireEvent.pointerMove(document, { pointerId: 1, clientY: 250 });
    fireEvent.pointerUp(document, { pointerId: 1, clientY: 250 });
    await waitFor(() => expect(onInnerLayout).toHaveBeenCalledOnce());
  });

  it('consumes every drag over the strip, refused ones too: an ancestor never sees it, and a refused drag shows no accept indicator', async () => {
    const onDropBelow = vi.fn();
    mountRows(column([40, 60], group(['a']), group(['c'])), { dropBelowLabel: '여기에 놓으면 아래에 새 줄' }, onDropBelow);
    await ready();
    // Native listeners on an ancestor, like the board's own dock: they see an event only if the strip let it bubble.
    const seen = vi.fn();
    for (const type of ['dragenter', 'dragover', 'drop']) document.body.addEventListener(type, seen);
    try {
      for (const eventType of ['dragenter', 'dragover', 'drop']) {
        startTabDrag();
        const strip = dropStrip()!;
        // An unrelated drag arrives as a disconnected source is winding down.
        const source = nativeTab('a');
        source.remove();
        const event = new Event(eventType, { bubbles: true, cancelable: true });
        fireEvent(strip, event);
        expect(event.defaultPrevented).toBe(false);
        expect(strip).not.toHaveAttribute('data-dock-drop-accepted');
        cleanup();
        if (eventType !== 'drop') {
          mountRows(column([40, 60], group(['a']), group(['c'])), { dropBelowLabel: '여기에 놓으면 아래에 새 줄' }, onDropBelow);
          await ready();
        }
      }
    } finally {
      for (const type of ['dragenter', 'dragover', 'drop']) document.body.removeEventListener(type, seen);
    }
    expect(seen).not.toHaveBeenCalled();
    expect(onDropBelow).not.toHaveBeenCalled();
  });

  it('lowers the strip highlight when the drag is cancelled (dragend on the dragged tab) and reports no layout (#1158)', async () => {
    const onLayoutChange = vi.fn();
    render(<I18nProvider><DockLayoutBase panels={panels} layout={stackFixture(column([40, 60], group(['a']), group(['c'])))} onEdit={onLayoutChange} separatorLabel={label} label="행 배치" minPanelSize={{ width: 20, height: 20 }}
      rows={{ heights: [300, 400], minimums: [200, 200], maximum: 700, dropBelowLabel: '여기에 놓으면 아래에 새 줄' }} /></I18nProvider>);
    await ready();
    startTabDrag();
    const strip = dropStrip()!;
    act(() => { strip.dispatchEvent(new Event('dragover', { bubbles: true, cancelable: true })); });
    expect(strip).toHaveAttribute('data-dock-drop-accepted');
    // Escape: `dragend` fires on the dragged tab, far from the strip, and no `drop` follows.
    act(() => { document.querySelector('[role="tab"]')!.dispatchEvent(new Event('dragend', { bubbles: true })); });
    expect(strip).not.toBeInTheDocument();
    startTabDrag();
    expect(dropStrip()).not.toHaveAttribute('data-dock-drop-accepted');
    expect(onLayoutChange).not.toHaveBeenCalled();
  });

  it('lowers the strip when a rebuild replaces the dragged tab mid-drag, without any dragend or drop (#2508 C1)', async () => {
    const rows: DockRows = { heights: [300, 400], minimums: [200, 200], maximum: 700, dropBelowLabel: '여기에 놓으면 아래에 새 줄' };
    const layout = column([40, 60], group(['a']), group(['c']));
    const draw = (tree: DockNode) => <I18nProvider><DockLayoutBase panels={panels} layout={stackFixture(tree)} onEdit={vi.fn()} separatorLabel={label} label="행 배치" minPanelSize={{ width: 20, height: 20 }} rows={rows} /></I18nProvider>;
    const view = render(draw(layout));
    await ready();
    startTabDrag();
    expect(dropStrip()).toBeInTheDocument();
    view.rerender(draw(group(['c', 'a'])));
    await waitFor(() => { expect(dropStrip()).not.toBeInTheDocument(); });
  });
  it('intercepts a tab drop, and emits nothing for untracked whole-group or refused drags', async () => {
    const onEdit = vi.fn<(edit: DockEdit) => void>();
    mountRows(column([40, 60], group(['a']), group(['c'])), {}, onEdit);
    await ready();
    mockNativeBounds();
    const target = nativeBody('c');
    startTabDrag();
    expect(nativeAt(target, 'drop', 400, 180)).toBe(true);
    expect(onEdit).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'drop', panels: ['a'], whole: false }));
    expect(nativeAt(target, 'drop', 400, 180)).toBe(false);
    expect(onEdit).toHaveBeenCalledTimes(1);
    onEdit.mockClear();
    fireEvent.dragStart(document.body);
    expect(nativeAt(target, 'drop', 400, 180)).toBe(false);
    expect(onEdit).not.toHaveBeenCalled();
  });

  it('updates the row heights and total in the same commit', async () => {
    const commits: number[][] = [];
    const draw = (layout: DockNode, heights: number[]) => <Profiler id="rows" onRender={() => {
      const surface = document.querySelector<HTMLElement>('[data-dock-rows]');
      if (!surface) return;
      const height = Number.parseFloat(surface.style.getPropertyValue('--dock-rows-box'));
      commits.push([height, ...['a', 'c'].map(id => drawnBounds(nativeGroup(id), 900, height).height)]);
    }}><I18nProvider><DockLayoutBase panels={panels} layout={stackFixture(layout)} onEdit={vi.fn()} separatorLabel={label}
      label="행 배치" minPanelSize={{ width: 20, height: 20 }} rows={{ heights, minimums: [200, 200], maximum: 700 }} /></I18nProvider></Profiler>;
    const view = render(draw(column([40, 60], group(['a']), group(['c'])), [300, 400]));
    await ready();
    expect(commits).toContainEqual([708, 300, 400]);
    commits.length = 0;
    view.rerender(draw(column([45, 55], group(['a']), group(['c'])), [330, 400]));
    expect(commits).not.toHaveLength(0);
    expect(commits.every(commit => commit.join(',') === '738,330,400')).toBe(true);
  });
});

describe('DockLayout rows: maximize, tab drag and edge scroll (#701, ADR-0130)', () => {
  const layout = column([40, 60], group(['a']), group(['c']));
  const rowsProps = (extra: Partial<DockRows> = {}): DockRows => ({ heights: [300, 400], minimums: [200, 200], maximum: 700, dropBelowLabel: '여기에 놓으면 아래에 새 줄', ...extra });
  const mountBase = (rows: DockRows, maximizedPanelId: string | null = null) => render(<I18nProvider><DockLayoutBase panels={panels} layout={stackFixture(layout)} onEdit={vi.fn()} separatorLabel={label} label="행 배치" minPanelSize={{ width: 20, height: 20 }} rows={rows} maximizedPanelId={maximizedPanelId} /></I18nProvider>);

  it('the root clips instead of hiding in row mode (no scroll container, so the strip can stick to the page), and keeps hiding otherwise', async () => {
    mountBase(rowsProps());
    await ready();
    expect(document.querySelector('[data-dock-layout]')).toHaveClass('overflow-clip');
    expect(document.querySelector('[data-dock-layout]')).not.toHaveClass('overflow-hidden');
    cleanup();
    render(<I18nProvider><DockLayout panels={panels} layout={layout} onLayoutChange={vi.fn()} separatorLabel={label} label="행 배치" minPanelSize={{ width: 20, height: 20 }} /></I18nProvider>);
    await ready();
    expect(document.querySelector('[data-dock-layout]')).toHaveClass('overflow-hidden');
  });

  it('the strip sticks to the bottom of the visible area only while a tab drag runs, from dragstart to dragend or drop', async () => {
    mountBase(rowsProps());
    await ready();
    expect(dropStrip()).toBeNull();
    startTabDrag();
    expect(dropStrip()).toHaveClass('sticky', 'bottom-0', 'z-20');
    act(() => { document.querySelector('[role="tab"]')!.dispatchEvent(new Event('dragend', { bubbles: true })); });
    expect(dropStrip()).toBeNull();
    startTabDrag();
    expect(dropStrip()).toHaveClass('sticky');
    act(() => { window.dispatchEvent(new Event('drop')); });
    expect(dropStrip()).toBeNull();
  });

  it.each(['group', 'foreign tab', 'outside data'] as const)('does not show the strip for a drag from %s', async source => {
    mountBase(rowsProps());
    await ready();
    const external = document.createElement('div');
    external.setAttribute('data-tab-panel-id', 'a');
    document.body.append(external);
    try {
      fireEvent.dragStart(source === 'group' ? nativeHandle('a') : source === 'foreign tab' ? external : document.body);
    } finally {
      external.remove();
    }
    expect(dropStrip()).toBeNull();
  });

  it('while a panel is maximized the strip is gone and the box takes maximizedHeight; rows keep their px', async () => {
    const view = mountBase(rowsProps({ maximizedHeight: 520 }));
    await ready();
    const wrapper = () => document.querySelector<HTMLElement>('[data-dock-rows]')!;
    expect(wrapper().style.getPropertyValue('--dock-rows-box')).toBe('708px');
    startTabDrag();
    expect(dropStrip()).toBeInTheDocument();
    view.rerender(<I18nProvider><DockLayoutBase panels={panels} layout={stackFixture(layout)} onEdit={vi.fn()} separatorLabel={label} label="행 배치" minPanelSize={{ width: 20, height: 20 }} rows={rowsProps({ maximizedHeight: 520 })} maximizedPanelId="a" /></I18nProvider>);
    await waitFor(() => { expect(document.querySelector('[data-dock-drop-below]')).toBeNull(); });
    expect(wrapper().style.getPropertyValue('--dock-rows-box')).toBe('520px');
    expect(wrapper().style.getPropertyValue('--dock-rows-height')).toBe('700px');
    view.rerender(<I18nProvider><DockLayoutBase panels={panels} layout={stackFixture(layout)} onEdit={vi.fn()} separatorLabel={label} label="행 배치" minPanelSize={{ width: 20, height: 20 }} rows={rowsProps({ maximizedHeight: 520 })} maximizedPanelId={null} /></I18nProvider>);
    await waitFor(() => { expect(wrapper().style.getPropertyValue('--dock-rows-box')).toBe('708px'); });
    fireEvent.dragEnd(window);
    expect(dropStrip()).toBeNull();
    startTabDrag();
    expect(dropStrip()).toBeInTheDocument();
    expect(wrapper().style.getPropertyValue('--dock-rows-box')).toBe('708px');
  });

  it('keeps the pressed button and its focus when a row is maximized and restored', async () => {
    const at = (maximizedPanelId: string | null) => <I18nProvider><DockLayoutBase panels={panels} layout={stackFixture(layout)} onEdit={vi.fn()} separatorLabel={label} label="행 배치" minPanelSize={{ width: 20, height: 20 }}
      rows={rowsProps(maximizedPanelId === null ? {} : { maximizedHeight: 520 })} maximizedPanelId={maximizedPanelId} renderGroupActions={group => <button type="button">{group.active} 크기</button>} /></I18nProvider>;
    const view = render(at(null));
    await ready();
    const button = screen.getByRole('button', { name: 'a 크기' });
    button.focus();
    view.rerender(at('a'));
    expect(button).toBeInTheDocument();
    expect(button).toHaveFocus();
    view.rerender(at(null));
    expect(button).toBeInTheDocument();
  });

  describe('row separator drag near the edge of the visible area', () => {
    // Fake timers that follow the real clock keep `waitFor` working; the "does not scroll" checks step the edge-scroll frames through virtual time.
    beforeEach(() => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      vi.stubGlobal('jest', { advanceTimersByTime: (ms: number) => { vi.advanceTimersByTime(ms); } });
    });
    afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
    const mountScroll = (onHeightsChange: (heights: number[]) => void) => {
      const view = render(<I18nProvider><main data-testid="scroll" style={{ overflowY: 'auto' }}><DockLayoutBase panels={panels} layout={stackFixture(layout)} onEdit={edit => { if (edit.kind === 'resizeRow') onHeightsChange(edit.heights); }} separatorLabel={label} label="행 배치" minPanelSize={{ width: 20, height: 20 }} rows={rowsProps({ maximum: 900 })} /></main></I18nProvider>);
      const main = screen.getByTestId('scroll');
      Object.defineProperty(main, 'clientHeight', { configurable: true, value: 800 });
      vi.spyOn(main, 'getBoundingClientRect').mockReturnValue({ top: 0, bottom: 800, height: 800 } as DOMRect);
      return { view, main };
    };
    const at = (clientY: number) => ({ clientY, button: 0, pointerId: 1 });

    it('scrolls the page while the pointer rests in the bottom 48px, the row keeps following it, and commits once on release', async () => {
      const onHeightsChange = vi.fn();
      const { main } = mountScroll(onHeightsChange);
      await ready();
      const separator = screen.getAllByRole('separator')[0]!;
      fireEvent.pointerDown(separator, at(500));
      fireEvent.pointerMove(separator, at(790));
      await waitFor(() => { expect(main.scrollTop).toBeGreaterThan(40); });
      expect(Number(separator.getAttribute('aria-valuenow'))).toBeGreaterThan(300 + (790 - 500));
      const surface = document.querySelector<HTMLElement>('[data-panel-workspace-renderer]')!;
      const surfaceHeight = Number.parseFloat(surface.style.height || surface.style.getPropertyValue('--dock-rows-box'));
      // The untouched row keeps its live height while the page scrolls.
      expect(drawnBounds(nativeGroup('c'), 900, surfaceHeight).height).toBe(400);
      expect(onHeightsChange).not.toHaveBeenCalled();
      fireEvent.pointerUp(separator, at(790));
      // Sample immediately at release while deferred settlement is still pending.
      const releasedAt = main.scrollTop;
      await act(async () => { await vi.advanceTimersByTimeAsync(20); });
      expect(main.scrollTop).toBe(releasedAt);
      await waitFor(() => expect(onHeightsChange).toHaveBeenCalledTimes(1));
      const committed = onHeightsChange.mock.calls[0]![0] as number[];
      expect(committed[0]!).toBeGreaterThan(300 + (790 - 500));
      // The untouched row never changes.
      expect(committed[1]).toBe(400);
      expect(main.scrollTop).toBe(releasedAt);
      await act(async () => { await vi.advanceTimersByTimeAsync(80); });
      expect(main.scrollTop).toBe(releasedAt);
    });

    it('stops edge scrolling before the deferred settlement task runs when frames are driven independently', async () => {
      vi.useRealTimers();
      vi.unstubAllGlobals();
      const onHeightsChange = vi.fn();
      const { main } = mountScroll(onHeightsChange);
      await ready();
      const pendingTimers: (() => void)[] = [];
      const pendingFrames: FrameRequestCallback[] = [];
      const realSetTimeout = globalThis.setTimeout.bind(globalThis);
      vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: TimerHandler, delay?: number, ...args: unknown[]) => {
        if (typeof fn === 'function' && (delay ?? 0) === 0) {
          pendingTimers.push(() => { fn(...args); });
          return pendingTimers.length as unknown as ReturnType<typeof setTimeout>;
        }
        return realSetTimeout(fn, delay, ...args);
      }) as typeof setTimeout);
      vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation(cb => {
        pendingFrames.push(cb);
        return pendingFrames.length;
      });
      const flushFrames = () => {
        const batch = pendingFrames.splice(0, pendingFrames.length);
        act(() => { for (const cb of batch) cb(performance.now()); });
      };
      const separator = screen.getAllByRole('separator')[0]!;
      fireEvent.pointerDown(separator, at(500));
      fireEvent.pointerMove(separator, at(790));
      flushFrames();
      flushFrames();
      expect(main.scrollTop).toBeGreaterThan(0);
      expect(onHeightsChange).not.toHaveBeenCalled();

      fireEvent.pointerUp(separator, at(790));
      const releasedAt = main.scrollTop;
      // Drive queued/pending animation frames while the settlement task is still pending.
      flushFrames();
      flushFrames();
      expect(onHeightsChange).not.toHaveBeenCalled();
      expect(main.scrollTop).toBe(releasedAt);

      // Now drain the settlement task and verify exactly one edit and no further scroll.
      act(() => {
        const tasks = pendingTimers.splice(0, pendingTimers.length);
        for (const run of tasks) run();
      });
      flushFrames();
      expect(onHeightsChange).toHaveBeenCalledTimes(1);
      expect(main.scrollTop).toBe(releasedAt);
    });

    it('does not scroll outside the edge zone, and stops when the row has reached its maximum', async () => {
      const onHeightsChange = vi.fn();
      const { main } = mountScroll(onHeightsChange);
      await ready();
      const separator = screen.getAllByRole('separator')[0]!;
      fireEvent.pointerDown(separator, at(400));
      fireEvent.pointerMove(separator, at(450));
      await act(async () => { await vi.advanceTimersByTimeAsync(80); });
      expect(main.scrollTop).toBe(0);
      fireEvent.pointerMove(separator, at(795));
      await waitFor(() => { expect(separator).toHaveAttribute('aria-valuenow', '900'); });
      expect(onHeightsChange).not.toHaveBeenCalled();
      const stopped = main.scrollTop;
      await act(async () => { await vi.advanceTimersByTimeAsync(80); });
      expect(main.scrollTop).toBe(stopped);
      fireEvent.pointerUp(separator, at(795));
      await waitFor(() => expect(onHeightsChange).toHaveBeenCalledExactlyOnceWith([900, 400]));
    });

    it('lost pointer capture ends the drag', async () => {
      const { main } = mountScroll(vi.fn());
      await ready();
      const separator = screen.getAllByRole('separator')[0]!;
      fireEvent.pointerDown(separator, at(500));
      fireEvent.lostPointerCapture(separator);
      fireEvent.pointerMove(separator, at(795));
      await act(async () => { await vi.advanceTimersByTimeAsync(80); });
      expect(main.scrollTop).toBe(0);
    });

    it('stops the edge scroll loop when the dock unmounts during capture', async () => {
      const onHeightsChange = vi.fn();
      vi.useRealTimers();
      const { view, main } = mountScroll(onHeightsChange);
      await ready();
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const separator = screen.getAllByRole('separator')[0]!;
      fireEvent.pointerDown(separator, at(500));
      fireEvent.pointerMove(separator, at(790));
      await act(async () => { await vi.advanceTimersByTimeAsync(20); });
      const beforeUnmount = main.scrollTop;
      expect(Number(separator.getAttribute('aria-valuenow'))).toBeGreaterThanOrEqual(590);
      expect(onHeightsChange).not.toHaveBeenCalled();
      view.unmount();
      await act(async () => { await vi.advanceTimersByTimeAsync(80); });
      expect(main.scrollTop).toBe(beforeUnmount);
      expect(onHeightsChange).not.toHaveBeenCalled();
    });
  });
});

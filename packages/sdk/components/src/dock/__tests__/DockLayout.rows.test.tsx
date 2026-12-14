import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { groupId, type MenuView } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider } from '@ap/kernel';
import { SavedViewPreview } from '@ap/kernel/host';
import { testAdapter, testMenu, testSavedView, testSpace } from '@ap/kernel/testing';
import type { DockviewApi } from 'dockview-react';
import { column, fitFixture, group, installResizeObserver, row, stackFixture } from './harness';
import { DockLayout, DockLayoutBase } from '../DockLayout';
import { resizeBranchBoundary } from '../engine/edit';
import { nodeAt, type StackRow } from '../engine/tree';
import { layoutAddress, layoutPath } from '../engineModel';
import type { DockEdit, DockRows } from '../dockTypes';
import type { DockNode } from '../schema';

const panelData = vi.hoisted(() => ({ current: null as { viewId: string; groupId: string; panelId: string | null } | null }));
// The engine's own drop events need real geometry; the will-drop handler the layout hands the engine is captured and called directly.
const willDrop = vi.hoisted(() => ({ current: null as ((event: unknown) => void) | null }));
// Every `fromJSON` the layout sends the engine, with the height the engine had when it was called and the height the layout asks for.
// The live engine's id: the strip only takes a tab whose `viewId` is it.
const dragDisabled = vi.hoisted(() => ({ current: undefined as boolean | undefined }));
const engineId = vi.hoisted(() => ({ current: '' }));
const engineApi = vi.hoisted(() => ({ current: null as DockviewApi | null }));
const loads = vi.hoisted(() => ({ current: [] as { engineHeight: number; layoutHeight: number }[] }));
vi.mock('dockview-react', async importOriginal => {
  const actual = await importOriginal<typeof import('dockview-react')>();
  return {
    ...actual,
    getPanelData: () => panelData.current,
    DockviewReact: (props: React.ComponentProps<typeof actual.DockviewReact>) => {
      dragDisabled.current = props.disableDnd;
      willDrop.current = props.onWillDrop as typeof willDrop.current;
      const onReady: typeof props.onReady = event => {
        engineId.current = event.api.id;
        engineApi.current = event.api;
        const load = event.api.fromJSON.bind(event.api);
        event.api.fromJSON = (data, options) => { loads.current.push({ engineHeight: event.api.height, layoutHeight: (data.grid as { height: number }).height }); load(data, options); };
        props.onReady(event);
      };
      return <actual.DockviewReact {...props} onReady={onReady} />;
    },
  };
});

const observer = installResizeObserver();
beforeAll(() => {
  observer.resize(900, 600);
  Element.prototype.setPointerCapture = vi.fn();
  // jsdom has no PointerEvent: without one the pointer coordinates of a fired event are lost.
  if (typeof window.PointerEvent === 'undefined') window.PointerEvent = class extends MouseEvent { pointerId = 1; } as unknown as typeof PointerEvent;
});
afterAll(() => { observer.restore(); });
afterEach(() => { cleanup(); panelData.current = null; loads.current = []; engineApi.current = null; });

const IDS = ['a', 'b', 'c'];
const panels = IDS.map(id => ({ id, title: `패널 ${id}`, render: () => <div>content {id}</div> }));
const label = ({ dir, before, after }: { dir: string; before: string[]; after: string[] }) => `${dir}:${before.join(',')}|${after.join(',')}`;
const ready = async () => { await screen.findAllByRole('tab'); await waitFor(() => { expect(document.querySelectorAll('.dv-groupview').length).toBeGreaterThan(0); }); };
const dropStrip = () => document.querySelector<HTMLElement>('[data-dock-drop-below]');
const startTabDrag = () => {
  panelData.current = { viewId: engineId.current, groupId: 'g', panelId: 'a' };
  fireEvent.dragStart(screen.getByRole('tab', { name: '패널 a' }));
};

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
    await waitFor(() => expect(engineApi.current).not.toBeNull());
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
    // Observe the capture guard before Dockview reads the browser's DataTransfer.
    source.addEventListener('dragstart', native => native.stopImmediatePropagation(), { capture: true, once: true });
    fireEvent(source, event);
    return event.defaultPrevented;
  };
  expect(dragDisabled.current).toBe(false);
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

it('relays a fit group dragend to the target content when the dropzone is its sibling', async () => {
  render(<I18nProvider><DockLayoutBase layout={fitFixture(row([50, 50], group(['a', 'b']), group(['c'])))}
    panels={panels} pointerMove={{ project: () => null, scope: {} }}
    onEdit={vi.fn()} separatorLabel={label} label="Fit" /></I18nProvider>);
  await ready();
  const source = screen.getByRole('tab', { name: '패널 a' }).closest('.dv-tabs-and-actions-container')!.querySelector('.dv-void-container')!;
  const target = screen.getByRole('tab', { name: '패널 c' }).closest('.dv-groupview')!;
  const content = target.querySelector('.dv-content-container')!;
  // In jsdom, supply the overlay that Dockview would draw after measuring its drop target.
  const overlay = document.createElement('div');
  overlay.className = 'dv-drop-target-dropzone';
  target.append(overlay);
  content.addEventListener('dragend', () => overlay.remove(), { once: true });
  fireEvent.dragEnd(source);
  expect(overlay).not.toBeInTheDocument();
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
  expect(dragDisabled.current).toBe(true);
  await waitFor(() => expect(engineApi.current?.getPanel('d')?.api.location.type).toBe('floating'));
  const api = engineApi.current!;
  const floating = api.getPanel('d')!.group;
  act(() => floating.api.setSize({ width: 320, height: 240 }));
  expect(api.toJSON().floatingGroups?.[0]?.position).toMatchObject({ width: 320, height: 240 });
  // A real engine notification asks the wrapper to inspect the updated geometry.
  const active = api.activePanel?.id === 'c' ? 'a' : 'c';
  act(() => api.getPanel(active)!.api.setActive());
  expect(api.activePanel?.id).toBe(active);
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

  it('pointer drag resizes only the row above, sample by sample, and stops on release', async () => {
    const { onHeightsChange } = mountRows(column([40, 60], group(['a']), group(['c'])));
    await ready();
    const separator = screen.getAllByRole('separator')[0]!;
    const at = (clientY: number) => ({ clientY, button: 0, pointerId: 1 });
    fireEvent.pointerDown(separator, at(100));
    fireEvent.pointerMove(separator, at(130));
    fireEvent.pointerMove(separator, at(-50));
    expect(onHeightsChange.mock.calls.map(call => call[0])).toEqual([[330, 400], [200, 400]]);
    fireEvent.pointerUp(separator, at(-50));
    fireEvent.pointerMove(separator, at(300));
    expect(onHeightsChange).toHaveBeenCalledTimes(2);
  });

  it('a single-group layout has its one row separator; nested boundaries inside a row stay percent', async () => {
    const single = mountRows(group(['a', 'b', 'c']), { heights: [500], minimums: [200] });
    await ready();
    expect(screen.getAllByRole('separator')).toHaveLength(1);
    expect(screen.getByRole('separator')).toHaveAttribute('aria-valuenow', '500');
    single.unmount();
    mountRows(column([50, 50], row([50, 50], group(['a']), group(['b'])), group(['c'])));
    await ready();
    const separators = screen.getAllByRole('separator');
    expect(separators).toHaveLength(3);
    const inside = separators.find(item => item.getAttribute('aria-orientation') === 'vertical')!;
    expect(inside).toHaveAttribute('aria-valuenow', '50');
    expect(inside.getAttribute('aria-valuemax')).toBe('90');
  });

  it('the strip under the last row appears only with a drop handler, and refuses a foreign tab, a whole group and a drag that is not a panel', async () => {
    const onDropBelow = vi.fn();
    const without = mountRows(column([40, 60], group(['a']), group(['c'])));
    await ready();
    startTabDrag();
    expect(dropStrip()).toBeNull();
    without.unmount();
    mountRows(column([40, 60], group(['a']), group(['c'])), { dropBelowLabel: '여기에 놓으면 아래에 새 줄' }, onDropBelow);
    await ready();
    for (const data of [null, { viewId: 'another-layout', groupId: 'g', panelId: 'a' }, { viewId: engineId.current, groupId: 'g', panelId: null }]) {
      startTabDrag();
      const strip = screen.getByText('여기에 놓으면 아래에 새 줄');
      panelData.current = data;
      act(() => { fireEvent.dragOver(strip); fireEvent.drop(strip); });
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
      const drawn = engineApi.current?.groups.map((group) => group.api.height) ?? [];
      expect(drawn).toHaveLength(px.length);
      drawn.forEach((height, index) => { expect(Math.abs(height - px[index]!)).toBeLessThan(1); });
    });
  });

  it('switches off the sashes of its own grid only: a layout nested in a panel keeps its pointer sashes', async () => {
    const selector = /^(\[data-dock-rows-grid\][^{]*)\{[^}]*pointer-events: none/m.exec(readFileSync(resolve(process.cwd(), 'src/dock/dock.css'), 'utf8'))![1]!.trim();
    const nested = [{ id: 'x', title: '안쪽 x', render: () => <div>x</div> }, { id: 'y', title: '안쪽 y', render: () => <div>y</div> }];
    const outer = [{ id: 'a', title: '패널 a', render: () => <DockLayout panels={nested} layout={column([50, 50], group(['x']), group(['y']))} onLayoutChange={vi.fn()} separatorLabel={label} label="안쪽" minPanelSize={{ width: 20, height: 20 }} /> }, panels[1]!];
    render(<I18nProvider><DockLayoutBase panels={outer} layout={stackFixture(column([50, 50], group(['a']), group(['b'])))} onEdit={vi.fn()} separatorLabel={label} label="행 배치" minPanelSize={{ width: 20, height: 20 }} rows={{ heights: [300, 400], minimums: [200, 200], maximum: 700 }} /></I18nProvider>);
    await waitFor(() => { expect(document.querySelectorAll('[data-dock-rows] [data-dock-panel="a"] .dv-groupview').length).toBeGreaterThan(0); });
    await waitFor(() => { expect(document.querySelector('[data-dock-rows-grid]')).not.toBeNull(); });
    const sashes = Array.from(document.querySelectorAll<HTMLElement>('.dv-sash'));
    const inner = sashes.filter(sash => sash.closest('[data-dock-panel="a"]'));
    const own = sashes.filter(sash => !sash.closest('[data-dock-panel]'));
    expect(own.length).toBeGreaterThan(0);
    expect(inner.length).toBeGreaterThan(0);
    expect(own.some(sash => sash.matches(selector))).toBe(true);
    expect(inner.some(sash => sash.matches(selector))).toBe(false);
  });

  it('consumes every drag over the strip, refused ones too: an ancestor never sees it, and a refused drag shows no accept indicator', async () => {
    const onDropBelow = vi.fn();
    mountRows(column([40, 60], group(['a']), group(['c'])), { dropBelowLabel: '여기에 놓으면 아래에 새 줄' }, onDropBelow);
    await ready();
    // Native listeners on an ancestor, like the board's own dock: they see an event only if the strip let it bubble.
    const seen = vi.fn();
    for (const type of ['dragenter', 'dragover', 'drop']) document.body.addEventListener(type, seen);
    try {
      for (const data of [null, { viewId: 'another-layout', groupId: 'g', panelId: 'a' }]) {
        startTabDrag();
        const strip = dropStrip()!;
        panelData.current = data;
        const events = [new Event('dragenter', { bubbles: true, cancelable: true }), new Event('dragover', { bubbles: true, cancelable: true }), new Event('drop', { bubbles: true, cancelable: true })];
        act(() => { events.forEach(event => strip.dispatchEvent(event)); });
        expect(events.map(event => event.defaultPrevented)).toEqual([false, false, false]);
        expect(strip.className).not.toContain('border-accent-primary');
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
    expect(strip.className).toContain('border-accent-primary');
    // Escape: `dragend` fires on the dragged tab, far from the strip, and no `drop` follows.
    act(() => { document.querySelector('[role="tab"]')!.dispatchEvent(new Event('dragend', { bubbles: true })); });
    expect(strip).not.toBeInTheDocument();
    startTabDrag();
    expect(dropStrip()).not.toHaveClass('border-accent-primary');
    expect(onLayoutChange).not.toHaveBeenCalled();
  });

  it('lowers the strip when a rebuild replaces the dragged tab mid-drag, without any dragend or drop (#2508 C1)', async () => {
    const rows: DockRows = { heights: [300, 400], minimums: [200, 200], maximum: 700, dropBelowLabel: '여기에 놓으면 아래에 새 줄' };
    const layout = column([40, 60], group(['a']), group(['c']));
    const draw = (list: typeof panels) => <I18nProvider><DockLayoutBase panels={list} layout={stackFixture(layout)} onEdit={vi.fn()} separatorLabel={label} label="행 배치" minPanelSize={{ width: 20, height: 20 }} rows={rows} /></I18nProvider>;
    const view = render(draw(panels));
    await ready();
    startTabDrag();
    expect(dropStrip()).toBeInTheDocument();
    // A title change rebuilds the engine (`fromJSON`), which disconnects the source tab: its dragend can no longer reach the window.
    view.rerender(draw(panels.map(panel => panel.id === 'a' ? { ...panel, title: '패널 a (새 제목)' } : panel)));
    await waitFor(() => { expect(dropStrip()).not.toBeInTheDocument(); });
  });
  it('intercepts a tab and a whole-group drop, and emits nothing for a refused drag', async () => {
    const onEdit = vi.fn<(edit: DockEdit) => void>();
    mountRows(column([40, 60], group(['a']), group(['c'])), {}, onEdit);
    await ready();
    const target = { panels: [{ id: 'c' }] };
    const drop = (data: typeof panelData.current) => {
      const event = {
        kind: 'content', position: 'center', group: target, getData: () => data,
        api: { id: engineId.current }, defaultPrevented: false,
        preventDefault: vi.fn(() => { event.defaultPrevented = true; }),
      };
      act(() => { willDrop.current!(event); });
      return event;
    };
    expect(willDrop.current).not.toBeNull();
    const groupId = engineApi.current!.getPanel('a')!.group.id;
    expect(drop({ viewId: engineId.current, groupId, panelId: 'a' }).preventDefault).toHaveBeenCalled();
    expect(onEdit).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'drop', panels: ['a'], whole: false }));
    drop({ viewId: engineId.current, groupId, panelId: null });
    expect(onEdit).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'drop', panels: ['a'], whole: true }));
    onEdit.mockClear();
    expect(drop({ viewId: 'another-layout', groupId, panelId: 'a' }).preventDefault).toHaveBeenCalled();
    drop(null);
    expect(onEdit).not.toHaveBeenCalled();
  });

  it('puts the engine on the new total height before it loads the layout, so the load does not rescale the rows to the old height', async () => {
    const view = mountRows(column([40, 60], group(['a']), group(['c'])));
    await ready();
    loads.current = [];
    view.rerender(<I18nProvider><DockLayoutBase panels={panels} layout={stackFixture(column([45, 55], group(['a']), group(['c'])))} onEdit={vi.fn()} separatorLabel={label} label="행 배치" minPanelSize={{ width: 20, height: 20 }} rows={{ heights: [330, 400], minimums: [200, 200], maximum: 700 }} />
    </I18nProvider>);
    await waitFor(() => { expect(loads.current.length).toBeGreaterThan(0); });
    // The engine's forced relayout at the end of `fromJSON` uses the height it had on entry: that must already be the layout's height.
    expect(loads.current.every(load => load.engineHeight === load.layoutHeight)).toBe(true);
    expect(loads.current.at(-1)!.layoutHeight).toBeGreaterThan(730);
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
    const transfer = {
      group: { viewId: engineId.current, groupId: 'g', panelId: null },
      'foreign tab': { viewId: 'another-layout', groupId: 'g', panelId: 'a' },
      'outside data': null,
    };
    panelData.current = transfer[source];
    fireEvent.dragStart(document.querySelector('[data-dock-rows]')!);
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

    it('scrolls the page while the pointer rests in the bottom 48px, the row keeps following it, and everything stops on release', async () => {
      const onHeightsChange = vi.fn();
      const { main } = mountScroll(onHeightsChange);
      await ready();
      const separator = screen.getAllByRole('separator')[0]!;
      fireEvent.pointerDown(separator, at(500));
      fireEvent.pointerMove(separator, at(790));
      await waitFor(() => { expect(main.scrollTop).toBeGreaterThan(40); });
      const heights = onHeightsChange.mock.calls.map(call => (call[0] as number[])[0]!);
      expect(heights.at(-1)!).toBeGreaterThan(300 + (790 - 500));
      // The untouched row never changes.
      expect(onHeightsChange.mock.calls.every(call => (call[0] as number[])[1] === 400)).toBe(true);
      fireEvent.pointerUp(separator, at(790));
      const stopped = main.scrollTop;
      await act(async () => { await vi.advanceTimersByTimeAsync(80); });
      expect(main.scrollTop).toBe(stopped);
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
      await waitFor(() => { expect(Math.max(...onHeightsChange.mock.calls.map(call => (call[0] as number[])[0]!))).toBe(900); });
      const stopped = main.scrollTop;
      await act(async () => { await vi.advanceTimersByTimeAsync(80); });
      expect(main.scrollTop).toBe(stopped);
      fireEvent.pointerUp(separator, at(795));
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
  });
});

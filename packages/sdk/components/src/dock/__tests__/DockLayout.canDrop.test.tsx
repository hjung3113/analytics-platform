import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@ap/kernel';
import { column, fitFixture, group, installResizeObserver, stackFixture } from './harness';
import { mockNativeBounds, nativeAt, nativeBody, nativeHandle, nativeTab } from './nativeDragHarness';
import { DockLayout, DockLayoutBase } from '../DockLayout';
import type { DockDrop, DockRows } from '../dockTypes';

const observer = installResizeObserver();
beforeAll(() => { observer.resize(900, 600); });
afterAll(() => { observer.restore(); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const panels = ['a', 'b', 'c'].map(id => ({ id, title: `패널 ${id}`, render: () => <div>content {id}</div> }));
const label = ({ dir }: { dir: string }) => dir;
const layout = column([50, 50], group(['a', 'b']), group(['c']));
const preview = () => document.querySelector('[data-dock-native-target]');

async function mount(canDropAt?: (drop: DockDrop) => boolean) {
  const onLayoutChange = vi.fn();
  render(<I18nProvider><DockLayout panels={panels} layout={layout} onLayoutChange={onLayoutChange} separatorLabel={label} label="배치" minPanelSize={{ width: 20, height: 20 }} canDropAt={canDropAt} /></I18nProvider>);
  await screen.findAllByRole('tab');
  return { onLayoutChange, root: mockNativeBounds() };
}

describe('DockLayout canDropAt', () => {
  it('workspace floats reject tab and whole-group merges, and temporary peeks must be pinned explicitly (#2435)', async () => {
    const onEdit = vi.fn();
    render(<I18nProvider><DockLayoutBase panels={panels} layout={fitFixture(group(['a', 'b']))} onEdit={onEdit} separatorLabel={label} label="배치"
      floating={{ panels: [{ panelId: 'c', x: 8, y: 48, width: 400, height: 300 }], peekId: 'c', onDismissPeek: vi.fn() }} /></I18nProvider>);
    await screen.findAllByRole('tab');
    mockNativeBounds();
    fireEvent.dragStart(nativeTab('a'));
    nativeAt(nativeBody('c'), 'dragover', 420, 170);
    expect(preview()).not.toBeVisible();
    nativeAt(nativeBody('c'), 'drop', 420, 170);
    fireEvent.dragStart(nativeHandle('a'));
    nativeAt(nativeBody('c'), 'drop', 420, 170);
    fireEvent.dragStart(nativeTab('c'));
    nativeAt(nativeBody('a'), 'drop', 150, 170);
    expect(onEdit).not.toHaveBeenCalled();
    fireEvent.dragStart(nativeTab('b'));
    nativeAt(nativeBody('a'), 'dragover', 55, 170);
    expect(preview()).toBeVisible();
  });

  it('asks with the dragged tab, the tabs of the group under the pointer and the position; a false answer draws no preview and refuses the drop', async () => {
    const canDropAt = vi.fn((drop: DockDrop) => drop.position === 'center');
    const { onLayoutChange } = await mount(canDropAt);
    fireEvent.dragStart(nativeTab('a'));
    nativeAt(nativeBody('c'), 'dragover', 320, 170);
    expect(canDropAt).toHaveBeenLastCalledWith({ panelId: 'a', targetGroupPanelIds: ['c'], position: 'left' });
    expect(preview()).not.toBeVisible();
    nativeAt(nativeBody('c'), 'dragover', 420, 170);
    expect(preview()).toBeVisible();

    nativeAt(nativeBody('c'), 'drop', 550, 170);
    expect(onLayoutChange).not.toHaveBeenCalled();
    fireEvent.dragStart(nativeTab('a'));
    expect(nativeAt(nativeBody('c'), 'drop', 420, 170)).toBe(true);
    await waitFor(() => { expect(onLayoutChange).toHaveBeenCalledTimes(1); });
  });

  it('clears the native preview outside the dock and can draw it on reentry before the drop', async () => {
    const { onLayoutChange } = await mount();
    const body = nativeBody('c');
    fireEvent.dragStart(nativeTab('a'));
    nativeAt(body, 'dragover', 420, 170);
    expect(preview()).toBeVisible();

    fireEvent(body, new MouseEvent('dragleave', { bubbles: true, relatedTarget: nativeTab('c') }));
    expect(preview()).toBeVisible();
    fireEvent(body, new MouseEvent('dragleave', { bubbles: true, relatedTarget: document.body }));
    expect(preview()).not.toBeVisible();

    nativeAt(body, 'dragover', 420, 170);
    expect(preview()).toBeVisible();
    nativeAt(body, 'drop', 420, 170);
    await waitFor(() => { expect(onLayoutChange).toHaveBeenCalledTimes(1); });
  });

  it('emits no edit for a refused drop and reports an allowed tab (row mode)', async () => {
    const onEdit = vi.fn();
    const rows: DockRows = { heights: [300, 300], minimums: [100, 100], maximum: 700 };
    render(<I18nProvider><DockLayoutBase panels={panels} layout={stackFixture(layout)} onEdit={onEdit} separatorLabel={label} label="배치" minPanelSize={{ width: 20, height: 20 }} rows={rows} canDropAt={drop => drop.position === 'center'} /></I18nProvider>);
    await screen.findAllByRole('tab');
    mockNativeBounds();
    fireEvent.dragStart(nativeTab('a'));
    nativeAt(nativeBody('c'), 'drop', 320, 170);
    expect(onEdit).not.toHaveBeenCalled();
    fireEvent.dragStart(nativeTab('a'));
    nativeAt(nativeBody('c'), 'drop', 420, 170);
    expect(onEdit).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'drop', panels: ['a'], target: { panelId: 'c', position: 'center' } }));
  });

  it('uses the resolved header index and skips same-group drops that preserve order', async () => {
    const onEdit = vi.fn();
    render(<I18nProvider><DockLayoutBase panels={panels} layout={fitFixture(group(['a', 'b', 'c']))} onEdit={onEdit} separatorLabel={label} label="배치" /></I18nProvider>);
    await screen.findAllByRole('tab');
    mockNativeBounds();
    fireEvent.dragStart(nativeTab('a'));
    nativeAt(nativeTab('b'), 'drop', 105, 65);
    fireEvent.dragStart(nativeTab('a'));
    nativeAt(nativeBody('a'), 'drop', 150, 170);
    expect(onEdit).not.toHaveBeenCalled();
    fireEvent.dragStart(nativeTab('a'));
    nativeAt(nativeTab('b'), 'drop', 145, 65);
    expect(onEdit).toHaveBeenLastCalledWith({ kind: 'drop', panels: ['a'], whole: false, target: { panelId: 'b', position: 'center' }, tabIndex: 1 });
    fireEvent.dragStart(nativeTab('a'));
    nativeAt(nativeHandle('a'), 'drop', 250, 65);
    expect(onEdit).toHaveBeenLastCalledWith({ kind: 'drop', panels: ['a'], whole: false, target: { panelId: 'b', position: 'center' }, tabIndex: 2 });
  });

  it('over the outer edge or with no group the target group list is empty', async () => {
    const canDropAt = vi.fn(() => true);
    const { root } = await mount(canDropAt);
    fireEvent.dragStart(nativeTab('a'));
    nativeAt(nativeBody('c'), 'dragover', 15, 170);
    expect(canDropAt).toHaveBeenLastCalledWith({ panelId: 'a', targetGroupPanelIds: [], position: 'left' });
    nativeAt(root.querySelector('[data-panel-workspace-renderer]')!, 'dragover', 450, 15);
    expect(canDropAt).toHaveBeenLastCalledWith({ panelId: 'a', targetGroupPanelIds: [], position: 'top' });
  });

  it('refuses an untracked whole-group preview without asking the panel judge', async () => {
    const canDropAt = vi.fn(() => false);
    await mount(canDropAt);
    expect(nativeAt(nativeBody('c'), 'dragover', 320, 170)).toBe(false);
    expect(preview()).not.toBeVisible();
    expect(canDropAt).not.toHaveBeenCalled();
  });

  it('without the prop nothing is refused', async () => {
    const { onLayoutChange } = await mount();
    fireEvent.dragStart(nativeTab('a'));
    expect(nativeAt(nativeBody('c'), 'dragover', 320, 170)).toBe(true);
    expect(preview()).toBeVisible();
    expect(nativeAt(nativeBody('c'), 'drop', 320, 170)).toBe(true);
    await waitFor(() => { expect(onLayoutChange).toHaveBeenCalledTimes(1); });
  });
});

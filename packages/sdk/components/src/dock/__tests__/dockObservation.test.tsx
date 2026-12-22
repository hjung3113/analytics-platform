import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@ap/kernel';
import { memoryStorage } from '@ap/kernel/testing';
import { collectMarks } from '../../__tests__/observedMarks';
import { PanelWorkspace } from '../../workspace/PanelWorkspace';
import { seedWorkspacePreference } from '../../workspace/__tests__/workspacePreferenceSeed';
import { DockLayoutBase } from '../DockLayout';
import type { DockEdit, DockPanel } from '../dockTypes';
import { RESIZE_END } from '../panelGeometry';
import type { DockNode } from '../schema';
import { column, fitFixture, group, installResizeObserver, mountDock, row, stackFixture } from './harness';

let observer: ReturnType<typeof installResizeObserver>;
let seen: ReturnType<typeof collectMarks>;
beforeEach(() => { observer = installResizeObserver(); seen = collectMarks(); });
afterEach(() => { cleanup(); seen.stop(); observer.restore(); vi.restoreAllMocks(); });
afterAll(() => { vi.unstubAllGlobals(); });

const panels: DockPanel[] = ['a', 'b'].map(id => ({ id, title: id, render: () => <div>{id}</div> }));

function pointer(type: string, target: EventTarget, x: number, y: number) {
  act(() => {
    target.dispatchEvent(Object.assign(new MouseEvent(type, {
      bubbles: true, cancelable: true, button: 0, buttons: type === 'pointerup' ? 0 : 1, clientX: x, clientY: y,
    }), { pointerId: 1, isPrimary: true, pointerType: 'mouse' }));
  });
}
const nextFrame = () => act(async () => { await new Promise<void>(resolve => requestAnimationFrame(() => resolve())); });
const flushTasks = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 25)); });

async function drag(sash: HTMLElement, from: [number, number], to: [number, number], end: 'pointerup' | 'pointercancel' = 'pointerup') {
  pointer('pointerdown', sash, ...from);
  pointer('pointermove', sash, ...to);
  await nextFrame();
  pointer(end, window, ...to);
  await flushTasks();
}

/** A dock whose parent stores every edit unless `ignore`. */
function Host({ ignore = false, stack = false }: { ignore?: boolean; stack?: boolean }) {
  const [layout, setLayout] = useState<DockNode>(row([50, 50], group(['a']), group(['b'])));
  const [heights, setHeights] = useState([300, 300]);
  const onEdit = (edit: DockEdit) => {
    if (ignore) return;
    if (edit.kind === 'resize') setLayout(current => (current.type === 'branch' ? { ...current, sizes: edit.px } : current));
    if (edit.kind === 'resizeRow') setHeights(edit.heights);
  };
  return <I18nProvider>
    <button type="button" onClick={() => setLayout(column([50, 50], group(['a']), group(['b'])))}>rotate</button>
    <DockLayoutBase label="dock" panels={panels} onEdit={onEdit} separatorLabel={() => 'Divider'} minPanelSize={{ width: 20, height: 20 }}
      layout={stack ? stackFixture(column([50, 50], group(['a']), group(['b']))) : fitFixture(layout)}
      rows={stack ? { heights, minimums: [150, 150], maximum: 700 } : undefined} />
  </I18nProvider>;
}
async function mountHost(props: Parameters<typeof Host>[0] = {}) {
  const view = render(<Host {...props} />);
  await screen.findAllByRole('tab');
  return {
    ...view,
    root: view.container.querySelector<HTMLElement>('[data-dock-layout]')!,
    sash: view.container.querySelector<HTMLElement>(props.stack ? '[data-dock-row-separator="0"]' : '[data-dock-sash-index]')!,
  };
}

describe('platform:dock-gesture', () => {
  it('says edited once for a split drag and once for a row drag', async () => {
    const split = await mountHost();
    await drag(split.sash, [450, 100], [510, 100]);
    expect(seen.of('dock-gesture')).toEqual([{ kind: 'split', boundary: expect.any(String) as string, outcome: 'edited' }]);
    split.unmount();
    const stack = await mountHost({ stack: true });
    await drag(stack.sash, [100, 300], [100, 360]);
    expect(seen.of('dock-gesture').slice(1)).toEqual([{ kind: 'row', boundary: expect.any(String) as string, outcome: 'edited' }]);
  });

  it('says unchanged when the pointer returned to where it started', async () => {
    const { sash } = await mountHost();
    pointer('pointerdown', sash, 450, 100);
    pointer('pointermove', sash, 510, 100);
    await nextFrame();
    await drag(sash, [450, 100], [450, 100]);
    expect(seen.of('dock-gesture')).toMatchObject([{ outcome: 'unchanged' }]);
  });

  it('says refused when the write gate closed at the end of the drag', async () => {
    const { root, sash } = await mountHost();
    const parent = sash.parentElement!;
    // The gate finds its separator detached. No commit saw it, so nothing revoked the gesture first.
    root.addEventListener(RESIZE_END, () => { sash.remove(); }, { once: true });
    await drag(sash, [450, 100], [510, 100]);
    parent.prepend(sash);
    expect(seen.of('dock-gesture')).toMatchObject([{ outcome: 'refused' }]);
  });

  it('says revoked, once, when the layout changes under a held separator', async () => {
    const { sash } = await mountHost();
    pointer('pointerdown', sash, 450, 100);
    pointer('pointermove', sash, 510, 100);
    await nextFrame();
    act(() => { screen.getByRole('button', { name: 'rotate' }).click(); });
    pointer('pointerup', window, 510, 100);
    await flushTasks();
    expect(seen.of('dock-gesture')).toMatchObject([{ outcome: 'revoked' }]);
  });

  it('says nothing for a press that never held the separator', async () => {
    const { sash } = await mountHost({ stack: true });
    const parent = sash.parentElement!;
    // A row press focuses its separator before it takes hold.
    sash.addEventListener('focus', () => { sash.remove(); }, { once: true });
    await drag(sash, [100, 300], [100, 360]);
    parent.prepend(sash);
    expect(seen.of('dock-gesture')).toEqual([]);
  });
});

describe('whether an edit was taken: a gesture that ends edited, and the drawing after it', () => {
  const presets = [{ id: 'base', label: { ko: 'Base', en: 'Base' }, layout: column([50, 50], group(['a']), group(['b'])) }];
  const workspacePanels = ['a', 'b'].map(id => ({ id, title: { ko: id, en: id }, primary: id === 'a', render: () => <div>{id}</div> }));

  it('states one new drawing with the released size when the workspace took the edit', async () => {
    const storage = memoryStorage();
    seedWorkspacePreference({ panelIds: ['a', 'b'], primaryId: 'a', initialPreset: 'base', presets },
      { mode: 'stack', rows: [300, 300] }, { key: 'observe', storage });
    const view = render(<I18nProvider>
      <PanelWorkspace label={{ ko: 'W', en: 'W' }} persistKey="observe" persistence={{ key: 'observe', storage }} initialMode="stack"
        panels={workspacePanels} presets={presets} initialPreset="base" />
    </I18nProvider>);
    await screen.findAllByRole('tab');
    seen.marks.length = 0;
    await drag(view.container.querySelector<HTMLElement>('[data-dock-row-separator="0"]')!, [100, 300], [100, 360]);
    expect(seen.marks.map(mark => mark.name)).toEqual(['platform:dock-gesture', 'platform:dock-layout']);
    expect(seen.of('dock-gesture')).toMatchObject([{ outcome: 'edited' }]);
    expect(seen.of('dock-layout')).toMatchObject([{ first: false, height: 668, groups: [{ panels: ['a'], box: { height: '360px' } }, { panels: ['b'], box: { height: '300px' } }] }]);
  });

  it('states no new drawing when the host ignored the edit', async () => {
    const { sash } = await mountHost({ ignore: true });
    seen.marks.length = 0;
    await drag(sash, [450, 100], [510, 100]);
    expect(seen.marks.map(mark => mark.name)).toEqual(['platform:dock-gesture']);
    expect(seen.of('dock-gesture')).toMatchObject([{ outcome: 'edited' }]);
  });

  it('states one new drawing for an edit of the compact arrangement', async () => {
    observer.resize(1200, 700);
    const { container } = render(<I18nProvider>
      <PanelWorkspace label={{ ko: 'W', en: 'W' }} persistKey="observe" persistence={{ key: 'observe', storage: memoryStorage() }}
        panels={workspacePanels} presets={presets} initialPreset="base" compactLayout={row([50, 50], group(['a']), group(['b']))} />
    </I18nProvider>);
    await screen.findAllByRole('tab');
    act(() => { observer.resize(700, 700); });
    expect(container.querySelector('[data-workspace-compact]')).not.toBeNull();
    await userEvent.click(screen.getAllByRole('button', { name: 'b 동작' })[0]!);
    const move = await screen.findByRole('menuitem', { name: 'a 묶음으로 옮기기' });
    seen.marks.length = 0;
    await userEvent.click(move);
    await flushTasks();
    expect(seen.marks.map(mark => mark.name)).toEqual(['platform:dock-layout']);
    expect(seen.of('dock-layout')).toMatchObject([{ first: false, groups: [{ panels: ['a', 'b'], active: 'b' }] }]);
  });
});

describe('platform:dock-layout', () => {
  const two = (active = 'a', sizes = [50, 50]) => row(sizes, group(['a', 'c'], active), group(['b']));

  it('states the first drawing in CSS lengths, then a user edit, and nothing for the same drawing or a new surface size', async () => {
    const { controls } = mountDock({ layout: two() });
    const groupBox = { left: expect.stringContaining('--dock-length') as string, top: '0px', width: expect.stringContaining('--dock-length') as string, height: '100%' };
    expect(seen.of('dock-layout')).toEqual([{
      dock: expect.any(String) as string, first: true,
      groups: [{ panels: ['a', 'c'], active: 'a', box: groupBox }, { panels: ['b'], active: 'b', box: groupBox }],
      splits: [{ box: { left: '0px', top: '0px', width: '100%', height: '100%' }, lengths: expect.any(Object) as object }],
    }]);
    controls.setTitleSuffix('!');
    controls.setLayout(two());
    observer.resize(700, 500);
    controls.setLayout(two());
    expect(seen.of('dock-layout')).toHaveLength(1);
    await userEvent.click(screen.getByRole('tab', { name: '패널 c!' }));
    expect(seen.of('dock-layout').slice(1)).toMatchObject([{ first: false, groups: [{ active: 'c' }, { active: 'b' }] }]);
  });

  it('states a drawing that differs only in the shares of a split', () => {
    const { controls } = mountDock({ layout: two() });
    controls.setLayout(two('a', [30, 70]));
    const [before, after] = seen.of('dock-layout') as { groups: object; splits: object }[];
    expect(after).toMatchObject({ first: false });
    // The boxes only name the lengths; the split holds their values.
    expect(after!.groups).toEqual(before!.groups);
    expect(after!.splits).not.toEqual(before!.splits);
  });

  it('states what a maximized dock draws, and nothing for a change behind it', () => {
    const { controls } = mountDock({ layout: two() });
    controls.setMaximized('b');
    controls.setLayout(two('a', [30, 70]));
    expect(seen.of('dock-layout').slice(1)).toEqual([{
      dock: expect.any(String) as string, first: false, splits: [],
      groups: [{ panels: ['b'], active: 'b', box: { left: '0px', top: '0px', width: '100%', height: '100%' } }],
    }]);
  });

  it('states a new height of a maximized row dock and a new rectangle of a floating panel', async () => {
    const dock = (maximizedHeight: number, x: number) => <I18nProvider>
      <DockLayoutBase label="dock" panels={panels} onEdit={vi.fn()} separatorLabel={() => 'Divider'} minPanelSize={{ width: 20, height: 20 }}
        layout={stackFixture(group(['a']))} maximizedPanelId="a" rows={{ heights: [300], minimums: [150], maximum: 700, maximizedHeight }}
        floating={{ panels: [{ panelId: 'b', x, y: 10, width: 200, height: 100 }], onDismissPeek: vi.fn() }} />
    </I18nProvider>;
    const view = render(dock(500, 0));
    await screen.findAllByRole('tab');
    view.rerender(dock(600, 0));
    view.rerender(dock(600, 40));
    expect(seen.of('dock-layout')).toMatchObject([
      { first: true, height: 500 },
      { first: false, height: 600 },
      { first: false, height: 600, groups: [{ panels: ['a'] }, { panels: ['b'], box: { left: expect.stringContaining('40px') as string } }] },
    ]);
  });

  it('states each drawing at its own commit, before any size is known', () => {
    observer.restore();
    observer = installResizeObserver({ deferred: true });
    const { controls } = mountDock({ layout: two() });
    expect(seen.of('dock-layout')).toMatchObject([{ first: true }]);
    controls.setLayout(two('a', [30, 70]));
    expect(seen.of('dock-layout')).toMatchObject([{ first: true }, { first: false }]);
    observer.deliver();
    expect(seen.of('dock-layout')).toHaveLength(2);
  });
});

import { Profiler } from 'react';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@ap/kernel';
import { memoryStorage } from '@ap/kernel/testing';
import { drawnBounds } from '../../dock/__tests__/drawnBounds';
import { column, group, installResizeObserver, row } from '../../dock/__tests__/harness';
import { observeDockPanelGeometry } from '../../dock/panelGeometry';
import { standaloneWorkspaceKeys } from '../state/storage';
import { readWorkspaceRecord } from '../state/store';
import { PanelWorkspace, type PanelWorkspaceLayout, type PanelWorkspacePanel } from '../PanelWorkspace';
import { seedWorkspacePreference } from './workspacePreferenceSeed';

const observer = installResizeObserver();
beforeAll(() => {
  observer.resize(1200, 700);
  Element.prototype.setPointerCapture = vi.fn();
  Element.prototype.releasePointerCapture = vi.fn();
  if (typeof window.PointerEvent === 'undefined') {
    window.PointerEvent = class extends MouseEvent { pointerId = 1; } as unknown as typeof PointerEvent;
  }
});
afterAll(() => { observer.restore(); });
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); observer.resize(1200, 700); });

const label = (text: string) => ({ ko: text, en: text });
const nextFrame = () => act(async () => { vi.advanceTimersToNextFrame(); });
/** Runs every timer and frame, also those they ask for, until none is pending: nothing can happen after it. Not during a row drag, whose edge scroll asks for a frame in every frame. */
const settle = async () => {
  // The dock's code is a real import, which no fake timer covers.
  await act(async () => { await vi.dynamicImportSettled(); });
  await act(async () => { await vi.runAllTimersAsync(); });
  expect(vi.getTimerCount()).toBe(0);
};

function pointer(type: 'pointerdown' | 'pointermove' | 'pointerup', target: EventTarget, x: number, y: number) {
  act(() => {
    target.dispatchEvent(Object.assign(new MouseEvent(type, {
      bubbles: true, cancelable: true, button: 0, buttons: type === 'pointerup' ? 0 : 1, clientX: x, clientY: y,
    }), { pointerId: 1, pointerType: 'mouse', isPrimary: true }));
  });
}

function mountCase(options: {
  key: string;
  mode: 'fit' | 'stack';
  layout: PanelWorkspaceLayout;
  rows?: number[];
  panelIds: string[];
}) {
  const storage = memoryStorage();
  const setItem = vi.spyOn(storage, 'setItem');
  const renderCounts: Record<string, number> = {};
  const geometryCalls: Record<string, number> = {};
  let workspaceCommits = 0;
  const panels: PanelWorkspacePanel[] = options.panelIds.map(id => ({
    id,
    title: label(`Panel ${id}`),
    primary: id === options.panelIds[0],
    render: () => {
      renderCounts[id] = (renderCounts[id] ?? 0) + 1;
      return <GeometryProbe id={id} onCall={phase => {
        geometryCalls[`${id}:${phase}`] = (geometryCalls[`${id}:${phase}`] ?? 0) + 1;
      }} />;
    },
  }));
  const presets = [{ id: 'base', label: label('Base'), layout: options.layout }];
  if (options.mode === 'stack' && options.rows) {
    seedWorkspacePreference(
      { panelIds: options.panelIds, primaryId: options.panelIds[0]!, initialPreset: 'base', presets },
      { mode: 'stack', rows: options.rows },
      { key: options.key, storage },
    );
    setItem.mockClear();
  }
  const view = render(
    <I18nProvider>
      <Profiler id={options.key} onRender={() => { workspaceCommits += 1; }}>
        <PanelWorkspace
          label={label('Resize perf')}
          persistKey={options.key}
          persistence={{ key: options.key, storage }}
          initialMode={options.mode}
          panels={panels}
          presets={presets}
          initialPreset="base"
        />
      </Profiler>
    </I18nProvider>,
  );
  return {
    ...view,
    storage,
    keys: standaloneWorkspaceKeys(options.key),
    setItem,
    renderCounts,
    geometryCalls,
    getWorkspaceCommits: () => workspaceCommits,
  };
}

function GeometryProbe({ id, onCall }: { id: string; onCall: (phase: string) => void }) {
  const ref = (node: HTMLElement | null) => {
    if (!node) return;
    observeDockPanelGeometry(node, {
      fill: () => onCall('fill'),
      measure: () => onCall('measure'),
    });
  };
  return <div ref={ref} data-probe={id}>Body {id}</div>;
}

describe('PanelWorkspace separator drag stays off React/store/chart work until release (#4443)', () => {
  it.each([
    {
      name: 'stack mode row separator (horizontal)',
      key: 'perf-stack-row',
      mode: 'stack' as const,
      layout: column([50, 50], group(['a']), group(['b'])),
      rows: [300, 350],
      panelIds: ['a', 'b'],
      axis: 'y' as const,
      selector: '[data-dock-row-separator="0"]',
      origin: 300,
    },
    {
      name: 'stack mode split separator (vertical inside row)',
      key: 'perf-stack-split-v',
      mode: 'stack' as const,
      layout: column([50, 50], row([50, 50], group(['a']), group(['b'])), group(['c'])),
      rows: [350, 300],
      panelIds: ['a', 'b', 'c'],
      axis: 'x' as const,
      selector: '[data-dock-sash-index][aria-orientation="vertical"]',
      origin: 600,
    },
    {
      name: 'stack mode split separator (horizontal inside row)',
      key: 'perf-stack-split-h',
      mode: 'stack' as const,
      layout: column([50, 50], row([50, 50], column([50, 50], group(['a']), group(['b'])), group(['c'])), group(['d'])),
      rows: [400, 250],
      panelIds: ['a', 'b', 'c', 'd'],
      axis: 'y' as const,
      selector: '[data-dock-sash-index][aria-orientation="horizontal"]',
      origin: 200,
    },
    {
      name: 'fit mode split separator (vertical)',
      key: 'perf-fit-v',
      mode: 'fit' as const,
      layout: row([50, 50], group(['a']), group(['b'])),
      panelIds: ['a', 'b'],
      axis: 'x' as const,
      selector: '[data-dock-sash-index][aria-orientation="vertical"]',
      origin: 600,
    },
    {
      name: 'fit mode split separator (horizontal)',
      key: 'perf-fit-h',
      mode: 'fit' as const,
      layout: column([50, 50], row([50, 50], group(['a']), group(['b'])), group(['c'])),
      panelIds: ['a', 'b', 'c'],
      axis: 'y' as const,
      selector: '[data-dock-sash-index][aria-orientation="horizontal"]',
      origin: 350,
    },
  ])('$name: zero panel renders, zero geometry fits, zero store updates during pointermove; commits once on release', async spec => {
    const mounted = mountCase(spec);
    await settle();
    expect(mounted.container.querySelector(spec.selector)).not.toBeNull();

    const separator = mounted.container.querySelector<HTMLElement>(spec.selector)!;
    const dock = separator.closest<HTMLElement>('[data-dock-layout]')!;
    const frameA = mounted.container.querySelector<HTMLElement>('[data-dock-panel="a"]')!.closest<HTMLElement>('[data-dock-group]')!;
    const surface = mounted.container.querySelector<HTMLElement>('[data-panel-workspace-renderer]')!;
    const surfaceHeight = () => Number.parseFloat(surface.style.height || surface.style.getPropertyValue('--dock-rows-box')) || 700;
    const boundsBefore = drawnBounds(frameA, 1200, surfaceHeight());
    const sepBefore = drawnBounds(separator, 1200, surfaceHeight());
    const recordBefore = readWorkspaceRecord(mounted.keys, mounted.storage, null);
    const rendersBefore = { ...mounted.renderCounts };
    const valueBefore = Number(separator.getAttribute('aria-valuenow'));
    const hostA = mounted.container.querySelector<HTMLElement>('[data-dock-panel="a"]')!;
    let currentHeight = 300;
    const rectSpy = vi.spyOn(hostA, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 0, 1200, currentHeight));
    const seedHeight = spec.mode === 'fit' ? 700 : currentHeight;
    observer.resize(1200, seedHeight);
    await settle();
    const geoAfterSeed = { ...mounted.geometryCalls };

    pointer('pointerdown', separator, spec.axis === 'x' ? spec.origin : 100, spec.axis === 'y' ? spec.origin : 100);
    const resizingDuring = dock.hasAttribute('data-dock-resizing');
    const commitsAfterDown = mounted.getWorkspaceCommits();

    for (const delta of [10, 25, 40, 55, 60]) {
      const x = spec.axis === 'x' ? spec.origin + delta : 100;
      const y = spec.axis === 'y' ? spec.origin + delta : 100;
      pointer('pointermove', document, x, y);
      if (spec.axis === 'y') {
        currentHeight = 300 + delta;
        observer.touch(target => target === hostA, 1200);
      } else {
        observer.touch(target => target === hostA, 600 + delta);
      }
      await nextFrame();
    }

    // Only the edge scroll of a row drag still asks for frames, so no fit is on its way.
    expect(vi.getTimerCount()).toBe(spec.selector.includes('row-separator') ? 1 : 0);

    // Live visual tracking moved the separator and pane before release.
    const boundsDuring = drawnBounds(frameA, 1200, surfaceHeight());
    const sepDuring = drawnBounds(separator, 1200, surfaceHeight());
    if (spec.axis === 'x') {
      expect(boundsDuring.width).toBeGreaterThan(boundsBefore.width);
      expect(sepDuring.x).toBeGreaterThan(sepBefore.x);
    } else {
      expect(boundsDuring.height).toBeGreaterThan(boundsBefore.height);
      expect(sepDuring.y).toBeGreaterThan(sepBefore.y);
    }

    // Nothing committed or re-rendered during the drag moves.
    expect(mounted.renderCounts).toEqual(rendersBefore);
    expect(mounted.setItem).not.toHaveBeenCalled();
    expect(readWorkspaceRecord(mounted.keys, mounted.storage, null).at).toBe(recordBefore.at);
    expect(mounted.getWorkspaceCommits()).toBe(commitsAfterDown);
    expect(mounted.geometryCalls).toEqual(geoAfterSeed);
    expect(resizingDuring).toBe(true);

    // Release commits once.
    const endX = spec.axis === 'x' ? spec.origin + 60 : 100;
    const endY = spec.axis === 'y' ? spec.origin + 60 : 100;
    pointer('pointerup', document, endX, endY);
    await settle();
    expect(dock).not.toHaveAttribute('data-dock-resizing');
    expect(Number(separator.getAttribute('aria-valuenow'))).toBeGreaterThan(valueBefore);
    expect(readWorkspaceRecord(mounted.keys, mounted.storage, null).at).toBe(recordBefore.at + 1);
    rectSpy.mockRestore();
  });

  it('stack mode row separator: Escape cancels and restores live geometry without writing the store', async () => {
    const mounted = mountCase({
      key: 'perf-stack-escape',
      mode: 'stack',
      layout: column([50, 50], group(['a']), group(['b'])),
      rows: [300, 350],
      panelIds: ['a', 'b'],
    });
    await settle();
    expect(mounted.container.querySelector('[data-dock-row-separator="0"]')).not.toBeNull();

    const separator = mounted.container.querySelector<HTMLElement>('[data-dock-row-separator="0"]')!;
    const frameA = mounted.container.querySelector<HTMLElement>('[data-dock-panel="a"]')!.closest<HTMLElement>('[data-dock-group]')!;
    const recordBefore = readWorkspaceRecord(mounted.keys, mounted.storage, null);
    const beforeHeight = drawnBounds(frameA, 1200, 658).height;

    pointer('pointerdown', separator, 100, 300);
    pointer('pointermove', document, 100, 360);
    await nextFrame();
    expect(drawnBounds(frameA, 1200, 718).height).toBe(360);

    fireEvent.keyDown(separator, { key: 'Escape' });
    await settle();
    expect(drawnBounds(frameA, 1200, 658).height).toBe(beforeHeight);
    expect(separator).toHaveAttribute('aria-valuenow', '300');
    expect(readWorkspaceRecord(mounted.keys, mounted.storage, null).at).toBe(recordBefore.at);
    expect(mounted.setItem).not.toHaveBeenCalled();
  });

  it('stack mode row separator: charts re-fit once after release and match the new panel size', async () => {
    const mounted = mountCase({
      key: 'perf-stack-release-fit',
      mode: 'stack',
      layout: column([50, 50], group(['a']), group(['b'])),
      rows: [300, 350],
      panelIds: ['a', 'b'],
    });
    await settle();
    expect(mounted.container.querySelector('[data-dock-row-separator="0"]')).not.toBeNull();

    const separator = mounted.container.querySelector<HTMLElement>('[data-dock-row-separator="0"]')!;
    const hostA = mounted.container.querySelector<HTMLElement>('[data-dock-panel="a"]')!;
    const panelB = mounted.container.querySelector<HTMLElement>('[data-dock-panel="b"]')!;
    let currentHeight = 300;
    const rectSpy = vi.spyOn(hostA, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 0, 1200, currentHeight));
    observer.resize(1200, currentHeight);
    await settle();
    const before = { ...mounted.geometryCalls };

    pointer('pointerdown', separator, 100, 300);
    pointer('pointermove', document, 100, 380);
    currentHeight = 380;
    observer.resize(1200, currentHeight);
    await nextFrame();
    expect(vi.getTimerCount()).toBe(1);
    expect(mounted.geometryCalls).toEqual(before);

    pointer('pointerup', document, 100, 380);
    await settle();
    // Released row separator commits new size and notifies panel A geometry listener (row B height is unchanged).
    expect(Number(separator.getAttribute('aria-valuenow'))).toBe(380);
    expect(mounted.geometryCalls['a:measure']).toBe((before['a:measure'] ?? 0) + 1);
    expect(panelB).toBeInTheDocument();
    rectSpy.mockRestore();
  });

  it('stack mode row separator: charts re-fit once per release when a later drag returns to the first height', async () => {
    const mounted = mountCase({
      key: 'perf-stack-return-fit',
      mode: 'stack',
      layout: column([50, 50], group(['a']), group(['b'])),
      rows: [300, 350],
      panelIds: ['a', 'b'],
    });
    await settle();
    const separator = mounted.container.querySelector<HTMLElement>('[data-dock-row-separator="0"]')!;
    const hostA = mounted.container.querySelector<HTMLElement>('[data-dock-panel="a"]')!;
    const slotA = hostA.closest<HTMLElement>('.dv-content-container')!;
    let currentHeight = 300;
    for (const box of [hostA, slotA]) vi.spyOn(box, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 0, 1200, currentHeight));
    observer.resize(1200, currentHeight);
    await settle();
    const measures = mounted.geometryCalls['a:measure'] ?? 0;
    // The observer reports each size while the row is held. The release keeps the last one, so a browser reports nothing after it.
    const drag = async (from: number, to: number) => {
      pointer('pointerdown', separator, 100, from);
      for (const height of [(from + to) / 2, to]) {
        pointer('pointermove', document, 100, height);
        await nextFrame();
        currentHeight = height;
        observer.resize(1200, height);
      }
      pointer('pointerup', document, 100, to);
      await settle();
      expect(separator).toHaveAttribute('aria-valuenow', String(to));
    };

    await drag(300, 380);
    expect(mounted.geometryCalls['a:measure']).toBe(measures + 1);
    await drag(380, 300);
    expect(mounted.geometryCalls['a:measure']).toBe(measures + 2);
  });

  it('stack mode row separator: editing another row cancels the preview so heights, separators and surface agree', async () => {
    const mounted = mountCase({
      key: 'perf-stack-other-row',
      mode: 'stack',
      layout: column([50, 50], group(['a']), group(['b'])),
      rows: [300, 350],
      panelIds: ['a', 'b'],
    });
    await settle();
    expect(mounted.container.querySelector('[data-dock-row-separator="1"]')).not.toBeNull();

    const sep0 = mounted.container.querySelector<HTMLElement>('[data-dock-row-separator="0"]')!;
    const sep1 = mounted.container.querySelector<HTMLElement>('[data-dock-row-separator="1"]')!;
    const surface = mounted.container.querySelector<HTMLElement>('[data-panel-workspace-renderer]')!;
    const frameA = mounted.container.querySelector<HTMLElement>('[data-dock-panel="a"]')!.closest<HTMLElement>('[data-dock-group]')!;
    const frameB = mounted.container.querySelector<HTMLElement>('[data-dock-panel="b"]')!.closest<HTMLElement>('[data-dock-group]')!;
    const surfaceHeight = () => Number.parseFloat(surface.style.height || surface.style.getPropertyValue('--dock-rows-box'));
    const box = (el: HTMLElement) => drawnBounds(el, 1200, surfaceHeight());

    pointer('pointerdown', sep0, 100, 300);
    pointer('pointermove', document, 100, 360);
    await nextFrame();
    expect(surfaceHeight()).toBe(718);
    expect(box(frameA).height).toBe(360);
    expect(box(frameB).height).toBe(350);
    expect(box(frameB).y).toBe(368);
    expect(box(sep1).y + 6).toBe(718);

    fireEvent.keyDown(sep1, { key: 'ArrowDown' });
    await settle();
    expect(surface.style.height).toBe('');
    expect(surfaceHeight()).toBe(682);
    expect(sep0).toHaveAttribute('aria-valuenow', '300');
    expect(sep1).toHaveAttribute('aria-valuenow', '374');
    expect(box(frameA).height).toBe(300);
    expect(box(frameB).height).toBe(374);
    expect(box(frameB).y).toBe(308);
    expect(box(sep1).y + 6).toBe(682);
    expect(frameA.closest('[data-dock-layout]')).not.toHaveAttribute('data-dock-resizing');
  });

  it('stack mode row separator: viewport height change during a hold defers the workspace rect read until resize-end', async () => {
    const mounted = mountCase({
      key: 'perf-stack-viewport-rebind',
      mode: 'stack',
      layout: column([50, 50], group(['a']), group(['b'])),
      rows: [300, 350],
      panelIds: ['a', 'b'],
    });
    await settle();
    expect(mounted.container.querySelector('[data-dock-row-separator="0"]')).not.toBeNull();

    const separator = mounted.container.querySelector<HTMLElement>('[data-dock-row-separator="0"]')!;
    const dock = separator.closest<HTMLElement>('[data-dock-layout]')!;
    const workspaceRoot = mounted.container.querySelector<HTMLElement>('[data-panel-workspace]')!;
    const originalInnerHeight = window.innerHeight;
    const rectSpy = vi.spyOn(workspaceRoot, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 1200, 700));
    try {
      pointer('pointerdown', separator, 100, 300);
      expect(dock).toHaveAttribute('data-dock-resizing');
      rectSpy.mockClear();

      Object.defineProperty(window, 'innerHeight', { configurable: true, value: originalInnerHeight + 200 });
      act(() => { window.dispatchEvent(new Event('resize')); });
      await nextFrame();
      expect(vi.getTimerCount()).toBe(1);
      expect(rectSpy).not.toHaveBeenCalled();

      fireEvent.keyDown(separator, { key: 'Escape' });
      await settle();
      expect(dock).not.toHaveAttribute('data-dock-resizing');
      expect(rectSpy).toHaveBeenCalled();
    } finally {
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: originalInnerHeight });
      rectSpy.mockRestore();
    }
  });
});

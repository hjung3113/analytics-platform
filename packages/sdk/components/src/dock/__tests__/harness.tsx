import { Profiler, useEffect, useLayoutEffect, useMemo, useState, type ProfilerOnRenderCallback, type ReactNode } from 'react';
import { act, render } from '@testing-library/react';
import { vi } from 'vitest';
import { I18nProvider } from '@ap/kernel';
import { DockLayout } from '../DockLayout';
import type { DockLayoutProps, DockPanel } from '../dockTypes';
import { topLevelRows } from '../displayModel';
import { isStackRowNode, type Layout } from '../engine/tree';
import { decodeV1Tree } from '../percent';
import type { DockNode } from '../schema';

/** jsdom has no ResizeObserver and no geometry: every observed element reports the shared size, and `resize` re-reports it. */
export function installResizeObserver(options: { deferred?: boolean } = {}) {
  const size = { width: 900, height: 600 };
  const pending: { entry: { callback: ResizeObserverCallback }; target: Element }[] = [];
  const unobserved: Element[] = [];
  const observers = new Set<{ callback: ResizeObserverCallback; targets: Set<Element> }>();
  const report = (observer: { callback: ResizeObserverCallback }, target: Element) => {
    // As in a browser, what is inside the box a sash drag holds keeps that box's size.
    const held = target.closest<HTMLElement>('[data-dock-held]');
    const width = held ? Number.parseFloat(held.style.width) : size.width;
    const height = held ? Number.parseFloat(held.style.height) : size.height;
    const rect = { width, height, top: 0, left: 0, right: width, bottom: height, x: 0, y: 0 };
    observer.callback([{ target, contentRect: rect } as ResizeObserverEntry], observer as unknown as ResizeObserver);
  };
  class FakeResizeObserver {
    private entry = { callback: undefined as unknown as ResizeObserverCallback, targets: new Set<Element>() };
    constructor(callback: ResizeObserverCallback) { this.entry.callback = callback; observers.add(this.entry); }
    // A real observer can observe again after `disconnect`.
    observe(target: Element) { observers.add(this.entry); this.entry.targets.add(target); if (options.deferred) pending.push({ entry: this.entry, target }); else report(this.entry, target); }
    unobserve(target: Element) { this.entry.targets.delete(target); unobserved.push(target); }
    disconnect() { this.entry.targets.clear(); observers.delete(this.entry); }
  }
  const previous = (globalThis as { ResizeObserver?: unknown }).ResizeObserver;
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver = FakeResizeObserver;
  return {
    /** Targets passed to `unobserve`, in call order. */
    unobserved,
    observed(target: Element) { return [...observers].some(observer => observer.targets.has(target)); },
    /** With `deferred`, `observe()` delivers nothing until this runs (a real observer reports a frame later): delivers the first record of each target still observed. */
    deliver() {
      const batch = pending.splice(0);
      act(() => { batch.forEach(({ entry, target }) => { if ((entry as unknown as { targets: Set<Element> }).targets.has(target)) report(entry, target); }); });
    },
    resize(width: number, height = size.height) {
      size.width = width; size.height = height;
      act(() => { observers.forEach(observer => { observer.targets.forEach(target => { report(observer, target); }); }); });
    },
    /** Reports `width` to the observed elements that `match` only: a size change the engine's own container never saw. */
    touch(match: (target: Element) => boolean, width: number) {
      act(() => { observers.forEach(observer => { observer.targets.forEach(target => { if (match(target)) observer.callback([{ target, contentRect: { width, height: size.height, top: 0, left: 0, right: width, bottom: size.height, x: 0, y: 0 } } as ResizeObserverEntry], observer as unknown as ResizeObserver); }); }); });
    },
    restore() { (globalThis as { ResizeObserver?: unknown }).ResizeObserver = previous; },
  };
}

export const mounts: Record<string, number> = {};
export function resetMounts() { for (const key of Object.keys(mounts)) delete mounts[key]; }
function Counter({ id, children }: { id: string; children?: ReactNode }) {
  useEffect(() => { mounts[id] = (mounts[id] ?? 0) + 1; }, [id]);
  return <div data-testid={`content-${id}`}>content {id}{children}</div>;
}

// Raw tree fixtures can deliberately contain an empty group. Decoded fixtures below require a valid tree.
export const group = (panels: string[], active = panels[0] ?? ''): DockNode => ({ type: 'group', panels, active });
export const row = (sizes: number[], ...children: DockNode[]): DockNode => ({ type: 'branch', dir: 'row', sizes, children });
export const column = (sizes: number[], ...children: DockNode[]): DockNode => ({ type: 'branch', dir: 'column', sizes, children });

export const fitFixture = (tree: DockNode): Extract<Layout, { mode: 'fit' }> => {
  const root = decodeV1Tree(tree);
  if (!root) throw new Error('Expected a valid dock tree fixture.');
  return { mode: 'fit', root };
};

export function stackFixture(tree: DockNode): Extract<Layout, { mode: 'stack' }> {
  return { mode: 'stack', rows: topLevelRows(fitFixture(tree).root).map(node => {
    if (!isStackRowNode(node)) throw new Error('Expected a dock stack row fixture.');
    return { node };
  }) };
}

export type Controls = {
  setNarrow: (narrow: boolean) => void;
  setLayout: (next: DockNode) => void;
  setMaximized: (id: string | null) => void;
  /** Re-titles every panel (a new `panels` array), the way a locale change does. */
  setTitleSuffix: (suffix: string) => void;
  current: () => { layout: DockNode; maximized: string | null };
};
export type Calls = { layout: DockNode[]; activate: string[]; maximized: (string | null)[] };

export function mountDock(options: {
  layout: DockNode;
  ids?: string[];
  inner?: (id: string) => ReactNode;
  props?: Partial<DockLayoutProps>;
  mergeChartHead?: boolean;
  maximized?: string | null;
  /** True (default): the parent stores what the layout reports. False: a parent that ignores every change. */
  controlled?: boolean;
  onRender?: ProfilerOnRenderCallback;
}) {
  const ids = options.ids ?? ['a', 'b', 'c'];
  const calls: Calls = { layout: [], activate: [], maximized: [] };
  const controls = {} as Controls;
  const build = (suffix: string): DockPanel[] => ids.map(id => ({ id, title: `패널 ${id}${suffix}`, render: () => <Counter id={id}>{options.inner?.(id)}</Counter> }));
  const panels = build('');
  function Harness() {
    const [suffix, setSuffix] = useState('');
    const [narrow, setNarrow] = useState(options.props?.narrow);
    const current = useMemo(() => (suffix === '' ? panels : build(suffix)), [suffix]);
    const [layout, setLayout] = useState(options.layout);
    const [maximized, setMaximized] = useState<string | null>(options.maximized ?? null);
    useLayoutEffect(() => {
      controls.setNarrow = next => { act(() => { setNarrow(next); }); };
      controls.setLayout = next => { act(() => { setLayout(next); }); };
      controls.setMaximized = id => { act(() => { setMaximized(id); }); };
      controls.setTitleSuffix = next => { act(() => { setSuffix(next); }); };
      controls.current = () => ({ layout, maximized });
    });
    return <DockLayout mergeChartHead={options.mergeChartHead ?? false} panels={current} layout={layout} maximizedPanelId={maximized}
      onLayoutChange={next => { calls.layout.push(next); if (options.controlled !== false) setLayout(next); }}
      onActivate={id => { calls.activate.push(id); }}
      onMaximizedChange={id => { calls.maximized.push(id); setMaximized(id); }}
      separatorLabel={({ dir, before, after }) => `${dir}:${before.join(',')}|${after.join(',')}`}
      label="테스트 배치" minPanelSize={{ width: 20, height: 20 }} {...options.props} narrow={narrow} />;
  }
  const app = <Harness />;
  const view = render(<I18nProvider>{options.onRender ? <Profiler id="DockLayout" onRender={options.onRender}>{app}</Profiler> : app}</I18nProvider>);
  return { ...view, controls, calls, panels };
}

/** The tab strip as the user sees it: one entry per group, in DOM order. */
export function groupsOnScreen(root: ParentNode = document): string[][] {
  return Array.from(root.querySelectorAll('.dv-groupview')).map(element => Array.from(element.querySelectorAll<HTMLElement>('[role="tab"]')).map(tab => tab.dataset.tabPanelId ?? ''));
}
export function activeTabs(root: ParentNode = document): string[] {
  return Array.from(root.querySelectorAll<HTMLElement>('[role="tab"][aria-selected="true"]')).map(tab => tab.dataset.tabPanelId ?? '');
}

/** Drives Dockview's HTML5 group source and content target with the target box supplied by the test. */
export async function dropDockGroup(source: HTMLElement, target: HTMLElement, options: { position: 'center' | 'bottom'; beforeDrop?: () => void }) {
  const handle = source.querySelector('.dv-void-container');
  const content = target.querySelector('.dv-content-container');
  if (!handle || !content) throw new Error('Expected the native group drag handle and content target');
  const size = 300;
  Object.defineProperties(target, {
    offsetWidth: { configurable: true, value: size },
    offsetHeight: { configurable: true, value: size },
  });
  const rect = vi.spyOn(target, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, size, size));
  const drag = (type: string, element: Element) => element.dispatchEvent(new MouseEvent(type, {
    bubbles: true, cancelable: true, clientX: size / 2, clientY: options.position === 'center' ? size / 2 : size - 1,
  }));
  try {
    act(() => { drag('dragstart', handle); });
    await Promise.resolve();
    act(() => {
      options.beforeDrop?.();
      drag('dragover', content);
      drag('drop', content);
    });
  } finally {
    act(() => { drag('dragend', handle); });
    rect.mockRestore();
    Reflect.deleteProperty(target, 'offsetWidth');
    Reflect.deleteProperty(target, 'offsetHeight');
  }
}

// Test-only public entry `@ap/components/testing/engines` (ADR-0040 extension, ADR-0067, #1640): engine seams registered from inside
// this package, so the chart dependency and renderer boundary resolve from here. Import only from test files; the boundary lint rejects
// production imports. Call each function inside `vi.hoisted(async () => (await import('@ap/components/testing/engines')).fn())`,
// before the test's static imports run. This module must never import the chart or dock implementation: the engine would load before the mock.
import { AsyncLocalStorage } from 'node:async_hooks';
import { createContext, useContext, useLayoutEffect, type ComponentProps } from 'react';
import type { AnalysisChartFrame } from './chart/AnalysisChartFrame';
import type { DockSurface } from './dock/DockSurface';
import type { PanelWorkspace } from './workspace/PanelWorkspace';
import type { MadeChartFrame } from './workspace/panels/MadeChartFrame';
import { beforeAll, vi, type Mock } from 'vitest';

export type CanvasProbe = { init: Mock<(...args: unknown[]) => void>; dispose: Mock<() => void>; options: unknown[] };
/** An engine event handler as the chart registered it with `on(name, handler)`. */
export type EngineEventHandler = (params: unknown) => void;

type ZoomRange = { start?: unknown; end?: unknown };
/** The range a `datazoom` event carries: `{ start, end }` from a slider, `{ batch: [{ start, end }] }` from an inside zoom. */
function eventRange(params: unknown): { start: number; end: number } | null {
  const event = params as (ZoomRange & { batch?: ZoomRange[] }) | null;
  const range = event?.batch?.[0] ?? event;
  return typeof range?.start === 'number' && typeof range.end === 'number' ? { start: range.start, end: range.end } : null;
}

/**
 * Replaces the `echarts/core` canvas with a fake instance. Returns the probe: `init` calls, `dispose` calls, every `setOption` payload,
 * and `handlers`: per chart element passed to `init`, the engine event handlers that chart holds now (`off` removes one, `dispose`
 * drops the element). Calling a `datazoom` handler with an event range first moves that instance's zoom, as the engine does before it
 * emits the event, so a chart reading `getOption().dataZoom` in its handler sees the new range.
 */
export function mockEchartsCanvas(): CanvasProbe & { handlers: Map<HTMLElement, Map<string, EngineEventHandler>> } {
  const probe = { init: vi.fn(), dispose: vi.fn(), options: [] as unknown[], handlers: new Map<HTMLElement, Map<string, EngineEventHandler>>() };
  vi.doMock('echarts/core', () => ({
    use: vi.fn(),
    registerAction: vi.fn(),
    registerProcessor: vi.fn(),
    PRIORITY: { PROCESSOR: { FILTER: 1000 } },
    init: (...args: unknown[]) => {
      probe.init(...args);
      const element = args[0] as HTMLElement;
      const events = new Map<string, EngineEventHandler>();
      const listeners = new Map<string, Set<EngineEventHandler>>();
      probe.handlers.set(element, events);
      // Top-level keys of every setOption payload, merged as the engine's default merge mode keeps them.
      let state: Record<string, unknown> = {};
      const zoomTo = (params: unknown) => {
        const range = eventRange(params);
        const zooms = state.dataZoom;
        if (range && Array.isArray(zooms)) state = { ...state, dataZoom: zooms.map(zoom => ({ ...(zoom as object), ...range })) };
      };
      return {
        setOption: (option: unknown) => { probe.options.push(option); state = { ...state, ...(option as object) }; },
        getOption: () => state,
        getDom: () => element,
        on: (name: string, handler: EngineEventHandler) => {
          const existing = listeners.get(name);
          if (existing) {
            existing.add(handler);
            return;
          }
          const registered = new Set([handler]);
          listeners.set(name, registered);
          events.set(name, params => {
            if (name === 'datazoom') zoomTo(params);
            registered.forEach(listener => listener(params));
          });
        },
        off: (name: string, handler?: EngineEventHandler) => {
          const registered = listeners.get(name);
          if (handler) registered?.delete(handler);
          if (handler && registered?.size) return;
          listeners.delete(name);
          events.delete(name);
        },
        dispose: () => {
          probe.dispose();
          listeners.clear();
          events.clear();
          // A newer chart on the same element keeps its own entry.
          if (probe.handlers.get(element) === events) probe.handlers.delete(element);
        },
        resize: vi.fn(), dispatchAction: vi.fn(), getWidth: () => 800, getHeight: () => 300, getModel: () => ({ getComponent: () => null }),
      };
    },
  }));
  return probe;
}

export type DockEngineApi = { panels: { api: { setSize: (size: { width: number }) => void } }[] };
export type DockEngineProbe = { api: undefined | DockEngineApi; beforeRender?: () => void };

/** Observe the renderer commit and drive the provisional width of an active sash. */
export function probeDockEngine(): DockEngineProbe {
  const probe: DockEngineProbe = { api: undefined };
  const drives = new WeakMap<HTMLElement, (panelId: string, width: number) => void>();
  vi.doMock('./dock/sashProbe', () => ({
    attachSashProbe(root: HTMLElement, setWidth: (panelId: string, width: number) => void) {
      drives.set(root, setWidth);
      return () => { drives.delete(root); };
    },
  }));
  vi.doMock('./dock/DockSurface', async importOriginal => {
    const actual = await importOriginal<{ DockSurface: typeof DockSurface }>();
    const roots = new Set<ComponentProps<typeof DockSurface>['root']>();
    function ProbedDockSurface(props: ComponentProps<typeof DockSurface>) {
      probe.beforeRender?.();
      useLayoutEffect(() => {
        roots.add(props.root);
        probe.api = { get panels() {
          const available = [...roots].flatMap(ref => ref.current?.isConnected ? [ref.current] : []);
          const root = available.find(element => element.hasAttribute('data-dock-resizing'))
            ?? available.find(element => !available.some(ancestor => ancestor !== element && ancestor.contains(element)));
          if (!root) return [];
          return [...root.querySelectorAll<HTMLElement>('[data-dock-panel]')]
            .filter(panel => panel.closest('[data-dock-layout]') === root)
            .map(panel => ({ api: { setSize: ({ width }: { width: number }) => {
              const id = panel.dataset.dockPanel;
              if (id !== undefined) drives.get(root)?.(id, width);
            } } }));
        } };
        return () => { roots.delete(props.root); };
      }, [props.root]);
      return <actual.DockSurface {...props} />;
    }
    return { ...actual, DockSurface: ProbedDockSurface };
  });
  return probe;
}

/**
 * Lets a test that replaces `PanelWorkspace` on `@ap/components` (`vi.mock`, `vi.spyOn`) also reach the one `DeclaredWorkspace` draws, which it
 * imports inside this package (#4493). The replacement is looked up while rendering; when it draws the real workspace itself, it gets the real one.
 * A replaced `AnalysisChartFrame` reaches the chart `MadeChartFrame` draws in the same way, and no other chart of this package.
 * Without a replacement nothing changes. Call it from a Vitest setup file or inside `vi.hoisted`.
 */
export function shareWorkspaceMock(): void {
  // Vitest gives the original module to an import that starts inside a mock's own factory, and this package loads inside the one of `@ap/components`.
  const outsideFactories = AsyncLocalStorage.snapshot();
  let entry: { PanelWorkspace: typeof PanelWorkspace; AnalysisChartFrame: typeof AnalysisChartFrame } | undefined;
  let loaded = false;
  const readEntry = async () => { entry = await outsideFactories(() => import('./index')); };
  // A file that imports `@ap/components` before the module that mocks it has read the original one.
  beforeAll(async () => { if (loaded) await readEntry(); });
  vi.doMock('./workspace/PanelWorkspace', async importOriginal => {
    const actual = await importOriginal<{ PanelWorkspace: typeof PanelWorkspace }>();
    const Replaced = createContext(false);
    loaded = true;
    // Not awaited: the entry imports this module, so waiting for it here would never end.
    void readEntry();
    function SharedPanelWorkspace(props: ComponentProps<typeof PanelWorkspace>) {
      const replaced = useContext(Replaced);
      const Current = entry?.PanelWorkspace;
      if (replaced || !Current || Current === SharedPanelWorkspace) return <actual.PanelWorkspace {...props} />;
      return <Replaced value={true}><Current {...props} /></Replaced>;
    }
    return { ...actual, PanelWorkspace: SharedPanelWorkspace };
  });
  // A menu's own charts already come from the replaced entry: only a chart inside `MadeChartFrame` looks it up.
  const InMadeChart = createContext(false);
  vi.doMock('./workspace/panels/MadeChartFrame', async importOriginal => {
    const actual = await importOriginal<{ MadeChartFrame: typeof MadeChartFrame }>();
    return { ...actual, MadeChartFrame: (props: ComponentProps<typeof MadeChartFrame>) => <InMadeChart value={true}><actual.MadeChartFrame {...props} /></InMadeChart> };
  });
  vi.doMock('./chart/AnalysisChartFrame', async importOriginal => {
    const actual = await importOriginal<{ AnalysisChartFrame: typeof AnalysisChartFrame }>();
    function SharedAnalysisChartFrame(props: ComponentProps<typeof AnalysisChartFrame>) {
      const made = useContext(InMadeChart);
      const Current = entry?.AnalysisChartFrame;
      if (!made || !Current || Current === SharedAnalysisChartFrame) return <actual.AnalysisChartFrame {...props} />;
      return <InMadeChart value={false}><Current {...props} /></InMadeChart>;
    }
    return { ...actual, AnalysisChartFrame: SharedAnalysisChartFrame };
  });
}

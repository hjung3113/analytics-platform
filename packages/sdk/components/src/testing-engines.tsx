// Test-only public entry `@ap/components/testing/engines` (ADR-0040 extension, ADR-0067, #1640): engine seams registered from inside
// this package, so `echarts/core` and `dockview-react` resolve from here. Import only from test files; the boundary lint rejects
// production imports. Call each function inside `vi.hoisted(async () => (await import('@ap/components/testing/engines')).fn())`,
// before the test's static imports run. This module must never import the chart or dock implementation: the engine would load before the mock.
import type { ComponentType } from 'react';
import { vi, type Mock } from 'vitest';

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
    init: (...args: unknown[]) => {
      probe.init(...args);
      const element = args[0] as HTMLElement;
      const events = new Map<string, EngineEventHandler>();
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
        on: (name: string, handler: EngineEventHandler) => {
          events.set(name, name === 'datazoom' ? params => { zoomTo(params); handler(params); } : handler);
        },
        off: (name: string) => { events.delete(name); },
        dispose: () => {
          probe.dispose();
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

/** Wraps the real `DockviewReact` and captures the engine `api` from its ready event. Returns the probe holding it. */
export function probeDockEngine(): DockEngineProbe {
  const probe: DockEngineProbe = { api: undefined };
  vi.doMock('dockview-react', async importOriginal => {
    const actual = await importOriginal<{ DockviewReact: ComponentType<{ onReady: (event: { api: DockEngineApi }) => void }> }>();
    const Real = actual.DockviewReact;
    return { ...actual, DockviewReact: (props: { onReady: (event: { api: DockEngineApi }) => void }) => {
      probe.beforeRender?.();
      return <Real {...props} onReady={event => { probe.api = event.api; props.onReady(event); }} />;
    } };
  });
  return probe;
}

// Test-only public entry `@ap/components/testing/engines` (ADR-0040 extension, ADR-0067, #1640): engine seams registered from inside
// this package, so `echarts/core` and `dockview-react` resolve from here. Import only from test files; the boundary lint rejects
// production imports. Call each function inside `vi.hoisted(async () => (await import('@ap/components/testing/engines')).fn())`,
// before the test's static imports run. This module must never import the chart or dock implementation: the engine would load before the mock.
import type { ComponentType } from 'react';
import { vi, type Mock } from 'vitest';

/** An engine event handler as the chart registered it with `on(name, handler)`. */
export type EngineEventHandler = (params: unknown) => void;
export type CanvasProbe = {
  init: Mock<(...args: unknown[]) => void>; dispose: Mock<() => void>; options: unknown[];
  /** Per chart element passed to `init`, the engine event handlers the chart holds now (`off` removes one), so a test can fire `click` or `datazoom`. */
  handlers: Map<HTMLElement, Map<string, EngineEventHandler>>;
};

/** Replaces the `echarts/core` canvas with a fake instance. Returns the probe: `init` calls, `dispose` calls, every `setOption` payload and the registered event handlers. */
export function mockEchartsCanvas(): CanvasProbe {
  const probe: CanvasProbe = { init: vi.fn(), dispose: vi.fn(), options: [], handlers: new Map() };
  vi.doMock('echarts/core', () => ({
    use: vi.fn(),
    registerAction: vi.fn(),
    init: (...args: unknown[]) => {
      probe.init(...args);
      const events = new Map<string, EngineEventHandler>();
      probe.handlers.set(args[0] as HTMLElement, events);
      return {
        setOption: (option: unknown) => probe.options.push(option),
        on: (name: string, handler: EngineEventHandler) => { events.set(name, handler); },
        off: (name: string) => { events.delete(name); },
        dispose: probe.dispose, resize: vi.fn(), dispatchAction: vi.fn(), getWidth: () => 800, getHeight: () => 300, getModel: () => ({ getComponent: () => null }),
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

import { describe, expect, it, vi } from 'vitest';

// #4380: the engine handles live on their own (`chart/engineChunk`, `dock/engineChunk`), so a menu's `preload` reaches them without
// `EChart.tsx` or `DockLayout.tsx`. Each download's own promise is returned as is, so its rejection stays the caller's to see.
const engines = vi.hoisted(() => ({ dock: vi.fn(), chart: vi.fn() }));
vi.mock('../dock/engineChunk', () => ({ engineChunk: { preload: engines.dock } }));
vi.mock('../chart/engineChunk', () => ({ chartChunk: { preload: engines.chart } }));

describe('preloadWorkspaceEngines', () => {
  it('returns the two engines\' own download promises, once each', async () => {
    const dock = Promise.resolve();
    const chart = Promise.reject(new TypeError('Failed to fetch dynamically imported module: /assets/fixture-engine.js'));
    const chartFailed = expect(chart).rejects.toThrow('fixture-engine.js');
    engines.dock.mockReturnValueOnce(dock);
    engines.chart.mockReturnValueOnce(chart);
    const { preloadWorkspaceEngines } = await import('../preloadWorkspaceEngines');
    const downloads = preloadWorkspaceEngines();
    expect(downloads).toEqual([dock, chart]);
    engines.chart.mockImplementation(() => Promise.resolve());
    await chartFailed;
  });
});

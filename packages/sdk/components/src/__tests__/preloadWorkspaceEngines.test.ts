import { describe, expect, it, vi } from 'vitest';

// #4380: the engine handles live on their own (`chart/engineChunk`, `dock/engineChunk`), so a menu's `preload` reaches them without
// `EChart.tsx` or `DockLayout.tsx`. Each download's own promise is returned as is, so its rejection stays the caller's to see.
const engines = vi.hoisted(() => ({ dock: vi.fn(), chart: vi.fn() }));
vi.mock('../dock/engineChunk', () => ({ engineChunk: { preload: engines.dock } }));
vi.mock('../chart/engineChunk', () => ({ chartChunk: { preload: engines.chart } }));

describe('preloadWorkspaceEngines', () => {
  it('returns the two engines\' own download promises, once each', async () => {
    const { preloadWorkspaceEngines } = await import('../preloadWorkspaceEngines');
    const dock = Promise.resolve();
    const chart = Promise.reject(new TypeError('Failed to fetch dynamically imported module: /assets/fixture-engine.js'));
    engines.dock.mockReturnValue(dock);
    engines.chart.mockReturnValue(chart);
    const downloads = preloadWorkspaceEngines();
    const chartFailed = expect(downloads[1]).rejects.toThrow('fixture-engine.js');
    expect(downloads).toHaveLength(2);
    expect(downloads[0]).toBe(dock);
    expect(downloads[1]).toBe(chart);
    expect(engines.dock).toHaveBeenCalledOnce();
    expect(engines.chart).toHaveBeenCalledOnce();
    await chartFailed;
  });
});

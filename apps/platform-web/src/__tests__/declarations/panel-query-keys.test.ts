import { comparePanelQueryKeys } from '@ap/kernel/testing';
import { expect, it } from 'vitest';
import { registry } from '../../menus';

const expectedDifferences = [
  // The slow panel adds its paged and filtered table inputs to the shared KPI read.
  {
    menuId: 'cycle-time', endpoint: 'analytics.cycle.kpi', reference: 'summary', panel: 'slow',
    extra: ['page:bin', 'page:bucket', 'page:granularity', 'page:page', 'page:percentile', 'page:sort'],
    missing: [],
  },
  // The scatter reads date and verdict for linked runs, while the trend reads daily aggregates.
  {
    menuId: 'hw-time', endpoint: 'hwTime.runs', reference: 'trend', panel: 'scatter',
    extra: ['page:date', 'page:verdict'],
    missing: [],
  },
];

it('compares query keys across registered panels that share an endpoint', () => {
  const panels = registry.menus.flatMap(menu => registry.panels(menu.id));
  const differences = comparePanelQueryKeys(panels);
  for (const difference of differences) {
    expect.soft(expectedDifferences, 'Unexpected panel query key difference').toContainEqual(difference);
  }
  for (const exception of expectedDifferences) {
    expect.soft(differences, 'Stale panel query key exception').toContainEqual(exception);
  }
  const matrixPanels = panels.filter(panel =>
    panel.menuId === 'hw-time' && panel.endpoints.some(endpoint => endpoint.id === 'hwTime.matrix'));
  expect(matrixPanels.map(panel => panel.id)).toEqual(expect.arrayContaining(['heatmap', 'donut', 'pareto', 'moduleMotions']));

  const endpointPanelCounts = new Map<string, number>();
  for (const panel of panels) {
    for (const endpoint of panel.endpoints) {
      const key = JSON.stringify([panel.menuId, endpoint.id]);
      endpointPanelCounts.set(key, (endpointPanelCounts.get(key) ?? 0) + 1);
    }
  }
  const sharedGroups = [...endpointPanelCounts.values()].filter(count => count > 1).length;
  console.info(`Panel query keys: ${registry.menus.length} menus scanned, ${panels.length} panels across ${new Set(panels.map(panel => panel.menuId)).size} menus, ${sharedGroups} shared endpoint groups`);
});

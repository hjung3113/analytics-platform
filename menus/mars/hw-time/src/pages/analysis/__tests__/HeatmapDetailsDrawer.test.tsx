// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { memoryStorage } from '@ap/kernel/testing';
import { hwTime } from '../../../endpoints';
import { answer, renderOverview } from '../test-support';

await vi.hoisted(async () => { (await import('@ap/components/testing/engines')).mockEchartsCanvas(); });

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

// The equipment alone owns the drawer. The cell travels in the address without opening another drawer.
it('opens the equipment drawer from heatmap «상세» and carries the cell in the address (#3639)', { timeout: 30_000 }, async () => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  const components = await import('@ap/components');
  const { AnalysisChart } = await vi.importActual<typeof components>('@ap/components');
  vi.spyOn(components, 'AnalysisChart').mockImplementation(AnalysisChart);
  // The linked raw table holds root-grain rows (ADR-0078): one row per equipment.
  await renderOverview('&moduleType=PM&drillMotion=Pump&drillModule=PM1&pins=heatmap&pins=table', request => {
    const response = answer(request);
    if (request.endpoint !== hwTime.levelRows.id && request.endpoint !== hwTime.tableRows.id) return response;
    const rows = ['PHOTO0103', 'PHOTO0105'].map(equipmentId => ({ id: equipmentId, equipmentId, values: {}, total: 1 }));
    return request.endpoint === hwTime.levelRows.id
      ? { ...response, data: { ...response.data as object, rows } }
      : { ...response, data: { rows, total: rows.length } };
  }, { showDetail: true });

  const heatmap = within(screen.getByRole('region', { name: 'panel heatmap' }));
  fireEvent.click(await heatmap.findByRole('button', { name: '표로 보기' }));
  const cell = within(heatmap.getByRole('table')).getByRole('row', { name: /PM1 PHOTO0103/ });
  fireEvent.click(within(cell).getByRole('button', { name: '상세' }));

  await waitFor(() => expect(new URLSearchParams(window.location.search).get('focus')).toBe('PHOTO0103'));
  expect(new URLSearchParams(window.location.search).get('row')).toBe('PHOTO0103 · PM1');
  const drawer = await screen.findByRole('dialog', { name: /PHOTO0103/ }, { timeout: 5000 });
  expect(drawer).toBeTruthy();
});

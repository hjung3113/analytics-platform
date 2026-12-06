// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { memoryStorage } from '@ap/kernel/testing';
import { hwTimeOverview } from '../../../endpoints';
import { answer, fixtureMatrix, renderOverview } from '../test-support';

await vi.hoisted(async () => { (await import('@ap/components/testing/engines')).mockEchartsCanvas(); });

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

it('offers Details only for the observed equipment–Module cell', async () => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  const components = await import('@ap/components');
  const { AnalysisChart } = await vi.importActual<typeof components>('@ap/components');
  vi.spyOn(components, 'AnalysisChart').mockImplementation(AnalysisChart);
  await renderOverview('&moduleType=PM&drillMotion=Pump&drillModule=PM1&pins=heatmap', request => {
    const result = answer(request);
    if (request.endpoint !== hwTimeOverview.matrix.id) return result;
    const { moduleType } = request.params as { moduleType: string };
    if (moduleType !== 'PM') return result;
    const matrix = fixtureMatrix(moduleType);
    return { ...result, data: { ...matrix, cells: matrix.cells.filter(cell => cell.equipmentId !== 'PHOTO0105' || cell.moduleId !== 'PM1') } };
  }, { showDetail: true });

  const panel = within(screen.getByRole('region', { name: 'panel heatmap' }));
  fireEvent.click(await panel.findByRole('button', { name: '표로 보기' }));
  const table = within(panel.getByRole('table'));
  const omitted = table.getByRole('row', { name: /PM1 PHOTO0105/ });
  const measured = table.getByRole('row', { name: /PM1 PHOTO0103/ });
  const details = within(measured).getByRole('button', { name: '상세' });
  expect((details as HTMLButtonElement).disabled).toBe(false);
  fireEvent.click(details);
  await waitFor(() => expect(new URLSearchParams(window.location.search).get('row')).toBe('PHOTO0103 · PM1'));
  expect(within(omitted).queryByRole('button', { name: '상세' })).toBeNull();
});

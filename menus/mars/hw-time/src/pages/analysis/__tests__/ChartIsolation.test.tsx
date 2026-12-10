// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { hwTime } from '../../../endpoints';
import { answer, renderOverview, settle } from '../test-support';

await vi.hoisted(async () => { (await import('@ap/components/testing/engines')).mockEchartsCanvas(); });

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.history.replaceState(null, '', '/');
});

const equipment = ['PHOTO0103', 'PHOTO0105'];
/** The workspace with its bars chart and a raw table that has rows. */
function renderWithTable() {
  return renderOverview('&pins=table', request => {
    const response = answer(request);
    if (request.endpoint !== hwTime.levelRows.id && request.endpoint !== hwTime.tableRows.id) return response;
    const rows = equipment.map(equipmentId => ({ id: equipmentId, equipmentId, values: {}, total: 1 }));
    return request.endpoint === hwTime.levelRows.id
      ? { ...response, data: { ...response.data as object, rows } }
      : { ...response, data: { rows, total: rows.length } };
  });
}

/** How often the current bars chart was rendered since the spy was installed. */
async function currentChartRenders() {
  // The mocked `@ap/components` namespace is reached by dynamic import, as the other chart tests do: the spy replaces the export on that object.
  const components = await import('@ap/components');
  const frames = vi.spyOn(components, 'AnalysisChartFrame');
  return () => frames.mock.calls.filter(([props]) => props.chartId === 'hw-current').length;
}

// A redraw unrelated to the current drill would reset chart zoom and selection.
it('does not redraw the bars chart when the raw table is sorted (#3641)', async () => {
  const renders = await currentChartRenders();
  await renderWithTable();
  await settle();
  const before = renders();
  expect(before).toBeGreaterThan(0);

  const table = within(await screen.findByRole('table', { name: 'HW Time 동작시간 표' }));
  const sort = within(table.getByRole('columnheader', { name: /EquipmentID/ })).getByRole('button');
  await waitFor(() => expect((sort as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(sort);
  await waitFor(() => expect(new URLSearchParams(window.location.search).get('sort')).toBe('equipmentId:asc'));
  await settle();
  expect(renders()).toBe(before);
});

it('still redraws the bars chart that its drill changes', async () => {
  const renders = await currentChartRenders();
  await renderWithTable();
  await settle();
  const before = renders();

  fireEvent.doubleClick(screen.getByRole('button', { name: 'activate hw-current PHOTO0103' }));
  await waitFor(() => expect(new URLSearchParams(window.location.search).get('moduleType')).toBe('PM'));
  await settle();
  expect(renders()).toBeGreaterThan(before);
});

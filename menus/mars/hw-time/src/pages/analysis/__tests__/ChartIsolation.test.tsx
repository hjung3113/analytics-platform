// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { usePlatform } from '@ap/kernel';
import { hwTime, hwTimeOverview, type HwTimeRuns } from '../../../endpoints';
import { answer, renderOverview, settle } from '../test-support';

const engine = await vi.hoisted(async () => (await import('@ap/components/testing/engines')).mockEchartsCanvas());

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

it('keeps the linked trend engine when the verdict changes', async () => {
  function VerdictLink() {
    const { setPage } = usePlatform();
    return <button onClick={() => setPage({ verdict: 'over' })}>Set verdict</button>;
  }

  const chartId = 'hw-overview-runs-trend';
  await renderOverview('&moduleType=PM&drillMotion=Chuck&drillModule=PM1', request => {
    const response = answer(request);
    if (request.endpoint !== hwTimeOverview.runs.id) return response;
    const runs = response.data as HwTimeRuns;
    return { ...response, data: { ...runs, daily: ['2026-09-19', '2026-09-20'].flatMap(date =>
      runs.points.map(point => ({ ...point, at: `${date}T00:00:00` }))) } };
  }, {
    children: <VerdictLink />,
    realChart: chartId,
  });
  await waitFor(() => expect(engine.init).toHaveBeenCalled());
  const before = engine.init.mock.calls.length;

  fireEvent.click(screen.getByRole('button', { name: 'Set verdict' }));
  await waitFor(() => expect(new URLSearchParams(location.search).get('verdict')).toBe('over'));
  await settle();
  expect(engine.init).toHaveBeenCalledTimes(before);
});

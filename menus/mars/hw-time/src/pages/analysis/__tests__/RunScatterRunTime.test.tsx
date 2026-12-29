// @vitest-environment jsdom
import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { memoryStorage } from '@ap/kernel/testing';
import { hwTimeOverview, type HwTimeRuns } from '../../../endpoints';
import { answer, renderOverview } from '../test-support';

// #4387: the scatter tooltip and its table view name a run by its own wall-clock time (Kernel §6.3), never a time-zone shift.
const engine = await vi.hoisted(async () => (await import('@ap/components/testing/engines')).mockEchartsCanvas());
const CHART_READY_TIMEOUT_MS = 5_000;
const SCATTER = 'hw-overview-runs-scatter';
const RUNS = [
  { id: 'run-0', equipmentId: 'PHOTO0103', at: '2026-09-20T23:15:07', time: '2026-09-20 23:15:07', seconds: 9, status: 'over' },
  { id: 'run-1', equipmentId: 'PHOTO0105', at: '2026-09-21T03:04:05.123', time: '2026-09-21 03:04:05.123', seconds: 2, status: 'under' },
] as const;
const LANGUAGES = ['ko', 'en'] as const;

afterEach(() => {
  cleanup();
  engine.options.length = 0;
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

const runs = (): HwTimeRuns => {
  const points = RUNS.map(({ id, equipmentId, at, seconds, status }) => {
    const judgement = { value: seconds, lower: 3, upper: 4, status };
    return { id, equipmentId, moduleId: 'PM1', motion: 'Chuck', at, seconds, judgement,
      motions: { Chuck: judgement }, module: { ...judgement, lower: null, upper: null } };
  });
  return {
    points, daily: [], shown: points.length, total: points.length,
    bounds: points.map(({ equipmentId }) => ({ equipmentId, moduleId: 'PM1', motion: 'Chuck', lower: 3, upper: 4 })),
  };
};

async function renderScatter(lang: typeof LANGUAGES[number]) {
  const storage = memoryStorage();
  storage.setItem('platform:lang', lang);
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('sessionStorage', memoryStorage());
  await renderOverview('&moduleType=PM&drillMotion=Chuck&drillModule=PM1&pins=scatter', request => {
    const result = answer(request);
    return request.endpoint === hwTimeOverview.runs.id ? { ...result, data: runs() } : result;
  }, { realChart: SCATTER });
  const panel = within(screen.getByRole('region', { name: 'panel scatter' }));
  await panel.findByRole('img', { name: lang === 'ko' ? '분포' : 'Distribution' }, { timeout: CHART_READY_TIMEOUT_MS });
  return panel;
}

it.each(LANGUAGES)('shows the hovered run’s wall-clock time in the tooltip (%s)', async lang => {
  await renderScatter(lang);
  const options = engine.options as { tooltip?: { formatter?: (params: { seriesIndex: number; dataIndex: number }) => string } }[];
  const format = [...options].reverse().find(option => option.tooltip?.formatter)?.tooltip?.formatter;
  expect(format).toBeTypeOf('function');
  RUNS.forEach(({ id, time }, dataIndex) => {
    const tooltip = format!({ seriesIndex: 0, dataIndex });
    expect(tooltip).toContain(id);
    expect(tooltip).toContain(time);
  });
});

it.each(LANGUAGES)('shows each run’s wall-clock time in the scatter table (%s)', async lang => {
  const panel = await renderScatter(lang);
  fireEvent.click(panel.getByRole('button', { name: lang === 'ko' ? '표로 보기' : 'Show as table' }));
  const table = within(panel.getByRole('table'));
  const rows = table.getAllByRole('row').slice(1).map(row => within(row).getAllByRole('cell').slice(0, 2).map(cell => cell.textContent));
  expect(rows).toEqual(RUNS.map(({ id, time }) => [id, time]));
});

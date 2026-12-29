// @vitest-environment jsdom
import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { memoryStorage } from '@ap/kernel/testing';
import { hwTimeOverview, type HwTimeRuns } from '../../../endpoints';
import { answer, renderOverview } from '../test-support';

const engine = await vi.hoisted(async () => (await import('@ap/components/testing/engines')).mockEchartsCanvas());
const RUN_ID = 'synthetic-centisecond-run';
const SECONDS = 2.3000000000000003;
const LOWER = 2.3000000000000007;
const UPPER = 3.123456789;
const equipmentId = 'PHOTO0103';
const moduleId = 'PM1';
const motion = 'Chuck';
const judgement = { value: SECONDS, lower: LOWER, upper: UPPER, status: 'under' } as const;
const runs: HwTimeRuns = {
  points: [{ id: RUN_ID, equipmentId, moduleId, motion, at: '2026-09-20T23:15:07', seconds: SECONDS, judgement,
    motions: { Chuck: judgement }, module: { ...judgement, lower: null, upper: null } }],
  daily: [], shown: 1, total: 1, bounds: [{ equipmentId, moduleId, motion, lower: LOWER, upper: UPPER }],
};

type Hover = { seriesIndex: number; dataIndex: number; data?: { tooltipText?: string } };
type Option = {
  tooltip?: { formatter?: (params: Hover) => string };
  series?: { id?: string; data: { value: [number, number]; tooltipText?: string }[]; markLine?: { data: { coord: [number, number] }[][] } }[];
};

afterEach(() => {
  cleanup();
  engine.options.length = 0;
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

async function renderScatter(lang: 'ko' | 'en' = 'ko') {
  const storage = memoryStorage();
  storage.setItem('platform:lang', lang);
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('sessionStorage', memoryStorage());
  await renderOverview('&moduleType=PM&drillMotion=Chuck&drillModule=PM1&pins=scatter', request => {
    const response = answer(request);
    return request.endpoint === hwTimeOverview.runs.id ? { ...response, data: runs } : response;
  }, { realChart: 'hw-overview-runs-scatter' });
  const panel = within(screen.getByRole('region', { name: 'panel scatter' }));
  await panel.findByRole('img', { name: lang === 'ko' ? '분포' : 'Distribution' }, { timeout: 5_000 });
  const option = [...engine.options as Option[]].reverse().find(option => option.tooltip?.formatter)!;
  return { panel, option };
}

const cases = [
  { lang: 'ko', unit: '초', tableButton: '표로 보기' },
  { lang: 'en', unit: 's', tableButton: 'Show as table' },
] as const;

it.each(cases)('shows the centisecond run as 2.30 under a $unit header in the HW Time table', async ({ lang, unit, tableButton }) => {
  const { panel } = await renderScatter(lang);
  fireEvent.click(panel.getByRole('button', { name: tableButton }));
  const table = within(panel.getByRole('table'));
  const durationColumn = table.getAllByRole('columnheader').findIndex(header => header.textContent?.endsWith(`(${unit})`));
  const row = table.getByRole('row', { name: new RegExp(RUN_ID) });
  expect(within(row).getAllByRole('cell')[durationColumn]?.textContent).toBe('2.30');
});

it.each(cases)('shows the centisecond run as 2.30 $unit in the HW Time tooltip', async ({ lang, unit }) => {
  const { option } = await renderScatter(lang);
  const tooltip = option.tooltip!.formatter!({ seriesIndex: 0, dataIndex: 0, data: option.series![0]!.data[0] });
  expect(tooltip).toContain(RUN_ID);
  expect(tooltip).toContain(`2.30 ${unit}`);
  expect(tooltip).not.toContain(String(SECONDS));
});

it('draws the raw run and raw HTM bounds and retains the server’s below-bound judgment', async () => {
  const { option } = await renderScatter();
  const series = option.series!;
  expect(series[0]!.data[0]!.value[1]).toBe(SECONDS);
  expect(series[0]!.markLine!.data.map(line => line.map(item => item.coord[1]))).toEqual([[UPPER, UPPER], [LOWER, LOWER]]);
  expect(series.find(item => item.id === '__scatterStatusOutline-0')?.data[0]?.value).toEqual(series[0]!.data[0]!.value);
  expect(option.tooltip!.formatter!({ seriesIndex: 0, dataIndex: 0 })).toContain('하한 미달');
});

it('downloads the raw duration and HTM bounds as numeric CSV fields', async () => {
  const { panel } = await renderScatter();
  const blobs: Blob[] = [];
  class DownloadURL extends URL {
    static createObjectURL(blob: Blob) { blobs.push(blob); return 'blob:scatter'; }
    static revokeObjectURL = vi.fn();
  }
  vi.stubGlobal('URL', DownloadURL);
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  try {
    fireEvent.click(panel.getByRole('button', { name: '내보내기' }));
    const exportMenu = screen.getByRole('dialog', { name: '내보내기' });
    fireEvent.click(within(exportMenu).getByRole('button', { name: '내보내기 CSV' }));
    expect(blobs).toHaveLength(1);
    const csv = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsText(blobs[0]!);
    });
    const row = csv.split('\r\n').find(line => line.startsWith(`${RUN_ID},`));
    expect(row?.split(',').slice(4, 7)).toEqual([String(SECONDS), String(LOWER), String(UPPER)]);
    expect(row).toContain('하한 미달');
    await vi.waitFor(() => expect(DownloadURL.revokeObjectURL).toHaveBeenCalledWith('blob:scatter'), { timeout: 2_000 });
  } finally {
    click.mockRestore();
  }
});

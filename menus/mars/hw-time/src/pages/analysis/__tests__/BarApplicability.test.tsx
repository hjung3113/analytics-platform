// @vitest-environment jsdom
import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import type { MenuQuery } from '@ap/contracts';
import { afterEach, expect, it, vi } from 'vitest';
import { fixtureHierarchy } from '../hierarchy.fixtures';
import { answer, fixtureMatrix, renderOverview } from '../test-support';

await vi.hoisted(async () => { (await import('@ap/components/testing/engines')).mockEchartsCanvas(); });
afterEach(cleanup);

const alternate = 'MEM-CVD-0150';
const standard = 'MEM-CVD-0151';
const alternateType = { id: 'AL', motions: ['Equalize'], modules: ['AL1'], modulesByMotion: { Equalize: ['AL1'] } };
const mixed = (request: MenuQuery) => {
  const response = answer(request);
  if (request.endpoint === 'hwTime.hierarchy') return { ...response, data: [...fixtureHierarchy, alternateType] };
  if (request.endpoint !== 'hwTime.matrix') return response;
  const { moduleType } = request.params as { moduleType: string };
  const matrix = fixtureMatrix(moduleType);
  const equipmentId = moduleType === alternateType.id ? alternate : standard;
  return { ...response, data: { ...matrix, equipment: [equipmentId],
    cells: matrix.cells.filter(cell => cell.equipmentId === matrix.equipment[0]).map(cell => ({ ...cell, equipmentId })) } };
};

it('shows a member with no cells as unmeasured in the step-one total', async () => {
  const missing = (request: MenuQuery) => {
    const response = mixed(request);
    if (request.endpoint !== 'hwTime.matrix' || (request.params as { moduleType: string }).moduleType !== 'PM') return response;
    return { ...response, data: { ...fixtureMatrix('PM'), equipment: [alternate], cells: [] } };
  };
  await renderOverview('&roomNames=CVD', missing, { targeted: false, realChart: 'hw-current' });
  const chart = within(screen.getByRole('region', { name: 'hw-current' }));
  fireEvent.click(await chart.findByRole('button', { name: '표로 보기' }));
  const table = within(await chart.findByRole('table'));
  const row = within(table.getByRole('row', { name: new RegExp(alternate) }));
  const pm = table.getByRole<HTMLTableCellElement>('columnheader', { name: /^PM/ });
  expect(row.getAllByRole('cell')[pm.cellIndex]?.textContent).toBe('—');
  expect(row.getByRole('cell', { name: /^≥ .*\(PM 미측정\)$/ })).toBeTruthy();
});

it('shows complete step-one totals for the mixed CVD equipment', async () => {
  await renderOverview('&roomNames=CVD', mixed, { targeted: false, realChart: 'hw-current' });
  const chart = within(screen.getByRole('region', { name: 'hw-current' }));
  fireEvent.click(await chart.findByRole('button', { name: '표로 보기' }));
  const table = await chart.findByRole('table');
  const row = within(table).getByRole('row', { name: new RegExp(alternate) });
  expect(row.textContent).not.toContain('≥');
  expect(within(row).getAllByText('해당 없음')).toHaveLength(3);
  expect(table.textContent).not.toContain('≥');
  expect(chart.queryByText(/미측정 계열이 있는 행의 합계/)).toBeNull();
});

it('distinguishes measured zero, an unmeasured Motion, and an absent Motion–Module pair', async () => {
  const sparse = (request: MenuQuery) => {
    const response = answer(request);
    if (request.endpoint === 'hwTime.hierarchy') return { ...response, data: [
      { id: 'PM', modules: ['PM1', 'PM2'], motions: ['Chuck', 'Pump'], modulesByMotion: { Chuck: ['PM1', 'PM2'], Pump: ['PM1'] } },
    ] };
    if (request.endpoint !== 'hwTime.matrix') return response;
    const matrix = fixtureMatrix('PM');
    return { ...response, data: { ...matrix, cells: matrix.cells.map(cell => cell.moduleId !== 'PM1' ? cell : {
      ...cell, motions: { ...cell.motions, Chuck: { ...cell.motions.Chuck!, value: 0 }, Pump: { ...cell.motions.Pump!, value: null } },
    }) } };
  };
  await renderOverview('&moduleType=PM', sparse, { realChart: 'hw-current' });
  const chart = within(screen.getByRole('region', { name: 'hw-current' }));
  fireEvent.click(await chart.findByRole('button', { name: '표로 보기' }));
  const table = within(await chart.findByRole('table'));
  const values = (module: string) => within(table.getAllByRole('row', { name: new RegExp(module) })[0]!)
    .getAllByRole('cell').slice(2, 5).map(cell => cell.textContent);
  expect(values('PM2')).toEqual(['2.00', '해당 없음', '2.00']);
  expect(values('PM1')).toEqual(['0.00', '—', '≥ 0.00 (Pump 미측정)']);
});

it.each([
  { search: '&moduleType=PM', chartId: 'hw-current' },
  { search: '&moduleType=PM&drillMotion=Chuck', chartId: 'hw-previous' },
])('includes a member with an omitted cell in the table and CSV of $chartId', async ({ search, chartId }) => {
  const sparse = (request: MenuQuery) => {
    const response = answer(request);
    if (request.endpoint !== 'hwTime.matrix') return response;
    const matrix = fixtureMatrix('PM');
    return { ...response, data: { ...matrix, cells: [matrix.cells[0]!] } };
  };
  const blobs: Blob[] = [];
  class DownloadURL extends URL {
    static createObjectURL(blob: Blob) { blobs.push(blob); return 'blob:hw-time'; }
    static revokeObjectURL = vi.fn();
  }
  vi.stubGlobal('URL', DownloadURL);
  const download = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  try {
    await renderOverview(search, sparse, { realChart: chartId });
    const chart = within(await screen.findByRole('region', { name: chartId }));
    fireEvent.click(await chart.findByRole('button', { name: '표로 보기' }));
    const table = within(await chart.findByRole('table'));
    const chuck = table.getByRole<HTMLTableCellElement>('columnheader', { name: /^Chuck/ });
    const value = (equipment: string) => {
      const row = table.queryByRole('row', { name: new RegExp(`${equipment} PM1`) });
      return row && within(row).getAllByRole('cell')[chuck.cellIndex]?.textContent;
    };
    expect(value('MEM-PHOTO-0103')).toBe('2.00');
    expect.soft(value('MEM-PHOTO-0105')).toBe('—');

    fireEvent.click(chart.getByRole('button', { name: '내보내기' }));
    fireEvent.click(screen.getByRole('button', { name: '내보내기 CSV' }));
    expect(blobs).toHaveLength(1);
    const csv = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsText(blobs[0]!);
    });
    expect(csv).toMatch(/^MEM-PHOTO-0103,PM1,2,/m);
    expect.soft(csv).toMatch(/^MEM-PHOTO-0105,PM1,,/m);
  } finally {
    download.mockRestore();
    vi.unstubAllGlobals();
  }
});

const partialEquipment = 'MEM-CVD-0151';
const completeEquipment = 'MEM-CVD-0150';
const unmeasuredEquipment = 'MEM-CVD-0152';
const trType = { id: 'TR', modules: ['TR1'], motions: ['Pick'], modulesByMotion: { Pick: ['TR1'] } };

function sortedFixture(stepOne: boolean) {
  const pmType = { id: 'PM', modules: ['PM1'], motions: ['Chuck', 'Pump'], modulesByMotion: { Chuck: ['PM1'], Pump: ['PM1'] } };
  return (request: MenuQuery) => {
    const response = answer(request);
    if (request.endpoint === 'hwTime.hierarchy') return { ...response, data: stepOne ? [alternateType, pmType, trType] : [pmType] };
    if (request.endpoint !== 'hwTime.matrix') return response;
    const { moduleType } = request.params as { moduleType: string };
    const matrix = fixtureMatrix(moduleType);
    const cell = matrix.cells[0]!;
    if (moduleType === 'AL') {
      const judgement = { ...cell.motions.Equalize!, value: 4 };
      return { ...response, data: { ...matrix, equipment: [completeEquipment],
        cells: [{ ...cell, equipmentId: completeEquipment, motions: { Equalize: judgement } }] } };
    }
    if (moduleType === 'TR') return { ...response, data: { ...matrix, equipment: [partialEquipment], cells: [] } };
    const observations = stepOne
      ? [[partialEquipment, 12, 0], [unmeasuredEquipment, null, null]] as const
      : [[completeEquipment, 1, 3], [partialEquipment, 12, null], [unmeasuredEquipment, null, null]] as const;
    return { ...response, data: { ...matrix, modules: pmType.modules, motions: matrix.motions.filter(motion => pmType.motions.includes(motion.id)),
      equipment: observations.map(([equipment]) => equipment), cells: observations.map(([equipmentId, chuck, pump]) => ({
        ...cell, equipmentId, motions: {
          Chuck: { ...cell.motions.Chuck!, value: chuck }, Pump: { ...cell.motions.Pump!, value: pump },
        },
      })) } };
  };
}

it.each([
  { label: 'mixed step 1', search: '', chartId: 'hw-current', stepOne: true, missing: 'TR' },
  { label: 'step 2', search: '&moduleType=PM', chartId: 'hw-current', stepOne: false, missing: 'Pump' },
  { label: 'step 2 in the previous panel', search: '&moduleType=PM&drillMotion=Pump', chartId: 'hw-previous', stepOne: false, missing: 'Pump' },
])('orders $label by the displayed totals, leaving the unmeasured row last', async ({ search, chartId, stepOne, missing }) => {
  await renderOverview(`&roomNames=CVD&barsSort=total-desc${search}`, sortedFixture(stepOne), { targeted: false, realChart: chartId });
  if (chartId === 'hw-previous') fireEvent.click(screen.getByRole('tab', { name: 'previous' }));
  const chart = within(await screen.findByRole('region', { name: chartId }));
  fireEvent.click(await chart.findByRole('button', { name: '표로 보기' }));
  const table = within(await chart.findByRole('table'));
  const rows = () => table.getAllByRole('row', { name: /MEM-CVD/ });
  const totals = () => {
    const { cellIndex } = table.getByRole<HTMLTableCellElement>('columnheader', { name: /합계/ });
    return rows().map(row => within(row).getAllByRole('cell')[cellIndex]?.textContent);
  };
  expect(totals()).toEqual([`≥ 12.00 (${missing} 미측정)`, '4.00', '—']);
  expect(rows().map(row => row.textContent?.match(/MEM-CVD-\d{4}/)?.[0])).toEqual([partialEquipment, completeEquipment, unmeasuredEquipment]);
  if (stepOne) {
    fireEvent.click(chart.getByRole('checkbox', { name: /^TR/ }));
    expect(totals()[0]).toBe('12.00');
  } else {
    fireEvent.click(chart.getByRole('checkbox', { name: /^Chuck/ }));
    expect(totals()).toEqual(['3.00', '—', '—']);
    expect(rows()[0]?.textContent).toContain(completeEquipment);
  }
});

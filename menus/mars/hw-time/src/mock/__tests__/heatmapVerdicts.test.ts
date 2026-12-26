import { expect, it } from 'vitest';
import { emptyGlobal } from '@ap/contracts';
import { EQUIPMENT } from '@ap/mock-server';
import type { HwTimeEquipmentDays, HwTimeMatrix } from '../../endpoints';
import { hwTimeNewPanelMock } from '../newPanels';
import { hwTimeOverviewMock } from '../overview';

const context = { ...emptyGlobal, scopeId: 'MEM', from: '2026-09-19T09:00:00', to: '2026-09-26T09:00:00' };
const equipment = EQUIPMENT.filter(item => item.site === 'MEM');
const ask = (id: string, params: Record<string, string>) =>
  [...hwTimeOverviewMock, ...hwTimeNewPanelMock].find(endpoint => endpoint.spec.id === id)!.handle({ equipment, params, context, actor: 'engineer' });

// The screen that shows the two marks side by side (#4647) needs both judgements in one plot.
it('gives each status heatmap cells over and under the limits at once', () => {
  const matrix = ask('hwTime.matrix', { moduleType: 'LK' }) as HwTimeMatrix;
  expect(matrix.cells.map(cell => cell.module.status)).toEqual(expect.arrayContaining(['over', 'under', 'normal']));
  const days = ask('hwTime.equipmentDays', { moduleType: 'LK', drillModule: 'LK1', drillMotion: 'Pump' }) as HwTimeEquipmentDays;
  expect(days.rows.map(row => row.judgement.status)).toEqual(expect.arrayContaining(['over', 'under', 'normal']));
});

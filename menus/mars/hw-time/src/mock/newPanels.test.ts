import { describe, expect, it } from 'vitest';
import { emptyGlobal } from '@ap/contracts';
import { EQUIPMENT } from '@ap/mock-server';
import type { HwTimeBoundHistoryEvent } from '../endpoints';
import { hasModuleType } from './moduleTypes';
import { equipmentDays, hwTimeNewPanelMock } from './newPanels';
import { overviewRuns } from './overview';
const context = { ...emptyGlobal, scopeId: 'MEM', from: '2026-09-19T09:00:00', to: '2026-09-26T09:00:00' };
describe('new panel server data', () => {
  it('filters raw verdict and date before sampling and counts that population', () => {
    const data = overviewRuns(['PHOTO0106'], { moduleType: 'LK', drillModule: 'LK1', drillMotion: 'Pump', verdict: 'over', date: '2026-09-20' }, context, { sample: true });
    expect(data.total).toBeGreaterThan(0);
    expect(data.points.every(point => point.judgement.status === 'over' && point.at.startsWith('2026-09-20'))).toBe(true);
    expect(data.shown).toBe(data.total);
  });
  it('step 4 equipment days carry server daily means for the selected Motion', () => {
    const params = { moduleType: 'LK', drillModule: 'LK1', drillMotion: 'Pump' };
    const data = equipmentDays(EQUIPMENT.slice(0, 1), params, context);
    const raw = overviewRuns(['PHOTO0103'], params, context, { sample: false });
    expect(data.rows.map(row => row.judgement.value)).toEqual(raw.daily.map(row => row.judgement.value));
    expect(data.rows.map(row => row.judgement.status)).toEqual(raw.daily.map(row => row.judgement.status));
  });
  it('rejects drill mismatches and never invents equipment for an empty resolved Scope', () => {
    for (const endpoint of hwTimeNewPanelMock) {
      expect(endpoint.validate?.({ params: { moduleType: 'PM', drillModule: 'LK1' }, context })).toBeTruthy();
      const data = endpoint.handle({ equipment: [], params: {}, context, actor: 'engineer' });
      expect(endpoint.isEmpty?.(data)).toBe(true);
    }
  });
  it('provides synthetic audit events through the menu endpoint', () => {
    const endpoint = hwTimeNewPanelMock.find(endpoint => endpoint.spec.id === 'hwTime.boundHistory')!;
    const lks = EQUIPMENT.filter(item => hasModuleType(item.equipmentId, 'LK')).slice(0, 1);
    expect(endpoint.handle({ equipment: lks, params: { moduleType: 'LK' }, context, actor: 'engineer' })).toMatchObject([
      { at: '2026-09-19T00:00:00Z', action: 'update', actor: 'synthetic-engineer', actorName: { ko: '합성 작업자', en: 'Synthetic engineer' }, target: { scopeId: 'MEM', type: 'htm-bound', id: 'LK/LK1/Pump' }, changes: { upper: ['4.7', '4.4'], lower: ['2.1', '2.2'] }, htm: { maker: lks[0]!.maker, model: lks[0]!.model, module: 'LK1', motion: 'Pump' } },
      { at: '2026-09-25T23:59:59Z', changes: { upper: ['4.4', '4'], lower: ['2.2', '2.4'] } },
    ]);
  });
  it.each(['Pump', 'Vent'])('ends the %s history on the bound the judgements apply', motion => {
    const endpoint = hwTimeNewPanelMock.find(endpoint => endpoint.spec.id === 'hwTime.boundHistory')!;
    const lks = EQUIPMENT.filter(item => hasModuleType(item.equipmentId, 'LK')).slice(0, 1);
    const params = { moduleType: 'LK', drillModule: 'LK1', drillMotion: motion };
    const runs = overviewRuns(lks.map(item => item.equipmentId), params, context, { sample: false });
    expect(runs.total).toBeGreaterThan(0);
    const [applied] = runs.bounds;
    const events = endpoint.handle({ equipment: lks, params, context, actor: 'engineer' }) as HwTimeBoundHistoryEvent[];
    const latest = [...events].sort((a, b) => b.at.localeCompare(a.at))[0]!;
    expect(latest.changes?.upper?.[1]).toBe(String(applied!.upper));
    expect(latest.changes?.lower?.[1]).toBe(String(applied!.lower));
  });
  it.each([
    ['MEM', '2026-09-19T15:00:00Z'],
    ['XIA', '2026-09-19T16:00:00Z'],
  ])('keeps only the current transition at the inclusive start of a one-second period in %s', (site, at) => {
    const endpoint = hwTimeNewPanelMock.find(endpoint => endpoint.spec.id === 'hwTime.boundHistory')!;
    const item = EQUIPMENT.find(item => item.site === site && hasModuleType(item.equipmentId, 'LK'))!;
    const narrow = { ...context, scopeId: site, from: '2026-09-20T00:00:00', to: '2026-09-20T00:00:01' };
    expect(endpoint.handle({ equipment: [item], params: { moduleType: 'LK' }, context: narrow, actor: 'engineer' })).toMatchObject([
      { at, changes: { upper: ['4.4', '4'], lower: ['2.2', '2.4'] } },
    ]);
  });
  it('returns no history for an absent Module–Motion pair', () => {
    const endpoint = hwTimeNewPanelMock.find(endpoint => endpoint.spec.id === 'hwTime.boundHistory')!;
    const pms = EQUIPMENT.filter(item => hasModuleType(item.equipmentId, 'PM')).slice(0, 1);
    const data = endpoint.handle({ equipment: pms, params: { moduleType: 'PM', drillModule: 'PM4', drillMotion: 'Vent' }, context, actor: 'engineer' });
    expect(endpoint.isEmpty?.(data)).toBe(true);
  });
  it('gives an unjudged type a history that ends without a bound', () => {
    const endpoint = hwTimeNewPanelMock.find(endpoint => endpoint.spec.id === 'hwTime.boundHistory')!;
    const pms = EQUIPMENT.filter(item => hasModuleType(item.equipmentId, 'PM')).slice(0, 1);
    const events = endpoint.handle({ equipment: pms, params: { moduleType: 'PM', drillModule: 'PM1', drillMotion: 'Pump' }, context, actor: 'engineer' }) as { changes: Record<string, [string | null, string | null]> }[];
    expect(events.length).toBeGreaterThan(0);
    expect(events.every(event => event.changes.upper![1] === null && event.changes.lower![1] === null)).toBe(true);
  });
});

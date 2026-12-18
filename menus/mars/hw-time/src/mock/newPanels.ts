import { applicableMotionsFor, equipmentWithType, hasModuleMotion, hasModuleType, MOCK_MODULE_TYPES } from './moduleTypes';
import { parseDateTime, type GlobalContext } from '@ap/contracts';
import { defineMockEndpoint, type AnyMockEndpoint, type Equipment } from '@ap/mock-server';
import { hwTimeOverview, type HwTimeBoundHistoryEvent, type HwTimeEquipmentDays, type HwTimeHtmKey, type HwTimePanelParams } from '../endpoints';
import { fixturePeriod } from './fixturePeriod';
import { htmBounds, rollUp } from './htm';
import { overviewRuns } from './overview';
import { overviewEquipmentIds } from './syntheticEquipment';

function validate(params: HwTimePanelParams): string | null {
  const type = MOCK_MODULE_TYPES.find(type => type.id === params.moduleType);
  if (params.moduleType !== undefined && !type) return 'Unknown Module type';
  if (params.drillMotion && !type?.motions.some(id => id === params.drillMotion)) return 'Unknown Motion';
  if (params.drillModule && !type?.modules.some(id => id === params.drillModule)) return 'Unknown Module';
  return null;
}
export function equipmentDays(equipment: readonly Equipment[], params: HwTimePanelParams, context: GlobalContext): HwTimeEquipmentDays {
  const ids = overviewEquipmentIds(equipment);
  const groups = new Map<string, { equipmentId: string; date: string; judgements: import('../endpoints').HtmJudgement[] }>();
  for (const type of MOCK_MODULE_TYPES.filter(type => !params.moduleType || type.id === params.moduleType)) {
    for (const module of type.modules.filter(id => !params.drillModule || id === params.drillModule)) {
      const motion = params.drillMotion ?? type.motions[0];
      const data = overviewRuns(equipmentWithType(ids, type.id), { moduleType: type.id, drillModule: module, drillMotion: motion }, context, { sample: false });
      for (const point of data.daily) {
        const date = point.at.slice(0, 10), key = `${point.equipmentId}/${date}`;
        const group = groups.get(key) ?? { equipmentId: point.equipmentId, date, judgements: [] };
        group.judgements.push(params.drillMotion ? point.judgement : point.module);
        groups.set(key, group);
      }
    }
  }
  return { rows: [...groups.values()].map(({ equipmentId, date, judgements }) => {
    const value = judgements.some(judgement => judgement.value === null) ? null : judgements.reduce((sum, judgement) => sum + judgement.value!, 0) / judgements.length;
    return { equipmentId, date, judgement: rollUp(value, judgements) };
  }) };
}
const SECOND_MS = 1_000;
const WEEK_MS = 7 * 24 * 3600 * SECOND_MS;
// Synthetic world clocks: KR-WALL (MEM, FDRY) and CN-XIA (XIA). Scope resolution keeps the equipment in one Site.
const FIXTURE_OFFSET_MS = new Map([['MEM', 9 * 3600 * SECOND_MS], ['FDRY', 9 * 3600 * SECOND_MS], ['XIA', 8 * 3600 * SECOND_MS]]);

/** The mock makes an in-period transition to the bound used by the selected Motion in the same resolved population. */
function history(equipment: readonly Equipment[], params: HwTimePanelParams, context: GlobalContext): HwTimeBoundHistoryEvent[] {
  const overlap = fixturePeriod(context);
  if (!overlap) return [];
  const site = equipment[0]?.site;
  if (site === undefined) return [];
  const type = params.moduleType ? MOCK_MODULE_TYPES.find(type => type.id === params.moduleType)
    : MOCK_MODULE_TYPES.find(type => equipment.some(item => hasModuleType(item.equipmentId, type.id)));
  if (!type) return [];
  const motion = params.drillMotion ?? (params.drillModule ? applicableMotionsFor(type, params.drillModule)[0] : type.motions[0]);
  if (motion === undefined) return [];
  const module = params.drillModule ?? type.modules.find(id => hasModuleMotion(type.id, id, motion));
  if (module === undefined || !hasModuleMotion(type.id, module, motion)) return [];

  const offset = FIXTURE_OFFSET_MS.get(site);
  if (offset === undefined) throw new Error(`No synthetic audit clock for ${site}`);
  const from = parseDateTime(overlap.from, 'from').getTime();
  const current = parseDateTime(overlap.to, 'to').getTime() - SECOND_MS;
  const prior = Math.max(from, current - WEEK_MS);
  const instant = (wallClock: number) => `${new Date(wallClock - offset).toISOString().slice(0, 19)}Z`;

  const bounds = htmBounds(type.id, motion);
  const shift = (value: number, by: number) => String(Number((value + by).toFixed(2)));
  const retired = bounds && { upper: shift(bounds.upper, 0.4), lower: shift(bounds.lower, -0.2) };
  const older = bounds && { upper: shift(bounds.upper, 0.7), lower: shift(bounds.lower, -0.3) };
  const transition = (before: typeof retired, after: typeof retired): HwTimeBoundHistoryEvent['changes'] => ({
    upper: [before?.upper ?? null, after?.upper ?? null], lower: [before?.lower ?? null, after?.lower ?? null],
  });
  const latest = bounds && { upper: String(bounds.upper), lower: String(bounds.lower) };
  const target = { type: 'htm-bound', id: [type.id, module, motion].join('/'), scopeId: context.scopeId };
  const actor = { actor: 'synthetic-engineer', source: 'user' as const, actorName: { ko: '합성 작업자', en: 'Synthetic engineer' } };
  const models = new Map<string, HwTimeHtmKey>();
  for (const { equipmentId, maker, model } of equipment) {
    if (hasModuleType(equipmentId, type.id)) models.set(JSON.stringify([maker, model]), { maker, model, module, motion });
  }
  return [...models.values()].flatMap(htm => {
    const id = [site, type.id, htm.maker, htm.model, module, motion].map(encodeURIComponent).join('/');
    const base = { action: 'update' as const, ...actor, target, htm };
    const event = { ...base, id: `synthetic-htm-bound-change/${id}`, at: instant(current), changes: transition(retired, latest) };
    if (prior === current) return [event];
    return [{ ...base, id: `synthetic-htm-bound-retired/${id}`, at: instant(prior), changes: transition(older, retired) }, event];
  });
}
export const hwTimeNewPanelMock: readonly AnyMockEndpoint[] = [
  defineMockEndpoint(hwTimeOverview.equipmentDays, { validate: ({ params }) => validate(params),
    handle: ({ equipment, params, context }) => equipmentDays(equipment, params, context), isEmpty: data => data.rows.length === 0 }),
  defineMockEndpoint(hwTimeOverview.boundHistory, { validate: ({ params }) => validate(params),
    handle: ({ equipment, params, context }) => history(equipment, params, context), isEmpty: data => data.length === 0 }),
];

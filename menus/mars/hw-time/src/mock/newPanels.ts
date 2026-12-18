import { applicableMotionsFor, equipmentWithType, hasModuleMotion, hasModuleType, MOCK_MODULE_TYPES } from './moduleTypes';
import { parseDateTime, type GlobalContext } from '@ap/contracts';
import { defineMockEndpoint, type AnyMockEndpoint, type Equipment } from '@ap/mock-server';
import { hwTimeOverview, type HwTimeBoundHistoryEvent, type HwTimeEquipmentDays, type HwTimePanelParams } from '../endpoints';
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
/**
 * Mock history lives behind the same permission/Scope/Context endpoint gate as the other panels. It follows the bound
 * `judge` applies to the same Motion: one event per Maker + Model of the population, newest at the start of the query
 * period, the one before it a week earlier with the retired values. Synthetic values have no PPID·Recipe split.
 */
function history(equipment: readonly Equipment[], params: HwTimePanelParams, context: GlobalContext): HwTimeBoundHistoryEvent[] {
  const ids = overviewEquipmentIds(equipment);
  const type = params.moduleType ? MOCK_MODULE_TYPES.find(type => type.id === params.moduleType)
    : MOCK_MODULE_TYPES.find(type => equipmentWithType(ids, type.id).length > 0);
  if (!type) return [];
  const motion = params.drillMotion ?? (params.drillModule ? applicableMotionsFor(type, params.drillModule)[0] : type.motions[0])!;
  const module = params.drillModule ?? type.modules.find(id => hasModuleMotion(type.id, id, motion))!;
  const bounds = htmBounds(type.id, motion);
  const shift = (value: number, by: number) => Number((value + by).toFixed(2));
  const retired = bounds ? { upper: shift(bounds.upper, 0.4), lower: shift(bounds.lower, -0.2) } : null;
  const older = retired ? { upper: shift(retired.upper, 0.3), lower: shift(retired.lower, -0.1) } : null;
  const at = parseDateTime(context.from!, 'from').getTime();
  const instant = (offset: number) => `${new Date(at - offset).toISOString().slice(0, 19)}Z`;
  const target = { type: 'htm-bound', id: [type.id, module, motion].join('/'), scopeId: context.scopeId };
  const text = (value: string | number | null): string | null => value === null ? null : String(value);
  const pair = (before: string | number | null, after: string | number | null): [string | null, string | null] => [text(before), text(after)];
  const changes = bounds
    ? { upper: pair(retired!.upper, bounds.upper), lower: pair(retired!.lower, bounds.lower) }
    : { upper: pair(null, null), lower: pair(null, null) };
  const actor = { actor: 'synthetic-engineer', source: 'user' as const, actorName: { ko: '합성 작업자', en: 'Synthetic engineer' } };
  const models = new Map<string, { maker: string; model: string; module: string; motion: string }>();
  for (const item of equipment) {
    if (hasModuleType(item.equipmentId, type.id)) models.set(`${item.maker}/${item.model}`, { maker: item.maker, model: item.model, module, motion });
  }
  return [...models.values()].flatMap((htm, index) => [
    { id: `synthetic-htm-bound-retired-${index}`, at: instant(7 * 24 * 3600_000), action: 'update' as const, ...actor, target, htm,
      changes: older ? { upper: pair(older.upper, retired!.upper), lower: pair(older.lower, retired!.lower) } : changes },
    { id: `synthetic-htm-bound-change-${index}`, at: instant(0), action: 'update' as const, ...actor, target, htm, changes },
  ]);
}
export const hwTimeNewPanelMock: readonly AnyMockEndpoint[] = [
  defineMockEndpoint(hwTimeOverview.equipmentDays, { validate: ({ params }) => validate(params),
    handle: ({ equipment, params, context }) => equipmentDays(equipment, params, context), isEmpty: data => data.rows.length === 0 }),
  defineMockEndpoint(hwTimeOverview.boundHistory, { validate: ({ params }) => validate(params),
    handle: ({ equipment, params, context }) => history(equipment, params, context), isEmpty: data => data.length === 0 }),
];

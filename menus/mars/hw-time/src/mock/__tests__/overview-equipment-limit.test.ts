import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { contextCapabilities, groupId, menuPermission, type MenuMeta } from '@ap/contracts';
import { EQUIPMENT, createMockAdapter, getRole, setRole } from '@ap/mock-server';
import { HW_TIME_CONTEXT, HW_TIME_OVERVIEW_EQUIPMENT_LIMIT, HW_TIME_TARGET_KEYS } from '../../endpoints';
import { hwTimeMock } from '../index';
import { OVERVIEW_EQUIPMENT_LIMIT, overviewEquipmentIds } from '../syntheticEquipment';

const menu: MenuMeta = {
  id: 'hw-time',
  group: groupId('hwTime'),
  label: { ko: 'HW Time', en: 'HW Time' },
  description: { ko: '', en: '' },
  path: '/hw-time',
  permission: menuPermission('analytics:view'),
  requiresScope: true,
  context: contextCapabilities({ ...HW_TIME_CONTEXT, ppid: 'unsupported', recipe: 'unsupported' }),
  pageType: 'analysis',
  query: { mode: 'apply', required: { anyContext: HW_TIME_TARGET_KEYS } },
  features: { export: false, savedView: false, annotate: false, compare: false },
  pageKeys: [],
};

const adapter = createMockAdapter({ endpoints: hwTimeMock, registry: { menus: [menu] }, latency: 0 });
const baseContext = {
  scopeId: 'MEM',
  from: '2026-09-25T09:00:00',
  to: '2026-09-26T09:00:00',
  roomNames: ['PHOTO'],
  lineNames: null,
  prcGroups: null,
  condition: null,
  membershipBasis: null,
  selection: null,
};

/** Temporarily maps existing MEM/FDRY equipment (which already carry KR-WALL time-domain assertions and seeds) into MEM/PHOTO. */
async function withPhotoPopulation<T>(targetCount: number, run: () => Promise<T>): Promise<T> {
  const current = EQUIPMENT.filter(item => item.site === 'MEM' && item.room === 'PHOTO').length;
  const needed = targetCount - current;
  if (needed < 0) throw new Error(`Already have ${current} MEM/PHOTO equipment, expected at most ${targetCount}`);
  const candidates = EQUIPMENT.filter(item =>
    item.equipmentId !== 'CVD0150' && (item.site === 'FDRY' || (item.site === 'MEM' && item.room !== 'PHOTO')),
  ).slice(0, needed);
  if (candidates.length < needed) throw new Error(`Need ${needed} equipment to reach ${targetCount}, found ${candidates.length}`);
  const originals = candidates.map(item => ({ item, site: item.site, room: item.room }));
  for (const item of candidates) {
    item.site = 'MEM';
    item.room = 'PHOTO';
  }
  try {
    return await run();
  } finally {
    for (const { item, site, room } of originals) {
      item.site = site;
      item.room = room;
    }
  }
}

describe('HW Time overview mock equipment limit (#4057)', () => {
  const previousRole = getRole();
  beforeEach(() => { setRole('engineer'); });
  afterEach(() => { setRole(previousRole); });

  it('keeps OVERVIEW_EQUIPMENT_LIMIT synced to HW_TIME_OVERVIEW_EQUIPMENT_LIMIT and removes the hand-written throw', () => {
    expect(OVERVIEW_EQUIPMENT_LIMIT).toBe(HW_TIME_OVERVIEW_EQUIPMENT_LIMIT);
    const template = EQUIPMENT[0]!;
    const oversized = Array.from({ length: 65 }, (_, index) => ({
      ...template,
      equipmentId: `PHOTO${9000 + index}`,
    }));
    const duplicated = [...oversized, oversized[0]!];
    const ids = overviewEquipmentIds(duplicated);
    expect(ids).toHaveLength(65);
    expect(ids[0]).toBe('PHOTO9000');
    expect(ids[64]).toBe('PHOTO9064');
  });

  const CASES = [
    ['hwTime.matrix', { moduleType: 'PM' }],
    ['hwTime.motionStats', { moduleType: 'PM', drillModule: 'PM1' }],
    ['hwTime.runs', { moduleType: 'PM', drillModule: 'PM1', drillMotion: 'Chuck' }],
    ['hwTime.distribution', { moduleType: 'PM', drillModule: 'PM1', drillMotion: 'Chuck' }],
    ['hwTime.motionDays', { moduleType: 'PM', drillModule: 'PM1', drillMotion: 'Chuck' }],
    ['hwTime.runRows', { moduleType: 'PM', drillModule: 'PM1', drillMotion: 'Chuck', page: 0, pageSize: 20, sorting: [] }],
    ['hwTime.equipmentDays', { moduleType: 'PM', drillModule: 'PM1', drillMotion: 'Chuck' }],
  ] as const;

  it.each(CASES)('%s answers for 64 resolved equipment and refuses 65 with fixed_equipment_limit: 65/64 (replaces skipped conformance)', async (endpoint, params) => {
    const atLimit = await withPhotoPopulation(64, () => adapter.menuQuery({ endpoint, context: baseContext, params }));
    expect(atLimit.outcome, atLimit.message).toBe('ok');
    expect(atLimit.data).not.toBeNull();

    const overLimit = await withPhotoPopulation(65, () => adapter.menuQuery({ endpoint, context: baseContext, params }));
    expect(overLimit).toMatchObject({
      outcome: 'too_large',
      data: null,
      message: 'fixed_equipment_limit: 65/64',
    });
  });
});

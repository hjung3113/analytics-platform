import { describe, expect, it } from 'vitest';
import { HW_TIME_OVERVIEW_EQUIPMENT_LIMIT, hwTime, hwTimeOverview } from '../endpoints';

const EXPECTED_CAPPED_IDS = [
  'hwTime.matrix',
  'hwTime.motionStats',
  'hwTime.runs',
  'hwTime.distribution',
  'hwTime.motionDays',
  'hwTime.equipmentDays',
  'hwTime.runRows',
] as const;

const EXPECTED_UNCAPPED_IDS = [
  'hwTime.levelRows',
  'hwTime.trend',
  'hwTime.tableRows',
  'hwTime.exportRows',
  'hwTime.hierarchy',
  'hwTime.boundHistory',
] as const;

const ALL_ENDPOINTS = [...Object.values(hwTime), ...Object.values(hwTimeOverview)];

describe('HW Time overview equipment limit declarations (#4057)', () => {
  it('declares HW_TIME_OVERVIEW_EQUIPMENT_LIMIT (64) on the overview endpoints and nowhere else', () => {
    expect(HW_TIME_OVERVIEW_EQUIPMENT_LIMIT).toBe(64);

    const capped = ALL_ENDPOINTS.filter(spec => spec.limits?.maxEquipment !== undefined).map(spec => spec.id);
    const uncapped = ALL_ENDPOINTS.filter(spec => spec.limits?.maxEquipment === undefined).map(spec => spec.id);

    expect(capped.sort()).toEqual([...EXPECTED_CAPPED_IDS].sort());
    expect(uncapped.sort()).toEqual([...EXPECTED_UNCAPPED_IDS].sort());
    for (const spec of ALL_ENDPOINTS.filter(entry => entry.limits?.maxEquipment !== undefined)) {
      expect(spec.limits?.maxEquipment).toBe(HW_TIME_OVERVIEW_EQUIPMENT_LIMIT);
    }
  });
});

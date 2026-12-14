import { describe, expect, it } from 'vitest';
import type { HwTimeRuns } from '../../endpoints';
import { runValue, shapeRunScatter, type RunScatterSettings } from './runScatterData';

const normal = { value: 3, lower: 2, upper: 4, status: 'normal' as const };
const data: HwTimeRuns = {
  points: [
    { id: 'r1', at: '2026-09-19T10:00:00', equipmentId: 'PHOTO0103', moduleId: 'LK1', motion: 'Pump', seconds: 8, judgement: { ...normal, value: 8, status: 'over' }, motions: { Pump: { ...normal, value: 8, status: 'over' }, Vent: normal }, module: { value: 11, lower: null, upper: null, status: 'over' } },
    { id: 'r2', at: '2026-09-19T11:00:00', equipmentId: 'PHOTO0105', moduleId: 'LK1', motion: 'Pump', seconds: 1, judgement: { ...normal, value: 1, status: 'under' }, motions: { Pump: { ...normal, value: 1, status: 'under' }, Vent: normal }, module: { value: 4, lower: null, upper: null, status: 'under' } },
  ], shown: 2, total: 576, daily: [],
  bounds: [
    { equipmentId: 'PHOTO0103', moduleId: 'LK1', motion: 'Pump', lower: 2, upper: 4 },
    { equipmentId: 'PHOTO0105', moduleId: 'LK1', motion: 'Pump', lower: 2, upper: 4 },
  ],
};
const settings: RunScatterSettings = { axis: 'equipment-module', color: 'equipment', value: 'motion' };

describe('categorical run scatter shaping for #2332', () => {
  it.each([
    ['equipment', ['PHOTO0103', 'PHOTO0105']],
    ['module', ['LK1']],
  ] as const)('shapes %s categories and per-category bounds without a numeric time axis', (axis, order) => {
    const shaped = shapeRunScatter(data, { ...settings, axis }, ['Pump', 'Vent'], 'ko');
    expect(shaped.xCategories.order).toEqual(order);
    expect(shaped.points[0]!.category).toBe(order[0]);
    expect(shaped.points.every(point => point.x === null)).toBe(true);
    expect(shaped.xCategories.bounds.get(order[0]!)).toEqual({ lower: 2, upper: 4 });
    expect(shaped.xCategories.jitter).toBe(0.6);
  });
  it('drops the Module from equipment · Module categories only while one Module is on screen', () => {
    const one = shapeRunScatter(data, settings, ['Pump', 'Vent'], 'ko');
    expect(one.axis).toBe('equipment'); expect(one.xCategories.order).toEqual(['PHOTO0103', 'PHOTO0105']); expect('groups' in one.xCategories).toBe(false);
    const two = shapeRunScatter({ ...data, points: [data.points[0]!, { ...data.points[1]!, moduleId: 'LK2' }] }, settings, ['Pump', 'Vent'], 'ko');
    expect(two.axis).toBe('equipment-module'); expect(two.xCategories.order).toEqual(['PHOTO0103 · LK1', 'PHOTO0105 · LK2']);
  });
  it('draws every run in one colour and one legend entry with the single colour', () => {
    const shaped = shapeRunScatter(data, { ...settings, color: 'single' }, ['Pump', 'Vent'], 'ko');
    expect(shaped.groups).toEqual([{ id: 'runs', label: '회차', color: 'chart-series-1' }]);
    expect(shaped.points.map(p => p.groupColorKey)).toEqual(['runs', 'runs']);
  });
  it.each([
    ['equipment', ['PHOTO0103', 'PHOTO0105']],
    ['module', ['LK1', 'LK1']],
    ['status', ['over', 'under']],
  ] as const)('shapes %s colour keys and the server-supplied status', (color, keys) => {
    const shaped = shapeRunScatter(data, { ...settings, color }, ['Pump', 'Vent'], 'ko');
    expect(shaped.points.map(p => p.groupColorKey)).toEqual(keys);
    expect(shaped.points[0]!.status).toMatchObject({ tone: 'danger', label: 'HTM 상한 초과' });
    expect(shaped.points[1]!.status).toMatchObject({ tone: 'warning', label: 'HTM 하한 미달' });
  });
  it('sums only checked Motions for Module time and removes every bound band', () => {
    const shaped = shapeRunScatter(data, { ...settings, value: 'module' }, ['Vent'], 'ko');
    expect(shaped.points.map(p => p.value)).toEqual([3, 3]);
    expect(shaped.points.map(p => p.motion)).toEqual([null, null]);
    expect(shaped.xCategories.bounds.size).toBe(0);
    expect(shaped.points[0]!.status).toBeUndefined(); // checked Vent is normal; unchecked Pump over does not reach Module time
  });
  it('keeps a missing checked Motion unknown, and keeps distinct conflicting bounds visible to the integrator', () => {
    const changed = { ...data, bounds: [{ ...data.bounds[0]! }, { ...data.bounds[1]!, lower: 3, upper: 5 }] };
    const module = shapeRunScatter(changed, { ...settings, value: 'module' }, ['Missing'], 'ko');
    expect(module.points[0]!.value).toBeNull();
    const shaped = shapeRunScatter(changed, { ...settings, axis: 'module' }, ['Pump'], 'ko');
    expect(shaped.xCategories.bounds.has('LK1')).toBe(false);
    expect(shaped.boundConflicts).toEqual([{ category: 'LK1', bounds: changed.bounds }]);
  });

  it('judges Module time from checked Motions only, ignoring unchecked over or missing Motions', () => {
    const uncheckedOver = shapeRunScatter(data, { ...settings, color: 'status', value: 'module' }, ['Vent'], 'ko');
    expect(uncheckedOver.points.map(p => p.status)).toEqual([undefined, undefined]);
    expect(uncheckedOver.points.map(p => p.groupColorKey)).toEqual(['normal', 'normal']);
    expect(uncheckedOver.groups).toEqual([{ id: 'normal', label: '정상', color: 'chart-status-good' }]);

    const missingUnchecked: HwTimeRuns = {
      ...data,
      points: [{
        ...data.points[0]!,
        motions: { Pump: { value: null, lower: 2, upper: 4, status: 'unjudgeable', reason: 'not-measured' }, Vent: normal },
        module: { value: null, lower: null, upper: null, status: 'unjudgeable', reason: 'not-measured', partial: true },
      }],
    };
    const checkedNormal = shapeRunScatter(missingUnchecked, { ...settings, color: 'status', value: 'module' }, ['Vent'], 'ko');
    expect(checkedNormal.points[0]!.value).toBe(3);
    expect(checkedNormal.points[0]!.status).toBeUndefined();
    expect(checkedNormal.points[0]!.groupColorKey).toBe('normal');

    const checkedMissing: HwTimeRuns = {
      ...data,
      points: [{ ...data.points[0]!, motions: { Vent: normal }, module: { value: 3, lower: null, upper: null, status: 'normal' } }],
    };
    const partlyMissing = shapeRunScatter(checkedMissing, { ...settings, color: 'status', value: 'module' }, ['Pump', 'Vent'], 'ko');
    expect(partlyMissing.points[0]!.value).toBeNull();
    expect(partlyMissing.points[0]!.status).toMatchObject({ tone: 'neutral', label: '일부 미측정 — 판정 불가' });
    expect(partlyMissing.points[0]!.groupColorKey).toBe('unjudgeable');
  });

  it('uses plain unjudgeable for status legend when grouped points have differing reasons and keeps shared reason otherwise', () => {
    const notMeasured = { value: null, lower: 2, upper: 4, status: 'unjudgeable' as const, reason: 'not-measured' as const };
    const noCriteria = { value: null, lower: null, upper: null, status: 'unjudgeable' as const, reason: 'no-criteria' as const };
    const sharedReason: HwTimeRuns = {
      ...data,
      points: [
        { ...data.points[0]!, judgement: notMeasured },
        { ...data.points[1]!, judgement: notMeasured },
      ],
    };
    expect(shapeRunScatter(sharedReason, { ...settings, color: 'status' }, ['Pump'], 'ko').groups)
      .toEqual([{ id: 'unjudgeable', label: '미측정 — 판정 불가', color: 'chart-series-4' }]);

    const mixedReasons: HwTimeRuns = {
      ...data,
      points: [
        { ...data.points[0]!, judgement: notMeasured },
        { ...data.points[1]!, judgement: noCriteria },
      ],
    };
    const mixed = shapeRunScatter(mixedReasons, { ...settings, color: 'status' }, ['Pump'], 'ko');
    expect(mixed.groups).toEqual([{ id: 'unjudgeable', label: '판정 불가', color: 'chart-series-4' }]);
    expect(mixed.points[0]!.status?.label).toBe('미측정 — 판정 불가');
    expect(mixed.points[1]!.status?.label).toBe('HTM 미등록 — 판정 불가');
  });

  it('treats an absent Object.prototype-named Motion as not measured in runValue', () => {
    const missingProto = { ...data.points[0]!, motions: { Pump: normal } };
    expect(runValue(missingProto, 'module', ['Pump', 'toString'])).toEqual({
      value: null,
      motion: null,
      judgement: { value: null, lower: null, upper: null, status: 'unjudgeable', reason: 'not-measured', partial: true },
    });
  });

  it('honours an own toString entry with status over in runValue', () => {
    const ownOver = { ...data.points[0]!, motions: { Pump: normal, toString: { ...normal, value: 9, status: 'over' as const } } };
    expect(runValue(ownOver, 'module', ['Pump', 'toString'])).toEqual({
      value: 12,
      motion: null,
      judgement: { value: 12, lower: null, upper: null, status: 'over' },
    });
  });
});

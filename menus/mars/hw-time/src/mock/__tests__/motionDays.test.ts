import { expect, it } from 'vitest';
import { aggregateMotionDays } from '../motionDays';

it('aggregates daily equipment sums and counts in full-period bins before sampling', () => {
  const runs = [
    { at: '2026-09-21T00:00:00', equipmentId: 'SYNTH0001', seconds: 1.25 },
    { at: '2026-09-21T01:00:00', equipmentId: 'SYNTH0001', seconds: 1.5 },
    { at: '2026-09-21T02:00:00', equipmentId: 'SYNTH0002', seconds: 2.5 },
    { at: '2026-09-22T00:00:00', equipmentId: 'SYNTH0001', seconds: 2.75 },
  ];
  const { days } = aggregateMotionDays(runs, 1);
  expect(days).toEqual([
    { date: '2026-09-21', equipment: [
      { equipmentId: 'SYNTH0001', count: 2, sumSeconds: 2.75 },
      { equipmentId: 'SYNTH0002', count: 1, sumSeconds: 2.5 },
    ], binCounts: [2, 1] },
    { date: '2026-09-22', equipment: [
      { equipmentId: 'SYNTH0001', count: 1, sumSeconds: 2.75 },
    ], binCounts: [0, 1] },
  ]);
});

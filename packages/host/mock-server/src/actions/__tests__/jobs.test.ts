import { describe, expect, it } from 'vitest';
import { parseDateTime } from '@ap/contracts';
import { EQUIPMENT } from '../../world';
import { findJobByAnchor, jobsForEquipmentDay, jobsInPeriod, round1 } from '../jobs';

const DAYS = ['2026-09-24', '2026-09-25'];

describe('job anchor is a RecordSequence', () => {
  it('is a unique decimal string per equipment and ascends with startedAt', () => {
    for (const equipment of EQUIPMENT.slice(0, 6)) {
      const jobs = DAYS.flatMap(day => jobsForEquipmentDay(equipment, day));
      expect(jobs.every(job => /^[1-9][0-9]*$/.test(job.anchor))).toBe(true);
      expect(new Set(jobs.map(job => job.anchor)).size).toBe(jobs.length);
      const byStart = [...jobs].sort((a, b) => (a.startedAt < b.startedAt ? -1 : a.startedAt > b.startedAt ? 1 : 0));
      for (let i = 1; i < byStart.length; i++) {
        expect(BigInt(byStart[i].anchor) > BigInt(byStart[i - 1].anchor)).toBe(true);
      }
    }
  });

  it('finds a job by (equipment, anchor) and returns null for a time string or an unknown sequence', () => {
    const equipment = EQUIPMENT[0];
    const job = jobsForEquipmentDay(equipment, DAYS[1])[5];
    expect(findJobByAnchor(equipment, job.anchor)).toBe(job);
    expect(findJobByAnchor(equipment, job.startedAt)).toBeNull();
    expect(findJobByAnchor(equipment, '999999999')).toBeNull();
    expect(findJobByAnchor(equipment, '')).toBeNull();
  });

  it.each(['0', '1', '100000000001', '999999999999', '9999999999999999999', '3652059073', '3652059000', '2456001'])(
    'answers null for the unknown or out-of-range sequence %s without throwing',
    anchor => {
      expect(() => findJobByAnchor(EQUIPMENT[0], anchor)).not.toThrow();
      expect(findJobByAnchor(EQUIPMENT[0], anchor)).toBeNull();
    },
  );

  it('answers null for a rank past the 72 slots of a day and for a day past 9999-12-31', () => {
    const job = jobsForEquipmentDay(EQUIPMENT[0], DAYS[0])[0];
    expect(findJobByAnchor(EQUIPMENT[0], String(BigInt(job.anchor) + 1000n - BigInt(job.anchor) % 1000n + 73n))).toBeNull();
    const last = jobsForEquipmentDay(EQUIPMENT[0], '9999-12-31')[0];
    expect(findJobByAnchor(EQUIPMENT[0], last.anchor)).toBe(last);
    expect(findJobByAnchor(EQUIPMENT[0], String(BigInt(last.anchor) + 1000n))).toBeNull();
  });

  it.each(['1999-06-15', '2019-12-31', '2020-01-01', '0100-01-01', '9999-12-31'])('round-trips every anchor of %s', day => {
    const equipment = EQUIPMENT[0];
    const jobs = jobsForEquipmentDay(equipment, day);
    expect(jobs.every(job => /^[1-9][0-9]{0,12}$/.test(job.anchor))).toBe(true);
    for (const job of jobs) expect(findJobByAnchor(equipment, job.anchor)).toBe(job);
    expect(jobs[0].startedAt.startsWith(day)).toBe(true);
  });

  it('keeps the start time as the old time string', () => {
    for (const job of jobsForEquipmentDay(EQUIPMENT[0], DAYS[0])) {
      expect(job.startedAt).toMatch(/^2026-09-24T\d{2}:\d{2}:\d{2}$/);
    }
  });
});

/** Seconds between two `YYYY-MM-DDTHH:mm:ss` stamps. */
const secondsBetween = (from: string, to: string) => Math.round((parseDateTime(to, 'end').getTime() - parseDateTime(from, 'start').getTime()) / 1000);

describe('jobs on the last representable day keep exact intervals', () => {
  it.each(['9999-12-31', '2026-09-25'])('every segment of %s spans its duration and the job span matches its reported cycle', day => {
    for (const equipment of EQUIPMENT) {
      for (const job of jobsForEquipmentDay(equipment, day)) {
        let cursor = job.startedAt;
        for (const segment of job.segments) {
          expect(segment.start).toBe(cursor);
          // `durationMin` is stored at 0.1 min; the span is exact at that precision.
          expect(round1(secondsBetween(segment.start, segment.end) / 60)).toBe(segment.durationMin);
          cursor = segment.end;
        }
        // Segments cover the process time; the queue wait follows them up to the job end.
        expect(secondsBetween(job.startedAt, cursor) / 60).toBeCloseTo(job.cycleMinV3, 10);
        expect(secondsBetween(job.startedAt, job.end) / 60).toBeCloseTo(job.cycleMinV4, 10);
        expect(job.end <= '9999-12-31T23:59:59').toBe(true);
      }
    }
  });

  it('round-trips every anchor of the terminal day through findJobByAnchor', () => {
    for (const equipment of EQUIPMENT.slice(0, 6)) {
      const jobs = jobsForEquipmentDay(equipment, '9999-12-31');
      expect(jobs.length).toBeGreaterThan(0);
      for (const job of jobs) expect(findJobByAnchor(equipment, job.anchor)).toBe(job);
    }
  });

  it('leaves the anchor of a job dropped past the last instant missing instead of handing it to a later job', () => {
    // PHOTO0103 on 9999-12-31: rank 62 would end after 23:59:59 and is not emitted; rank 63 starts at 23:34:58 and ends in range.
    const equipment = EQUIPMENT.find(row => row.equipmentId === 'PHOTO0103');
    if (!equipment) throw new Error('PHOTO0103 missing from the mock inventory');
    expect(findJobByAnchor(equipment, '3652058062')).toBeNull();
    expect(findJobByAnchor(equipment, '3652058063')?.startedAt).toBe('9999-12-31T23:34:58');
  });

  it('iterates a period that ends on the terminal day without throwing', () => {
    expect(() => jobsInPeriod(EQUIPMENT.slice(0, 2), '9999-12-31', '9999-12-31T23:59:59')).not.toThrow();
  });
});

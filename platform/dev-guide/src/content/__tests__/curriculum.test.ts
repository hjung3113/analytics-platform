import { describe, expect, it } from 'vitest';
import { findLesson, LESSONS, lessonId, PARTS } from '../curriculum';
import { PATTERN_CARDS, SETUP_STEPS, SYMPTOMS } from '../reference';

describe('curriculum', () => {
  it('numbers the 16 lessons 1…n in part order with stable ids', () => {
    expect(LESSONS.map(lesson => lesson.number)).toEqual(Array.from({ length: 16 }, (_, i) => i + 1));
    expect(LESSONS.map(lesson => lesson.id)).toEqual(LESSONS.map(lesson => lessonId(lesson.number)));
    expect(new Set(LESSONS.map(lesson => lesson.id)).size).toBe(LESSONS.length);
    const partOrder = PARTS.map(part => part.id);
    const seen = LESSONS.map(lesson => partOrder.indexOf(lesson.part));
    expect(seen.every(index => index >= 0)).toBe(true);
    expect([...seen].sort((a, b) => a - b)).toEqual(seen);
  });

  it('gives every part at least one lesson', () => {
    for (const part of PARTS) expect(LESSONS.some(lesson => lesson.part === part.id)).toBe(true);
  });

  it('finds a lesson by id and rejects anything else', () => {
    expect(findLesson('l08')?.number).toBe(8);
    expect(findLesson('l8')).toBeUndefined();
    expect(findLesson(undefined)).toBeUndefined();
  });

  it('points reference data only at lessons that exist', () => {
    const ids = new Set<string>(LESSONS.map(lesson => lesson.id));
    for (const item of [...SETUP_STEPS, ...PATTERN_CARDS, ...SYMPTOMS]) {
      if (item.lesson !== undefined) expect(ids.has(item.lesson)).toBe(true);
    }
  });

  it('keeps a ready lesson complete', () => {
    for (const lesson of LESSONS.filter(l => l.status === 'ready')) {
      expect(lesson.goals.length).toBeGreaterThan(0);
      expect(lesson.read.length).toBeGreaterThan(0);
      expect(lesson.body.length).toBeGreaterThan(0);
    }
  });
});

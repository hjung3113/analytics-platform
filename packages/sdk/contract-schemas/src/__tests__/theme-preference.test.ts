import {
  BUILT_IN_THEMES, THEME_CHART_MAX_BYTES, THEME_NAME_MAX, builtInOf, chooseBuiltInTheme, decodeThemePreference, parseThemePreference,
  selectedThemeCard, themeValueProblems, type OwnTheme,
} from '@ap/contracts';
import { describe, expect, it } from 'vitest';
import { PREFERENCE_VALUE_MAX_BYTES, jsonBytes, preferencesPatchSchema } from '../index.ts';

const accent = { base: '#2f6f8f', hover: '#255a75', soft: '#e6f0f4', row: '#dcebf1' };
const chart = { set: 'sample', series: ['#112233'], later: { kept: [1, null, true] } };
const own = { version: 1, name: 'Sample teal', from: 'violet', accent, chart } satisfies OwnTheme;

describe('built-in themes (#4639)', () => {
  it('have a base and an accent each, and no two share the pair', () => {
    const pairs = Object.values(BUILT_IN_THEMES).map(({ base, accent }) => `${base}/${accent}`);
    expect(pairs).toEqual(['light/blue', 'light/violet', 'light/green']);
    expect(new Set(pairs).size).toBe(pairs.length);
  });
});

describe('reading a stored theme (#4639)', () => {
  it.each(['blue', 'violet', 'green', { version: 1, from: 'green' }, { version: 1, from: 'blue', chart }, own])('returns %j itself, unread parts included', value => {
    expect(parseThemePreference(value)).toBe(value);
    expect(decodeThemePreference(JSON.stringify(value))).toEqual(value);
  });

  it('keeps a part a later version added, and only the check for a person\'s own file names it', () => {
    const later = { ...own, follow: 'system' };
    expect(parseThemePreference(later)).toBe(later);
    expect(themeValueProblems(later)).toEqual(['unknown_key']);
    expect(themeValueProblems({ ...own, accent: { ...accent, label: '#000000' } })).toEqual(['unknown_key']);
  });

  it.each([
    ['a later name', 'dark-violet', ['from']],
    ['an inherited property name', 'constructor', ['from']],
    ['a higher version', { ...own, version: 2 }, ['version']],
    ['no version', { from: 'blue' }, ['version']],
    ['nothing', null, ['not_a_theme']],
    ['a list', [own], ['not_a_theme']],
    ['a later name in an own theme', { ...own, from: 'dark-violet' }, ['from']],
    ['a missing accent part', { ...own, accent: { base: '#2f6f8f' } }, ['color']],
    ['a short hex', { ...own, accent: { ...accent, base: '#267' } }, ['color']],
    ['a CSS value', { ...own, accent: { ...accent, soft: 'var(--surface-card)' } }, ['color']],
    ['an empty name', { ...own, name: ' ' }, ['name']],
    ['a long name', { ...own, name: 'x'.repeat(THEME_NAME_MAX + 1) }, ['name']],
    ['a name the database cannot hold', { ...own, name: 'a\u0000' }, ['name']],
    ['a chart part that is no object', { ...own, chart: 'sample' }, ['chart']],
    ['a chart part the database cannot hold', { ...own, chart: { a: ['\ud800'] } }, ['chart']],
  ])('does not show %s', (_, value, problems) => {
    expect(parseThemePreference(value)).toBeUndefined();
    expect(themeValueProblems(value)).toEqual(problems);
  });

  it.each([null, '', '{', 'violet', '"dark-violet"'])('reads browser text %j as no usable theme without throwing', text => {
    expect(decodeThemePreference(text)).toBeUndefined();
  });

  it('takes a chart part up to its limit, which leaves the whole theme inside one preference', () => {
    const full = (extra: number) => ({ ...own, chart: { x: 'y'.repeat(THEME_CHART_MAX_BYTES - 8 + extra) } });
    expect(jsonBytes(full(0).chart)).toBe(THEME_CHART_MAX_BYTES);
    expect(themeValueProblems(full(0))).toEqual([]);
    expect(themeValueProblems(full(1))).toEqual(['chart']);
    expect(jsonBytes(full(0))).toBeLessThan(PREFERENCE_VALUE_MAX_BYTES);
    expect(preferencesPatchSchema.safeParse({ set: { theme: full(0) } }).success).toBe(true);
    let deep: unknown = 1;
    for (let i = 0; i < 24; i++) deep = [deep];
    expect(themeValueProblems({ ...own, chart: { deep } })).toEqual(['chart']);
    expect(themeValueProblems({ ...own, chart: { deep: (deep as unknown[])[0] } })).toEqual([]);
    expect(preferencesPatchSchema.safeParse({ set: { theme: { ...own, chart: { deep: (deep as unknown[])[0] } } } }).success).toBe(true);
  });
});

describe('choosing a built-in card (#4639)', () => {
  it('replaces the built-in name, drops the own accent with its name and keeps the chart part', () => {
    expect(chooseBuiltInTheme(own, 'green')).toEqual({ version: 1, from: 'green', chart });
    expect(own.accent).toBe(accent);
  });
  it.each([['a name', 'violet'], ['an own accent alone', { version: 1, name: 'n', from: 'violet', accent }], ['nothing', undefined], ['a later name', 'dark-violet'], ['a higher version', { ...own, version: 2 }]])('stores the plain name after %s', (_, stored) => {
    expect(chooseBuiltInTheme(stored, 'green')).toBe('green');
  });
  it('selects the own card only for an own accent', () => {
    expect(selectedThemeCard(own)).toBe('own');
    expect(selectedThemeCard({ version: 1, from: 'green', chart })).toBe('green');
    expect(selectedThemeCard('violet')).toBe('violet');
    expect(builtInOf(own)).toBe('violet');
  });
});

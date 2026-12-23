import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BUILT_IN_THEMES, type BuiltInTheme, type OwnTheme } from '@ap/contracts';
import postcss from 'postcss';
import { describe, expect, it } from 'vitest';
import { checkTheme } from '../index';
import { TINTED_SURFACES, labelColor, tokenValue, type Rgb } from '../themeColors';
import { THEME_COLOR_FALLBACK } from '../tokens.generated';

const rgb = (value: string) => (value.match(/\d+/g) ?? []).map(Number) as unknown as Rgb;
const hex = (value: string) => `#${rgb(value).map(channel => channel.toString(16).padStart(2, '0')).join('')}`;
const block = (name: string) => {
  const values: Record<string, string> = {};
  postcss.parse(readFileSync(join(process.cwd(), 'src/styles/themes.css'), 'utf8')).walkRules(`:root[data-theme="${name}"]`, rule => { rule.walkDecls(decl => { values[decl.prop] = decl.value; }); });
  return values;
};
const colors = (name: BuiltInTheme) => {
  const values = block(name);
  const read = (variable: string, token: keyof typeof THEME_COLOR_FALLBACK) => values[variable] ?? THEME_COLOR_FALLBACK[token];
  return {
    base: read('--color-neon-lime', 'accent-primary'), hover: read('--accent-primary-hover', 'accent-primary-hover'),
    soft: read('--accent-primary-soft', 'accent-primary-soft'), row: read('--surface-row-selected', 'surface-row-selected'),
    label: read('--accent-primary-label', 'accent-primary-label'),
  };
};
const accent = { base: '#2f6f8f', hover: '#255a75', soft: '#e6f0f4', row: '#dcebf1' };
const own = (change: Partial<typeof accent> = {}, from: BuiltInTheme = 'blue'): OwnTheme => ({ version: 1, from, accent: { ...accent, ...change } });
const names = Object.keys(BUILT_IN_THEMES) as BuiltInTheme[];

describe('the check of a person\'s own theme (#4639)', () => {
  it.each(names)('accepts the colours of the built-in %s', name => {
    const { base, hover, soft, row } = colors(name);
    const theme = own({ base: hex(base), hover: hex(hover), soft: hex(soft), row: hex(row) }, name);
    expect(checkTheme(theme)).toEqual({ ok: true, theme });
    expect(checkTheme(name)).toEqual({ ok: true, theme: name });
  });

  it('returns an accepted theme as it is, chart part included', () => {
    const theme = { ...own(), name: 'Sample', chart: { set: 'sample' } };
    const result = checkTheme(theme);
    expect(result.ok && result.theme).toBe(theme);
  });

  it.each([
    ['white text on the colour', { base: '#5fa8d3' }, 'text_on_base'],
    ['white text on the hover', { hover: '#5fa8d3' }, 'text_on_hover'],
    ['the colour on its soft fill', { soft: '#9fb8c4' }, 'base_on_soft'],
    ['the colour on the selected row', { row: '#9fb8c4' }, 'base_on_row'],
    ['a colour near success', { base: '#10734a' }, 'near_success'],
    ['a colour near warning', { base: '#8e5500' }, 'near_warning'],
    ['a colour near danger', { base: '#b2202b' }, 'near_danger'],
    ['a colour near information', { base: '#0573b9' }, 'near_information'],
  ])('refuses %s', (_, change, problem) => {
    const result = checkTheme(own(change));
    expect(result).toEqual({ ok: false, problems: expect.arrayContaining([problem]) });
  });

  it('names the form problem and judges no colour of a value it cannot read', () => {
    expect(checkTheme({ ...own(), extra: 1 })).toEqual({ ok: false, problems: ['unknown_key'] });
    expect(checkTheme({ ...own(), version: 2 })).toEqual({ ok: false, problems: ['version'] });
    expect(checkTheme(own({ base: 'red' }))).toEqual({ ok: false, problems: ['color'] });
    expect(checkTheme('dark-violet')).toEqual({ ok: false, problems: ['from'] });
  });
});

describe('the derived label colour (#4639)', () => {
  it.each(names)('gives the built-in %s the label its block holds', name => {
    const { base, row, label } = colors(name);
    expect(labelColor(rgb(base), rgb(row), BUILT_IN_THEMES[name].base)).toEqual(rgb(label));
  });

  it('darkens the violet accent to #584ec0 and leaves blue and green alone', () => {
    expect(hex(tokenValue(labelColor([99, 91, 206], [240, 239, 251], 'light')))).toBe('#584ec0');
    expect(colors('blue').label).toBe(colors('blue').base);
    expect(colors('green').label).toBe(colors('green').base);
  });

  it('works on the surfaces of the default theme', () => {
    const surfaces = (['surface-canvas', 'surface-card', 'surface-row-hover'] as const).map(token => rgb(THEME_COLOR_FALLBACK[token]));
    expect(TINTED_SURFACES.light).toEqual(surfaces);
  });
});

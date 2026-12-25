import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BUILT_IN_THEMES, type BuiltInTheme, type OwnTheme } from '@ap/contracts';
import postcss from 'postcss';
import { describe, expect, it } from 'vitest';
import { checkTheme } from '../index';
import { LABEL_TINT, SURFACES, contrast, labelColor, labelGrounds, tokenValue, type Rgb } from '../themeColors';
import { THEME_COLOR_FALLBACK } from '../tokens.generated';

const rgb = (value: string) => (value.match(/\d+/g) ?? []).map(Number) as unknown as Rgb;
const hex = (value: string) => `#${rgb(value).map(channel => channel.toString(16).padStart(2, '0')).join('')}`;
const block = (name: string) => {
  const values: Record<string, string> = {};
  postcss.parse(readFileSync(join(process.cwd(), 'src/styles/themes.css'), 'utf8')).walkRules(rule => { if (rule.selectors.includes(`:root[data-theme="${name}"]`)) rule.walkDecls(decl => { values[decl.prop] = decl.value; }); });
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
    ['ordinary text on the selected row', { row: '#000000' }, 'text_on_row'],
    ['a label that no surface lets read', { base: '#006cf9', hover: '#333333', soft: '#ffffff', row: '#000000' }, 'label_unreadable'],
    ['a label on a dark soft fill', { base: '#006cf9', soft: '#000000' }, 'label_unreadable'],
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
    const { base, soft, row, label } = colors(name);
    expect(labelColor(rgb(base), rgb(soft), rgb(row), BUILT_IN_THEMES[name].base)).toEqual({ color: rgb(label), reads: true });
  });

  it('darkens the violet accent to #584ec0 and leaves blue and green alone', () => {
    expect(hex(tokenValue(labelColor([99, 91, 206], [240, 239, 251], [240, 239, 251], 'light').color))).toBe('#584ec0');
    expect(colors('blue').label).toBe(colors('blue').base);
    expect(colors('green').label).toBe(colors('green').base);
  });

  it('works on the surfaces of the default theme', () => {
    const surfaces = (['surface-canvas', 'surface-card', 'surface-sunken', 'surface-row-hover', 'surface-sunken-in-card'] as const).map(token => rgb(THEME_COLOR_FALLBACK[token]));
    expect(new Set(surfaces.map(String))).toEqual(new Set(SURFACES.light.map(String)));
  });

  it.each<[string, typeof accent]>([['the sample', accent], ...names.map((name): [string, typeof accent] => { const { base, hover, soft, row } = colors(name); return [name, { base: hex(base), hover: hex(hover), soft: hex(soft), row: hex(row) }]; }),
    ['a pale row', { ...accent, row: '#ffffff', soft: '#ffffff' }]])('reads on the soft fill, the selected row and a 10-16% tint of every surface for %s', (_, own_) => {
    expect(checkTheme(own(own_)).ok).toBe(true);
    const [base, soft, row] = [own_.base, own_.soft, own_.row].map(value => [1, 3, 5].map(i => Number.parseInt(value.slice(i, i + 2), 16)) as unknown as Rgb) as [Rgb, Rgb, Rgb];
    const { color } = labelColor(base, soft, row, 'light');
    const page = (['surface-canvas', 'surface-card', 'surface-sunken', 'surface-row-hover'] as const).map(token => rgb(THEME_COLOR_FALLBACK[token]));
    const tint = (ground: Rgb, share: number) => ground.map((channel, i) => Math.round((base[i] ?? 0) * share + channel * (1 - share))) as unknown as Rgb;
    const grounds = [soft, row, ...[...page, row].flatMap(ground => [0.1, 0.13, LABEL_TINT].map(share => tint(ground, share)))];
    for (const ground of grounds) expect(contrast(color, ground), String(ground)).toBeGreaterThanOrEqual(4.5);
    expect(labelGrounds(base, soft, row, 'light').length).toBeGreaterThanOrEqual(page.length + 3);
  });
});

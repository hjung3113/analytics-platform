/** #4639: places that break under another accent or a dark base read a role, and the default blue keeps every value. */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compile } from '@tailwindcss/node';
import postcss from 'postcss';
import { describe, expect, it } from 'vitest';
import { STATUS_BADGE_FILL } from '../../components/StatusBadge';
import baseline from './default-theme-colors.baseline.json';

const SDK = fileURLToPath(new URL('../../../../', import.meta.url));

function declarations(file: string, selector = ':root'): Map<string, string> {
  const values = new Map<string, string>();
  postcss.parse(readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')).walkRules(rule => {
    if (rule.selector === selector) rule.walkDecls(/^--/, decl => { values.set(decl.prop, decl.value.trim()); });
  });
  return values;
}

const blue = new Map([...declarations('tokens.css'), ...declarations('semantic.css'), ...declarations('platform-tokens.css')]);
const violet = new Map([...blue, ...declarations('themes.css', ':root[data-theme="violet"]')]);
/** A second hue with the same shape as a `themes.css` block; no green theme ships yet. */
const green = new Map([...blue, ['--color-neon-lime', '11 79 88'], ['--accent-primary-hover', '8 62 69'], ['--accent-primary-soft', '225 238 240'], ['--surface-row-selected', '216 234 237']]);
const THEMES = { blue, violet, green };

function resolve(props: Map<string, string>, name: string): string {
  const value = props.get(name);
  if (value === undefined) throw new Error(`Missing token: ${name}`);
  return substitute(props, value);
}
/** Replaces each `var()`; a fallback (`var(--a, var(--b))`) counts only when the first name has no value. */
function substitute(props: Map<string, string>, value: string): string {
  return value.replace(/var\((--[\w-]+)(?:,\s*(var\(--[\w-]+\)))?\)/g, (_, name: string, fallback?: string) => (
    fallback && !props.has(name) ? substitute(props, fallback) : resolve(props, name)));
}
/** The `--color-*` utility mappings in the `@theme` blocks of one stylesheet. */
function colourMappings(file: string): Map<string, string> {
  const mappings = new Map<string, string>();
  postcss.parse(readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')).walkAtRules('theme', theme => {
    theme.walkDecls(/^--color-/, decl => { mappings.set(decl.prop, decl.value.trim()); });
  });
  return mappings;
}
const rgb = (props: Map<string, string>, name: string) => resolve(props, name).split(' ').map(Number);
const blend = (top: number[], under: number[], alpha: number) => top.map((channel, i) => Math.round(channel * alpha + (under[i] ?? 0) * (1 - alpha)));
function luminance(color: number[]): number {
  const [r = 0, g = 0, b = 0] = color.map(channel => {
    const s = channel / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return r * 0.2126 + g * 0.7152 + b * 0.0722;
}
function contrast(a: number[], b: number[]): number {
  const [low = 0, high = 0] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return (high + 0.05) / (low + 0.05);
}

/** Every line of shipped SDK source, as `package/src/file:line` and its text. */
const sources = readdirSync(SDK).map(name => join(name, 'src')).filter(dir => existsSync(join(SDK, dir)))
  .flatMap(dir => readdirSync(join(SDK, dir), { recursive: true, encoding: 'utf8' }).map(file => join(dir, file).split(sep).join('/')))
  .filter(file => /\.tsx?$/.test(file) && !/\/(?:__tests__|__fixtures__)\/|\.test\.|\.generated\./.test(file))
  .map(file => ({ file, lines: readFileSync(join(SDK, file), 'utf8').split('\n') }));
const filesMatching = (test: (line: string) => boolean) => sources.filter(({ lines }) => lines.some(test)).map(({ file }) => file).sort();

describe('the default blue keeps its values', () => {
  it('resolves every colour recorded before the roles were added to the same value', () => {
    const now = Object.fromEntries(Object.keys(baseline).map(name => [name, resolve(blue, `--${name}`)]));
    expect(Object.keys(baseline).length).toBe(186);
    expect(now).toEqual(baseline);
  });

  it('gives each new role the value its places painted before', () => {
    expect(resolve(blue, '--accent-primary-label')).toBe(resolve(blue, '--accent-primary'));
    expect(resolve(blue, '--accent-info-soft')).toBe(baseline['accent-primary-soft']);
    expect(resolve(blue, '--border-default-fallback')).toBe('229 231 235'); // #e5e7eb
    expect(resolve(blue, '--text-placeholder')).toBe('156 163 175'); // #9ca3af
    expect(resolve(blue, '--scrim-modal')).toBe('rgb(0 0 0 / 0.8)');
    expect(resolve(blue, '--scrim-palette')).toBe('rgb(20 40 160 / 0.16)');
    expect(resolve(blue, '--stale-tint-blend')).toBe('multiply');
    expect(resolve(blue, '--skeleton-pulse-brightness')).toBe('0.94');
    expect(resolve(blue, '--stand-in-brightness')).toBe('0.95');
  });
});

describe('every colour utility has a value in the default theme', () => {
  const shared = new Map([...colourMappings('theme.css'), ...colourMappings('compat.css')]);
  // Each entry resolves against only the token files it loads: the shared recipe has no platform-tokens.css.
  const entries = [
    { entry: 'shared', mappings: shared, props: new Map([...declarations('tokens.css'), ...declarations('semantic.css')]) },
    { entry: 'combined', mappings: new Map([...shared, ...colourMappings('index.css')]), props: blue },
  ];

  it.each(entries)('resolves every mapping of the $entry entry', ({ mappings, props }) => {
    const unresolved = [...mappings].flatMap(([name, value]) => {
      try {
        const colour = substitute(props, value);
        return /^(?:transparent|rgb\(\d+ \d+ \d+(?: \/ [\d.]+)?\))$/.test(colour) ? [] : [`${name}: ${colour}`];
      } catch (error) {
        return [`${name}: ${(error as Error).message}`];
      }
    });
    expect(mappings.has('--color-accent-primary')).toBe(true);
    expect(unresolved).toEqual([]);
  });
});

/** #4669: a consumer that imports the stylesheets one by one (FO ADR-0058) gets the colours the combined entry gives. */
describe('the separate imports paint every colour utility of this package', () => {
  const separate = ["@import 'tailwindcss';", "@import './src/styles/tokens.css' layer(base);", "@import './src/styles/semantic.css' layer(base);", "@import './src/styles/theme.css';", "@import './src/styles/compat.css';", "@import './src/styles/sources.css';"];
  const combined = ["@import 'tailwindcss';", "@import './src/styles/index.css';"];
  const separateProps = new Map([...declarations('tokens.css'), ...declarations('semantic.css')]);

  /** What each class declares, with token values filled in; a class that declares only the loading-frame values paints nothing. */
  async function painted(imports: string[], props: Map<string, string>, names: string[]): Promise<Record<string, string[]>> {
    const compiler = await compile(imports.join('\n'), { base: join(SDK, 'ui'), onDependency: () => {} });
    const found: Record<string, string[]> = Object.fromEntries(names.map(name => [name, []]));
    postcss.parse(compiler.build(names)).walkRules(rule => {
      const name = /^\.((?:\\.|[\w-])+)/.exec(rule.selector)?.[1]?.replace(/\\(.)/g, '$1');
      if (!name || !found[name]) return;
      rule.walkDecls(decl => {
        if (decl.prop.startsWith('--ap-query-loading-')) return;
        let value = decl.value;
        try { value = substitute(props, value); } catch (error) { value += ` (${(error as Error).message})`; }
        found[name]?.push(`${decl.prop}: ${value}`);
      });
    });
    return found;
  }

  it.each(Object.entries(STATUS_BADGE_FILL))('fills the %s badge', async (_, fill) => {
    const { [fill]: declared } = await painted(separate, separateProps, [fill]);
    expect(declared).toEqual([expect.stringMatching(/^background-color: rgb\(\d+ \d+ \d+\)$/)]);
  });

  /** Words in the source that have the shape of a colour utility but are not one. Closed: an unused entry fails too. */
  const NOT_A_UTILITY = {
    'border-box': 'a CSS box-sizing value in a measurement',
    'border-color': 'a CSS property name in a transition list',
    'text-decoration-color': 'a CSS property name in a transition list',
  };

  it('gives every colour utility the value of the combined entry', async () => {
    const utility = /(?<![\w-])(?:bg|text|border(?:-[xytrblse])?|ring(?:-offset)?|inset-ring|outline|fill|stroke|from|via|to|divide|decoration|caret|accent|placeholder|(?:inset-|drop-|text-)?shadow)-(?:[a-z][\w-]*|\[[^\]\s]+\])(?:\/\d+)?(?![\w-])/g;
    const code = sources.filter(({ file }) => file.startsWith('ui/src/')).map(({ lines }) => lines.join('\n').replace(/\/\*[\s\S]*?\*\/|(?<![:'"])\/\/.*/g, '')).join('\n');
    const names = [...new Set(code.match(utility))].sort();
    const [alone, together] = [await painted(separate, separateProps, names), await painted(combined, blue, names)];

    expect(names).toEqual(expect.arrayContaining(Object.values(STATUS_BADGE_FILL)));
    expect.soft(names.filter(name => alone[name]?.length === 0)).toEqual(Object.keys(NOT_A_UTILITY));
    expect.soft(alone).toEqual(together);
  });
});

describe('accent text on an accent tint', () => {
  const surfaces = ['--surface-canvas', '--surface-card', '--surface-sunken', '--surface-row-hover', '--surface-row-selected'];
  const cases = (['blue', 'violet'] as const).flatMap(theme => surfaces.flatMap(surface => [0.10, 0.12, 0.15, 0.16].map(alpha => ({ theme, surface, alpha }))));

  it.each(cases)('reads at 4.5:1 in $theme on a $alpha tint over $surface', ({ theme, surface, alpha }) => {
    const props = THEMES[theme];
    const tint = blend(rgb(props, '--accent-primary'), rgb(props, surface), alpha);
    expect(contrast(rgb(props, '--accent-primary-label'), tint)).toBeGreaterThanOrEqual(4.5);
  });

  it.each(['blue', 'violet'] as const)('reads at 4.5:1 in %s on the opaque soft accent', theme => {
    expect(contrast(rgb(THEMES[theme], '--accent-primary-label'), rgb(THEMES[theme], '--accent-primary-soft'))).toBeGreaterThanOrEqual(4.5);
  });

  it('uses the label role at every SDK place, except the listed ones', () => {
    const tint = /(?<![\w:-])bg-accent-primary(?:-soft(?!\/)|\/\d+)(?![\w-])/;
    const plainLabel = /(?<![\w:-])text-accent-primary(?![\w/-])/;
    // Not changed by #4639: the shell frame and the workspace picker belong to other work, and the matrix tone is undecided.
    expect(filesMatching(line => tint.test(line) && plainLabel.test(line))).toEqual([
      'components/src/matrix/tones.ts',
      'components/src/workspace/PanelPicker.tsx',
      'shell/src/frame/AppRail.tsx',
      'shell/src/frame/SystemSwitcher.tsx',
    ]);
  });
});

describe('fixed colours and effects', () => {
  it('has no fixed black or white utility in SDK source', () => {
    expect(filesMatching(line => /(?<![\w-])(?:text|bg|border|ring|fill|stroke)-(?:white|black)(?![\w-])/.test(line))).toEqual([]);
  });

  it('has no effect with a fixed blend mode or brightness in SDK source', () => {
    expect(filesMatching(line => /(?<![\w-])(?:mix-blend-(?:multiply|screen|darken|lighten)|brightness-\d+)(?![\w-])/.test(line))).toEqual([]);
    const compat = readFileSync(new URL('../compat.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(compat).not.toMatch(/brightness\([\d.]/);
    expect(compat).not.toMatch(/#[\da-f]{3,8}\b/i);
  });

  it('takes the shadcn foregrounds on accent and danger fills from the on-accent text role', () => {
    expect(blue.get('--primary-foreground')).toBe('var(--text-on-accent)');
    expect(blue.get('--destructive-foreground')).toBe('var(--text-on-accent)');
  });

  it('draws the focus shadow from the card surface and the focus ring as valid colours', () => {
    expect(blue.get('--shadow-focus')).toBe('0 0 0 2px rgb(var(--surface-card)), 0 0 0 4px rgb(var(--focus-ring))');
    expect(resolve(violet, '--shadow-focus')).toBe('0 0 0 2px rgb(255 255 255), 0 0 0 4px rgb(99 91 206)');
  });
});

describe('roles that do not follow the accent', () => {
  it.each(Object.entries(THEMES))('keeps the info fill and its label under %s', (_, props) => {
    expect(resolve(props, '--accent-info-soft')).toBe('228 232 246');
    expect(contrast(rgb(props, '--text-info-label'), rgb(props, '--accent-info-soft'))).toBeGreaterThanOrEqual(4.5);
  });

  it.each(Object.entries(THEMES))('keeps the chart selection line blue under %s (#4648)', (_, props) => {
    expect(resolve(props, '--chart-selection-outline')).toBe('20 40 160');
  });
});

describe('charts stay apart from the interface roles', () => {
  it('links only the listed chart tokens to an interface role', () => {
    const links = [...blue].filter(([name, value]) => /^--(?:chart|cat)-/.test(name) && /var\(--(?!chart-|cat-)/.test(value));
    expect(Object.fromEntries(links)).toEqual({
      '--chart-status-good': 'var(--accent-success)',
      '--chart-status-warn': 'var(--accent-warn)',
      '--chart-status-critical': 'var(--accent-danger)',
      '--chart-median-on-fill': 'var(--surface-card)',
    });
  });

  it('reads an added role in chart source only for the information category', () => {
    const added = /accent-primary-label|accent-info-soft|text-placeholder|border-default-fallback|scrim-(?:modal|palette)|stale-tint-blend|skeleton-pulse-brightness|stand-in-brightness/;
    const readers = sources.filter(({ file }) => file.startsWith('components/src/chart/')).flatMap(({ file, lines }) => lines.filter(line => added.test(line)).map(line => `${file}: ${line.trim()}`));
    expect(readers).toEqual(["components/src/chart/heatmapCategories.ts: info: { fill: fromClass('bg-accent-info-soft'), text: fromClass('text-text-info-label') },"]);
  });
});

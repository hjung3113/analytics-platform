/** #4648: an element with `data-theme-scope` shows that theme whatever the root shows. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import postcss, { type Rule } from 'postcss';
import { afterEach, describe, expect, it } from 'vitest';
import { applyTheme, themeVariables } from '../index';

type ThemePreference = Parameters<typeof themeVariables>[0];
type OwnTheme = Exclude<ThemePreference, string>;

const read = (file: string) => postcss.parse(readFileSync(join(process.cwd(), 'src/styles', file), 'utf8'));
/** The token files in the order of `styles/index.css`. */
const rules: Rule[] = [];
for (const file of ['tokens.css', 'semantic.css', 'platform-tokens.css', 'themes.css']) read(file).walkRules(rule => { rules.push(rule); });

const specificity = (selector: string) => (selector.match(/:root|\[/g) ?? []).length;
type Values = Map<string, string>;

/** The winning declaration of every token on one element, inline values last, with each `var()` filled where it is declared. */
function computed(element: HTMLElement, inherited: Values = new Map()): Values {
  const own = new Map<string, { value: string; weight: number }>();
  for (const rule of rules) {
    const weight = Math.max(-1, ...rule.selectors.filter(selector => element.matches(selector)).map(specificity));
    if (weight < 0) continue;
    rule.walkDecls(/^--/, decl => { if ((own.get(decl.prop)?.weight ?? -1) <= weight) own.set(decl.prop, { value: decl.value.trim(), weight }); });
  }
  for (const name of Array.from(element.style)) own.set(name, { value: element.style.getPropertyValue(name), weight: Infinity });
  const resolve = (name: string): string => {
    const declared = own.get(name)?.value;
    if (declared === undefined) return inherited.get(name) ?? `missing ${name}`;
    return declared.replace(/var\((--[\w-]+)\)/g, (_, next: string) => resolve(next));
  };
  return new Map([...inherited.keys(), ...own.keys()].map(name => [name, resolve(name)]));
}

const accent = { base: '#2f6f8f', hover: '#255a75', soft: '#e6f0f4', row: '#dcebf1' };
const own: OwnTheme = { version: 1, from: 'green', accent };
const other: OwnTheme = { version: 1, from: 'violet', accent: { base: '#8a3f12', hover: '#6f310c', soft: '#faeee6', row: '#f6e4d8' } };
const THEMES: Record<string, ThemePreference> = { blue: 'blue', violet: 'violet', green: 'green', 'an own accent': own };
const ROOTS: Record<string, ThemePreference> = { ...THEMES, 'another own accent': other };

const root = document.documentElement;
function scoped(theme: ThemePreference): HTMLElement {
  const element = document.createElement('div');
  element.dataset.themeScope = typeof theme === 'string' ? theme : theme.from;
  for (const [name, value] of Object.entries(themeVariables(theme))) element.style.setProperty(name, value);
  document.body.append(element);
  return element;
}
/** What the root itself resolves to while it shows the theme. */
function onRoot(theme: ThemePreference): Values {
  applyTheme(theme);
  return computed(root);
}
afterEach(() => { applyTheme('blue'); applyTheme(undefined); document.body.replaceChildren(); });

const pairs = Object.keys(THEMES).flatMap(theme => Object.keys(ROOTS).filter(shown => shown !== theme).map(shown => ({ theme, shown })));

describe('a theme on one element (#4648)', () => {
  it.each(pairs)('gives $theme the value of every token on a root that shows $shown', ({ theme, shown }) => {
    const wanted = onRoot(THEMES[theme]!);
    const around = onRoot(ROOTS[shown]!);
    expect(Object.fromEntries(computed(scoped(THEMES[theme]!), around))).toEqual(Object.fromEntries(wanted));
    // The theme must really differ there, and an alias of the accent with it.
    expect(around.get('--color-neon-lime')).not.toBe(wanted.get('--color-neon-lime'));
    expect(around.get('--text-link')).not.toBe(wanted.get('--text-link'));
  });

  it('gives a built-in theme no variable of its own', () => {
    for (const name of ['blue', 'violet', 'green'] as const) expect(themeVariables(name)).toEqual({});
    expect(themeVariables({ version: 1, from: 'violet', chart: { set: 'sample' } })).toEqual({});
  });
});

describe('the selectors of the token files (#4648)', () => {
  it('match the scope attribute beside the root in every rule', () => {
    const lists = rules.map(rule => rule.selectors);
    expect(lists.length).toBeGreaterThanOrEqual(5);
    for (const selectors of lists) {
      const name = /^:root\[data-theme="([\w-]+)"\]$/.exec(selectors[0] ?? '')?.[1];
      expect(selectors).toEqual(name ? [`:root[data-theme="${name}"]`, `[data-theme-scope="${name}"]`] : [':root', '[data-theme-scope]']);
    }
  });
});

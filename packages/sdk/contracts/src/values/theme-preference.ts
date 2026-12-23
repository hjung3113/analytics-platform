import { PREFERENCE_VALUE_MAX_BYTES } from '../adapter/service-ports.js';
import { isRecord } from '../guards.js';
import type { JsonValue } from '../links/saved-view.js';
import { isWellFormedText } from '../well-formed-text.js';

/**
 * The finished themes a person can choose. Ask for `base` or `accent`, never compare names: a later theme may be a new pair of the two
 * (`dark-violet`), and `blue` is the light base with the blue accent. No two names share a pair.
 */
export const BUILT_IN_THEMES = {
  blue: { base: 'light', accent: 'blue' },
  violet: { base: 'light', accent: 'violet' },
  green: { base: 'light', accent: 'green' },
} as const;
export type BuiltInTheme = keyof typeof BUILT_IN_THEMES;
export const DEFAULT_THEME = 'blue' satisfies BuiltInTheme;

/** An own accent colour, each as `#rrggbb`: the colour itself, its hover, the soft fill and the selected row. The label colour is derived from them, never stored. */
export type ThemeAccent = { base: string; hover: string; soft: string; row: string };

/**
 * A theme of the person's own on top of a built-in one; a part that is missing takes the values of `from`. This object is stored as it is
 * and is also the exported file. An added optional part keeps version 1; the version rises only when an existing key changes meaning.
 */
export type OwnTheme = {
  version: 1;
  /** The name of the own accent colour. */
  name?: string;
  from: BuiltInTheme;
  accent?: ThemeAccent;
  /** Chart colours of a later version: kept on save and export, not read here. */
  chart?: { [key: string]: JsonValue };
};
export type ThemePreference = BuiltInTheme | OwnTheme;

/** The choice of a browser without an account; the first import may carry it to an account. */
export const THEME_PREFERENCE_STORAGE_KEY = 'platform:theme';
export const THEME_NAME_MAX = 40;
/**
 * UTF-8 bytes of the unread `chart` part. A colour for every one of the ~190 colour roles takes about 8 KiB, so 16 KiB leaves twice that,
 * and a whole theme stays far below the 64 KiB the server allows for one preference.
 */
export const THEME_CHART_MAX_BYTES = 16_384;
/** Below the 32 levels the server allows, with the levels around the part taken off. */
const CHART_MAX_DEPTH = 24;

export const THEME_ACCENT_KEYS = ['base', 'hover', 'soft', 'row'] as const satisfies readonly (keyof ThemeAccent)[];
const THEME_KEYS = ['version', 'name', 'from', 'accent', 'chart'] as const satisfies readonly (keyof OwnTheme)[];

/** Why a value is not a theme this version can use. `unknown_key` alone does not stop reading a stored value. */
export type ThemeValueProblem = 'not_a_theme' | 'version' | 'unknown_key' | 'from' | 'name' | 'color' | 'chart';

export function isBuiltInTheme(value: unknown): value is BuiltInTheme {
  return typeof value === 'string' && Object.hasOwn(BUILT_IN_THEMES, value);
}

const hasOnly = (value: Record<string, unknown>, keys: readonly string[]) => Object.keys(value).every(key => keys.includes(key));
const isColor = (value: unknown) => typeof value === 'string' && /^#[\da-f]{6}$/i.test(value);
const isAccent = (value: unknown) => isRecord(value) && THEME_ACCENT_KEYS.every(key => isColor(value[key]));

function isStorableJson(value: unknown, depth: number): boolean {
  if (value === null || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value === 'string') return isWellFormedText(value);
  if (typeof value !== 'object' || depth === 0) return false;
  return Object.entries(value).every(([key, child]) => isWellFormedText(key) && isStorableJson(child, depth - 1));
}
const fits = (value: unknown, depth: number, bytes: number) => isStorableJson(value, depth) && new TextEncoder().encode(JSON.stringify(value)).length <= bytes;
const isChart = (value: unknown) => isRecord(value) && fits(value, CHART_MAX_DEPTH, THEME_CHART_MAX_BYTES);

/** Every problem with the form of a value; colours are not judged here (`checkTheme` in `@ap/ui/theme` does that for a person's own). */
export function themeValueProblems(value: unknown): ThemeValueProblem[] {
  if (isBuiltInTheme(value)) return [];
  if (typeof value === 'string') return ['from'];
  if (!isRecord(value)) return ['not_a_theme'];
  // Another version may give every other key another meaning.
  if (value.version !== 1) return ['version'];
  const { name, from, accent, chart } = value;
  const problems: ThemeValueProblem[] = [];
  if (!hasOnly(value, THEME_KEYS) || (isRecord(accent) && !hasOnly(accent, THEME_ACCENT_KEYS))) problems.push('unknown_key');
  if (!isBuiltInTheme(from)) problems.push('from');
  if (name !== undefined && (typeof name !== 'string' || name.trim() === '' || name.length > THEME_NAME_MAX || !isWellFormedText(name))) problems.push('name');
  if (accent !== undefined && !isAccent(accent)) problems.push('color');
  if (chart !== undefined && !isChart(chart)) problems.push('chart');
  return problems;
}

/**
 * The stored value itself when this version can show it, else `undefined`: a broken value, the name of a later theme or a higher version.
 * The caller then shows the default and leaves the stored value alone until the person chooses again. A part added later is ignored, not lost.
 */
export function parseThemePreference(value: unknown): ThemePreference | undefined {
  return themeValueProblems(value).every(problem => problem === 'unknown_key') ? value as ThemePreference : undefined;
}

/**
 * Whether the server can store the whole theme, parts this version does not read included (ADR-0098 limits: text, levels, bytes). Reading a
 * theme does not need it; carrying one from the browser to an account does, because the server refuses an import as a whole.
 */
export function isStorableTheme(theme: ThemePreference): boolean {
  // 32 levels with the value itself and its innermost scalar.
  return fits(theme, 31, PREFERENCE_VALUE_MAX_BYTES);
}

/** Reads the JSON text of a theme, as browser storage and an exported file hold it. */
export function decodeThemePreference(text: string | null): ThemePreference | undefined {
  if (text === null) return undefined;
  try {
    return parseThemePreference(JSON.parse(text));
  } catch {
    return undefined;
  }
}

/** The built-in theme whose values fill the parts an own theme leaves out. */
export function builtInOf(theme: ThemePreference): BuiltInTheme {
  return typeof theme === 'string' ? theme : theme.from;
}

/** The card shown as selected: `own` only with an own accent, so a theme with other chart colours alone is still its built-in card. */
export function selectedThemeCard(theme: ThemePreference): BuiltInTheme | 'own' {
  return typeof theme !== 'string' && theme.accent ? 'own' : builtInOf(theme);
}

/** The value to store when a person picks a built-in card: the own accent and its name go, the chart colours stay. Pass the stored value as it is. */
export function chooseBuiltInTheme(stored: unknown, choice: BuiltInTheme): ThemePreference {
  const current = parseThemePreference(stored);
  return typeof current === 'object' && current.chart ? { version: 1, from: choice, chart: current.chart } : choice;
}

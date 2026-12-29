import {
  BUILT_IN_THEMES, DEFAULT_THEME, THEME_PREFERENCE_STORAGE_KEY, builtInOf, decodeThemePreference, isRecord, parseThemePreference,
  type BuiltInTheme, type ThemeAccent, type ThemePreference,
} from '@ap/contracts';
import { readLocalStorage, writeLocalStorage } from '../utils/storage.js';
import { labelColor, rgbOf, tokenValue } from './themeColors.js';

/**
 * The last theme shown in this browser and the user it belonged to, for the first paint alone. It has a key of its own because the choice
 * under `platform:theme` may be imported to an account, and this one can be the previous person's.
 */
export const THEME_COPY_STORAGE_KEY = 'platform:theme-last';
/** Marks a theme this module put on the root, so that "no choice" never removes a `data-theme` the app set itself. */
const CHOSEN = 'data-theme-chosen';
/** The hosts mounted on this document, each as the function that shows its theme again. The marker is one per document, so they share it. */
const hosts: (() => void)[] = [];

/** Every variable a block of themes.css sets, with an own accent's value for it. */
const OWN_VALUES = {
  '--color-neon-lime': accent => tokenValue(rgbOf(accent.base)),
  '--accent-primary-hover': accent => tokenValue(rgbOf(accent.hover)),
  '--accent-primary-soft': accent => tokenValue(rgbOf(accent.soft)),
  '--accent-primary-label': (accent, from) => tokenValue(labelColor(rgbOf(accent.base), rgbOf(accent.soft), rgbOf(accent.row), BUILT_IN_THEMES[from].base).color),
  '--surface-row-selected': accent => tokenValue(rgbOf(accent.row)),
  '--border-selected': () => 'var(--accent-primary)',
} satisfies Record<`--${string}`, (accent: ThemeAccent, from: BuiltInTheme) => string>;

/**
 * The variables an own accent sets on the element that shows the theme, and none for a built-in theme. For the root `applyTheme` sets them;
 * any other element takes them as its style, beside `data-theme-scope={builtInOf(theme)}`, and shows the theme whatever the root shows (#4648).
 */
export function themeVariables(theme: ThemePreference): Partial<Record<keyof typeof OWN_VALUES, string>> {
  const accent = typeof theme === 'object' ? theme.accent : undefined;
  if (!accent) return {};
  return Object.fromEntries(Object.entries(OWN_VALUES).map(([variable, valueOf]) => [variable, valueOf(accent, builtInOf(theme))]));
}

/**
 * Shows a theme on the document root; `undefined` means nobody chose one. A built-in theme is the attribute alone and the default is no
 * attribute. An own accent sets its values first and writes the attribute last, even when its name stays, because redrawing follows the
 * attribute (`useThemeRevision`): one edit is one redraw. The theme already shown is left alone, so a repeated answer redraws nothing.
 */
export function applyTheme(theme: ThemePreference | undefined): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  if (theme === undefined && !root.hasAttribute(CHOSEN)) return;
  const name = theme === undefined ? DEFAULT_THEME : builtInOf(theme);
  const own = theme === undefined ? {} : themeVariables(theme);
  const attribute = Object.keys(own).length > 0 || name !== DEFAULT_THEME ? name : null;
  const values = (Object.keys(OWN_VALUES) as (keyof typeof OWN_VALUES)[]).map(variable => [variable, own[variable] ?? ''] as const);
  if (root.getAttribute('data-theme') === attribute && values.every(([variable, value]) => root.style.getPropertyValue(variable) === value)) return;
  for (const [variable, value] of values) {
    if (value) root.style.setProperty(variable, value);
    else root.style.removeProperty(variable);
  }
  root.toggleAttribute(CHOSEN, attribute !== null);
  if (attribute === null) root.removeAttribute('data-theme');
  else root.setAttribute('data-theme', attribute);
}

/** Registers a mounted host. The returned function takes it off: another host shows its theme then, and the last one takes the theme off the root. */
export function hostTheme(show: () => void): () => void {
  hosts.push(show);
  return () => {
    hosts.splice(hosts.indexOf(show), 1);
    const next = hosts.at(-1);
    if (next) next();
    else applyTheme(undefined);
  };
}

export function readBrowserTheme(): ThemePreference | undefined {
  return readLocalStorage(THEME_PREFERENCE_STORAGE_KEY, decodeThemePreference, undefined);
}

/** Saves and shows the choice of a browser without an account (with one, set the `theme` preference instead). */
export function setBrowserTheme(theme: ThemePreference, userId: string): void {
  writeLocalStorage(THEME_PREFERENCE_STORAGE_KEY, JSON.stringify(theme));
  rememberTheme(userId, theme);
  applyTheme(theme);
}

/** Keeps what the next first paint needs, or forgets it when nobody chose a theme. */
export function rememberTheme(userId: string, theme: ThemePreference | undefined): void {
  const shown = typeof theme === 'object' ? (theme.accent ? { version: theme.version, from: theme.from, accent: theme.accent } : theme.from) : theme;
  writeLocalStorage(THEME_COPY_STORAGE_KEY, shown === undefined ? null : JSON.stringify({ user: userId, theme: shown }));
}

/** The remembered theme, for one user when given; `undefined` for another person's, a broken or a missing one. */
export function readRememberedTheme(userId?: string): ThemePreference | undefined {
  return readLocalStorage(THEME_COPY_STORAGE_KEY, raw => {
    const copy: unknown = raw === null ? null : JSON.parse(raw);
    return isRecord(copy) && typeof copy.user === 'string' && copy.user !== '' && (userId === undefined || copy.user === userId) ? parseThemePreference(copy.theme) : undefined;
  }, undefined);
}

import { builtInOf, parseThemePreference, PREFERENCE_VALUE_MAX_BYTES, selectedThemeCard, type OwnTheme, type Text, type ThemePreference } from '@ap/contracts';
import { checkTheme } from '@ap/ui/theme';
import { FILE_TOO_LARGE, FILE_UNREADABLE, PROBLEMS, T } from './text';

/** The name shown in the import preview and in save-failure notices: an explicit file name first, else the card's name. */
export function themeName(theme: ThemePreference): string | Text {
  if (typeof theme === 'object' && theme.name !== undefined) return theme.name;
  const card = selectedThemeCard(theme);
  return T[card === 'own' ? 'ownName' : card];
}

/** The chart colours of a theme; an empty part holds none. */
export const chartOf = (theme: unknown): OwnTheme['chart'] => {
  const known = parseThemePreference(theme);
  return typeof known === 'object' && known.chart && Object.keys(known.chart).length > 0 ? known.chart : undefined;
};

/** An exported file is always the object form, a built-in theme too, so one kind of file goes in and out. Indented only while an import still takes that size. */
export function themeFileText(theme: ThemePreference): string {
  const file: OwnTheme = typeof theme === 'string' ? { version: 1, from: theme } : theme;
  const text = JSON.stringify(file, null, 2);
  return new TextEncoder().encode(text).length > PREFERENCE_VALUE_MAX_BYTES ? JSON.stringify(file) : text;
}

export type ThemeFileRead = { ok: true; theme: ThemePreference } | { ok: false; reasons: readonly Text[] };

/** Nothing here changes a setting. A file over the size of one stored preference is refused before its text is read. */
export async function readThemeFile(file: Blob): Promise<ThemeFileRead> {
  if (file.size > PREFERENCE_VALUE_MAX_BYTES) return { ok: false, reasons: [FILE_TOO_LARGE] };
  let text: string;
  try { text = await file.text(); } catch { return { ok: false, reasons: [FILE_UNREADABLE] }; }
  let value: unknown;
  try { value = JSON.parse(text); } catch { return { ok: false, reasons: [PROBLEMS.not_a_theme] }; }
  const check = checkTheme(value);
  return check.ok ? check : { ok: false, reasons: check.problems.map(problem => PROBLEMS[problem]) };
}

/**
 * The value «적용» stores. A file without chart colours keeps the stored ones: they are not on screen yet, so the person could not see that
 * the import took them away. A file with chart colours brings its own.
 */
export function importedTheme(file: ThemePreference, stored: unknown): ThemePreference {
  const from = builtInOf(file);
  const { accent, name } = typeof file === 'string' ? {} as Partial<OwnTheme> : file;
  const chart = chartOf(file) ?? chartOf(stored);
  if (!accent && !chart && name === undefined) return from;
  return { version: 1, ...(name !== undefined && { name }), from, ...(accent && { accent }), ...(chart && { chart }) };
}

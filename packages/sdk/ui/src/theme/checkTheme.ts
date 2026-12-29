import { BUILT_IN_THEMES, THEME_ACCENT_KEYS, themeValueProblems, type ThemePreference, type ThemeValueProblem } from '@ap/contracts';
import { TEXT_CONTRAST, colorDistance, contrast, labelColor, rgbOf, type Rgb } from './themeColors.js';
import { THEME_COLOR_FALLBACK, type ThemeColorToken } from './tokens.generated.js';

/**
 * OKLab distance an own accent keeps from every status fill. White text and 4.5:1 already refuse anything within 0.12 of success and 0.15
 * of information, so the limit has to be above that to act on all four; every built-in accent is 0.20 or more away.
 */
export const THEME_STATUS_DISTANCE = 0.17;

type ColorVariable = `--${ThemeColorToken}`;

const STATUS_FILLS = {
  near_success: '--accent-success',
  near_warning: '--accent-warn',
  near_danger: '--accent-danger',
  near_information: '--accent-info',
} as const satisfies Record<string, ColorVariable>;

export type ThemeProblem = ThemeValueProblem | 'text_on_base' | 'text_on_hover' | 'base_on_soft' | 'base_on_row' | 'text_on_row' | 'label_unreadable' | keyof typeof STATUS_FILLS;
export type ThemeCheck = { ok: true; theme: ThemePreference } | { ok: false; problems: ThemeProblem[] };

function defaultColor(variable: ColorVariable): Rgb {
  const [r = 0, g = 0, b = 0] = (THEME_COLOR_FALLBACK[variable.slice(2) as ThemeColorToken].match(/\d+/g) ?? []).map(Number);
  return [r, g, b];
}

/**
 * Judges a theme a person made, from the colour picker or an imported file: the form with no unknown key, then the colours. The problems are
 * codes; the screen words them. The colours of every built-in theme pass. The label colour is derived; `label_unreadable` says that the fills leave no
 * readable one.
 */
export function checkTheme(value: unknown): ThemeCheck {
  const form = themeValueProblems(value);
  if (form.length > 0) return { ok: false, problems: form };
  const theme = value as ThemePreference;
  if (typeof theme === 'string' || !theme.accent) return { ok: true, theme };
  const { accent } = theme;
  const [base, hover, soft, row] = THEME_ACCENT_KEYS.map(key => rgbOf(accent[key])) as [Rgb, Rgb, Rgb, Rgb];
  // Every built-in theme is light today and shares one on-accent text colour.
  const text = defaultColor('--text-on-accent');
  const pairs = { text_on_base: [text, base], text_on_hover: [text, hover], base_on_soft: [base, soft], base_on_row: [base, row] } as const;
  const problems: ThemeProblem[] = [];
  for (const [problem, [a, b]] of Object.entries(pairs) as [keyof typeof pairs, readonly [Rgb, Rgb]][]) if (contrast(a, b) < TEXT_CONTRAST) problems.push(problem);
  // The ordinary text of a selected row (DESIGN.md, allowed pairs).
  if (['--text-primary', '--text-secondary'].some(variable => contrast(defaultColor(variable as ColorVariable), row) < TEXT_CONTRAST)) problems.push('text_on_row');
  if (!labelColor(base, soft, row, BUILT_IN_THEMES[theme.from].base).reads) problems.push('label_unreadable');
  for (const [problem, fill] of Object.entries(STATUS_FILLS) as [keyof typeof STATUS_FILLS, ColorVariable][]) {
    if (colorDistance(base, defaultColor(fill)) < THEME_STATUS_DISTANCE) problems.push(problem);
  }
  return problems.length > 0 ? { ok: false, problems } : { ok: true, theme };
}

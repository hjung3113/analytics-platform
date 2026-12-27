import type { CSSProperties } from 'react';
import { Pipette } from 'lucide-react';
import { builtInOf, type ThemePreference } from '@ap/contracts';
import { themeVariables } from '@ap/ui/theme';

const SIDEBAR_LINES = [8, 30.5, 39.5];
const ROWS = [20, 28, 36];
const BARS = [['fill-chart-series-1', 17], ['fill-chart-series-2', 10.5], ['fill-chart-series-3', 14.3], ['fill-chart-series-4', 8.5], ['fill-chart-series-5', 12.2]] as const;

/** What an element needs to show `theme`, whatever theme the page has. */
export const themeScope = (theme: ThemePreference) => ({ 'data-theme-scope': builtInOf(theme), style: themeVariables(theme) as CSSProperties });

/** One screen of the app in plain shapes, in the theme it is given. A screen reader skips it: the name beside it says the same. */
export function MiniScreen({ theme }: { theme: ThemePreference }) {
  return <svg aria-hidden viewBox="0 0 120 72" {...themeScope(theme)} className="block w-full rounded-sm border border-border-control">
    <rect width="120" height="72" className="fill-surface-canvas" />
    <rect width="28" height="72" className="fill-surface-sidebar" /><rect x="28" width=".75" height="72" className="fill-border-chrome" />
    <rect x="3" y="16" width="22" height="9" rx="1.5" className="fill-surface-row-selected" /><rect x="3" y="17.5" width="1.5" height="6" className="fill-accent-primary" />
    <rect x="7" y="19.5" width="13" height="2" rx="1" className="fill-text-primary" />
    {SIDEBAR_LINES.map(y => <rect key={y} x="7" y={y} width="13" height="2" rx="1" className="fill-text-muted" />)}
    <rect x="34" y="7" width="22" height="3" rx="1.5" className="fill-text-primary" /><rect x="96" y="4.5" width="19" height="8" rx="2" className="fill-accent-primary" />
    <rect x="34" y="17" width="81" height="24" rx="2" className="fill-surface-card" /><rect x="34" y="25" width="81" height="8" className="fill-accent-primary-soft" />
    {ROWS.map(y => <g key={y} className={y === 28 ? 'fill-accent-primary' : 'fill-text-muted'}><rect x="38" y={y} width="26" height="2" rx="1" /><rect x="101" y={y} width="10" height="2" rx="1" /></g>)}
    <rect x="34" y="45" width="81" height="23" rx="2" className="fill-surface-card" />
    {BARS.map(([fill, height], at) => <rect key={fill} x={40 + at * 14.5} y={65.5 - height} width="10" height={height} className={fill} />)}
  </svg>;
}

/** Before an own colour was ever picked there is no theme to draw. */
export const NoColorYet = () => <span aria-hidden className="grid aspect-5/3 w-full place-items-center rounded-sm border border-dashed border-border-control text-text-secondary"><Pipette className="size-4" /></span>;

import type { ThemeColorToken } from '@ap/ui/theme';
import type { ChartStatus } from './chartStatus';
import type { HeatmapCell } from './heatmapOption';

// What every chart kind and `chartData` share. Keep it free of runtime imports: the kinds import it, `chartData` imports the kinds (#4470),
// and browser-free modules such as `sankeyModel` reach it.
export type ChartRow = { groupLabel?: string; status?: ChartStatus; reading?: HeatmapCell['reading']; categoryLabel?: string; key: string; label: string; value: number | null; x?: string; y?: string; share?: number; color?: ThemeColorToken; drill?: () => void; markSelectable?: boolean };
export function chartDiagnostic(message: string) { if (process.env.NODE_ENV !== 'production') console.error(`AnalysisChart: ${message}`); }
export function unique<T extends { id: string }>(items: T[]): T[] {
  const seen = new Set<string>();
  return items.filter(item => {
    if (seen.has(item.id)) { chartDiagnostic('duplicate ID dropped'); return false; }
    seen.add(item.id); return true;
  });
}

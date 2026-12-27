import type { DrillLevel, MenuMeta, Pair } from '@ap/contracts';
import type { Lang } from '../i18n';
import { drillGap } from './drillReset';

// Written inline at the use site, not behind a helper: bundlers replace `process.env.NODE_ENV` statically, but Vite 8
// (rolldown) does not fold a helper call across modules, so only an inline comparison drops the warning from production
// (#2951, #3028). The local declaration types it for every package that compiles kernel sources without Node types (menus,
// shell); it emits nothing.
declare const process: { env: { NODE_ENV?: string } };

const warned = new Set<string>();

function warnFallback(level: DrillLevel, value: string, reason: 'returned an empty string' | 'threw'): void {
  if (process.env.NODE_ENV === 'production') return;
  const key = `${level.key}\u0000${value}`;
  if (warned.has(key)) return;
  warned.add(key);
  console.warn(`[@ap/kernel] DrillLevel "${level.key}" valueLabel ${reason} for value "${value}"; showing the raw value.`);
}

export function drillValueLabel(level: DrillLevel, value: string | null, lang: Lang): { valueLabel?: string } {
  if (value === null || !level.valueLabel) return {};
  try {
    const label = level.valueLabel(value, lang);
    if (label) return { valueLabel: label };
    warnFallback(level, value, 'returned an empty string');
  } catch {
    // Keep the raw identifier visible if the menu cannot format it.
    warnFallback(level, value, 'threw');
  }
  return { valueLabel: value };
}

/** A step's value in words, with the basis it was opened by where that is not the default: `Pump · 일별`. */
export function drillStepText(level: DrillLevel | undefined, { value, valueLabel, basis }: { value: string; valueLabel?: string; basis?: string }, lang: Lang): string {
  const label = level?.bases?.find(({ id }) => id === basis)?.label;
  let by: string | undefined;
  // A basis the menu cannot name is left out, and the step keeps its value.
  try { by = typeof label === 'function' ? label(lang) : label; } catch { by = undefined; }
  return [valueLabel ?? value, by].filter(Boolean).join(' · ');
}

/** The name `drill.viewLabel` gives the view of `page`; none where the menu throws or gives a blank one. */
export function drillViewLabel(drill: MenuMeta['drill'], page: readonly Pair[], lang: Lang): string | undefined {
  try { const label = drill?.viewLabel?.(page, lang); return label?.trim() ? label : undefined; } catch { return undefined; }
}

/** The place `page` shows in its menu, in the words of «최근 본 화면»: its steps, then its view. Empty at the first step; null without `drill` or for a path with a gap. */
export function drillPlace(drill: MenuMeta['drill'], page: readonly Pair[], lang: Lang): string[] | null {
  if (!drill || drillGap(drill.levels, page)) return null;
  const valueOf = (key: string | undefined) => page.find(([name]) => name === key)?.[1];
  const steps = drill.levels.flatMap(level => {
    const value = valueOf(level.key);
    return value ? [drillStepText(level, { value, ...drillValueLabel(level, value, lang), basis: valueOf(level.basisKey) }, lang)] : [];
  });
  return [...steps, drillViewLabel(drill, page, lang) ?? []].flat();
}

/** The drill steps a page holds, in level order, for a query-history row (#2770): each level's label and its `valueLabel` name (raw value as fallback). */
export function drillHistorySummary(drill: MenuMeta['drill'], page: readonly Pair[], lang: Lang): { key: string; label: string; value: string }[] {
  const items: { key: string; label: string; value: string }[] = [];
  for (const level of drill?.levels ?? []) {
    const value = page.find(([key]) => key === level.key)?.[1];
    if (value) items.push({ key: level.key, label: level.label[lang], value: drillValueLabel(level, value, lang).valueLabel ?? value });
  }
  return items;
}

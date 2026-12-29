import { CUSTOM_GROUP_AXIS, formatPeriod, type Capability, ConditionPreset, ContextKey, EquipmentAxisDescriptor, GlobalContext } from '@ap/contracts';
import { CONTEXT_LABELS, formatText } from '@ap/kernel';
import { COMPONENTS_MESSAGES } from '../messages';
import type { PageFilterSummaryItem } from './PageFilterBar';

export type QuerySummaryOptions = {
  lang: 'ko' | 'en';
  axes?: readonly EquipmentAxisDescriptor[];
  context?: Record<ContextKey, Capability>;
  pageSummary?: readonly PageFilterSummaryItem[];
  /** Condition preset the summary is read in (ADR-0083); absent for a menu without presets. */
  preset?: SummaryPreset;
  /** Server reference year (`YYYY`, from `defaultRangeTo`) for setting `shortValue` on same-year closed periods. */
  currentYear?: string;
};
/** The preset page key, the declared presets and the one this summary shows (the draft's or the applied one). */
export type SummaryPreset = { key: string; presets: readonly ConditionPreset[]; id: string };
export type QuerySummaryItem = PageFilterSummaryItem & { contextKey: ContextKey; capability?: Capability; shortValue?: string };
/** Full values stay in DOM text; callers may wrap them but must not drop carried conditions. */
export function querySummaryItems(g: GlobalContext, options: QuerySummaryOptions): QuerySummaryItem[] {
  const { lang, axes = [], context, currentYear } = options;
  const items: QuerySummaryItem[] = [];
  const add = (key: ContextKey, value: string, label = CONTEXT_LABELS[key][lang], shortValue?: string) =>
    items.push({ key, contextKey: key, label, value, capability: context?.[key], ...(shortValue !== undefined && { shortValue }) });
  const ids = (values: readonly string[]) => values.length ? values.join(', ') : formatText(COMPONENTS_MESSAGES.filterExplicitEmpty, lang);
  if (g.from !== null || g.to !== null) {
    const sameYear = g.from !== null && g.to !== null && currentYear !== undefined && /^\d{4}$/.test(currentYear)
      && g.from.slice(0, 4) === currentYear && g.to.slice(0, 4) === currentYear;
    add('time', formatPeriod(g.from, g.to, lang), undefined, sameYear ? formatPeriod(g.from, g.to, lang, { short: true }) : undefined);
  }
  if (g.roomNames !== null) add('roomNames', ids(g.roomNames), formatText(COMPONENTS_MESSAGES.filterProcess, lang));
  if (g.lineNames !== null) add('line', ids(g.lineNames));
  if (g.prcGroups !== null) add('prcGroup', ids(g.prcGroups));
  if (g.condition) {
    const ordered = [...axes.map(a => a.id), ...Object.keys(g.condition).filter(id => !axes.some(a => a.id === id))];
    for (const id of ordered) if (g.condition[id]) items.push({ key: `condition:${id}`, contextKey: 'condition', label: axes.find(a => a.id === id)?.label[lang] ?? (id === CUSTOM_GROUP_AXIS ? formatText(COMPONENTS_MESSAGES.filterCustomGroup, lang) : id), value: ids(g.condition[id]), capability: context?.condition });
  }
  if (g.condition !== null || g.prcGroups !== null || g.membershipBasis !== null) {
    items.push({
      key: 'membershipBasis',
      contextKey: 'condition',
      label: formatText(COMPONENTS_MESSAGES.filterMembershipLabel, lang),
      value: formatText(g.membershipBasis === 'asOf' ? COMPONENTS_MESSAGES.filterMembershipAsOf : COMPONENTS_MESSAGES.filterMembershipCurrent, lang),
    });
  }
  if (g.selection !== null || !context || context.selection === 'apply') {
    add('selection', g.selection === null ? formatText(COMPONENTS_MESSAGES.filterAll, lang) : ids(g.selection), 'EquipmentID');
  }
  if (g.lotIds !== null) add('lot', ids(g.lotIds));
  if (g.ppid !== null) add('ppid', g.ppid);
  if (g.recipeIds !== null) add('recipe', ids(g.recipeIds), 'Recipe');
  if (g.metricId !== null || g.metricVersion !== null) add('metric', `${g.metricId ?? '—'} @ ${g.metricVersion ?? '—'}`);
  return items;
}
/** The preset input for a `ConditionPresetView` (Kernel `useConditionPreset()`): `draft` shows the draft preset, `applied` the applied one. */
export function summaryPreset(view: { key: string; presets: readonly ConditionPreset[]; activeId: string; appliedId: string } | null, which: 'draft' | 'applied'): SummaryPreset | undefined {
  return view ? { key: view.key, presets: view.presets, id: which === 'draft' ? view.activeId : view.appliedId } : undefined;
}
/** Equipment axes the preset leaves out of the request: the Condition's non-empty axes the preset's axes do not list. Custom groups apply under every preset (kernel §6.4). */
export function presetOutsideAxes(global: GlobalContext, preset: SummaryPreset): string[] {
  const axes = preset.presets.find(item => item.id === preset.id)?.axes ?? [];
  return Object.keys(global.condition ?? {}).filter(axis => axis !== CUSTOM_GROUP_AXIS && global.condition?.[axis]?.length && !axes.includes(axis));
}
/** The applied-query line: Context values, then the page values the menu declares in `pageSummary`. Consumer metadata includes effective defaults. */
export function formatQuerySummary(global: GlobalContext, options: QuerySummaryOptions): string {
  const { lang, preset } = options;
  const active = preset?.presets.find(item => item.id === preset.id);
  // Values the preset leaves out of the request are not part of the query this line describes; the QueryBar still lists them as carried.
  const outside = preset ? presetOutsideAxes(global, preset).map(axis => `condition:${axis}`) : [];
  const values = querySummaryItems(global, options).filter(item => !outside.includes(item.key)).map(item => {
    if (item.capability === 'reference') return formatText(COMPONENTS_MESSAGES.filterSummaryItemReference, lang, { label: item.label, value: item.value });
    if (item.capability === 'unsupported') return formatText(COMPONENTS_MESSAGES.filterSummaryItemUnsupported, lang, { label: item.label, value: item.value });
    return `${item.label} ${item.value}`;
  });
  const labels = new Map(options.pageSummary?.map(item => [item.key, item]));
  for (const item of labels.values()) values.push(`${item.label} ${item.value}`);
  if (preset && active) values.push(formatText(COMPONENTS_MESSAGES.filterConditionSet, lang, { name: active.label[lang] }));
  return values.join(' · ');
}

import { createContext, useCallback, useContext, useId, useLayoutEffect, useMemo, useState, type ReactNode } from 'react';
import { Inbox, TriangleAlert } from 'lucide-react';
import { focusPageFallback, OUTCOME_OPEN_CONDITIONS, StateMessage, useFocusContextEditor, usePanelPreview } from '@ap/components';
import { useI18n, useMessages, type Text } from '@ap/kernel';
import { Button } from '@ap/ui';
import { HW_TIME_PANEL_MESSAGES as P } from '../../messages';
import { excludedChecks, type FilterExclusion, type HwTimeFilter } from '../../shared/useHwTimeFilter';
import { hierarchyChoice, type HierarchyInput } from './stepped';

type PanelAction = { label: Text; run: () => void; focusFallback?: boolean };

function NoticeAction({ action }: { action: PanelAction }) {
  const { tx } = useI18n();
  if (usePanelPreview()) return null;
  return <Button type="button" variant="secondary" size="sm" onClick={event => {
    if (action.focusFallback) focusPageFallback(event.currentTarget);
    action.run();
  }}>{tx(action.label)}</Button>;
}

export function PanelNotice({ title, body, action, neutral = false }: {
  title: string; body?: string; action?: PanelAction; neutral?: boolean;
}) {
  const Icon = neutral ? Inbox : TriangleAlert;
  return <div className="min-w-0 break-keep wrap-anywhere">
    <StateMessage compact={!neutral} tone={neutral ? 'neutral' : 'warning'} icon={<Icon className="size-4 shrink-0" aria-hidden />}
      title={title} body={body} action={action && <NoticeAction action={action} />} />
  </div>;
}

export function EmptyPanelNotice() {
  const { t } = useI18n();
  const open = useFocusContextEditor();
  return <PanelNotice neutral title={t('stateEmpty')} body={t('stateEmptyBody')} action={{ label: OUTCOME_OPEN_CONDITIONS, run: open }} />;
}

export function ConditionsPanelNotice({ title }: { title: string }) {
  const open = useFocusContextEditor();
  return <PanelNotice title={title} action={{ label: OUTCOME_OPEN_CONDITIONS, run: open }} />;
}

const inputTitle = { type: P.needType, motion: P.needMotion, module: P.needModule };
export function PanelSelectionNotice({ next, alternateTrend, choose }: {
  next: HierarchyInput; alternateTrend?: boolean; choose?: (input: HierarchyInput) => void;
}) {
  const { tx } = useI18n();
  return <PanelNotice title={tx(inputTitle[next])} body={alternateTrend ? tx(P.alternateTrend) : undefined}
    action={choose && { label: hierarchyChoice[next], run: () => choose(next) }} />;
}

type Exclusions = readonly FilterExclusion[];
const exclusionKey = (exclusions: Exclusions) => JSON.stringify(exclusions);
const exclusionValues = (exclusions: Exclusions) => [...new Set(exclusions.flatMap(({ modules, motions }) => [...modules, ...motions]))].join(' · ');

export function filterExclusion(filter: Pick<HwTimeFilter, 'selectionFor'>, typeId: string, module: string | null, motion: string | null): Exclusions | undefined {
  const exclusion = excludedChecks(typeId, { modules: module ? [module] : [], motions: motion ? [motion] : [] }, filter.selectionFor(typeId));
  if (exclusion) return [exclusion];
}

type Group = { id: string; exclusions: Exclusions };
const FilterNotices = createContext<{
  groups: ReadonlyMap<string, Group>;
  shared: boolean;
  register: (id: string, exclusions: Exclusions) => () => void;
  action: (exclusions: Exclusions) => PanelAction;
} | null>(null);

export function FilteredPanelNotice({ exclusions }: { exclusions: Exclusions }) {
  const filterScope = useContext(FilterNotices);
  const scope = usePanelPreview() ? null : filterScope;
  const m = useMessages(P);
  const id = useId();
  const key = exclusionKey(exclusions);
  const register = scope?.register;
  useLayoutEffect(() => register?.(id, JSON.parse(key) as Exclusions), [id, key, register]);
  const group = scope?.groups.get(key);
  const title = m('filteredValues', { values: exclusionValues(exclusions) });
  if (scope?.shared && group) return <p aria-describedby={group.id} className="min-w-0 rounded-md bg-surface-sunken p-3 text-xs text-text-secondary break-keep wrap-anywhere">{title}</p>;
  return <PanelNotice title={title} action={scope?.action(exclusions)} />;
}

export function FilterNoticeScope({ filter, children }: { filter: HwTimeFilter; children: ReactNode }) {
  const m = useMessages(P);
  const [notices, setNotices] = useState<ReadonlyMap<string, Exclusions>>(() => new Map());
  const register = useCallback((id: string, exclusions: Exclusions) => {
    setNotices(current => new Map(current).set(id, exclusions));
    return () => setNotices(current => {
      const next = new Map(current);
      next.delete(id);
      return next;
    });
  }, []);
  const groups = useMemo(() => {
    const result = new Map<string, Group>();
    for (const [id, exclusions] of notices) {
      const key = exclusionKey(exclusions);
      if (!result.has(key)) result.set(key, { id: `${id}-filter-recovery`, exclusions });
    }
    return result;
  }, [notices]);
  const shared = notices.size > 1;
  const sharedGroups = shared ? [...groups.values()] : [];
  const action = (exclusions: Exclusions): PanelAction => ({
    label: P.showInFilter, focusFallback: true, run: () => filter.restoreExcluded(exclusions),
  });
  return <FilterNotices value={{ groups, shared, register, action }}>
    <div aria-live="polite" aria-atomic="true" className="sr-only">{sharedGroups.map(({ id, exclusions }) =>
      <p key={id}>{m('filteredValues', { values: exclusionValues(exclusions) })}</p>)}</div>
    {sharedGroups.map(({ id, exclusions }) =>
      <section key={id} id={id} aria-label={m('filtered')} role="group"
        className="flex flex-wrap items-center gap-2 rounded-md border border-border-control bg-accent-warn-soft px-3 py-1.5 text-xs text-text-warning-label break-keep">
        <TriangleAlert className="size-4 shrink-0" aria-hidden />
        <span className="font-semibold">{m('filtered')}</span>
        <p className="min-w-0 flex-1 wrap-anywhere">{m('filteredValues', { values: exclusionValues(exclusions) })}</p>
        <NoticeAction action={action(exclusions)} />
      </section>)}
    {children}
  </FilterNotices>;
}

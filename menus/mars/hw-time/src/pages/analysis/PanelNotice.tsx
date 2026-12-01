import { createContext, useCallback, useContext, useId, useLayoutEffect, useMemo, useState, type ReactNode } from 'react';
import { Inbox, TriangleAlert } from 'lucide-react';
import { focusPageFallback, OUTCOME_OPEN_CONDITIONS, StateMessage, useFocusContextEditor } from '@ap/components';
import { useI18n, useMessages, type Text } from '@ap/kernel';
import { Button } from '@ap/ui';
import { HW_TIME_PANEL_MESSAGES as P } from '../../messages';
import type { HwTimeFilter } from '../../shared/useHwTimeFilter';
import { hierarchyChoice, type HierarchyInput } from './stepped';

type PanelAction = { label: Text; run: () => void; focusFallback?: boolean };

function NoticeAction({ action }: { action: PanelAction }) {
  const { tx } = useI18n();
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

type FilterExclusion = { typeId: string; module: string | null; motion: string | null };
const exclusionKey = ({ typeId, module, motion }: FilterExclusion) => JSON.stringify([typeId, module, motion]);

export function filterExclusion(filter: Pick<HwTimeFilter, 'selectionFor'>, typeId: string, module: string | null, motion: string | null): FilterExclusion | undefined {
  const checks = filter.selectionFor(typeId);
  const hiddenModule = module && !checks.modules.includes(module) ? module : null;
  const hiddenMotion = motion && !checks.motions.includes(motion) ? motion : null;
  if (hiddenModule || hiddenMotion) return { typeId, module: hiddenModule, motion: hiddenMotion };
}

type Group = { id: string; exclusion: FilterExclusion };
const FilterNotices = createContext<{
  groups: ReadonlyMap<string, Group>;
  shared: boolean;
  register: (id: string, exclusion: FilterExclusion) => () => void;
  action: (exclusion: FilterExclusion) => PanelAction;
} | null>(null);

export function FilteredPanelNotice({ exclusion }: { exclusion: FilterExclusion }) {
  const scope = useContext(FilterNotices);
  const m = useMessages(P);
  const id = useId();
  const { typeId, module, motion } = exclusion;
  const register = scope?.register;
  useLayoutEffect(() => register?.(id, { typeId, module, motion }), [id, module, motion, register, typeId]);
  const group = scope?.groups.get(exclusionKey(exclusion));
  const title = m('filteredValues', { values: [module, motion].filter(Boolean).join(' · ') });
  if (scope?.shared && group) return <p aria-describedby={group.id} className="min-w-0 rounded-md bg-surface-sunken p-3 text-xs text-text-secondary break-keep wrap-anywhere">{title}</p>;
  return <PanelNotice title={title} action={scope?.action(exclusion)} />;
}

export function FilterNoticeScope({ filter, children }: { filter: HwTimeFilter; children: ReactNode }) {
  const m = useMessages(P);
  const [notices, setNotices] = useState<ReadonlyMap<string, FilterExclusion>>(() => new Map());
  const register = useCallback((id: string, exclusion: FilterExclusion) => {
    setNotices(current => new Map(current).set(id, exclusion));
    return () => setNotices(current => {
      const next = new Map(current);
      next.delete(id);
      return next;
    });
  }, []);
  const groups = useMemo(() => {
    const result = new Map<string, Group>();
    for (const [id, exclusion] of notices) {
      const key = exclusionKey(exclusion);
      if (!result.has(key)) result.set(key, { id: `${id}-filter-recovery`, exclusion });
    }
    return result;
  }, [notices]);
  const shared = notices.size > 1;
  const sharedGroups = shared ? [...groups.values()] : [];
  const action = ({ typeId, module, motion }: FilterExclusion): PanelAction => ({
    label: P.showInFilter, focusFallback: true, run: () => {
      const { modules, motions } = filter.selectionFor(typeId);
      filter.setTypeChecked(typeId, {
        ...(module && { modules: [...modules, module] }),
        ...(motion && { motions: [...motions, motion] }),
      });
    },
  });
  return <FilterNotices value={{ groups, shared, register, action }}>
    <div aria-live="polite" aria-atomic="true" className="sr-only">{sharedGroups.map(({ id, exclusion }) =>
      <p key={id}>{m('filteredValues', { values: [exclusion.module, exclusion.motion].filter(Boolean).join(' · ') })}</p>)}</div>
    {sharedGroups.map(({ id, exclusion }) =>
      <section key={id} id={id} aria-label={m('filtered')} role="group"
        className="flex flex-wrap items-center gap-2 rounded-md border border-border-control bg-accent-warn-soft px-3 py-1.5 text-xs text-text-warning-label break-keep">
        <TriangleAlert className="size-4 shrink-0" aria-hidden />
        <span className="font-semibold">{m('filtered')}</span>
        <p className="min-w-0 flex-1 wrap-anywhere">{m('filteredValues', { values: [exclusion.module, exclusion.motion].filter(Boolean).join(' · ') })}</p>
        <NoticeAction action={action(exclusion)} />
      </section>)}
    {children}
  </FilterNotices>;
}

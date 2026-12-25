import { createContext, useCallback, useContext, useId, useLayoutEffect, useState, type ReactNode } from 'react';
import { Inbox, TriangleAlert } from 'lucide-react';
import { focusPageFallback, OUTCOME_OPEN_CONDITIONS, StateMessage, useFocusContextEditor, usePanelPreview } from '@ap/components';
import { useI18n, useMessages, type Text } from '@ap/kernel';
import { Button } from '@ap/ui';
import { HW_TIME_PANEL_MESSAGES as P } from '../../messages';
import { excludedChecks, recoveryPlan, type FilterExclusion, type HwTimeFilter } from '../../shared/useHwTimeFilter';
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

export function filterExclusion(filter: Pick<HwTimeFilter, 'selectionFor'>, typeId: string, module: string | null, motion: string | null): Exclusions | undefined {
  const exclusion = excludedChecks(typeId, { modules: module ? [module] : [], motions: motion ? [motion] : [] }, filter.selectionFor(typeId));
  if (exclusion) return [exclusion];
}

const FilterNotices = createContext<{
  register: (id: string, exclusions: Exclusions) => () => void;
  /** `line`: the id of the shared line that says the same and does the same. */
  noticeOf: (exclusions: Exclusions) => { title: string; action: PanelAction; line?: string };
} | null>(null);

export function FilteredPanelNotice({ exclusions }: { exclusions: Exclusions }) {
  const scope = useContext(FilterNotices);
  const preview = usePanelPreview();
  const m = useMessages(P);
  const id = useId();
  const key = JSON.stringify(exclusions);
  const register = preview ? undefined : scope?.register;
  useLayoutEffect(() => register?.(id, JSON.parse(key) as Exclusions), [id, key, register]);
  // Outside the workspace the other checks are unknown, so the notice names what it was given.
  const notice = scope?.noticeOf(exclusions);
  const title = notice ? notice.title
    : m('uncheckedValues', { values: [...new Set(exclusions.flatMap(({ modules, motions }) => [...modules, ...motions]))].join(' · ') });
  const line = preview ? undefined : notice?.line;
  if (line) return <p aria-describedby={line} className="min-w-0 rounded-md bg-surface-sunken p-3 text-xs text-text-secondary break-keep wrap-anywhere">{title}</p>;
  return <PanelNotice title={title} action={preview ? undefined : notice?.action} />;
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
  const describe = (exclusions: Exclusions): { key: string; title: string; action: PanelAction } => {
    const plan = recoveryPlan(exclusions, filter);
    return {
      key: JSON.stringify(plan),
      title: plan.all ? m('uncheckedAll') : m('uncheckedValues', { values: plan.names.join(' · ') }),
      action: { label: plan.all ? P.showAll : P.showAgain, focusFallback: true, run: plan.all ? filter.checkAll : () => filter.restoreExcluded(plan.restores) },
    };
  };
  // One hidden panel keeps its own notice. From two on, panels with the same plan share a line; the same words for other checks do not.
  const lines = new Map<string, ReturnType<typeof describe> & { id: string }>();
  if (notices.size > 1) for (const [id, exclusions] of notices) {
    const notice = describe(exclusions);
    if (!lines.has(notice.key)) lines.set(notice.key, { ...notice, id: `${id}-filter-recovery` });
  }
  const shared = [...lines.values()];
  const noticeOf = (exclusions: Exclusions) => {
    const { key, title, action } = describe(exclusions);
    return { title, action, line: lines.get(key)?.id };
  };
  return <FilterNotices value={{ register, noticeOf }}>
    <div aria-live="polite" aria-atomic="true" className="sr-only">{shared.map(({ id, title }) => <p key={id}>{title}</p>)}</div>
    {shared.map(({ id, title, action }) =>
      <section key={id} id={id} aria-label={m('hiddenByChecks')} role="group"
        className="flex flex-wrap items-center gap-2 rounded-md border border-border-control bg-accent-warn-soft px-3 py-1.5 text-xs text-text-warning-label break-keep">
        <TriangleAlert className="size-4 shrink-0" aria-hidden />
        <span className="font-semibold">{m('hiddenByChecks')}</span>
        <p className="min-w-0 flex-1 wrap-anywhere">{title}</p>
        <NoticeAction action={action} />
      </section>)}
    {children}
  </FilterNotices>;
}

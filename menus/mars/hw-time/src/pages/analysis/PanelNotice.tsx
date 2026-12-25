import { createContext, useCallback, useContext, useId, useLayoutEffect, useState, type ReactNode } from 'react';
import { Inbox, TriangleAlert } from 'lucide-react';
import { focusPageFallback, OUTCOME_OPEN_CONDITIONS, StateMessage, useFocusContextEditor, usePanelPreview } from '@ap/components';
import { useI18n, useMessages, type Text } from '@ap/kernel';
import { Button } from '@ap/ui';
import { HW_TIME_PANEL_MESSAGES as P } from '../../messages';
import { everythingUnchecked, excludedChecks, uncheckedNames, type FilterExclusion, type HwTimeFilter } from '../../shared/useHwTimeFilter';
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
  /** The id of each shared line, by its sentence. */
  lines: ReadonlyMap<string, string>;
  register: (id: string, exclusions: Exclusions) => () => void;
  titleOf: (exclusions: Exclusions) => string;
  actionOf: (exclusions: Exclusions) => PanelAction;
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
  const title = scope ? scope.titleOf(exclusions)
    : m('uncheckedValues', { values: [...new Set(exclusions.flatMap(({ modules, motions }) => [...modules, ...motions]))].join(' · ') });
  const line = preview ? undefined : scope?.lines.get(title);
  if (line) return <p aria-describedby={line} className="min-w-0 rounded-md bg-surface-sunken p-3 text-xs text-text-secondary break-keep wrap-anywhere">{title}</p>;
  return <PanelNotice title={title} action={preview ? undefined : scope?.actionOf(exclusions)} />;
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
  const allOff = everythingUnchecked(filter);
  const titleOf = (exclusions: Exclusions) => allOff ? m('uncheckedAll') : m('uncheckedValues', { values: uncheckedNames(exclusions, filter).join(' · ') });
  const actionOf = (exclusions: Exclusions): PanelAction => allOff
    ? { label: P.showAll, focusFallback: true, run: filter.checkAll }
    : { label: P.showAgain, focusFallback: true, run: () => filter.restoreExcluded(exclusions) };
  // One hidden panel keeps its own notice. From two on, panels that say the same share a line, and its button brings back what any of them misses.
  const lines = new Map<string, { id: string; exclusions: Exclusions }>();
  if (notices.size > 1) for (const [id, exclusions] of notices) {
    const title = titleOf(exclusions);
    const line = lines.get(title);
    lines.set(title, { id: line?.id ?? `${id}-filter-recovery`, exclusions: [...line?.exclusions ?? [], ...exclusions] });
  }
  const shared = [...lines].map(([title, line]) => ({ title, ...line }));
  return <FilterNotices value={{ lines: new Map(shared.map(({ title, id }) => [title, id])), register, titleOf, actionOf }}>
    <div aria-live="polite" aria-atomic="true" className="sr-only">{shared.map(({ id, title }) => <p key={id}>{title}</p>)}</div>
    {shared.map(({ id, title, exclusions }) =>
      <section key={id} id={id} aria-label={m('hiddenByChecks')} role="group"
        className="flex flex-wrap items-center gap-2 rounded-md border border-border-control bg-accent-warn-soft px-3 py-1.5 text-xs text-text-warning-label break-keep">
        <TriangleAlert className="size-4 shrink-0" aria-hidden />
        <span className="font-semibold">{m('hiddenByChecks')}</span>
        <p className="min-w-0 flex-1 wrap-anywhere">{title}</p>
        <NoticeAction action={actionOf(exclusions)} />
      </section>)}
    {children}
  </FilterNotices>;
}

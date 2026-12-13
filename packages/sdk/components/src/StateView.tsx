import { AnalysisSectionContext } from './archetypes/AnalysisSectionContext';
import { useInQueryPanel, useInWorkspacePanel } from './workspace/panelContext';
import { useGroupedFailureNotice, useSharedOutcomeNotice } from './filters/OutcomeScope';
import { useQueryBarStatus, useRequestContextEditor } from './filters/QueryBarStatus';
import { useOutcomeRecovery } from './state/OutcomeActions';
import { QueryRefreshNotice } from './state/QueryRefreshNotice';
import { QueryPanel, type QueryPanelOptions } from './state/QueryPanel';
import { emptyCauses } from './state/emptyCause';
import { classifyOutcome, outcomeDiagnostic, outcomeIsBlocked, outcomePresentation, outcomeTone } from './state/outcomePresentation';
import { HelpCircle } from 'lucide-react';
import { useContext, useId, useState, type ReactNode } from 'react';
import { queryMissingSentence, type QueryState, useI18n, useMessages } from '@ap/kernel';
import { COMPONENTS_MESSAGES } from './messages';
import type { ApiResponse } from '@ap/contracts';
import { Button, cn, Skeleton } from '@ap/ui';

type WidgetStateProps = { grouped?: boolean; bannerId?: string; statusLabel?: string; outcomeKind?: ReturnType<typeof classifyOutcome>; widgetName?: string; hideWidgetName?: boolean };

type StateProps = { icon: ReactNode; title: string; body?: ReactNode; action?: ReactNode; tone?: 'neutral' | 'danger' | 'warning'; correlationId?: string; compact?: boolean; detail?: string;
  /** Keep the trace number inside the folded «기술 정보» instead of an inline caption: a successful empty result is not a failure (#3764 UX-02, 06 §19). */
  foldTrace?: boolean };

function ServerDetail({ detail, correlationId }: { detail?: string; correlationId?: string }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const panel = useId();
  if (!detail && !correlationId) return null;
  // Support detail is folded until the user opens it (#1940).
  return <span className="max-w-full text-tiny">
    <button type="button" aria-expanded={open} aria-controls={panel} onClick={() => setOpen(value => !value)} className="cursor-pointer underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-focus-ring">{t('technicalInfo')}</button>
    {open && <span id={panel} className="mt-1 block max-w-full break-all" role="note" aria-label={t('serverDetail')}>{correlationId && <span className="t-mono block">{t('correlationId')}: {correlationId}</span>}{detail}</span>}
  </span>;
}

export function StateMessage(props: StateProps) {
  const box = useStateMessageBox(props);
  return <div role={box.role} className={box.className}><StateMessageContent {...props} /></div>;
}

/**
 * Package-internal (not re-exported by `index.ts`): the role and classes of the `StateMessage` box, for a caller that
 * keeps its own live-region element mounted across states and moves focus to it (`AuditTimeline`'s denial, #3807).
 */
export function useStateMessageBox({ tone = 'neutral', compact }: Pick<StateProps, 'tone' | 'compact'>) {
  const panel = useInQueryPanel();
  const surface = { danger: 'border border-text-danger-label bg-accent-danger-soft text-text-secondary', warning: 'bg-accent-warn-soft text-text-warning-label', neutral: 'bg-surface-sunken text-text-secondary' }[tone];
  return {
    role: tone === 'danger' ? 'alert' as const : 'status' as const,
    className: cn('flex flex-col items-start gap-2', panel ? 'text-text-secondary' : ['rounded-md p-4', surface], compact ? 'p-3' : 'min-h-24'),
  };
}

/** Package-internal: what a `StateMessage` box holds — icon and title, body, actions and support detail (trace folded with `foldTrace`). */
export function StateMessageContent({ icon, title, body, action, tone = 'neutral', correlationId, detail, foldTrace }: StateProps) {
  const { t } = useI18n();
  return <>
    <div className={cn("flex items-center gap-2 font-semibold text-sm", tone === 'danger' && 'text-text-danger-label')}><span className={cn(tone === 'danger' ? 'text-text-danger' : tone === 'warning' && 'text-text-warning')}>{icon}</span>{title}</div>
    {body && <div className={cn("max-w-prose text-xs leading-4 break-keep", tone === 'danger' && 'text-text-secondary')}>{body}</div>}
    {(action || correlationId || detail) && <div className="flex flex-wrap items-center gap-3">
      {action}
      {correlationId && !foldTrace && <span className="t-mono text-tiny">{t('correlationId')}: {correlationId}</span>}
      <ServerDetail detail={detail} correlationId={foldTrace ? correlationId : undefined} />
    </div>}
  </>;
}

function GroupedStateMessage({ action, correlationId, detail, bannerId, statusLabel, outcomeKind, widgetName, hideWidgetName }: StateProps & WidgetStateProps) {
  const { t } = useI18n();
  const nameId = useId();
  const panel = useInQueryPanel();
  const failureNotice = useGroupedFailureNotice(outcomeKind, statusLabel);
  const notice = failureNotice ?? (statusLabel ? t('sharedOutcomeNoticeFor', { status: statusLabel }) : t('sharedOutcomeNotice'));
  return <div data-widget-state role="group" aria-labelledby={widgetName && !hideWidgetName ? nameId : undefined} aria-label={hideWidgetName ? widgetName : undefined} aria-describedby={bannerId} className={cn('min-w-0 p-3 text-text-secondary', !panel && 'rounded-md bg-surface-sunken')}>
    {widgetName && !hideWidgetName && <p id={nameId} className="mb-1.5 text-sm font-semibold">{widgetName}</p>}
    <p className="text-xs leading-4">{notice}</p>
    {(action || correlationId || detail) && <div className="mt-2 flex flex-wrap items-center gap-3">
      {action}
      <ServerDetail detail={detail} correlationId={correlationId} />
    </div>}
  </div>;
}

function OutcomeStateMessage({ grouped, bannerId, statusLabel, outcomeKind, widgetName, hideWidgetName, ...props }: StateProps & WidgetStateProps) {
  const nameId = useId();
  // Non-grouped compact states otherwise look identical to every sibling's error box; draw the same
  // name line the grouped path draws (UXA-3). Grouping decision and alert/status roles stay untouched.
  if (!grouped && widgetName) {
    return <div role="group" aria-labelledby={hideWidgetName ? undefined : nameId} aria-label={hideWidgetName ? widgetName : undefined} className="min-w-0">
      {!hideWidgetName && <p id={nameId} className="mb-1.5 text-sm font-semibold">{widgetName}</p>}
      <StateMessage {...props} />
    </div>;
  }
  return grouped ? <GroupedStateMessage {...props} bannerId={bannerId} statusLabel={statusLabel} outcomeKind={outcomeKind} widgetName={widgetName} hideWidgetName={hideWidgetName} /> : <StateMessage {...props} />;
}

export function LoadingBlock({ rows = 3, height = 96, className }: { rows?: number; height?: number; className?: string }) {
  const { t } = useI18n();
  // eslint-disable-next-line shadcn/no-inline-styles -- block height comes from the height prop at runtime
  return <div role="status" aria-busy className={cn('space-y-2', className)} style={{ minHeight: height }}>
    <span className="sr-only">{t('loading')}</span>
    {/* eslint-disable-next-line shadcn/no-inline-styles -- skeleton widths are per-row percentages computed at runtime */}
    {Array.from({ length: rows }, (_, i) => <Skeleton key={i} className="h-5" style={{ width: `${90 - i * 12}%` }} />)}
  </div>;
}

/** Whether the declared sentence can replace the standard empty card (06 §19). */
export function hasDeclaredEmptyText(response: ApiResponse<unknown> | null, emptyText?: string): emptyText is string {
  return !!emptyText && response?.outcome === 'empty' && emptyCauses(response).length === 0;
}

/** Maps the exclusive outcome to the §19 taxonomy. Only `ok` renders children. Package-internal (not re-exported by `index.ts`): QueryView and PlatformDataTable draw their outcome through it. */
export function OutcomeContent<T>({ response, onRetry, emptyAction, emptyText, emptyBody, compact, grouped, bannerId, widgetName, hideWidgetName, busy, current, title, body: ownBody, foldTrace, children }: {
  response: ApiResponse<T>; onRetry: () => void; emptyAction?: ReactNode; emptyText?: string; compact?: boolean; children: (data: T) => ReactNode; grouped?: boolean; bannerId?: string; widgetName?: string; hideWidgetName?: boolean;
  emptyBody?: string; busy?: boolean; current?: boolean;
  /** Package-internal: a caller that knows what was refused names it (the filter editor's «종류 목록을 볼 권한이 없습니다»); recovery stays the shared one. */
  title?: string; body?: ReactNode; foldTrace?: boolean;
}) {
  const i18n = useI18n();
  const { t } = i18n;
  const icon = 'size-4';
  const recovery = useOutcomeRecovery(response, onRetry, { busy, current: !outcomeIsBlocked(response) && current !== false, emptyAction });
  if (response.outcome === 'ok') return <>{children(response.data as T)}</>;
  const detail = outcomeDiagnostic(response);
  const state = outcomePresentation(response, i18n);
  if (state && hasDeclaredEmptyText(response, emptyText)) {
    const evidence = recovery.evidence && <p className={cn('break-words', emptyBody && 'mt-1')}>{recovery.evidence}</p>;
    return <OutcomeStateMessage widgetName={widgetName} hideWidgetName={hideWidgetName} compact={compact}
      icon={<state.Icon className={icon} aria-hidden />} title={emptyText}
      body={emptyBody ? <>{emptyBody}{evidence}</> : evidence} action={recovery.action} />;
  }
  if (!state) return <OutcomeStateMessage compact={compact} widgetName={widgetName} hideWidgetName={hideWidgetName}
    icon={<HelpCircle className={icon} aria-hidden />} title={t('stateUnknown')} body={t('stateUnknownBody')} detail={detail}
    correlationId={detail ? response.correlationId : undefined} />;
  const stateBody = ownBody === undefined ? state.body : ownBody;
  const body = recovery.evidence ? <>{stateBody}<p className="mt-1 break-words">{recovery.evidence}</p></> : stateBody;
  return <OutcomeStateMessage grouped={grouped} bannerId={bannerId} statusLabel={state.label} outcomeKind={classifyOutcome(response.outcome)}
    widgetName={widgetName} hideWidgetName={hideWidgetName} compact={compact}
    icon={<state.Icon className={icon} aria-hidden />} title={title ?? state.title} tone={outcomeTone(response)}
    body={body}
    action={grouped ? undefined : recovery.action} detail={detail} correlationId={response.correlationId} foldTrace={foldTrace ?? response.outcome === 'empty'} />;
}

/**
 * A non-ok answer's short name («0건», «조회 과대», «권한 없음», «시간 초과», or a failure's label) for a place with room for one phrase,
 * such as a summary line or a chip beside other controls; the full state stays where the read's data is shown. `null` for `ok` or no answer.
 */
export function useOutcomeLabel(response: ApiResponse<unknown> | null | undefined): string | null {
  const i18n = useI18n();
  if (!response || response.outcome === 'ok') return null;
  return outcomePresentation(response, i18n)?.label ?? null;
}

/** Standalone outcome API: it never registers with an OutcomeScope. QueryView and PlatformDataTable register their results and draw the grouped state through `OutcomeContent`. */
export function OutcomeView<T>({ response, onRetry, emptyAction, emptyText, compact, children }: {
  response: ApiResponse<T>; onRetry: () => void; emptyAction?: ReactNode; compact?: boolean; children: (data: T) => ReactNode;
  /** The read's own sentence for its zero rows (for example «새 공지가 없습니다.»). Omitted: the generic empty state. */
  emptyText?: string;
}) {
  return <OutcomeContent response={response} onRetry={onRetry} emptyAction={emptyAction} emptyText={emptyText} compact={compact}>{children}</OutcomeContent>;
}

/** Query boundary: first load → skeleton; same-Context refresh → keep data + label; otherwise outcome taxonomy. */
export function QueryView<T>({ query, children, skeletonRows, skeletonHeight, emptyAction, emptyText, compact, widgetName, hideWidgetName, fill, refreshNotice = 'visible', panel }: {
  query: QueryState<T>; children: (data: T, response: ApiResponse<T>, result: { stale: boolean }) => ReactNode; skeletonRows?: number; skeletonHeight?: number; emptyAction?: ReactNode; compact?: boolean; widgetName?: string; hideWidgetName?: boolean;
  /**
   * The read's own sentence for an answered zero-row result, for a read whose zero rows are a normal state rather than
   * a narrowed query (for example «새 공지가 없습니다.»). It replaces the generic title and body, drops the folded trace
   * and keeps the result out of a shared banner. A cause the source confirmed still wins. Omitted: the generic empty state.
   * A declared `panel` draws its zero rows itself and takes `panel.emptyNote` instead.
   */
  emptyText?: string;
  /** The wrapper takes the parent's height (`flex min-h-0 flex-1 flex-col`) so a `size="fill"` chart inside has a bounded parent, as it does in a workspace panel. */
  fill?: boolean;
  /** Hide a duplicate refresh notice while retaining the result's aria-busy state and stale tint. */
  refreshNotice?: 'visible' | 'hidden';
  /** Declares a panel with a stable plot, a state signal, and Data Trust across outcomes. */
  panel?: QueryPanelOptions<T>;
}) {
  const { t, lang } = useI18n();
  const analysisSection = useContext(AnalysisSectionContext);
  const chart = analysisSection?.kind === 'chart';
  // In a workspace panel the wrapper takes the panel's height so a `size="fill"` chart inside has a bounded parent.
  const inPanel = useInWorkspacePanel();
  const ownEmpty = !!emptyText && query.response?.outcome === 'empty';
  const { grouped, bannerId } = useSharedOutcomeNotice(panel || query.showingPrevious || ownEmpty ? null : query.response, query.refetch, widgetName, query.status);
  const barStatus = useQueryBarStatus();
  const m = useMessages(COMPONENTS_MESSAGES);
  const requestEditor = useRequestContextEditor();
  const stagedCondition = (key: string) => {
    if (key === 'time' && barStatus?.periodAwaitingApply) return 'period';
    if (key === 'required.anyContext' && barStatus?.targetAwaitingApply) return 'target';
  };
  const applyStatus = barStatus?.applyStatus;
  const hasStaged = query.missing.some(item => stagedCondition(item.key) !== undefined);
  const actionable = hasStaged || query.missing.some(item => barStatus?.conditionEditorKeys?.includes(item.key));
  const blockerInList = applyStatus?.kind === 'blocked' && query.missing.some(item => item.key === applyStatus.reasonKey && stagedCondition(item.key) === undefined);
  const idleReasons = (actionable || !barStatus || !query.missing.every(item => barStatus.reasonKeys.includes(item.key)))
    ? <ul>{query.missing.map(item => {
      const staged = stagedCondition(item.key);
      if (staged !== undefined) {
        if (applyStatus?.kind === 'blocked') return null;
        if (applyStatus?.kind === 'available') return <li key={item.key}>{staged === 'period' ? t('statePeriodAwaitingApply') : m('targetAwaitingApply')}</li>;
        return <li key={item.key}>{m(staged === 'period' ? 'periodStaged' : 'targetStaged')}</li>;
      }
      const canOpenEditor = barStatus?.conditionEditorKeys?.includes(item.key);
      const text = queryMissingSentence(lang, item.label);
      if (canOpenEditor) return <li key={item.key}><Button type="button" variant="outline" size="toolbar" onClick={event => requestEditor({ key: item.key, opener: event.currentTarget })}>{text}</Button></li>;
      return <li key={item.key}>{text}</li>;
    })}{hasStaged && !blockerInList && applyStatus?.kind === 'blocked' && <li>{applyStatus.reason}</li>}</ul> : t('stateIdleSeeQueryBar');
  const idle = <StateMessage icon={<HelpCircle className="size-4" aria-hidden />} title={t('stateIdle')}
    body={query.missing.length ? idleReasons : undefined} compact={compact} />;
  if (panel) return <QueryPanel panel={panel} query={query} emptyAction={emptyAction} refreshNotice={refreshNotice} fallback={notice => {
    if (!query.response) return idle;
    const response = query.response;
    return <OutcomeContent {...notice} response={response} onRetry={query.refetch} emptyAction={emptyAction} compact>{data => children(data, response, { stale: false })}</OutcomeContent>;
  }}>{children}</QueryPanel>;
  if (query.status === 'idle') return idle;
  if (!query.response) return <LoadingBlock rows={skeletonRows} height={skeletonHeight} className={cn('ap-query-view-loading', chart && 'row-span-2 pr-12')} />;
  const response = query.response;
  // A kept result of other params is not "the same context": say so (ADR-0114).
  const refreshingLabel = t(query.showingPrevious ? 'refreshingPrevious' : 'refreshing');
  const showingPrevious = query.status === 'refreshing' && query.showingPrevious === true;
  const noticeVisible = query.status === 'refreshing' && !grouped && refreshNotice === 'visible';
  const content = <OutcomeContent grouped={grouped} bannerId={bannerId} busy={query.status === 'refreshing'} current={!showingPrevious} widgetName={widgetName} hideWidgetName={hideWidgetName} response={response} onRetry={query.refetch} emptyAction={emptyAction} emptyText={emptyText} compact={compact}>{data => children(data, response, { stale: showingPrevious })}</OutcomeContent>;
  return <div aria-busy={query.status === 'refreshing'} className={cn('relative', query.showingPrevious !== undefined && 'isolate', inPanel && 'h-full min-h-0', (fill || (inPanel && query.showingPrevious !== undefined)) && 'flex min-h-0 flex-1 flex-col', chart && 'row-span-2', chart && response.outcome === 'ok' && 'grid grid-rows-subgrid gap-y-0', analysisSection && response.outcome !== 'ok' && 'pr-12')}>
    {/* One band over the result's bottom edge, only while refreshing (#2381): it takes no layout space, so nothing moves. */}
    {noticeVisible && <QueryRefreshNotice label={refreshingLabel} />}
    {/* Preserve the original DOM for non-opt-in queries. Opt-in results keep a real layout
        box across live/previous transitions; enable the option from the first render to avoid a remount. */}
    {query.showingPrevious === undefined ? content : <div data-query-result-content className={cn('relative min-w-0', (inPanel || fill) && 'flex min-h-0 flex-1 flex-col', chart && response.outcome === 'ok' && 'row-span-2 grid grid-rows-subgrid gap-y-0')}>
      {showingPrevious && <div data-query-stale-tint aria-hidden className="pointer-events-none absolute inset-0 z-[1] bg-surface-sunken/20 mix-blend-multiply" />}
      {content}
    </div>}
  </div>;
}

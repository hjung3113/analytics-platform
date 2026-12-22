import { CircleAlert, Inbox, MoreHorizontal } from 'lucide-react';
import { isValidElement, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { formatInstant, type ApiResponse } from '@ap/contracts';
import { useI18n, useMessages, type QueryState } from '@ap/kernel';
import { Button, cn, Popover, PopoverContent, PopoverTrigger, SkeletonBlocks, SkeletonRows, StatusBadge, TransientOverlayScope } from '@ap/ui';
import { PanelFrame } from '../archetypes/Panel';
import { useGroupedFailureNotice, useSharedOutcomeNotice } from '../filters/OutcomeScope';
import { DockChartPaneId, useDockPendingChart } from '../dock/DockChartHead';
import { useContextEditorOpener } from '../filters/QueryBarStatus';
import { COMPONENTS_MESSAGES } from '../messages';
import { PanelBadge } from '../workspace/PanelBadge';
import { DeclaredQueryPanelContext, QueryPanelContentContext, QueryPanelTrustContext, useInQueryPanel, useInWorkspacePanel, WorkspacePanelVisibleContext } from '../workspace/panelContext';
import { usePublishWorkspaceQueryOverflow, useWorkspaceQueryHead, type QueryMenuItem } from '../workspace/WorkspaceQueryHeads';
import { DataTrustIndicatorContent, isQueryTrustNotice } from './DataTrustIndicator';
import { emptyCauses, emptyOutcomeText } from './emptyCause';
import { useOutcomeRecovery } from './OutcomeActions';
import { useElementSize } from './useElementSize';
import { classifyOutcome, outcomeDiagnostic, outcomePresentation, outcomeTone } from './outcomePresentation';
import { chartTrustText, trustCoverageText, trustInstantText, type ChartTrust } from './trustFormat';

export type QueryPanelOptions<T> = {
  title: string;
  subtitle?: ReactNode;
  titleNote?: ReactNode;
  /** Minimum plot height in pixels in page flow, kept while loading and on state screens; a drawn KPI grid takes its own height. The workspace assigns the body height. */
  height: number;
  /** Use the height assigned by the parent in page flow. Workspace panels already fill. */
  fill?: boolean;
  /** Controls that change current query inputs, kept outside the result. */
  controls?: ReactNode;
  /** Declare only when the known reason for an empty reply is this selection. */
  selection?: { label: string; clear: () => void };
  emptyNote?: ReactNode;
  /** Overrides the formatted source, update time and coverage in Trust details, for example to add observation counts. */
  footerTrust?: (data: T, response: ApiResponse<T>) => ChartTrust;
} & (
  | { kind: 'chart' | 'table' | 'chart-table' }
  | { kind: 'kpi'; columns: readonly string[] }
);

const ELAPSED_SECONDS = 3;
const SLOW_SECONDS = 10;
const SECOND_MS = 1000;
const KPI_GRID = 'query-kpi-grid grid grid-flow-col auto-cols-fr divide-x divide-border-subtle';
const PAGE_FLOW_FILL_COLUMN = 'flex flex-auto flex-col';
const BARS = ['h-1/5', 'h-2/5', 'h-1/3', 'h-1/2', 'h-2/5', 'h-1/5'] as const;
// At this width the title, unwrapped chip, both English actions and trust/menu fit on one row.
const INLINE_ACTION_MIN_WIDTH = 640;
// A first-load error chip («불러오지 못함 · 다시 시도») keeps its retry inline on a half-width panel; only a header narrower than this moves it to ⋯.
const INLINE_ERROR_MIN_WIDTH = 420;
const recoveryOptions = { singleAction: true, retrySize: 'toolbar' } as const;

function panelTrustDetails(custom: ChartTrust | undefined, lang: 'ko' | 'en') {
  if (!custom) return undefined;
  if ('updatedAt' in custom) {
    return {
      source: custom.source,
      updated: trustInstantText(custom.updatedAt, lang, 'minute'),
      coverage: trustCoverageText(custom.coverage, lang),
    };
  }
  return custom;
}

function PanelPlaceholder<T>({ panel, loading }: { panel: QueryPanelOptions<T>; loading: boolean }) {
  if (!loading && panel.kind !== 'kpi') return null;
  return <div aria-hidden={loading || undefined} className={cn('flex min-h-0 flex-1 flex-col gap-3 py-2', loading && 'animate-panel-skeleton')}>
    {panel.kind === 'kpi' && <div className={KPI_GRID}>{panel.columns.map(label => <div key={label} className="space-y-2 p-3">
      <div className="truncate text-sm font-medium text-text-secondary">{label}</div>
      {loading ? <SkeletonBlocks appearance="panel" blocks={[{ kind: 'title', size: 'large', width: 'half' }, { kind: 'line', width: 'two-thirds' }]} /> : <span className="t-stat">—</span>}
    </div>)}</div>}
    {(panel.kind === 'chart' || panel.kind === 'chart-table') && <div className={cn('flex h-40 items-end gap-3 border-b border-l border-border-subtle px-3', panel.kind === 'chart' && 'mt-auto')}>
      {BARS.map((height, i) => <div key={i} className={cn('flex flex-1 opacity-70', height)}>
        <SkeletonBlocks appearance="panel" blocks={[{ kind: 'body', size: 'fill', width: 'full' }]} />
      </div>)}
    </div>}
    {(panel.kind === 'table' || panel.kind === 'chart-table') && <div className="space-y-2">
      <SkeletonBlocks appearance="panel" blocks={[{ kind: 'title', size: 'small', width: 'full' }]} />
      <SkeletonRows appearance="panel" count={3} size="compact" />
    </div>}
  </div>;
}

function usePanelSeconds(visible: boolean, cancel?: () => void) {
  const [elapsed, setElapsed] = useState({ visible, cancel, seconds: 0 });
  if (elapsed.visible !== visible || elapsed.cancel !== cancel) setElapsed({ visible, cancel, seconds: 0 });
  useEffect(() => {
    if (!visible) return;
    const start = Date.now();
    const timer = setInterval(() => {
      const seconds = Math.floor((Date.now() - start) / SECOND_MS);
      setElapsed({ visible, cancel, seconds });
      if (seconds >= SLOW_SECONDS) clearInterval(timer);
    }, SECOND_MS);
    return () => clearInterval(timer);
  }, [visible, cancel]);
  return elapsed.seconds;
}

function PanelOutcomeDetails({ response, grouped, priorLabel, label, isRefusal, iconOnly, inlineRecovery, onRetry }: {
  response: ApiResponse<unknown>; grouped: boolean; priorLabel?: string; label: string; isRefusal: boolean; iconOnly: boolean; inlineRecovery: boolean; onRetry: () => void;
}) {
  const i18n = useI18n();
  const { t } = i18n;
  const m = useMessages(COMPONENTS_MESSAGES);
  const state = outcomePresentation(response, i18n);
  const detailsId = useId();
  const [details, setDetails] = useState(false);
  const [open, setOpen] = useState(false);
  const retrying = useRef(false);
  const { action, evidence } = useOutcomeRecovery(response, () => {
    if (open) {
      retrying.current = true;
      setOpen(false);
    }
    onRetry();
  }, recoveryOptions);
  // Wraps inside itself where the label and the recovery button are wider than the panel.
  return <StatusBadge tone="neutral" className="max-w-full min-w-0 flex-wrap whitespace-normal">
    {priorLabel}
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild><Button type="button" size={iconOnly ? 'icon-xs' : 'toolbar'} variant="ghost" aria-label={label}>
        {!isRefusal && <CircleAlert aria-hidden className="size-4 text-text-danger" />}
        {!iconOnly && <span className={inlineRecovery ? undefined : 't-badge'}>{label}</span>}
      </Button></PopoverTrigger>
      <PopoverContent aria-label={label} padding="compact" align="start" className="max-w-sm break-words" onCloseAutoFocus={event => {
        setDetails(false);
        if (retrying.current) {
          retrying.current = false;
          event.preventDefault();
        }
      }}>
        <div className="text-xs">
          {!grouped && <p>{state?.body}</p>}
          {!isRefusal && evidence && <p>{evidence}</p>}
          {priorLabel && action}
          <Button variant="ghost" size="toolbar" aria-expanded={details} aria-controls={detailsId} onClick={() => setDetails(!details)}>
            {isRefusal ? t('technicalInfo') : m('panelErrorDetails')} <span className={cn(details && 'rotate-90')}>▸</span>
          </Button>
          <div id={detailsId} hidden={!details} className="text-text-secondary">
            {!isRefusal && <p>{t('technicalInfo')}</p>}
            <p role="note" aria-label={t('serverDetail')}>{t('correlationId')}: <span className="t-mono">{response.correlationId}</span> {outcomeDiagnostic(response)}</p>
          </div>
        </div>
      </PopoverContent>
    </Popover>
    {!priorLabel && inlineRecovery && action && <> · {action}</>}
  </StatusBadge>;
}

function PanelMenuRecovery({ response, onRetry }: { response: ApiResponse<unknown>; onRetry: () => void }) {
  const { action } = useOutcomeRecovery(response, onRetry, recoveryOptions);
  return action;
}

type RecoveryCommandProps = { label: string; run: () => void };
const RecoveryCommand = (_props: RecoveryCommandProps) => null;
const describeRecovery: QueryMenuItem = (label, run) => <RecoveryCommand label={label} run={run} />;

function WorkspaceRecovery({ id, response, onRetry }: { id: string; response: ApiResponse<unknown>; onRetry: () => void }) {
  const { action } = useOutcomeRecovery(response, onRetry, { ...recoveryOptions, renderAction: describeRecovery });
  // Resolve in the query tree. The menu owns ordinary items (including Radix keyboard navigation);
  // richer recovery such as an access request keeps its query-local providers in a portal.
  const command = isValidElement<RecoveryCommandProps>(action) && action.type === RecoveryCommand ? action.props : null;
  const target = useWorkspaceQueryHead(id, 'extras');
  const overflow = useMemo(() => command ? (item: QueryMenuItem) => item(command.label, command.run) : undefined, [command]);
  usePublishWorkspaceQueryOverflow(id, overflow);
  return target && !command && createPortal(action, target);
}

export function QueryPanel<T>({ query, panel, children, fallback, emptyAction, refreshNotice }: {
  query: QueryState<T>; panel: QueryPanelOptions<T>;
  children: (data: T, response: ApiResponse<T>, result: { stale: boolean }) => ReactNode;
  emptyAction?: ReactNode; refreshNotice: 'visible' | 'hidden';
  fallback: (notice: { grouped: boolean; bannerId?: string }) => ReactNode;
}) {
  const i18n = useI18n();
  const { t, lang } = i18n;
  const m = useMessages(COMPONENTS_MESSAGES);
  const id = useId();
  const dockId = useContext(DockChartPaneId);
  const inWorkspace = useInWorkspacePanel();
  const fill = !inWorkspace && panel.fill;
  const inQueryPanel = useInQueryPanel();
  const workspace = inWorkspace && !inQueryPanel ? dockId : null;
  const visible = useContext(WorkspacePanelVisibleContext);
  const workspaceId = visible ? workspace ?? undefined : undefined;
  const headTarget = useWorkspaceQueryHead(workspaceId, 'signal');
  const target = useRef<HTMLElement>(null);
  const lastFocused = useRef<HTMLElement | null>(null);
  const { ref: measurePanel, width } = useElementSize();
  const bindPanel = useCallback((node: HTMLElement | null) => {
    target.current = node;
    measurePanel(node);
  }, [measurePanel]);
  const focus = useCallback(() => target.current?.focus(), []);
  useLayoutEffect(() => {
    const previous = lastFocused.current;
    if (!workspace || !visible || !previous) return;
    const active = previous.ownerDocument.activeElement;
    if (previous.isConnected && !previous.closest('[inert], :disabled')) return;
    lastFocused.current = null;
    if (active === previous || active === previous.ownerDocument.body) focus();
  });
  const [menuOpen, setMenuOpen] = useState(false);
  const handledMenuAction = useRef(false);
  const runMenuAction = (action: () => void) => {
    if (menuOpen) {
      handledMenuAction.current = true;
      setMenuOpen(false);
    }
    action();
  };
  const response = query.response;
  const loading = query.status === 'loading' || query.status === 'refreshing';
  const showDelay = query.status === 'loading' || (query.status === 'refreshing' && refreshNotice === 'visible');
  const seconds = usePanelSeconds(loading, query.cancel);
  const slow = loading && seconds >= SLOW_SECONDS;
  const narrow = useContextEditorOpener();
  const inlineDelay = showDelay && width !== null && width >= INLINE_ACTION_MIN_WIDTH;
  const narrowHeader = workspace ? (width ?? 0) < INLINE_ERROR_MIN_WIDTH : width !== null && width > 0 && width < INLINE_ERROR_MIN_WIDTH;
  const notice = useSharedOutcomeNotice(query.cancelled || query.showingPrevious ? null : response, query.refetch, panel.title, query.status, focus);
  const error = response && outcomeTone(response) === 'danger' ? response : null;
  const groupedResponse = notice.grouped ? response : null;
  const groupedKind = groupedResponse ? classifyOutcome(groupedResponse.outcome) : undefined;
  const groupedLabel = groupedResponse ? outcomePresentation(groupedResponse, i18n)?.label : undefined;
  const refusalLabel = groupedKind === 'refusal' ? groupedLabel : undefined;
  const groupedFailure = useGroupedFailureNotice(groupedKind, groupedLabel);
  const plainFailure = t('sharedOutcomeNoticeFailed');
  const failureNotice = groupedFailure ?? plainFailure;
  const hasFailureCause = failureNotice !== plainFailure;
  const prior = error && !query.cancelled ? query.previousResult : undefined;
  const stale = Boolean(prior) || query.showingPrevious === true;
  // A keep-previous refresh keeps the drawn result mounted (06 §19 keepPrevious, #1365). The body becomes inert;
  // a docked chart must also suspend result actions portaled outside the body while its layout menu stays available.
  const refreshingPrevious = stale && !prior;
  const priorContent = prior || (workspace && stale);
  const result = response?.outcome === 'ok' ? response : prior?.response;
  // Until its result draws, a chart panel still counts as one of its pane's charts (a pane head joins only a lone chart).
  useDockPendingChart((panel.kind === 'chart' || panel.kind === 'chart-table') && !result);
  const dimmed = stale || (workspace !== null && loading);
  const empty = response?.outcome === 'empty';
  const causes = empty ? emptyCauses(response) : [];
  const emptyExplanation = causes.length ? emptyOutcomeText(causes, t).body : undefined;
  const customShownTrust = result && panel.footerTrust ? panel.footerTrust(result.data as T, result) : undefined;
  // The drawn result's Trust (current, refreshing or previous): a chart drawing that same result omits its duplicate indicator.
  const shownTrust = result ? chartTrustText(customShownTrust ?? result.trust, lang) ?? null : null;
  const panelTrust = result && shownTrust ? { text: shownTrust, trust: result.trust, assessments: result.assessments } : null;
  const source = shownTrust?.source ?? result?.trust?.source ?? response?.trust?.source ?? '—';
  const visibleError = !loading && !query.cancelled ? error : null;
  const retained = prior && visibleError ? prior : null;
  const retainedFailure = retained && hasFailureCause ? retained : null;
  const customFooterDetails = panelTrustDetails(customShownTrust, lang);
  const trustResponse = result ?? (!loading && !query.cancelled && response?.trust ? response : undefined);
  // A drawn result or an empty reply carrying Trust keeps its own Trust button, so a chart can omit a duplicate.
  // The query-state notice stands beside it; a failure with a named cause is already worded in the footer.
  const showNotice = !retainedFailure && isQueryTrustNotice(query, Boolean(customFooterDetails));
  // A named failure takes the footer line, so a previous result without Trust keeps a button that says so.
  const trustDetails = customFooterDetails ?? (retainedFailure && !retainedFailure.response.trust ? { source } : undefined);
  const dataTrust = <>
    {showNotice && <DataTrustIndicatorContent className="min-h-6" wrap footerDetails={customFooterDetails} query={query} />}
    {trustResponse && <DataTrustIndicatorContent className="min-h-6" wrap footerDetails={trustDetails} responseBacked
      trust={trustResponse.trust} assessments={trustResponse.assessments} />}
  </>;
  const footer = workspace
    ? <footer className={cn('flex min-h-8 shrink-0 items-center gap-2 border-t border-border-subtle text-tiny text-text-muted', retainedFailure ? 'justify-between px-2' : 'justify-end px-4')}>
        {retainedFailure && <span className="min-w-0 flex-1 wrap-anywhere leading-4 whitespace-normal text-text-secondary">{failureNotice}</span>}
        {dataTrust}
      </footer>
    : retainedFailure
      ? <footer className="flex min-h-8 items-center border-t border-border-subtle px-2 text-tiny text-text-muted">
          <span className="min-w-0 flex-1 wrap-anywhere leading-4 whitespace-normal text-text-secondary">{failureNotice}</span>
        </footer>
      : undefined;
  const trustUpdated = prior && trustInstantText(prior.response.trust?.updatedAt, lang);
  const priorTime = prior && (trustUpdated && trustUpdated !== '—' ? trustUpdated : formatInstant(prior.completedAt, lang, undefined, 'monthDayMinute')).split(' ').at(-1);
  const priorLabel = priorTime && m('panelPrior', { time: priorTime });
  const { refetch, cancel } = query;
  const retryQuery = useCallback(() => { focus(); refetch(); }, [focus, refetch]);
  const retry = <Button type="button" variant="ghost" size="toolbar" onClick={retryQuery}>{t('retry')}</Button>;
  const announceFailure = prior !== undefined && !loading && !notice.grouped;
  const delayLabel = stale ? t('refreshingPrevious') : t(result ? 'refreshing' : 'loading');
  const selection = empty ? panel.selection : undefined;
  let stateLabel: ReactNode = <span role={notice.grouped ? undefined : 'alert'} className="inline-flex items-center gap-1"><CircleAlert className="size-4 text-text-danger" aria-hidden />{failureNotice}</span>;
  if (query.cancelled) stateLabel = m('panelCancelled');
  else if (selection) stateLabel = <span>{m('panelSelectionEmpty', { selection: selection.label })}</span>;
  else if (empty) stateLabel = m('panelEmpty');
  else if (refusalLabel) stateLabel = t('sharedOutcomeNoticeFor', { status: refusalLabel });
  const narrowQuery = slow && showDelay ? narrow : undefined;
  const cancelRefresh = useCallback(() => { focus(); cancel?.(); }, [focus, cancel]);
  const cancelQuery = slow && cancel ? cancelRefresh : undefined;
  const narrowAction = narrowQuery && <Button size="toolbar" variant="ghost" onClick={() => runMenuAction(() => narrowQuery())}>{m('panelNarrow')}</Button>;
  const cancelAction = cancelQuery && <Button size="toolbar" variant="ghost" onClick={() => runMenuAction(cancelQuery)}>{t('cancel')}</Button>;
  const delayActions = <>{narrowAction}{cancelAction}</>;
  const visibleOutcome = !loading && !query.cancelled && refusalLabel ? response : visibleError;
  const compactError = narrowHeader && visibleError !== null && !priorLabel;
  const titleLine = <>
    {panel.titleNote}
    {(workspace || (showDelay && !slow)) && <span role="status" className="sr-only">{showDelay && (slow ? m('panelSlow') : delayLabel)}</span>}
    {showDelay && seconds >= ELAPSED_SECONDS && <PanelBadge tone="warning">
      {slow ? <span role={workspace ? undefined : 'status'} aria-hidden={workspace ? true : undefined}>{m('panelSlow')}</span> : <span aria-hidden>{m('panelElapsed', { seconds })}</span>}
    </PanelBadge>}
    {inlineDelay && delayActions}
    {/* The one region for how a read ended. `aria-live` keeps it readable while the pane's modal menu, which holds «취소», hides the rest.
        A cancel changes only the text: a role arriving together with the words can cost the announcement. */}
    <span role={announceFailure ? 'status' : undefined} aria-live="polite" aria-atomic="true" aria-label={panel.title} className="sr-only">
      {query.cancelled ? m('panelCancelled') : announceFailure && `${failureNotice} · ${priorLabel ?? ''}`}
    </span>
  </>;
  // Each carries a recovery button, so it takes the next line before it can reach the panel menu.
  const recoverySignal = query.cancelled || visibleOutcome ? <>
    {query.cancelled && <StatusBadge tone="neutral" className="max-w-full min-w-0 flex-wrap whitespace-normal">{m('panelCancelled')}{retry}</StatusBadge>}
    {visibleOutcome && <PanelOutcomeDetails response={visibleOutcome} grouped={notice.grouped} priorLabel={priorLabel}
      label={refusalLabel ?? failureNotice} isRefusal={refusalLabel !== undefined} iconOnly={Boolean(priorLabel) || (compactError && hasFailureCause)}
      inlineRecovery={visibleError !== null && !compactError} onRetry={retryQuery} />}
  </> : null;
  const delayOverflow = useMemo(() => !inlineDelay && (narrowQuery || cancelQuery) ? (item: QueryMenuItem) => <>
    {narrowQuery && item(m('panelNarrow'), () => narrowQuery())}
    {cancelQuery && item(t('cancel'), cancelQuery)}
  </> : undefined, [inlineDelay, narrowQuery, cancelQuery, m, t]);
  usePublishWorkspaceQueryOverflow(compactError ? undefined : workspaceId, delayOverflow);
  const resultLayout = panel.kind === 'kpi' ? cn(KPI_GRID, fill && 'flex-auto') : cn(
    workspace && 'flex min-h-0 flex-1 flex-col',
    fill && PAGE_FLOW_FILL_COLUMN,
  );
  const plotLayout = cn('relative flex flex-col', workspace && 'min-h-0 flex-1', fill && 'flex-auto',
    panel.kind === 'kpi' && '@container/query-kpi');
  const content = <>
    {panel.controls && <div className="mb-2 flex flex-wrap items-center gap-2">{panel.controls}</div>}
    <QueryPanelContentContext.Provider value={priorContent ? 'prior' : 'current'}>
      {/* eslint-disable-next-line shadcn/no-inline-styles -- the menu declares the runtime plot minimum */}
      <div className={plotLayout} style={workspace || (panel.kind === 'kpi' && result) ? undefined : { minHeight: panel.height }} aria-busy={loading}>
        {result && <div inert={refreshingPrevious || undefined} className={cn(dimmed && 'opacity-40 grayscale', resultLayout)}>
          <TransientOverlayScope active={!stale}>{children(result.data as T, result, { stale })}</TransientOverlayScope>
        </div>}
        {!result && loading && <div role="status" aria-label={t('loading')} aria-busy className="flex min-h-0 flex-1 flex-col"><PanelPlaceholder panel={panel} loading /></div>}
        {!result && !loading && <>
          <PanelPlaceholder panel={panel} loading={false} />
          {empty || error || refusalLabel || query.cancelled
            ? <div role="group" aria-label={panel.title} className="flex flex-1 flex-col items-center justify-center gap-2 text-center text-xs text-text-secondary">
              {empty && panel.emptyNote}
              <span className="inline-flex flex-wrap items-center justify-center gap-1">
                {empty && <Inbox className="size-4" aria-hidden />}
                {stateLabel}
                {selection && <> · <Button type="button" variant="ghost" size="toolbar" onClick={selection.clear}>{m('panelClearSelection')}</Button></>}
              </span>
              {emptyExplanation && <p>{emptyExplanation}</p>}
              {empty && emptyAction}
            </div>
            : fallback(notice)}
        </>}
      </div>
    </QueryPanelContentContext.Provider>
  </>;
  const panelClass = 'min-w-0 break-keep focus-visible:outline-2 focus-visible:outline-focus-ring';
  if (workspace) return <DeclaredQueryPanelContext.Provider value={{ trust: shownTrust, lang }}><QueryPanelTrustContext.Provider value={panelTrust}>
    <section ref={bindPanel} tabIndex={-1} aria-label={panel.title} aria-describedby={notice.bannerId}
    className={cn(panelClass, 'flex h-full min-h-0 flex-col focus-visible:-outline-offset-2')}
    onFocus={event => { lastFocused.current = event.target; }}
    onBlur={event => { if (event.relatedTarget && event.relatedTarget !== event.target.ownerDocument.body) lastFocused.current = null; }}>
    {headTarget && createPortal(<div data-workspace-query-head className="flex items-center gap-1">{titleLine}{recoverySignal}</div>, headTarget)}
    {workspaceId && compactError && <WorkspaceRecovery id={workspaceId} response={visibleError} onRetry={retryQuery} />}
    {panel.subtitle && <p className="truncate px-4 text-xs text-text-secondary">{panel.subtitle}</p>}
    {content}{footer}
    </section>
  </QueryPanelTrustContext.Provider></DeclaredQueryPanelContext.Provider>;
  return <QueryPanelTrustContext.Provider value={panelTrust}><PanelFrame ref={bindPanel} tabIndex={-1} aria-describedby={notice.bannerId} id={id} title={panel.title} subtitle={panel.subtitle}
    className={cn(panelClass, 'scroll-mt-40', compactError && '[&>header]:px-2 [&>header_h2]:min-w-0', fill && PAGE_FLOW_FILL_COLUMN)}
    bodyClassName={fill ? PAGE_FLOW_FILL_COLUMN : undefined} note={titleLine} badge={recoverySignal} trust={dataTrust} footer={footer}
    actions={<Popover open={menuOpen} onOpenChange={setMenuOpen}>
        <PopoverTrigger asChild><Button type="button" size="icon-sm" variant="ghost" aria-label={m('panelMenu', { panel: panel.title })}><MoreHorizontal aria-hidden /></Button></PopoverTrigger>
        <PopoverContent padding="compact" align="end" onCloseAutoFocus={event => {
          if (!handledMenuAction.current) return;
          handledMenuAction.current = false;
          event.preventDefault();
        }}>
          {!inlineDelay && (narrowAction || cancelAction) && <div className="mb-2 flex flex-wrap gap-1">{delayActions}</div>}
          {compactError && <PanelMenuRecovery response={visibleError} onRetry={() => runMenuAction(retryQuery)} />}
          <div className="text-xs">{t('technicalInfo')}<p>{t('source')} {source}</p></div>
        </PopoverContent>
      </Popover>}>
    {content}
  </PanelFrame></QueryPanelTrustContext.Provider>;
}

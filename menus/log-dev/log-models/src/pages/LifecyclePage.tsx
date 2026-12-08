import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useRef, useState, type SyntheticEvent } from 'react';
import { EmbeddedPane, AuditTimeline, OutcomeView, useOutcomeLabel, DataTrustIndicator, PageKeyWarning, usePageKeyRules, DetailDrawer, PlatformDataTable, PlatformPage, HeaderOverflowItem } from '@ap/components';
import { PeopleNamesScope, PlatformLink, formatText, useEndpointRefreshEpoch, useI18n, useMenuAction, useMenuFetch, useMenuQuery, useActorLabels, useMessages, usePlatform, usePlatformQuery, useScopeValidationId, useTimeNotation, type PageProps } from '@ap/kernel';
import { defineEndpoint, type ApiResponse, type AuditEvent, type EndpointSpec, type Text, isAnswered } from '@ap/contracts';
import { GATE_TEXT, STAGE_TEXT, isRequestPeriodValue, vfText, MenuQueryHost, ModelsScreen, ProjectScreen, RequestsScreen, type Action, type LifecycleApi, type Params, type Presentation, type ProjectEvent, type ReadState, type ScreenProps, type TableParts } from '@ap/feature-screens/operator-screens/log-lifecycle';
import { roundSourceView } from '../round-source-slot';
import { actions, endpoints, isUuid, isVfItemId, isDiagnosticSelection, PROJECT_MANAGE, ROUND_MANAGE, GATE_DECIDE, ISSUE_CONTRIBUTE, ISSUE_LINK, ISSUE_TRIAGE } from '../endpoints';
import { isModelHierarchyNodeId } from '../hierarchy';
import { lifecycleMessages } from '../messages';
import { timeInputIn } from './timeInput';
import { Button } from '@ap/ui';
import { IssueDetail } from './issue/IssueDetail';
import { useIssueComments } from './issue/IssueComposer';
import { VfItemDetail } from './vf-item/VfItemDetail';

// Lookup mirrors only; these are owned and implemented by log-knowledge, never contributed a second time.
const lookupEndpoints: Record<string, EndpointSpec<Params, unknown>> = Object.fromEntries(['vendors', 'processes'].map(name => [name, defineEndpoint<Params, unknown>({ id: `logKnowledge.${name}`, menuId: 'log-knowledge-catalog', permission: 'platform:view', requiresScope: false, context: {}, kinds: [], mergeTimeDomain: false, paramKeys: { q: true, page: true, pageSize: true, sorting: true, filters: true } })]));

/** Source excerpts/evidence states and human validation records (#1808 N3: issue bodies, activity, Round discussion, titles). */
const PROTECTED_READS = new Set(['excerpt', 'evidenceStates', 'diagnostics', 'diagnosticItem', 'validationIssues', 'validationIssueDetail', 'validationIssueActivity', 'roundDiscussion', 'vfReviewItems']);
const ROUND_EMPTY_TEXT: Partial<Record<string, Text>> = { rounds: lifecycleMessages.roundsEmpty, vfReviewItems: vfText.noSnapshot };
/** A read's outcome by its short SDK name, rendered in the reader's current language wherever the element is shown. */
function OutcomeName({ response }: { response: ApiResponse<unknown> }) { return useOutcomeLabel(response); }
function useRead<T>(name: string, params: Params, enabled = true, readKey?: string): ReadState<T> {
  const { pageParam, route } = usePlatform();
  const { lang } = useI18n();
  const listRead = name === 'models' && route?.menu.id === 'log-models';
  const modelId = listRead ? pageParam('modelId') : null;
  const projected = listRead ? { ...params, filters: [
    ...((params.filters ?? []) as { id: string; op: string; value?: string[] }[]).map(f => f.id === 'processes' && f.value?.includes('none') ? { id: 'processes', op: 'isEmpty' } : f),
    ...(modelId ? [{ id: 'id', op: 'in', value: [modelId] }] : []),
  ] } : params;
  const spec = endpoints[name] ?? lookupEndpoints[name];
  if (!spec) throw new Error(`Unknown lifecycle read: ${name}`);
  // Protected reads run on a per-instance query (the #1815 A3 mechanism): each mount (drawer open, page, list), endpoint
  // refresh epoch (#3477) and retry keys a new query instance so a cached body never outlives a close, invalidation or
  // revoked right — including when a refetch pauses offline (TanStack keeps `data` with `fetchStatus: 'paused'`).
  // Every other read stays on the shared menu query.
  const gated = PROTECTED_READS.has(name) || readKey !== undefined;
  const shared = useMenuQuery(spec, projected, enabled && !gated);
  const { ready, fetch } = useMenuFetch(spec);
  const epoch = useEndpointRefreshEpoch(gated ? [spec.id] : []);
  const [retryCount, setRetryCount] = useState(0);
  const retryOwn = useCallback(() => setRetryCount(count => count + 1), []);
  const own = usePlatformQuery(signal => fetch(projected, signal), { pageInputs: [spec.id, projected, epoch, retryCount, readKey], enabled: enabled && gated && ready });
  const query = gated ? own : shared;
  // Within one instance a re-read (retry, write refresh) never shows the prior answer either: a revoked right must not re-show it.
  // A closed read gate (Scope revalidation, drill gap, period change; contract §19) hides it too: the disabled query keeps
  // the answer it accepted, so the gate decides here, as `classifyProtectedCursorRead` does for the cursor lists (#3565).
  const response = gated && (!enabled || !ready || query.status === 'refreshing') ? undefined : query.response;
  const answered = response ? isAnswered(response.outcome) : false;
  const retry = gated ? retryOwn : query.refetch;
  // The Round header and VF panel also surface answered empty outcomes at their read sites.
  const emptyText = route?.menu.id === 'log-model-round' ? ROUND_EMPTY_TEXT[name]?.[lang] : undefined;
  const notice = response && (!answered || (emptyText && response.outcome === 'empty'))
    ? <OutcomeView response={response} onRetry={retry} emptyText={emptyText} compact>{() => null}</OutcomeView> : undefined;
  return { status: response ? answered ? 'done' : 'error' : 'loading', completedAt: gated && !response ? null : query.completedAt, data: (response?.data ?? null) as T | null, denied: response?.outcome === 'forbidden', code: response && !answered ? response.message : undefined, notice, noticeLabel: notice && response ? <OutcomeName response={response} /> : undefined, retry };
}
function useAction(name: string): Action {
  const spec = actions[name];
  if (!spec) throw new Error(`Unknown lifecycle action: ${name}`);
  return useMenuAction(spec);
}
// People's labels join the page's one lookup (`PeopleNamesScope` below), so a screen asks for its names once, not per row.
const api: LifecycleApi = { useRead, useAction, useActorLabels };
function MetadataTable<T extends { id: string }>({ rows, title, columns, rowAction, activeRowId, pagination, summary, fill, preferenceKey, compact, compactDescription, hideTitle = !compact, embedded = false, pageControls, emptyAction, filterKey, loading }: TableParts<T>) {
  const { lang } = useI18n();
  const table = <div className="grid min-w-0 shrink-0 grid-cols-1"><PlatformDataTable title={title} hideTitle={hideTitle} compact={compact} compactDescription={compactDescription} pageControls={pageControls} emptyAction={emptyAction} filterKey={filterKey} rowsLoading={loading} ariaLabel={title} getRowId={r => r.id} columns={columns} rows={rows} preferenceKey={preferenceKey} rowAction={rowAction} activeRowId={activeRowId} fill={fill} externalPagination={{ summary: summary ?? formatText(lifecycleMessages.rowCount(rows.length), lang), controls: pagination }} /></div>;
  return embedded ? <EmbeddedPane>{table}</EmbeddedPane> : table;
}
/** Own keys only: history snapshots are server JSON, so a key like `constructor` must not resolve to an inherited member. */
const own = <T,>(table: Readonly<Record<string, T>>, key: string): T | undefined => (Object.hasOwn(table, key) ? table[key] : undefined);
function snapshot(value: unknown, lang: 'ko' | 'en'): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'object') return String(value);
  return Object.entries(value).map(([key, entry]) => {
    const field = own(lifecycleMessages.timelineFields, key);
    const label = field ? formatText(field, lang) : key;
    let text: Text | undefined;
    switch (key) {
      case 'stage':
      case 'targetStage': text = own(STAGE_TEXT, String(entry)); break;
      case 'decision': text = own(GATE_TEXT, String(entry)); break;
      default: if (entry === null) text = lifecycleMessages.unassigned;
    }
    return `${label}: ${text ? formatText(text, lang) : String(entry)}`;
  }).join(' · ');
}
function ProjectTimeline({ events, projectId }: { events: ProjectEvent[]; projectId: string }) {
  const { lang } = useI18n();
  const mapped: AuditEvent[] = events.map(e => {
    const event = own(lifecycleMessages.timelineEvents, e.kind);
    const label = event ? formatText(event, lang) : e.kind;
    return { id: e.id, at: e.at, actor: e.actor.displayName || formatText(lifecycleMessages.unknownName, lang), action: e.kind === 'created' ? 'create' : 'update', source: 'user', target: { type: 'log_project', id: projectId, scopeId: null }, reason: e.reason ?? undefined, changes: { [label]: [snapshot(e.before, lang), snapshot(e.after, lang)] } };
  });
  return <AuditTimeline events={mapped} />;
}
const roundSourceMessages = { roundSourceReadonly: lifecycleMessages.roundSourceReadonly };

function RoundSourceSlot({ View, parts }: { View: NonNullable<ReturnType<typeof roundSourceView>>; parts: Parameters<NonNullable<Presentation['sourceView']>>[0] }) {
  const t = useMessages(roundSourceMessages);
  return <div className="flex min-h-0 flex-1 flex-col gap-2" data-testid="round-source-slot"><p className="shrink-0 break-keep text-xs text-text-secondary">{t('roundSourceReadonly')}</p><div className="min-h-0 flex-1"><View {...parts} /></div></div>;
}
/** The screen declares its head; the native host owns SDK composition and links. */
const ReplacedScreen = createContext(false);
function LifecycleFrame({ parts }: { parts: Parameters<Presentation['page']>[0] }) {
  const { linkTo } = usePlatform();
  const { tx } = useI18n();
  const frame = useRef<HTMLDivElement>(null);
  // A session/revision change replaces the screen and drops focus to the document. Only then does the new heading take it
  // back (the initial load leaves focus where the route's own arrival put it). The move is programmatic, so the tooltip must
  // not open from it: a pointer press marker keeps Radix from treating the focus as a hover/keyboard intent, and the ring
  // follows the browser's :focus-visible heuristic (keyboard use), never a forced style.
  const replaced = useContext(ReplacedScreen);
  useLayoutEffect(() => {
    if (!replaced || document.activeElement !== document.body) return;
    const heading = frame.current?.querySelector('h1');
    if (!heading) return;
    heading.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    try { heading.focus({ preventScroll: true }); }
    finally { document.dispatchEvent(new Event('pointerup')); }
  }, [replaced]);
  const rememberOverflow = (event: SyntheticEvent<HTMLElement>) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const trigger = target.closest<HTMLElement>('header button[aria-haspopup="dialog"]');
    if (trigger && parts.actionReturnFocusRef) parts.actionReturnFocusRef.current = trigger;
  };
  return <div ref={frame} className="contents" onFocusCapture={rememberOverflow} onClickCapture={rememberOverflow}><PlatformPage title={parts.title} description={parts.description} layout={parts.layout}
    // The crumb is the Round page's development project; its name follows the reader's language.
    crumbs={parts.crumbs?.map(crumb => ({ label: tx(lifecycleMessages.project), href: linkTo('log-model-project', { params: { projectId: crumb.projectId }, returnTo: true }) }))}
    primaryAction={parts.primaryAction ? <Button variant="primary" size="toolbar" disabled={parts.primaryAction.allowed === false} title={parts.primaryAction.allowed === false ? parts.primaryAction.reason : undefined} onClick={event => { if (parts.actionReturnFocusRef) parts.actionReturnFocusRef.current = event.currentTarget; parts.primaryAction?.onSelect(); }}>{parts.primaryAction.label}</Button> : undefined}
    secondaryActions={parts.secondaryActions?.length ? parts.secondaryActions.map(action => <HeaderOverflowItem key={action.label} {...action} />) : undefined}
    dataTrustSummary={parts.trust ? ui.trust(parts.trust.reasons, parts.trust.completedAt) : undefined}>
    {parts.children}
  </PlatformPage></div>;
}
function LifecycleDrawer({ parts }: { parts: Parameters<Presentation['drawer']>[0] }) {
  const { tx } = useI18n();
  return <DetailDrawer id={parts.id} title={parts.title} copyPage={null} subtitle={parts.subtitle} onClose={parts.requestClose} returnFocusRef={parts.returnFocusRef} tabs={[{ id: 'detail', label: tx(lifecycleMessages.detailTab), content: parts.body }]} />;
}
const IssueCommentHost = createContext<ReturnType<typeof useIssueComments> | null>(null);

function LifecycleIssueDetail({ parts }: { parts: Parameters<NonNullable<Presentation['issueDetail']>>[0] }) {
  const { can, user } = usePlatform();
  const comments = useContext(IssueCommentHost);
  const epoch = useEndpointRefreshEpoch(['logLifecycle.validationIssueDetail', 'logLifecycle.validationIssueActivity']);
  // Held here, outside the detail's protected regions, so the re-read after a change never abandons its answer.
  const changeState = useAction('validationIssueChangeState');
  if (!comments) throw new Error('Missing issue comment host');
  return <IssueDetail {...parts} api={{ useRead }} actorId={user.id} canContribute={can(ISSUE_CONTRIBUTE)} comments={comments} epoch={epoch}
    triage={can(ISSUE_TRIAGE) ? changeState : undefined} />;
}

function LifecycleVfItemDetail({ parts }: { parts: Parameters<NonNullable<Presentation['vfItemDetail']>>[0] }) {
  const { can } = usePlatform();
  return <VfItemDetail {...parts} api={api} issueRights={{ create: can(ISSUE_CONTRIBUTE), link: can(ISSUE_LINK) }} />;
}

function IssueCommentScope({ children }: { children: React.ReactNode }) {
  const comments = useIssueComments(api);
  return <IssueCommentHost.Provider value={comments}>{children}</IssueCommentHost.Provider>;
}

const ui: Presentation = {
  issueDetail: parts => {
    const issueId = parts.issueId.toLowerCase();
    return <LifecycleIssueDetail key={issueId} parts={{ ...parts, issueId }} />;
  },
  vfItemDetail: parts => <LifecycleVfItemDetail key={parts.itemId} parts={parts} />,
  page: parts => <LifecycleFrame parts={parts} />,
  // The app injects the body (round-source-slot.ts); read at render so a late `setRoundSourceView` is seen. Fill layout gives the slot the Round pane's remaining height; the table keeps its own row scrolling on short viewports.
  get sourceView() {
    const View = roundSourceView();
    return View ? (parts: Parameters<NonNullable<Presentation['sourceView']>>[0]) => <RoundSourceSlot View={View} parts={parts} /> : undefined;
  },
  table: parts => <MetadataTable {...parts} />,
  drawer: parts => <LifecycleDrawer parts={parts} />,
  timeline: (events, projectId) => <ProjectTimeline events={events} projectId={projectId} />,
  trust: (reasons, completedAt) => completedAt ? <DataTrustIndicator summary wrap showWithoutTrust trust={null} assessments={reasons.length ? [{ kind: 'coverage', state: 'unknown', reason: 'check_failed', detail: reasons.join(', ') }] : []} /> : null,
};

const adapterEpochs = new WeakMap<object, number>();
let nextAdapterEpoch = 1;
function adapterEpoch(adapter: object): number {
  let id = adapterEpochs.get(adapter);
  if (id === undefined) { id = nextAdapterEpoch++; adapterEpochs.set(adapter, id); }
  return id;
}

export default function LifecyclePage({ params = {} }: PageProps) {
  const platform = usePlatform();
  const { page, pageParam, setPage, navigate, linkTo, can, user, revision, adapter } = platform;
  const { lang, tx } = useI18n();
  // Instants in the viewer's zone through the Kernel notation; `list` also takes the run window's zone for the server time (#2587).
  // The request-period inputs use the same zone as `list`: the Kernel default, the runtime zone.
  const notation = useTimeNotation();
  // eslint-disable-next-line ap/no-direct-locale-format -- reads the viewer's time zone name for the input helper; formats nothing.
  const time = useMemo(() => ({ ...notation, input: timeInputIn(Intl.DateTimeFormat().resolvedOptions().timeZone) }), [notation]);
  const navigateScreen = useCallback((to: string) => {
    const url = new URL(to, 'https://host.invalid');
    const match = /^\/log\/models\/([^/]+)(?:\/rounds\/([^/]+))?$/.exec(url.pathname);
    const model = /^\/log\/knowledge\/models\/([^/]+)$/.exec(url.pathname);
    if (match?.[1] && isUuid(match[1]) && (!match[2] || isUuid(match[2]))) navigate(linkTo(match[2] ? 'log-model-round' : 'log-model-project', { params: { projectId: match[1], ...(match[2] ? { roundId: match[2] } : {}) }, page: { node: match[1] === params.projectId ? pageParam('node') : null, ...Object.fromEntries(['request', 'attempt'].flatMap(key => { const value = url.searchParams.get(key); return value && isUuid(value) ? [[key, value]] : []; })) }, returnTo: true }));
    else if (model?.[1] && isUuid(model[1])) navigate(linkTo('log-knowledge-model', { params: { modelId: model[1] }, returnTo: true }));
    else if (url.pathname === '/log/models') navigate(linkTo('log-models'));
    else if (url.pathname === '/log/validation-requests') navigate(linkTo('log-validation-requests', { page: Object.fromEntries(url.searchParams) }));
  }, [navigate, linkTo, params.projectId, pageParam]);
  // The first session/revision this page instance saw; a later one means the screen was replaced under the user.
  const firstSession = useRef(`${user.id}:${revision}`);
  const replaced = firstSession.current !== `${user.id}:${revision}`;
  const scopeValidation = useScopeValidationId();
  const sessionGeneration = `${adapterEpoch(adapter)}:${revision}:${user.id}`;
  const props = useMemo<ScreenProps>(() => ({ api, ui, state: Object.fromEntries(page), setState: patch => setPage(Object.fromEntries(Object.entries(patch).map(([k,v]) => [k, v ?? null]))), actorId: user.id, sessionGeneration, workspaceId: 'default', canProject: can(PROJECT_MANAGE), canRound: can(ROUND_MANAGE), canGate: can(GATE_DECIDE), canContribute: can(ISSUE_CONTRIBUTE), canLink: can(ISSUE_LINK), selection: pageParam('request') ?? undefined, setSelection: id => setPage({ request: id ?? null }),
    // The RuleSet history of the validation rules menu (#1496); a registry without that menu shows the name without a link.
    RuleSetLink: ({ ruleSetKey, children }) => { let href: string | null = null; try { href = linkTo('log-rules', { page: { ruleSetKey } }); } catch { href = null; } return href ? <PlatformLink className="min-w-0 truncate text-accent-primary hover:underline" href={href}>{children}</PlatformLink> : children; } }), [page, user.id, sessionGeneration, can, pageParam, setPage, linkTo]);
  const projectId = params.projectId;
  const roundId = params.roundId;
  const selection = pageParam('request');
  const keys = usePageKeyRules([
    { key: 'node', label: { ko: '계층 노드', en: 'Hierarchy node' }, valid: isModelHierarchyNodeId },
    ...['request', 'attempt', 'rule', 'issue', 'vendorId', 'modelId'].map(key => ({ key, label: { ko: key, en: key }, valid: isUuid })),
    { key: 'processId', label: { ko: '공정', en: 'Process' }, valid: v => v === 'none' || isUuid(v) },
    ...['page', 'requestsPage', 'rulesPage'].map(key => ({ key, label: { ko: '페이지', en: 'Page' }, valid: (v: string) => /^[1-9]\d{0,6}$/.test(v) && Number(v) <= 1000001 })),
    { key: 'q', label: { ko: '검색', en: 'Search' }, valid: v => v.length <= 200 },
    { key: 'stage', label: { ko: '개발 단계', en: 'Stage' }, valid: v => ['registered','kickoff','alpha','beta','completed','cancelled','empty'].includes(v) },
    { key: 'validation', label: { ko: '검증 상태', en: 'Validation' }, valid: v => ['none','queued','claimed','pass','fail','incomplete'].includes(v) },
    { key: 'state', label: { ko: '요청 상태', en: 'Request state' }, valid: v => ['queued','claimed','succeeded','failed','cancelled','expired'].includes(v) },
    { key: 'priority', label: { ko: '우선순위', en: 'Priority' }, valid: v => ['0','1','2'].includes(v) },
    { key: 'tab', label: { ko: '탭', en: 'Tab' }, valid: v => ['rounds','history'].includes(v) },
    { key: 'vfItem', label: { ko: '로그 검증 항목', en: 'Log validation item' }, valid: isVfItemId },
    { key: 'diagnosticRule', label: lifecycleMessages.diagnosticRuleLabel, valid: isUuid },
    { key: 'diagnostic', label: lifecycleMessages.diagnosticLabel, valid: isDiagnosticSelection },
    { key: 'view', label: { ko: '보기', en: 'View' }, valid: v => ['verify', 'diagnostics', 'source', 'discussion', 'history', 'vf-review'].includes(v) },
    { key: 'sourceTab', label: { ko: '원본/시퀀스', en: 'Source tab' }, valid: v => v === 'raw' || v === 'sequence' },
    { key: 'sourceFocus', label: { ko: '근거 위치', en: 'Evidence location' }, valid: v => { const m = /^([1-9]\d{0,6}):([1-9]\d*)$/.exec(v); return !!m && Number.isSafeInteger(Number(m[2])); } },
    { key: 'sourceDrawer', label: { ko: '서랍', en: 'Drawer' }, valid: v => v === 'record' },
    { key: 'result', label: { ko: '규칙 결과', en: 'Rule result' }, valid: v => ['all','problems','PASS','FAIL','ERROR','WARN','NOT_CHECKED','SKIPPED','NOT_APPLICABLE'].includes(v) },
    ...['required','active'].map(key => ({ key, label: { ko: key, en: key }, valid: (v: string) => ['true','false'].includes(v) })),
    { key: 'sort', label: { ko: '정렬', en: 'Sort' }, valid: v => ['code','vendorName','stage','updatedAt','ruleId','result','required'].includes(v) },
    // Real instants with an offset; an old offset-less value is a KST wall clock and still accepted (#2587).
    ...['requestedFrom','requestedTo'].map(key => ({ key, label: { ko: key, en: key }, valid: isRequestPeriodValue })),
  ]);
  const invalid = (projectId && !isUuid(projectId)) || (roundId && !isUuid(roundId)) || (selection && !isUuid(selection));
  return <MenuQueryHost navigate={navigateScreen} time={time} lang={lang}><ReplacedScreen.Provider value={replaced}><div key={sessionGeneration} className="contents"><IssueCommentScope key={`${platform.global.scopeId}:${scopeValidation}`}><PeopleNamesScope>
    {keys.invalid ? ui.page({ title: tx(platform.route?.menu.label ?? lifecycleMessages.pageFallback), children: <PageKeyWarning sentences={keys.sentences} onRecover={keys.recover} /> }) : invalid ? ui.page({ title: tx(lifecycleMessages.pageFallback), children: <p role="alert" className="text-sm">{tx(lifecycleMessages.invalidId)}</p> }) : projectId ? <ProjectScreen key={projectId} {...props} projectId={projectId} {...(roundId ? { roundId } : {})} /> : platform.route?.menu.id === 'log-validation-requests' ? <RequestsScreen {...props} title={tx(lifecycleMessages.requests)} /> : <ModelsScreen {...props} title={tx(lifecycleMessages.models)} />}
  </PeopleNamesScope></IssueCommentScope></div></ReplacedScreen.Provider></MenuQueryHost>;
}

import { createContext, Fragment, useCallback, useContext, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type SyntheticEvent } from 'react';
import { EmbeddedPane, AuditTimeline, DataTrustIndicator, PageKeyWarning, PersonPicker, usePageKeyRules, DetailRegions, useDetailReading, PlatformDataTable, PlatformPage, HeaderOverflowItem } from '@ap/components';
import { PeopleNamesScope, PlatformLink, formatText, useActorLabels, useEndpointRefreshEpoch, useI18n, useMessages, usePlatform, useScopeValidationId, useTimeNotation, useUnsavedGuard, type PageProps } from '@ap/kernel';
import { formatNumber, isRecord, personFallbackLabel, type AuditEvent, type Text } from '@ap/contracts';
import { formText, GATE_TEXT, STAGE_TEXT, STATE_TEXT, isRequestPeriodValue, MenuQueryHost, MODEL_SEARCH_MAX_LENGTH, ProtectedModelsScreen, projectText, ProjectScreen, RequestsScreen, workspaceRoundPanelAddress, type Presentation, type ProtectedPresentation, type ProjectEvent, type ScreenProps, type TableParts } from '@ap/feature-screens/operator-screens/log-lifecycle';
import { roundSourceView } from '../round-source-slot';
import { isUuid, isVfItemId, isDiagnosticSelection, PROJECT_MANAGE, ROUND_MANAGE, GATE_DECIDE, ITEM_DECIDE, ISSUE_CONTRIBUTE, ISSUE_LINK, ISSUE_TRIAGE } from '../endpoints';
import { acceptsRoundReturn, isLegacyRoundView, projectRoundAddress } from '../round-address';
import { isModelHierarchyNodeId } from '../hierarchy';
import { lifecycleMessages } from '../messages';
import { timeInputIn } from './timeInput';
import { Button } from '@ap/ui';
import { IssueDetail } from './issue/IssueDetail';
import { IssueAttachmentOwner } from './issue/IssueAttachmentOwner';
import { useIssueComments } from './issue/IssueComposer';
import { ProtectedVfItemDetail } from './vf-item/VfItemDetail';
import { VfIssueDraftScope } from './vf-item/VfIssueLink';
import { RegistrationPage } from './RegistrationPage';
import { MissingModelRegistration } from './MissingModelRegistration';
import { RegistrationEntry } from './StartBoardPage';
import { registrationText } from './registration.messages';
import { exportWorkspaceResults, WorkspaceSendForm } from './WorkspaceSend';
import { workspaceEntryExcerpt, WorkspaceLogTable, WorkspaceLogUpload } from './WorkspaceLogs';
import { WorkspaceMaterials, WorkspaceMaterialUpload } from './WorkspaceMaterials';
import { adapterEpoch, lifecycleIds, protectedLifecycleApi } from './lifecycleApi';

import { LifecycleDetailDrawer } from './LifecycleDetailDrawer';

function MetadataTable<T extends { id: string }>({ rows, title, columns, rowAction, activeRowId, pagination, summary, fill, preferenceKey, compact, compactDescription, hideTitle = !compact, embedded = false, pageControls, emptyText, emptyAction, filterKey, loading, withholdRows }: TableParts<T>) {
  const { lang } = useI18n();
  const table = <div className="grid min-w-0 shrink-0 grid-cols-1"><PlatformDataTable title={title} hideTitle={hideTitle} compact={compact} compactDescription={compactDescription} pageControls={pageControls} emptyText={emptyText} emptyAction={emptyAction} filterKey={filterKey} rowsLoading={loading} withholdRowsWhileLoading={withholdRows} ariaLabel={title} getRowId={r => r.id} columns={columns} rows={rows} preferenceKey={preferenceKey} rowAction={rowAction} activeRowId={activeRowId} fill={fill} externalPagination={{ summary: withholdRows && loading ? null : summary !== undefined ? summary : formatText(lifecycleMessages.rowCount(rows.length), lang), controls: pagination }} /></div>;
  return embedded ? <EmbeddedPane>{table}</EmbeddedPane> : table;
}
/** Own keys only: history snapshots are server JSON, so a key like `constructor` must not resolve to an inherited member. */
const own = <T,>(table: Readonly<Record<string, T>>, key: string): T | undefined => (Object.hasOwn(table, key) ? table[key] : undefined);
const ROUND_LEAVES = { pageKeys: ['round'] };
/** Round forms keep their text while the Round stays; another Round drops it as another menu does. A form can name its own keys. */
const useRoundUnsavedGuard: NonNullable<ComponentProps<typeof MenuQueryHost>['useUnsavedGuard']> = (dirty, options) => {
  useUnsavedGuard(dirty, { ...options, leaves: options?.leaves ?? ROUND_LEAVES });
};
const projectKinds = { new: formText.kindNew, redevelopment: formText.kindRedevelopment };
/** Text a person typed is shown as typed (LOG-12). UUIDs in system text are shortened. */
const TYPED_TEXT_FIELDS = new Set(['recipient']);
/** Internal row references with nothing for a reader to act on. */
const INTERNAL_FIELDS = new Set(['eventId']);
/** Inside `summaryRef`, attempt/gate UUIDs are internal references; readable fields (`verdict`, `verdictRevision`) stay. */
const SUMMARY_OMIT_FIELDS = new Set(['attemptId', 'gateDecisionId']);
const OMIT_ROUND_ID = new Set(['roundId']);

function collectOwnerActorIds(value: unknown, ids: string[]): void {
  if (Array.isArray(value)) {
    for (const item of value) collectOwnerActorIds(item, ids);
    return;
  }
  if (!isRecord(value)) return;
  for (const [key, entry] of Object.entries(value)) {
    if (key === 'ownerActorId' && typeof entry === 'string' && entry.trim() !== '') {
      ids.push(entry);
    } else if (entry !== null && typeof entry === 'object') {
      collectOwnerActorIds(entry, ids);
    }
  }
}

function ownerActorTitle(value: unknown): string | undefined {
  const ids: string[] = [];
  collectOwnerActorIds(value, ids);
  const unique = [...new Set(ids)];
  return unique.length > 0 ? unique.join(', ') : undefined;
}

function formatSnapshotScalar(
  key: string | null,
  entry: unknown,
  lang: 'ko' | 'en',
  actorLabel?: (id: string) => string | undefined,
): string {
  let text: Text | undefined;
  if (typeof entry === 'boolean') text = entry ? lifecycleMessages.booleanYes : lifecycleMessages.booleanNo;
  else if (entry === null) text = lifecycleMessages.unassigned;
  else if (key !== null) {
    switch (key) {
      case 'kind': text = own(projectKinds, String(entry)); break;
      case 'stage':
      case 'targetStage': text = own(STAGE_TEXT, String(entry)); break;
      case 'decision': text = own(GATE_TEXT, String(entry)); break;
      case 'verdict': text = own(STATE_TEXT, String(entry)); break;
    }
  }
  if (text) return formatText(text, lang);
  const raw = String(entry);
  if (key === 'ownerActorId') {
    return personFallbackLabel({
      id: raw,
      displayName: actorLabel?.(raw),
      unavailableText: formatText(lifecycleMessages.unknownName, lang),
    });
  }
  return key === null || TYPED_TEXT_FIELDS.has(key) ? raw : lifecycleIds.shortUuidsIn(raw);
}

function formatSnapshotArray(
  key: string | null,
  items: readonly unknown[],
  lang: 'ko' | 'en',
  actorLabel?: (id: string) => string | undefined,
): string {
  if (items.length === 0) return formatText(lifecycleMessages.none, lang);
  return items.map(item => {
    if (item === null || item === undefined) return formatText(lifecycleMessages.unassigned, lang);
    if (Array.isArray(item)) return formatSnapshotArray(key, item, lang, actorLabel);
    if (isRecord(item)) return formatSnapshotRecord(item, lang, { separator: ', ', emptyAsNone: true, actorLabel }) ?? formatText(lifecycleMessages.none, lang);
    return formatSnapshotScalar(key, item, lang, actorLabel);
  }).join(', ');
}

type SnapshotRecordOptions = {
  omit?: ReadonlySet<string>;
  omitNulls?: boolean;
  separator?: string;
  emptyAsNone?: boolean;
  actorLabel?: (id: string) => string | undefined;
};

function formatSnapshotRecord(record: Record<string, unknown>, lang: 'ko' | 'en', options: SnapshotRecordOptions = {}): string | null {
  const { omit, omitNulls = false, separator = ' · ', emptyAsNone = false, actorLabel } = options;
  const hasRoundSeq = Object.hasOwn(record, 'roundSeq');
  const parts: string[] = [];
  for (const [key, entry] of Object.entries(record)) {
    if (entry === undefined) continue;
    if (INTERNAL_FIELDS.has(key) || omit?.has(key)) continue;
    if (key === 'roundId' && hasRoundSeq) continue;
    if (omitNulls && entry === null) continue;
    const field = own(lifecycleMessages.timelineFields, key);
    const label = field ? formatText(field, lang) : key;
    if (key === 'summaryRef' && isRecord(entry)) {
      const summary = formatSnapshotRecord(entry, lang, { omit: SUMMARY_OMIT_FIELDS, omitNulls: true, separator: ', ', actorLabel });
      if (summary) parts.push(`${label}: ${summary}`);
      continue;
    }
    let display: string;
    if (Array.isArray(entry)) display = formatSnapshotArray(key, entry, lang, actorLabel);
    else if (isRecord(entry)) display = formatSnapshotRecord(entry, lang, { separator: ', ', emptyAsNone: true, actorLabel }) ?? formatText(lifecycleMessages.none, lang);
    else display = formatSnapshotScalar(key, entry, lang, actorLabel);
    parts.push(`${label}: ${display}`);
  }
  if (parts.length === 0) return emptyAsNone ? formatText(lifecycleMessages.none, lang) : null;
  return parts.join(separator);
}

export function formatProjectEventSnapshot(
  value: unknown,
  lang: 'ko' | 'en',
  options?: { omit?: ReadonlySet<string>; actorLabel?: (id: string) => string | undefined },
): string | null {
  if (value === null || value === undefined) return null;
  if (Array.isArray(value)) return formatSnapshotArray(null, value, lang, options?.actorLabel);
  if (!isRecord(value)) return formatSnapshotScalar(null, value, lang, options?.actorLabel);
  return formatSnapshotRecord(value, lang, options);
}

function ProjectTimeline({ events, projectId, rounds }: { events: ProjectEvent[]; projectId: string; rounds: Parameters<Presentation['timeline']>[2] }) {
  const { lang } = useI18n();
  const ownerActorIds = useMemo(() => {
    const ids: string[] = [];
    for (const event of events) {
      collectOwnerActorIds(event.before, ids);
      collectOwnerActorIds(event.after, ids);
    }
    return ids;
  }, [events]);
  const actorLabel = useActorLabels(ownerActorIds);
  const roundSeq = new Map(rounds.map(round => [round.id.toLowerCase(), round.seq]));
  const changeTitles = new Map<string, { before?: string | undefined; after?: string | undefined }>();
  const mapped: AuditEvent[] = events.map(e => {
    let event = own(lifecycleMessages.timelineEvents, e.kind);
    let omitAfter: ReadonlySet<string> | undefined;
    if (e.kind === 'result_sent' || e.kind === 'round_log_file_deleted' || e.kind === 'round_logs_opened') {
      const roundId = isRecord(e.after) ? e.after.roundId : undefined;
      const seq = typeof roundId === 'string' ? roundSeq.get(roundId.toLowerCase()) : undefined;
      if (seq !== undefined) {
        omitAfter = OMIT_ROUND_ID;
        if (e.kind !== 'round_logs_opened') {
          const baseEvent = e.kind === 'result_sent' ? projectText.sentReceipt : event;
          if (baseEvent) event = projectText.roundAction(seq, baseEvent);
        }
      } else if (e.kind === 'result_sent') {
        event = projectText.sentReceipt;
      }
    }
    const label = event ? formatText(event, lang) : e.kind;
    const beforeTitle = ownerActorTitle(e.before);
    const afterTitle = ownerActorTitle(e.after);
    if (beforeTitle !== undefined || afterTitle !== undefined) {
      changeTitles.set(`${e.id}:${label}`, { before: beforeTitle, after: afterTitle });
    }
    return {
      id: e.id,
      at: e.at,
      actor: personFallbackLabel({ id: e.actor.id, displayName: e.actor.displayName, unavailableText: formatText(lifecycleMessages.unknownName, lang) }),
      action: e.kind === 'created' ? 'create' : 'update',
      source: 'user',
      target: { type: 'log_project', id: projectId, scopeId: null },
      reason: e.reason ?? undefined,
      changes: {
        [label]: [
          formatProjectEventSnapshot(e.before, lang, { actorLabel }),
          formatProjectEventSnapshot(e.after, lang, { ...(omitAfter ? { omit: omitAfter } : {}), actorLabel }),
        ],
      },
    };
  });
  return (
    <div className="min-w-0 [overflow-wrap:anywhere]">
      <AuditTimeline
        events={mapped}
        changeTitle={(auditEvent, field, side) => changeTitles.get(`${auditEvent.id}:${field}`)?.[side]}
      />
    </div>
  );
}

const roundSourceMessages = { roundSourceReadonly: lifecycleMessages.roundSourceReadonly };

function RoundSourceSlot({ View, parts }: { View: NonNullable<ReturnType<typeof roundSourceView>>; parts: Parameters<NonNullable<Presentation['sourceView']>>[0] }) {
  const t = useMessages(roundSourceMessages);
  return <div className="flex min-h-0 flex-1 flex-col gap-2" data-testid="round-source-slot"><p className="shrink-0 break-keep text-xs text-text-secondary">{t('roundSourceReadonly')}</p><View {...parts} /></div>;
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
    primaryAction={parts.primaryAction ? <Button variant="primary" size="sm" disabled={parts.primaryAction.allowed === false} title={parts.primaryAction.allowed === false ? parts.primaryAction.reason : undefined} onClick={event => { if (parts.actionReturnFocusRef) parts.actionReturnFocusRef.current = event.currentTarget; parts.primaryAction?.onSelect(); }}>{parts.primaryAction.label}</Button> : undefined}
    secondaryActions={parts.secondaryActions?.length ? parts.secondaryActions.map(action => <HeaderOverflowItem key={action.label} {...action} />) : undefined}
    dataTrustSummary={parts.trust ? ui.trust(parts.trust.reasons, parts.trust.completedAt) : undefined}>
    {parts.children}
  </PlatformPage></div>;
}
function LifecycleDrawer({ parts }: { parts: Parameters<Presentation['drawer']>[0] }) {
  const { tx } = useI18n();
  useUnsavedGuard(parts.dirty ?? false);
  const { id, title, subtitle, requestClose, returnFocusRef, body } = parts;
  const shell = { ...(id ? { id } : {}), title, subtitle, onClose: requestClose, returnFocusRef, copyPage: null };
  const tab = { id: 'detail', label: tx(lifecycleMessages.detailTab) };
  return parts.draft
    ? <LifecycleDetailDrawer {...shell} draft tabs={[{ ...tab, content: body }]} />
    : <LifecycleDetailDrawer {...shell} subject={parts.subject} fallbackTitle={parts.fallbackTitle}
      tabs={[{ ...tab, content: <DetailRegions identity={parts.subject.key} reading={parts.subject.keepsHeldOutput}
        terminal={!parts.subject.isHeld && !parts.subject.keepsHeldOutput}>{body}</DetailRegions> }]} />;
}
const IssueCommentHost = createContext<ReturnType<typeof useIssueComments> | null>(null);

function LifecycleIssueDetail({ parts }: { parts: Parameters<NonNullable<Presentation['issueDetail']>>[0] }) {
  const { can, user, global } = usePlatform();
  const host = useContext(IssueCommentHost);
  const epoch = useEndpointRefreshEpoch(['logLifecycle.validationIssueDetail', 'logLifecycle.validationIssueActivity']);
  // One state-change owner per detail, given to its control only for a holder of lifecycle:issue-triage.
  const changeState = protectedLifecycleApi.useAction('validationIssueChangeState');
  if (!host) throw new Error('Missing issue comment host');
  const comments = host.forScope(global.scopeId);
  return <IssueDetail {...parts} api={protectedLifecycleApi} actorId={user.id} canContribute={can(ISSUE_CONTRIBUTE)} comments={comments} epoch={epoch}
    citations={comments.citationDraft(parts.issueId)} onRefused={() => comments.withdraw(parts.issueId)}
    triage={can(ISSUE_TRIAGE) ? changeState : undefined} />;
}

function LifecycleVfItemDetail({ parts }: { parts: Parameters<NonNullable<Presentation['vfItemDetail']>>[0] }) {
  const { can } = usePlatform();
  return <ProtectedVfItemDetail {...parts} nested api={protectedLifecycleApi} issueRights={{ create: can(ISSUE_CONTRIBUTE), link: can(ISSUE_LINK) }} />;
}

function IssueCommentScope({ children }: { children: React.ReactNode }) {
  const comments = useIssueComments(protectedLifecycleApi);
  // The drafts live as long as this screen, so leaving the pathname (or the tab, or the side screen) loses them; closing or changing the
  // drawer, or the Scope, keeps them. The question covers the drafts of every Scope. An open state change asks through its own guard, and the Kernel puts both into one question.
  useUnsavedGuard(comments.unsent);
  return <IssueCommentHost.Provider value={comments}>{children}</IssueCommentHost.Provider>;
}

const ui: Presentation = {
  useReading: useDetailReading,
  issueDetail: parts => {
    const issueId = parts.issueId.toLowerCase();
    return <LifecycleIssueDetail key={JSON.stringify([issueId, parts.linkedRequest?.key])} parts={{ ...parts, issueId }} />;
  },
  issueAttachmentOwner: ({ issueId, admitRound, children }) =>
    <IssueAttachmentOwner issueId={issueId.toLowerCase()} admitRound={admitRound}>{children}</IssueAttachmentOwner>,
  vfItemDetail: parts => <LifecycleVfItemDetail key={parts.itemId} parts={parts} />,
  page: parts => <LifecycleFrame parts={parts} />,
  // The app injects the body (round-source-slot.ts); read at render so a late `setRoundSourceView` is seen. Fill layout gives the slot the Round pane's remaining height; the table keeps its own row scrolling on short viewports.
  get sourceView() {
    const View = roundSourceView();
    return View ? (parts: Parameters<NonNullable<Presentation['sourceView']>>[0]) => <RoundSourceSlot View={View} parts={parts} /> : undefined;
  },
  table: parts => <MetadataTable {...parts} />,
  drawer: parts => <LifecycleDrawer parts={parts} />,
  timeline: (events, projectId, rounds) => <ProjectTimeline events={events} projectId={projectId} rounds={rounds} />,
  trust: (reasons, completedAt) => completedAt ? <DataTrustIndicator summary wrap showWithoutTrust trust={null} assessments={reasons.length ? [{ kind: 'coverage', state: 'unknown', reason: 'check_failed', detail: reasons.join(', ') }] : []} /> : null,
};

const protectedUi: ProtectedPresentation = { ...ui, region: parts => <DetailRegions {...parts} /> };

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
    const view = url.searchParams.get('view');
    const model = /^\/log\/knowledge\/models\/([^/]+)$/.exec(url.pathname);
    if (match?.[1] && isUuid(match[1]) && (!match[2] || isUuid(match[2]))) {
      const node = match[1].toLowerCase() === params.projectId?.toLowerCase() ? pageParam('node') : null;
      const round = match[2] ? projectRoundAddress(match[2], view && isLegacyRoundView(view) ? view : undefined) : {};
      navigate(linkTo('log-model-project', { params: { projectId: match[1] }, returnTo: true, page: {
        ...Object.fromEntries(url.searchParams), ...round, node,
      } }));
    }
    else if (model?.[1] && isUuid(model[1])) navigate(linkTo('log-knowledge-model', { params: { modelId: model[1] }, returnTo: true }));
    else if (url.pathname === '/log/models') navigate(linkTo('log-models'));
    else if (url.pathname === '/log/validation-requests') navigate(linkTo('log-validation-requests', { page: Object.fromEntries(url.searchParams) }));
  }, [navigate, linkTo, params.projectId, pageParam]);
  // The first session/revision this page instance saw; a later one means the screen was replaced under the user.
  const firstSession = useRef(`${user.id}:${revision}`);
  const replaced = firstSession.current !== `${user.id}:${revision}`;
  const scopeValidation = useScopeValidationId();
  const sessionGeneration = `${adapterEpoch(adapter)}:${revision}:${user.id}`;
  const props = useMemo<ScreenProps>(() => ({ api: protectedLifecycleApi, ui, state: Object.fromEntries(page), setState: (patch, options) => setPage(Object.fromEntries(Object.entries(patch).map(([k,v]) => [k, v ?? null])), options), actorId: user.id, sessionGeneration, workspaceId: 'default', canProject: can(PROJECT_MANAGE), canRound: can(ROUND_MANAGE), canGate: can(GATE_DECIDE), canContribute: can(ISSUE_CONTRIBUTE), canLink: can(ISSUE_LINK), selection: pageParam('request') ?? undefined, setSelection: id => setPage({ request: id ?? null }),
    // The RuleSet history of the validation rules menu (#1496); a registry without that menu shows the name without a link.
    RuleSetLink: ({ ruleSetKey, children }) => { let href: string | null = null; try { href = linkTo('log-rules', { page: { ruleSetKey } }); } catch { href = null; } return href ? <PlatformLink className="min-w-0 truncate text-accent-primary hover:underline" href={href}>{children}</PlatformLink> : children; } }), [page, user.id, sessionGeneration, can, pageParam, setPage, linkTo]);
  const projectId = params.projectId?.toLowerCase();
  const roundId = params.roundId?.toLowerCase();
  const [resetLogsFor, setResetLogsFor] = useState<string>();
  const clearLogsReset = useCallback(() => setResetLogsFor(undefined), []);
  const isWorkspace = !!projectId && !roundId;
  const returnTo = isWorkspace && pageParam('round') ? pageParam('returnTo') : null;
  const uncheckedReturn = returnTo !== null &&
    !acceptsRoundReturn(platform.registry, returnTo, platform.global.scopeId, platform.returnOrigin());
  useLayoutEffect(() => {
    if (uncheckedReturn) setPage({ returnTo: null }, { replace: true });
  }, [uncheckedReturn, setPage]);
  const logsResetKey = `${sessionGeneration}:${projectId}`;
  const recoveringLogsAddress = resetLogsFor === logsResetKey && pageParam('stage') === 'validate' && !pageParam('round');
  const selection = pageParam('request');
  const register = pageParam('register');
  const keys = usePageKeyRules([
    { key: 'register', label: registrationText.title, valid: value => value === 'new' || isUuid(value) },
    { key: 'node', label: { ko: '계층 노드', en: 'Hierarchy node' }, valid: isModelHierarchyNodeId },
    ...(isWorkspace ? [{ key: 'round', label: { ko: '차수', en: 'Round' }, valid: isUuid }] : []),
    ...['request', 'attempt', 'rule', 'issue', 'vendorId', 'modelId'].map(key => ({ key, label: { ko: key, en: key }, valid: isUuid })),
    { key: 'processId', label: { ko: '공정', en: 'Process' }, valid: v => v === 'none' || isUuid(v) },
    ...['page', 'requestsPage', 'rulesPage'].map(key => ({ key, label: { ko: '페이지', en: 'Page' }, valid: (v: string) => /^[1-9]\d{0,6}$/.test(v) && Number(v) <= 1000001 })),
    { key: 'q', label: { ko: '검색', en: 'Search' }, valid: v => v.length <= MODEL_SEARCH_MAX_LENGTH },
    { key: 'stage', label: { ko: '개발 단계', en: 'Stage' }, valid: v => isWorkspace || ['registered','kickoff','alpha','beta','completed','cancelled','empty'].includes(v) },
    { key: 'validation', label: { ko: '검증 상태', en: 'Validation' }, valid: v => ['none','queued','claimed','pass','fail','incomplete'].includes(v) },
    { key: 'state', label: { ko: '요청 상태', en: 'Request state' }, valid: v => ['queued','claimed','succeeded','failed','cancelled','expired'].includes(v) },
    { key: 'priority', label: { ko: '우선순위', en: 'Priority' }, valid: v => ['0','1','2'].includes(v) },
    { key: 'tab', label: { ko: '탭', en: 'Tab' }, valid: v => ['rounds','history'].includes(v) },
    { key: 'vfItem', label: { ko: '로그 검증 항목', en: 'Log validation item' }, valid: isVfItemId },
    { key: 'diagnosticRule', label: lifecycleMessages.diagnosticRuleLabel, valid: isUuid },
    { key: 'diagnostic', label: lifecycleMessages.diagnosticLabel, valid: isDiagnosticSelection },
    { key: 'view', label: { ko: '보기', en: 'View' }, valid: v => isLegacyRoundView(v) || (isWorkspace && v === 'results') },
    { key: 'sourceTab', label: { ko: '원본/시퀀스', en: 'Source tab' }, valid: v => v === 'raw' || v === 'sequence' },
    { key: 'sourceFocus', label: { ko: '근거 위치', en: 'Evidence location' }, valid: v => { const m = /^([1-9]\d{0,6}):([1-9]\d*)$/.exec(v); return !!m && Number.isSafeInteger(Number(m[2])); } },
    { key: 'sourceDrawer', label: { ko: '서랍', en: 'Drawer' }, valid: v => v === 'record' },
    { key: 'result', label: { ko: '규칙 결과', en: 'Rule result' }, valid: v => ['all','problems','PASS','FAIL','ERROR','WARN','NOT_CHECKED','SKIPPED','NOT_APPLICABLE'].includes(v) },
    ...['required','active'].map(key => ({ key, label: { ko: key, en: key }, valid: (v: string) => ['true','false'].includes(v) })),
    { key: 'sort', label: { ko: '정렬', en: 'Sort' }, valid: v => ['code','vendorName','stage','updatedAt','ruleId','result','required'].includes(v) },
    // Real instants with an offset; an old offset-less value is a KST wall clock and still accepted (#2587).
    ...['requestedFrom','requestedTo'].map(key => ({ key, label: { ko: key, en: key }, valid: isRequestPeriodValue })),
  ]);
  function recoverPageKeys() {
    if (!keys.badKeys.includes('round')) return keys.recover();
    const recoverLogs = isWorkspace && pageParam('stage') === 'logs';
    if (recoverLogs) setResetLogsFor(logsResetKey);
    props.setState?.({ ...workspaceRoundPanelAddress, ...Object.fromEntries(keys.badKeys.map(key => [key, undefined])),
      ...(recoverLogs ? { stage: 'validate' } : {}) });
  }
  const searchPeople = platform.searchPeople;
  const ownerName = personFallbackLabel({ id: user.id, displayName: user.name, unavailableText: '' });
  const ownerCandidates = ownerName ? [{ userId: user.id, displayName: ownerName, affiliation: '' }] : [];
  const invalid = (projectId && !isUuid(projectId)) || (roundId && !isUuid(roundId)) || (selection && !isUuid(selection));
  return <MenuQueryHost navigate={navigateScreen} time={time} lang={lang} ids={lifecycleIds} useUnsavedGuard={useRoundUnsavedGuard}><ReplacedScreen.Provider value={replaced}><div key={sessionGeneration} className="contents"><IssueCommentScope><VfIssueDraftScope api={protectedLifecycleApi}><Fragment key={`${platform.global.scopeId}:${scopeValidation}`}><PeopleNamesScope>
    {keys.invalid ? ui.page({ title: tx(platform.route?.menu.label ?? lifecycleMessages.pageFallback), children: <PageKeyWarning sentences={keys.sentences} onRecover={recoverPageKeys} /> }) : invalid ? ui.page({ title: tx(lifecycleMessages.pageFallback), children: <p role="alert" className="text-sm">{tx(lifecycleMessages.invalidId)}</p> }) : projectId ? <ProjectScreen key={projectId} {...props} projectId={projectId} canReview={can(ITEM_DECIDE)} {...(recoveringLogsAddress ? { recoverLogsAddress: clearLogsReset } : {})} api={protectedLifecycleApi} protectedRegion={protectedUi} {...(roundId ? { roundId } : { files: {
      materials: (id, rows) => <WorkspaceMaterials projectId={id} rows={rows} />,
      materialUpload: (id, subject) => <WorkspaceMaterialUpload key={id} projectId={id} subject={subject} />,
      logUpload: (id, project, recovery) => <WorkspaceLogUpload key={String(props.canRound)} projectId={id} project={project} {...recovery} />,
      formatCount: count => formatNumber(count, lang),
      resultSend: {
        sendForm: (id, disabledReason, reasonId, labels, visibility) => <WorkspaceSendForm key={id} roundId={id} sentLabel={labels.sent} submitLabel={labels.submit} {...visibility} disabledReason={disabledReason} reasonId={reasonId} />,
        exportResults: exportWorkspaceResults,
      },
      previewEvidence: (id, file, line, opener, onClose) => workspaceEntryExcerpt({ ui, roundId: id, file, line, opener, onClose }),
      logs: (round, { suspended }) => <WorkspaceLogTable key={round.id} ui={ui} round={round} suspended={suspended} />,
    } })} /> : platform.route?.menu.id === 'log-validation-requests' ? <RequestsScreen {...props} selection={selection?.toLowerCase()} api={protectedLifecycleApi} detailDrawer={ui.drawer} emptyModelSearchAction={<MissingModelRegistration />} title={tx(lifecycleMessages.requests)} /> : register === 'new' ? <RegistrationEntry /> : register && isUuid(register) ? <RegistrationPage key={register.toLowerCase()} ui={protectedUi} modelId={register.toLowerCase()} draftScope={platform.global.scopeId} projectOwner={searchPeople ? {
      Picker: PersonPicker,
      search: searchPeople,
      initialOptions: ownerCandidates,
      initialOptionsLabel: tx(lifecycleMessages.ownerCandidates),
    } : undefined} /> : <ProtectedModelsScreen {...props} api={protectedLifecycleApi} emptySearchAction={<MissingModelRegistration />} title={tx(lifecycleMessages.models)} />}
  </PeopleNamesScope></Fragment></VfIssueDraftScope></IssueCommentScope></div></ReplacedScreen.Provider></MenuQueryHost>;
}

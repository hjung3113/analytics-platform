import { useCallback, useContext, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode, type RefObject } from 'react';
import { useHostIds } from '../../lib/host/host-seam';
import { FeatureTimestamp } from '../../components/FeatureTimestamp';
import { X } from 'lucide-react';
import { Badge, Button, Checkbox, FieldList, FieldRow, Select, SelectContent, SelectItem, SelectTrigger, SelectValue, StatusBadge, Tabs, TabsContent, TabsList, TabsTrigger, ToggleGroup, ToggleGroupItem, isFocusUnclaimed, useFocusHome } from '@ap/ui';
import { ISSUE_STATE_TEXT, RESULT_ORDER, STATE_TEXT, type Attempt, type OpinionScale, type Page, type Project, type ProtectedLifecycleApi, type ProtectedPresentation, type ReadState, type RequestRow, type RoundDetail, type RoundWorkspace, type RuleResult, type ScreenProps, type TableParts, type ValidationIssueRow } from './contracts';
import { ActorName, DiscardedIssueLink, IssueLink, IssueRegister, IssueTablePage, RoundDiscussion, useDiscussionController, useIssueTableRead, type DiscussionController } from './Discussion';
import { OpinionCell, OpinionHistory, UnlinkedOpinions } from './Opinions';
import { gateSubject, GatePanel, RoundGateOwner, type GateController } from './GatePanel';
import { LifecycleForm } from './forms';
import { Attempts, QueueWindow, RequestRegister, engineProfileLabel } from './RequestsScreen';
import { Choice, Disclosure, GateBadge, hasPageNavigation, LIFECYCLE_PAGE_SIZE, Pager, HeldRegion, ReadView, Section, StateBadge } from './presentation';
import { pageMove, usePageValue } from './usePageValue';
import { decisiveReference, matchesRoundRequest, useRoundExecution } from './RoundExecution';
import { RoundLeave, type LeaveRound } from './RoundLeave';
import { RuleEvidence } from './EvidenceRows';
import { EvidenceExcerptDrawer, EvidenceExcerptText } from './EvidenceExcerptDrawer';
import { Diagnostics } from './Diagnostics';
import { diagnosticMessages } from './Diagnostics.messages';
import { projectText, requestsText, sharedText, workspaceText } from './messages';
import { roundText } from './Round.messages';
import { VfReviewPanel, VfWithdrawn, overviewOf, useVfAccess, withdrawal } from './VfReviewPanel';
import { useVfWriteController } from './VfWriteController';
import { vfText } from './VfReview.messages';
import type { VfOverview, VfReview, VfTarget } from './VfReview.types';
import { useHostText } from '../../lib/host/host-text';
import { WorkspaceValidation } from './WorkspaceValidation';
import { useLifecycleNavigate } from './host';
import { awaitsReadAnswer, evaluateSubject, hasReadAnswer, isReadBlocked, isReadPending, proveRead, requireRight } from './readAdmission';
import { useSubject } from './protectedSubject';
import { CurrentRoundContent, RoundHeldContent, RoundWriteHold, useRoundHold } from './roundHold';

type WorkspaceRoundOptions = {
  linkedGate: boolean;
  canWriteLinkedGate: boolean;
  mode: 'validate' | 'review' | 'gate' | undefined;
  round: RoundWorkspace['rounds'][number];
  formatCount(value: number): string;
  suspended: boolean;
  hidden?: boolean;
  history?: { form: HistoryForm | null; open(form: HistoryForm, round: HistoryRound): void };
  takeResultFocus?: () => void;
  previewEvidence?: ComponentProps<typeof WorkspaceValidation>['previewEvidence'];
};
type RoundProject = Pick<Project, 'id' | 'model' | 'softwareLabel'>;

/** No page that way. The button stays focusable: a native `disabled` would drop the focus of the person who just pressed it. Looks the same as `disabled`. */
const pageEnd = (end: boolean) => end ? { 'aria-disabled': true, className: 'pointer-events-none opacity-50' } : {};
function View({ active, embedded, className, ...parts }: ComponentProps<typeof TabsContent> & { active: boolean; embedded: boolean }) {
  if (!embedded) return <TabsContent {...parts} className={className} />;
  return active ? <TabsContent {...parts} className={className ?? 'grid min-w-0 gap-2'} /> : null;
}

const roundSectionFocus = 'scroll-mt-(--round-sticky-offset) focus-visible:rounded-md focus-visible:outline focus-visible:outline-focus-ring';

function focusRoundSection(section: HTMLElement, onFocus?: () => void) {
  const scroll = () => section.scrollIntoView({ block: 'start' });
  const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(() => {
    if (section.ownerDocument.activeElement === section) scroll();
  });
  // Focus in the commit of the new address, so no home of a part that left takes it in between. The scroll waits for the layout.
  section.focus({ preventScroll: true });
  const frame = requestAnimationFrame(() => {
    if (isFocusUnclaimed(section.ownerDocument)) section.focus({ preventScroll: true });
    scroll();
    if (section.parentElement) observer?.observe(section.parentElement);
    onFocus?.();
  });
  return () => {
    cancelAnimationFrame(frame);
    observer?.disconnect();
  };
}

/** Declared widths: the opinion column holds its grade, mark and «설비사 질의» chips in one row, and the Korean total fits the table beside an open detail drawer. */
const RULE_COL_SIZE = {
  ko: { rule: 240, result: 100, observed: 136, opinion: 196 },
  en: { rule: 200, result: 136, observed: 140, opinion: 220 },
} as const;
const DEFECT_COL_SIZE = { ko: { no: 72, state: 96, assignee: 110, comments: 90, occurrences: 120 }, en: { no: 72, state: 128, assignee: 120, comments: 108, occurrences: 248 } } as const;
/** Wire values become display text only through these checks: an unknown state or a malformed number reads as such. */
const issueStateText = (state: string) => Object.hasOwn(ISSUE_STATE_TEXT, state) ? ISSUE_STATE_TEXT[state as keyof typeof ISSUE_STATE_TEXT] : roundText.unknownState;
const issueNo = (displayNo: number) => Number.isSafeInteger(displayNo) && displayNo > 0 ? `VI-${displayNo}` : '';

function Excerpt({ api, ui, ruleResultId, evidenceIndex, onClose }: Pick<ScreenProps, 'api' | 'ui'> & { ruleResultId: string; evidenceIndex: number; onClose(): void }) {
  const { tx } = useHostText();
  // Only mounted after the person's explicit read; every mount starts a fresh read with no prior answer. A deleted excerpt has no
  // authoritative cause (admin deletion and retention purge answer alike, R3), so it reads as an unknown state, never as «expired».
  const q = api.useRead<{ deleted: boolean; excerpt: string | null }>('excerpt', { ruleResultId, evidenceIndex });
  const subject = evaluateSubject(JSON.stringify([ruleResultId, evidenceIndex]), proveRead(q, data => data));
  return <EvidenceExcerptDrawer ui={ui} subject={subject} title={tx(roundText.excerptTitle)} onClose={onClose}>{q.denied ? <p role="alert" className="text-sm">{tx(roundText.excerptDenied)}</p> : <ReadView query={{ ...q, data: subject.value }} empty={tx(roundText.excerptEmpty)}>{data => data.deleted ? <p className="text-sm">{tx(roundText.excerptDeleted)}</p> : <EvidenceExcerptText>{data.excerpt}</EvidenceExcerptText>}</ReadView>}</EvidenceExcerptDrawer>;
}
/** The compact table omits repeated sentences; the detail retains the complete server text. */
function observationSummary(value: string | null, fallback: string) { return value ? [...new Set(value.split(/(?<=[.!?])\s+/u))].join(' ') : fallback; }
type ExcerptLocator = { attemptId: string; id: string; index: number };

function useRuleTableRead(props: ScreenProps, attempt: Attempt | undefined, { result, required, sort }: {
  result: string; required: boolean; sort: string;
}) {
  const { api } = props;
  const attemptKey = attempt?.id;
  const [page, setPage] = usePageValue(props, 'rulesPage', 0);
  const [grade, setGrade] = useState({ attemptKey, value: 'all' });
  if (grade.attemptKey !== attemptKey) {
    setGrade({ attemptKey, value: 'all' });
    if (!props.state && page !== 0) setPage(0);
  }
  const opinionGrade = grade.attemptKey === attemptKey ? grade.value : 'all';
  const setOpinionGrade = (value: string) => setGrade({ attemptKey, value });
  const hasOpinions = (attempt?.opinionCount ?? 0) > 0;
  const useScale = api.useSharedRead ?? api.useRead;
  const scale = useScale<OpinionScale>('opinionScale', {}, hasOpinions);
  const declared = hasOpinions && scale.status === 'done' && !!scale.data?.grades.length;
  const appliedGrade = declared ? opinionGrade : 'all';
  const query = api.useRead<Page<RuleResult>>('ruleResults', {
    attemptId: attemptKey, page, pageSize: LIFECYCLE_PAGE_SIZE, sorting: [{ id: sort, desc: false }],
    ...(result === 'all' ? {} : { results: result === 'problems' ? RESULT_ORDER.filter(r => r !== 'PASS' && r !== 'NOT_APPLICABLE') : [result] }),
    ...(required ? { required: true } : {}),
    ...(appliedGrade === 'all' ? {} : { opinionGrade: appliedGrade === 'none' ? 'none' : appliedGrade.slice('grade:'.length) }),
  }, !!attempt);
  return { query, page, setPage, hasOpinions, scale, declared, appliedGrade, opinionGrade, setOpinionGrade };
}

function RuleTable(props: ScreenProps & { workspaceEmbedded?: boolean; round: RoundDetail; attempt: Attempt; requestId: string; result: string; onResultChange(value: string): void; required: boolean; sort: string; detailVisible: boolean; excerptLocator: ExcerptLocator | null; setExcerptLocator(locator: ExcerptLocator | null): void; discussion: DiscussionController; onOpenIssue(issueId: string): void; read: ReturnType<typeof useRuleTableRead>; onOpenDiagnostic(ruleResultId: string): void; /** Opens a rule, opinion or excerpt as one move: `patch` plus closing the open issue, `apply` once it lands (`pageMove`). */ onOpenDetail(patch: Record<string, string | undefined>, apply: () => void, local?: () => void): void; onOpenSource?: (order: number, line: number) => void }) {
  const { lang, tx } = useHostText();
  const { shortUuidsIn } = useHostIds();
  const { api, ui, round, attempt, result, required, sort, read } = props;
  const { query, page, setPage, hasOpinions, scale, declared, appliedGrade, opinionGrade, setOpinionGrade } = read;
  const [item, setItem] = usePageValue(props, 'rule', '', ['issue']);
  const [opinion, setOpinion] = useState<string | null>(null);
  const { excerptLocator, setExcerptLocator } = props;
  const excerpt = excerptLocator?.attemptId === attempt.id && excerptLocator.id === item ? excerptLocator : null;
  const closeExcerpt = () => setExcerptLocator(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  // Each opener is one move (`onOpenDetail`): the open issue closes in the same write, and the detail opens once it lands.
  const openOpinion = (key: string) => props.onOpenDetail({}, () => { closeExcerpt(); setOpinion(key); });
  const openExcerpt = (id: string, index: number) => props.onOpenDetail({}, () => { setOpinion(null); setExcerptLocator({ attemptId: attempt.id, id, index }); });
  const openRule = (rule: RuleResult, opener: HTMLElement) => props.onOpenDetail({ request: props.requestId, attempt: attempt.id, rule: rule.id },
    () => { returnFocusRef.current = opener; setOpinion(null); closeExcerpt(); }, () => setItem(rule.id));
  const handlers = useRef({ openRule, openOpinion });
  useLayoutEffect(() => { handlers.current = { openRule, openOpinion }; });
  // SDK cell renderers keep their component identity so URL selection does not detach the opener.
  const columns = useMemo<TableParts<RuleResult>['columns']>(() => [
    { id: 'rule', header: roundText.colRuleDetail[lang], size: RULE_COL_SIZE[lang].rule, sortable: false, cell: r => {
      const description = r.expected ?? (r.required ? roundText.requiredRule[lang] : roundText.optionalRule[lang]);
      const ruleLabel = shortUuidsIn(r.ruleId);
      return <Button variant="link" size="toolbar" className="h-auto max-w-full justify-start whitespace-normal text-left" title={r.ruleId} aria-label={`${ruleLabel} · ${description} ${roundText.openDetail[lang]}`} onClick={event => handlers.current.openRule(r, event.currentTarget)}><span className="line-clamp-2 text-sm"><span className="whitespace-nowrap font-mono text-xs">{ruleLabel}</span> · {description}</span></Button>;
    } },
    { id: 'result', header: roundText.colResult[lang], size: RULE_COL_SIZE[lang].result, sortable: false, cell: r => <StateBadge value={r.result} /> },
    { id: 'observed', header: roundText.colObserved[lang], size: RULE_COL_SIZE[lang].observed, sortable: false, cell: r => <span className="line-clamp-2 break-keep text-xs">{observationSummary(r.observed, roundText.noObservation[lang])}</span> },
    ...(hasOpinions ? [{ id: 'opinion', header: roundText.opinion[lang], size: RULE_COL_SIZE[lang].opinion, sortable: false as const, cell: (r: RuleResult) => <OpinionCell itemKey={r.ruleId} opinion={r.opinion} onOpen={() => handlers.current.openOpinion(r.ruleId)} /> }] : []),
  ], [hasOpinions, lang, shortUuidsIn]);
  const data = query.status === 'done' ? query.data : null;
  const answered = !!data;
  let summary: string = tx(roundText.resultsUnavailable);
  if (query.status === 'loading') summary = tx(roundText.resultsLoading);
  else if (data) summary = tx(roundText.resultCount(data.total, attempt.ruleCount));
  const resetFilters = () => { props.onResultChange('all'); setOpinionGrade('all'); };
  let opinionControl: ReactNode = null;
  if (hasOpinions) {
    if (scale.status === 'loading') opinionControl = <span className="text-xs">{tx(roundText.scaleLoading)}</span>;
    else if (scale.status !== 'done' || !scale.data) opinionControl = <ReadView query={scale}>{() => null}</ReadView>;
    else if (!declared) opinionControl = <span className="text-xs text-text-secondary">{tx(roundText.scaleUndeclared)}</span>;
    else opinionControl = <Select value={opinionGrade} onValueChange={value => { setOpinionGrade(value); setPage(0); }}><SelectTrigger aria-label={tx(roundText.opinionGrade)}><SelectValue /></SelectTrigger><SelectContent><SelectItem value="all">{tx(sharedText.all)}</SelectItem>{scale.data.grades.map(g => <SelectItem key={g.key} value={`grade:${g.key}`}>{g.label}</SelectItem>)}<SelectItem value="none">{tx(roundText.noOpinion)}</SelectItem></SelectContent></Select>;
  }
  const pageControls = <div className="flex min-w-0 flex-wrap items-center gap-2"><div role="group" aria-label={tx(roundText.ruleFiltersLabel)} className="flex flex-wrap items-center gap-2">
    <ToggleGroup type="single" appearance="filter" size="sm" aria-label={tx(roundText.resultScope)} value={result} onValueChange={next => { if (next) props.onResultChange(next); }}><ToggleGroupItem value="all" appearance="selected-filter">{tx(sharedText.all)}</ToggleGroupItem><ToggleGroupItem value="problems" appearance="selected-filter">{tx(roundText.problems)}</ToggleGroupItem></ToggleGroup>
    <div role="group" aria-label={tx(roundText.verdictFiltersLabel)} className="flex flex-wrap items-center gap-1">{RESULT_ORDER.map(key => { const label = STATE_TEXT[key] ? tx(STATE_TEXT[key]) : key; return <Button key={key} size="toolbar" variant={result === key ? 'secondary' : 'ghost'} aria-label={`${label} ${attempt.counts[key] ?? 0}`} aria-pressed={result === key} onClick={() => props.onResultChange(result === key ? 'problems' : key)}>{label} <strong>{attempt.counts[key] ?? 0}</strong>{result === key ? <X className="size-3" aria-hidden /> : null}</Button>; })}</div>
    </div>{hasOpinions ? <div className="flex min-w-0 items-center gap-2"><span className="whitespace-nowrap text-xs text-text-secondary">{tx(roundText.opinionGradePrefix)}</span>{opinionControl}</div> : null}
  </div>;
  return <div className="grid min-w-0 gap-2">
    {!answered ? <ReadView query={query}>{() => null}</ReadView> : null}
    {ui.table({
      title: tx(roundText.ruleResultsTitle), hideTitle: true, compact: true, fill: !props.workspaceEmbedded, filterKey: JSON.stringify([attempt.id, result, required, sort, appliedGrade, page]),
      rows: data?.rows ?? [], activeRowId: item, preferenceKey: 'log-lifecycle-rule-results-workbench', pageControls, summary,
      emptyAction: answered ? <Button variant="secondary" size="toolbar" onClick={resetFilters}>{tx(roundText.showAll)}</Button> : null,
      pagination: data && hasPageNavigation(page, data.total) ? <Pager page={page} total={data.total} onChange={setPage} /> : null,
      columns,
    })}
    {hasOpinions ? <UnlinkedOpinions api={api} ui={ui} attemptId={attempt.id} onOpen={openOpinion} /> : null}
    {props.detailVisible ? opinion !== null ? <OpinionHistory key={opinion} api={api} ui={ui} attemptId={attempt.id} itemKey={opinion} onClose={() => setOpinion(null)} /> : excerpt ? <Excerpt key={`${excerpt.id}:${excerpt.index}`} api={api} ui={ui} ruleResultId={excerpt.id} evidenceIndex={excerpt.index} onClose={closeExcerpt} /> : item ? <SelectedRuleDetail key={item} api={api} ui={ui} round={round} attempt={attempt} item={item} returnFocusRef={returnFocusRef} onClose={() => setItem('')} onExcerpt={openExcerpt} onOpinion={openOpinion} onOpenSource={props.onOpenSource} onOpenDiagnostic={props.onOpenDiagnostic} {...(props.canLink ? { link: { controller: props.discussion, onOpenIssue: props.onOpenIssue } } : { discardedLink: { controller: props.discussion, onOpenIssue: props.onOpenIssue } })} /> : null : null}
  </div>;
}
/** The existing contract has no UUID filter/detail read: scan unfiltered pages only for an explicit selection.
 * This query is independent of the table's page, result and opinion filters, including on URL reload. */
function SelectedRuleDetail({ api, ui, round, attempt, item, returnFocusRef, onClose, onExcerpt, onOpinion, onOpenSource, onOpenDiagnostic, link, discardedLink }: Pick<ScreenProps, 'api' | 'ui'> & { round: RoundDetail; attempt: Attempt; item: string; returnFocusRef: RefObject<HTMLElement | null>; onClose(): void; onExcerpt(id: string, index: number): void; onOpinion(key: string): void; onOpenDiagnostic(ruleResultId: string): void; onOpenSource?: ((order: number, line: number) => void) | undefined; /** Present only with `lifecycle:issue-link`. */ link?: { controller: DiscussionController; onOpenIssue(issueId: string): void }; discardedLink?: { controller: DiscussionController; onOpenIssue(issueId: string): void } }) {
  const { tx } = useHostText();
  const [page, setPage] = useState(0);
  const query = api.useRead<Page<RuleResult>>('ruleResults', { attemptId: attempt.id, page, pageSize: 25, sorting: [{ id: 'ruleId', desc: false }] });
  const ruleSubject = evaluateSubject(JSON.stringify([attempt.id, item]), proveRead(query,
    answer => answer?.rows.find(row => row.id === item) ?? null));
  const selectedRule = ruleSubject.value;
  const searching = query.status === 'done' && !!query.data && !selectedRule && (page + 1) * 25 < query.data.total;
  useEffect(() => { if (searching) setPage(previous => previous + 1); }, [searching, page]);
  const title = tx(roundText.ruleDetailTitle);
  return ui.drawer({ subject: ruleSubject, fallbackTitle: title, ...(selectedRule ? { id: selectedRule.ruleId } : {}), title, subtitle: tx(roundText.attemptSubtitle(round.seq, attempt.attemptNo)), returnFocusRef, requestClose: onClose, body: <ReadView query={query}>{() => selectedRule ? <div className="grid min-w-0 gap-4 break-keep"><div className="flex flex-wrap items-center gap-2"><StateBadge value={selectedRule.result} /><span className="text-xs">{selectedRule.required ? tx(sharedText.required) : tx(sharedText.optional)}</span></div><dl className="grid gap-2 text-sm"><dt className="font-semibold">{tx(sharedText.expected)}</dt><dd className="whitespace-pre-wrap">{selectedRule.expected ?? tx(sharedText.none)}</dd><dt className="font-semibold">{tx(sharedText.observed)}</dt><dd className="whitespace-pre-wrap">{selectedRule.observed ?? tx(sharedText.none)}</dd></dl><Button variant="link" size="toolbar" className="justify-self-start" onClick={() => onOpenDiagnostic(selectedRule.id)}>{tx(diagnosticMessages.openDiagnostics)}</Button><RuleEvidence api={api} rule={selectedRule} round={round} onOpenSource={onOpenSource} onExcerpt={index => onExcerpt(selectedRule.id, index)} /><Section title={tx(roundText.opinion)}>{selectedRule.opinion ? <OpinionCell itemKey={selectedRule.ruleId} opinion={selectedRule.opinion} onOpen={() => onOpinion(selectedRule.ruleId)} /> : <p className="text-xs text-text-secondary">{tx(roundText.noOpinion)}</p>}</Section>{link ? <IssueLink api={api} round={round} attemptId={attempt.id} rule={selectedRule} controller={link.controller} onOpenIssue={link.onOpenIssue} /> : discardedLink ? <DiscardedIssueLink ruleId={selectedRule.id} controller={discardedLink.controller} onOpenIssue={discardedLink.onOpenIssue} /> : null}</div> : searching ? <p role="status" className="text-sm">{tx(sharedText.loading)}</p> : <p role="alert" className="text-sm">{tx(roundText.ruleMissing)}</p>}</ReadView> });
}
/** One page owner for the whole project read, so arrival focus survives loading and error states. */
type RoundFrameProps = ScreenProps & { protectedRegion: Pick<ProtectedPresentation, 'region'>; api: ProtectedLifecycleApi; roundId: string; projectId: string; projectQuery: ReadState<RoundProject>; roundsNotice?: ReactNode; workspaceRound?: WorkspaceRoundOptions; onWorkspaceReview?(target: VfTarget): void; onWorkspaceGateDetail?(patch: Record<string, string>): void; /** Lent to the page: its own moves inside the Round ask through it. */ leaveRef?: RefObject<LeaveRound | null> };
export function RoundFrame(props: RoundFrameProps) {
  const workspaceMode = props.workspaceRound?.mode;
  const [roundVisited, setRoundVisited] = useState(false);
  if (workspaceMode && !roundVisited) setRoundVisited(true);
  const readRound = !props.workspaceRound || !!workspaceMode || roundVisited;
  const exactProject = proveRead(props.projectQuery, value => value?.id === props.projectId ? value : null);
  const round = props.api.useRead<RoundDetail>('roundDetail', { roundId: props.roundId },
    readRound && (hasReadAnswer(exactProject) || awaitsReadAnswer(exactProject)));
  const { canGate, projectId, projectQuery, roundId, actorId, sessionGeneration } = props;
  const gateInputs = { canGate, roundId, projectId, round, project: projectQuery,
    requireOpenRound: !!props.workspaceRound };
  const identity = JSON.stringify([sessionGeneration ?? actorId, projectId, roundId]);
  const gate = useSubject(gateSubject(identity, gateInputs));
  const frame = { ...props, round };
  return props.workspaceRound ? <RoundGateOwner proof={round} gate={gate} api={props.api} actorId={actorId}>
    {gateController => <WorkspaceRoundFrame key={identity} {...frame} gateController={gateController} />}
  </RoundGateOwner> : <StandaloneRoundFrame key={identity} {...frame} gate={gate} />;
}

type RoundFrameReadProps = RoundFrameProps & { round: ReadState<RoundDetail> };
type RoundFrameViewProps = RoundFrameReadProps & { gateController: GateController };

function useRoundView(props: ScreenProps & { workspaceRound?: WorkspaceRoundOptions }) {
  const [excerptLocator, setExcerptLocator] = useState<ExcerptLocator | null>(null);
  const [localGateOpen, setLocalGateOpen] = useState(!props.workspaceRound && props.state?.view === 'gate');
  const gateInAddress = !!props.workspaceRound && !!props.setState;
  const gateOpen = props.canGate === true && (gateInAddress ? props.state?.view === 'gate' : localGateOpen);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const defaultView = props.workspaceRound ? props.workspaceRound.mode === 'validate' ? 'workspace-validation' : 'vf-review' : 'verify';
  const [pageView, setPageView] = usePageValue(props, 'view', defaultView, []);
  const [vfItem, setVfItem] = usePageValue(props, 'vfItem', '', []);
  const pageTab = pageView === 'gate' || (props.workspaceRound && pageView === 'results') ? 'verify' : pageView;
  const view = vfItem && props.state?.request && props.state.attempt ? 'vf-review' : pageTab;
  const setView = (next: string) => {
    if (vfItem && next !== 'vf-review' && props.setState) {
      props.setState({ view: next === defaultView ? undefined : next, vfItem: undefined });
    } else setPageView(next);
  };
  return { excerptLocator, setExcerptLocator, view, setView, vfItem, setVfItem, gateOpen, setGateOpen: setLocalGateOpen, returnFocusRef, setPageView };
}

function useRoundBoundary(frame: RoundFrameReadProps) {
  const { round, projectQuery, projectId, roundId, sessionGeneration, actorId } = frame;
  const { tx } = useHostText();
  const identity = JSON.stringify([sessionGeneration ?? actorId, projectId, roundId]);
  const project = proveRead(projectQuery, value => value?.id === projectId ? value : null);
  const ownRound = proveRead(round, value => value?.id === roundId && value.projectId === projectId ? value : null);
  const subject = useSubject(evaluateSubject(identity, ownRound, project));
  const exactRound = subject.subject;
  const active = exactRound.value && hasReadAnswer(project) ? { project: project.value, round: exactRound.value } : null;
  const [last, setLast] = useState(active);
  if (exactRound.isLost && last) setLast(null);
  else if (active && (last?.project !== active.project || last.round !== active.round)) setLast(active);

  const wrong = <p role="alert">{tx(roundText.wrongProjectRound)}</p>;
  const outcome = hasReadAnswer(project) ? <ReadView query={round}>{() => wrong}</ReadView>
    : <ReadView query={projectQuery}>{() => wrong}</ReadView>;
  return { subject, project, active, retained: active ?? (exactRound.isLost ? null : last), outcome };
}

function WorkspaceRoundFrame(frame: RoundFrameViewProps) {
  const { round, gateController, protectedRegion, ...props } = frame;
  const { subject, project, retained, outcome } = useRoundBoundary(frame);
  const visible = !!props.workspaceRound?.mode && !props.workspaceRound.suspended;
  if (!retained) {
    return visible && hasReadAnswer(project)
      ? <HeldRegion ui={protectedRegion} subject={subject.subject} outcome={outcome}>{() => null}</HeldRegion>
      : null;
  }
  return <RoundWorkbench {...props} gateController={gateController}
    project={retained.project} round={retained.round} roundProof={round} show={visible && subject.subject.isHeld}
    protectedSurface={{ ui: protectedRegion, subject, outcome, announce: hasReadAnswer(project) }} />;
}

function StandaloneRoundFrame(frame: RoundFrameReadProps & { gate: ReturnType<typeof useSubject<RoundDetail>> }) {
  const { protectedRegion: region, round, gate, ...props } = frame;
  const { tx } = useHostText();
  const { subject, project, active, retained, outcome } = useRoundBoundary(frame);
  const exactRound = subject.subject;
  const hold = useRoundHold(props.api, exactRound.keepsHeldOutput && !!retained, !!active);
  const navigation = useRoundView(props);
  const { view, setGateOpen, setPageView, returnFocusRef } = navigation;
  const openGate = () => {
    if (!hold.writes.canDispatch()) return;
    subject.send(() => pageMove(props, { view: undefined, vfItem: undefined, issue: undefined }, () => {
      if (hold.writes.canDispatch()) subject.send(() => setGateOpen(true));
    }, () => setPageView('verify')));
  };
  if (exactRound.isLost && navigation.excerptLocator) navigation.setExcerptLocator(null);
  const pageBody = retained?.round &&
    <RoundGateOwner proof={round} gate={gate} api={props.api} actorId={props.actorId}>{gateController =>
      <RoundWorkbench {...props} api={hold.trackedApi} gateController={gateController}
        navigation={navigation} project={retained.project} round={retained.round} roundProof={round} show={!!active}
        protectedSurface={{ ui: region, subject, outcome }} />
    }</RoundGateOwner>;
  const waiting = isReadPending(props.projectQuery) || hasReadAnswer(project) && isReadPending(round);
  const title = waiting ? tx(requestsText.roundLabel) : tx(roundText.roundTitle(
    hasReadAnswer(project) ? project.value.model?.code ?? tx(projectText.unknownModel) : tx(projectText.unknownModel),
    exactRound.value?.seq));
  return props.ui.page({
    title,
    crumbs: [{ projectId: props.projectId }],
    primaryAction: props.canGate === true && !!active && !hold.holding ? { label: tx(roundText.gateDecision), onSelect: openGate } : undefined,
    actionReturnFocusRef: returnFocusRef, layout: 'fill', trust: { reasons: [], completedAt: active ? round.completedAt : null },
    children: <RoundWriteHold.Provider value={hold.writes}>
      {view === 'source' && active && <p className="shrink-0 text-xs text-text-secondary">{tx(roundText.sourceInfo(active.round.sampleSet.files.length))}</p>}
      {pageBody || <HeldRegion ui={region} subject={exactRound} outcome={outcome}>{() => null}</HeldRegion>}
    </RoundWriteHold.Provider>,
  });
}

export type HistoryForm = 'register' | 'close';
type HistoryRound = Pick<RoundDetail, 'id' | 'seq' | 'version'>;

export function useRoundHistorySubject(identity: string, projectId: string, roundId: string, round: ReadState<RoundDetail>, project: ReadState<RoundProject>, allowed: boolean) {
  const projectProof = proveRead(project, value => value?.id === projectId ? value : null);
  // The draft can retry its exact Round. Project recovery belongs to the workspace.
  const projectRequirement = isReadBlocked(projectProof) ? { kind: projectProof.kind, gateClosed: projectProof.gateClosed } : projectProof;
  return useSubject(evaluateSubject(identity, proveRead(round, value =>
    value?.id === roundId && value.projectId === projectId && value.status === 'open' ? value : null),
  projectRequirement, requireRight(allowed)));
}

export function RoundHistoryDraft({ form, round, owner, hidden, onClose, readNotice, ...props }: ScreenProps & {
  api: ProtectedLifecycleApi; form: HistoryForm; round: HistoryRound; owner: ReturnType<typeof useRoundHistorySubject>;
  hidden: boolean; onClose(): void; readNotice?: ReactNode;
}) {
  const { tx } = useHostText();
  const writes = useContext(RoundWriteHold);
  const suspended = !owner.subject.isHeld || writes.locked;
  if (form === 'register') return <RequestRegister {...props} fixedRound={round} hidden={hidden}
    suspended={suspended} protectedApi={props.api} fixedRoundOwner={owner} readNotice={readNotice} onClose={onClose} />;
  if (hidden) return null;
  return <LifecycleForm {...props} name="roundClose" title={tx(roundText.roundClose)} initial={{ id: round.id }}
    version={round.version} suspended={suspended} canDispatch={() => writes.canDispatch() && owner.canSend()}
    isCurrent={owner.isCurrent} readNotice={readNotice} onClose={onClose} />;
}
type RoundWorkbenchProps = ScreenProps & {
  round: RoundDetail; project: RoundProject; roundProof: ReadState<RoundDetail>; projectQuery: ReadState<RoundProject>; gateController: GateController;
  workspaceRound?: WorkspaceRoundOptions; onWorkspaceReview?(target: VfTarget): void; onWorkspaceGateDetail?(patch: Record<string, string>): void; leaveRef?: RefObject<LeaveRound | null>;
  roundsNotice?: ReactNode; navigation?: ReturnType<typeof useRoundView>;
  protectedSurface: {
    ui: Pick<ProtectedPresentation, 'region'>;
    subject: ReturnType<typeof useSubject<RoundDetail>>;
    outcome: ReactNode;
    announce?: boolean;
  };
  api: ProtectedLifecycleApi;
};

const sameVfTarget = (a: VfTarget, b: VfTarget) => a.roundId === b.roundId && a.requestId === b.requestId && a.attemptId === b.attemptId;
const hasVfTarget = (target: VfTarget) => !!(target.requestId && target.attemptId);

/** The Round's address writes ask before they drop typed text. A `replace` only completes the address. */
function useAskingSetState({ setState }: Pick<ScreenProps, 'setState'>, roundId: string | undefined, leaveRef: RefObject<LeaveRound | null>): Pick<ScreenProps, 'setState'> {
  return useMemo(() => setState ? { setState: (patch, options) => {
    const write = () => setState(patch, options);
    // The project workspace adds its Round to every write.
    if (leaveRef.current && !options?.replace) leaveRef.current(roundId === undefined ? patch : { ...patch, round: roundId }, write);
    else write();
  } } : {}, [setState, roundId, leaveRef]);
}

function RoundWorkbench(frame: RoundWorkbenchProps & { show: boolean }) {
  const ownLeaveRef = useRef<LeaveRound | null>(null);
  const leaveRef = frame.leaveRef ?? ownLeaveRef;
  const props = { ...frame, ...useAskingSetState(frame, frame.workspaceRound && frame.round.id, leaveRef) };
  const { api, round: r, workspaceRound: workspace } = props;
  const { tx } = useHostText();
  const [review, setReview] = useState({ target: { roundId: r.id, requestId: '', attemptId: '' }, tabOpen: false });
  const reportReview = useCallback((target: VfTarget, tabOpen: boolean) => {
    setReview(previous => sameVfTarget(previous.target, target) && previous.tabOpen === tabOpen ? previous : { target, tabOpen });
  }, []);
  const vfTabOpen = props.show && (!workspace || workspace.mode === 'review') && review.tabOpen;
  const vfScope = JSON.stringify(review.target);
  const vfAccess = useVfAccess(vfScope, vfTabOpen);
  const vfWrites = useVfWriteController({
    api, target: review.target, sessionGeneration: props.sessionGeneration ?? props.actorId, workspaceId: props.workspaceId ?? 'default',
    epoch: vfAccess.epoch, onWithdraw: vfAccess.withdraw,
  });
  // Review supplies the proof while its tab is open. Otherwise keep a protected read of the owner's subject.
  const proofOn = props.show && hasVfTarget(review.target) && !vfTabOpen && !vfAccess.withdrawn;
  const vfProof = api.useRead<VfReview>('vfReviewItems', { ...review.target, limit: 1 }, proofOn);
  const vfBlock = proofOn ? withdrawal(vfProof) : null;
  if (vfBlock) vfAccess.withdraw(vfBlock, vfProof.notice, vfProof.noticeLabel);
  const proofPending = proofOn ? overviewOf(vfProof.status, vfProof.data)?.counts.pending : undefined;
  const { observeRead } = vfWrites;
  useLayoutEffect(() => {
    if (proofPending !== undefined) observeRead(proofPending, false);
  }, [proofPending, observeRead]);

  const [discussionVisited, setDiscussionVisited] = useState(false);
  const visitDiscussion = useCallback(() => setDiscussionVisited(true), []);
  const identity = JSON.stringify([props.sessionGeneration ?? props.actorId, r.projectId, r.id]);
  const roundClosed = r.status === 'closed' || props.roundProof.data?.status === 'closed' || workspace?.round.status === 'closed';
  const discussion = useDiscussionController(api, r, identity, props.roundProof, props.projectQuery, props.canContribute, props.canLink, discussionVisited, roundClosed);
  // History forms are owned by the identity-keyed Round workbench so their open state and drafts survive access rechecks.
  const [localHistoryForm, setLocalHistoryForm] = useState<HistoryForm | null>(null);
  const historyForm = workspace?.history ? workspace.history.form : localHistoryForm;
  const canManageOpenRound = props.canRound === true && r.status === 'open'
    && (!workspace || workspace.mode === 'validate' || workspace.mode === 'review');
  const liveHistory = useRoundHistorySubject(identity, r.projectId, r.id, props.roundProof, props.projectQuery, canManageOpenRound);
  if (localHistoryForm !== null && liveHistory.subject.isLost) setLocalHistoryForm(null);
  const roundWrites = useContext(RoundWriteHold);
  const snapshot = workspace?.mode === 'review' ? workspace.round.vfSnapshot : null;
  const [requestValue, setSelected] = usePageValue(props, 'request', props.state ? snapshot?.requestId ?? '' : '');
  const selected = !props.state && !requestValue ? snapshot?.requestId ?? '' : requestValue;
  const snapshotAttempt = selected === snapshot?.requestId ? snapshot.attemptId : '';
  const [attemptValue, setAttemptId] = usePageValue(props, 'attempt', props.state ? snapshotAttempt : '');
  const attemptId = !props.state && !attemptValue ? snapshotAttempt : attemptValue;
  const [selectionMode, setSelectionMode] = useState(workspace?.mode);
  if (selectionMode !== workspace?.mode) {
    setSelectionMode(workspace?.mode);
    if (!props.state && !props.setState) {
      setSelected('');
      setAttemptId('');
    }
  }
  const execution = useRoundExecution(api, r, selected, attemptId, { showLatest: !workspace });
  const { request, requestId, attempt } = execution;
  const hasLinkedRequest = !!workspace && !!(props.state?.request || props.state?.attempt);
  const closedRound = r.status === 'closed' || workspace?.round.status === 'closed';
  const closedWorkspaceRound = !!workspace && closedRound;
  const usesDetailGate = hasLinkedRequest || closedWorkspaceRound;
  const linkedRequestProof = hasLinkedRequest
    ? proveRead(request, detail => matchesRoundRequest(detail, r, requestId) &&
      (!props.state?.attempt || !!attempt) ? true as const : null)
    : requireRight(true);
  const linkedRequestKey = JSON.stringify([r.projectId, r.id, props.state?.request, props.state?.attempt]);
  const linkedOwner = useSubject(evaluateSubject(linkedRequestKey, linkedRequestProof));
  const linkedGateKey = JSON.stringify([props.sessionGeneration ?? props.actorId, linkedRequestKey]);
  const detailGateProof = closedWorkspaceRound && !hasLinkedRequest
    ? proveRead(props.roundProof, value => value && !value.gateAvailability.reasons.includes('round_not_current') ? true as const : null)
    : linkedRequestProof;
  const linkedGate = useSubject(gateSubject(linkedGateKey, {
    canGate: workspace?.canWriteLinkedGate, roundId: r.id, projectId: r.projectId, round: props.roundProof,
    project: props.projectQuery, requireOpenRound: false,
  }, detailGateProof));
  const [issueForm, setIssueForm] = useState({ mode: workspace?.mode, open: false });
  const issueComposing = issueForm.mode === workspace?.mode && issueForm.open;
  if (issueForm.mode !== workspace?.mode) setIssueForm({ mode: workspace?.mode, open: false });
  const setIssueComposing = (open: boolean) => setIssueForm({ mode: workspace?.mode, open });
  const [visitedGate, setVisitedGate] = useState<string | null>(null);
  const showLinkedGate = usesDetailGate && workspace?.linkedGate === true && props.canGate === true
    && !workspace.hidden && historyForm === null && !issueComposing;
  const retainLinkedGate = usesDetailGate && !linkedGate.subject.isLost && (showLinkedGate || visitedGate === linkedGateKey);
  const nextVisitedGate = retainLinkedGate ? linkedGateKey : null;
  if (visitedGate !== nextVisitedGate) setVisitedGate(nextVisitedGate);

  const returnFocusRef = useRef<HTMLElement | null>(null);
  const gateOpenerKey = useRef<string | null>(null);
  const linkedGateLost = linkedGate.subject.isLost;
  useLayoutEffect(() => {
    if (gateOpenerKey.current !== linkedGateKey || linkedGateLost) {
      gateOpenerKey.current = null;
      returnFocusRef.current = null;
    }
  }, [linkedGateKey, linkedGateLost]);
  const bindGateOpener = useCallback((button: HTMLButtonElement | null) => {
    // The Results button remounts when history returns to the earlier mode.
    if (button && gateOpenerKey.current === linkedGateKey) returnFocusRef.current = button;
  }, [linkedGateKey]);
  const rememberGateOpener = (opener: HTMLButtonElement) => {
    gateOpenerKey.current = linkedGateKey;
    returnFocusRef.current = opener;
  };
  const renderWorkbench = (linkedGateController?: GateController) => <><RoundWorkbenchView key={workspace?.mode} {...props}
    vf={{ target: review.target, scope: vfScope, access: vfAccess, writes: vfWrites, proof: vfProof, proofOn,
      summaryState: vfAccess.withdrawn ? vfAccess.withdrawnLabel ?? tx(vfText.withdrawnShort[vfAccess.withdrawn]) : vfProof.noticeLabel }}
    reportReview={reportReview} visitDiscussion={visitDiscussion} discussion={discussion}
    execution={{ ...execution, selected, setSelected, attemptId, setAttemptId }}
    linkedOwner={linkedOwner} linkedRequest={hasLinkedRequest ? { key: linkedRequestKey, proof: linkedRequestProof } : undefined}
    linkedGate={linkedGate} showLinkedGate={showLinkedGate} linkedGateController={linkedGateController} closedRound={closedRound}
    issueComposing={issueComposing} setIssueComposing={setIssueComposing}
    gateFocus={{ returnFocusRef: props.navigation?.returnFocusRef ?? returnFocusRef, bindGateOpener, rememberGateOpener }}
    historyForm={historyForm} onOpenHistoryForm={form => {
      if (!roundWrites.canDispatch()) return;
      liveHistory.send(() => {
        if (workspace?.history) workspace.history.open(form, { id: r.id, seq: r.seq, version: r.version });
        else setLocalHistoryForm(form);
      });
    }} />
    <RoundLeave {...frame} workspace={workspace} execution={execution} vf={{ target: review.target, writes: vfWrites }}
      linkedGateUnsent={linkedGateController?.unsent === true} leaveRef={leaveRef} />
  </>;
  // The action owner remains mounted while the same exact subject changes presentation mode.
  const workbench = <RoundGateOwner api={api} actorId={props.actorId} proof={props.roundProof}
    gate={linkedGate} linkedPresentation={showLinkedGate} enabled={retainLinkedGate}>
    {renderWorkbench}
  </RoundGateOwner>;
  return <>{vfWrites.slot}{discussion.actionSlot}{workbench}
    {localHistoryForm && <RoundHistoryDraft {...props} form={localHistoryForm} round={r} owner={liveHistory}
      hidden={workspace?.hidden === true} onClose={() => setLocalHistoryForm(null)} />}
  </>;
}

function RoundWorkbenchView(props: RoundWorkbenchProps & {
  vf: { target: VfTarget; scope: string; access: ReturnType<typeof useVfAccess>; writes: ReturnType<typeof useVfWriteController>;
    proof: ReadState<VfReview>; proofOn: boolean; summaryState: ReactNode };
  execution: ReturnType<typeof useRoundExecution> & { selected: string; setSelected(value: string): void; attemptId: string; setAttemptId(value: string): void };
  linkedOwner: ReturnType<typeof useSubject<true>>;
  linkedRequest: { key: string; proof: ReturnType<typeof requireRight> } | undefined;
  linkedGate: ReturnType<typeof useSubject<RoundDetail>>;
  showLinkedGate: boolean;
  linkedGateController: GateController | undefined;
  closedRound: boolean;
  issueComposing: boolean;
  setIssueComposing(open: boolean): void;
  gateFocus: {
    returnFocusRef: RefObject<HTMLElement | null>;
    bindGateOpener(button: HTMLButtonElement | null): void;
    rememberGateOpener(button: HTMLButtonElement): void;
  };
  reportReview(target: VfTarget, tabOpen: boolean): void;
  visitDiscussion(): void;
  discussion: DiscussionController;
  historyForm: HistoryForm | null;
  onOpenHistoryForm(form: HistoryForm): void;
}) {
  const { shortId, shortUuidsIn } = useHostIds();
  const { lang, tx } = useHostText();
  const { api, ui, round: r, canRound, project, discussion } = props;
  const localNavigation = useRoundView(props);
  const { gateOpen, setGateOpen, view, setView, vfItem, setVfItem, excerptLocator, setExcerptLocator } = props.navigation ?? localNavigation;
  const workspace = props.workspaceRound;
  const combinedResults = !!workspace && (view === 'verify' || view === 'diagnostics');
  const resultsRef = useRef<HTMLDivElement>(null);
  const diagnosisRef = useRef<HTMLElement>(null);
  const takeResultFocus = workspace?.takeResultFocus;
  const held = props.protectedSurface.subject.subject.isHeld;
  const diagnosticIntent = !!workspace && held && view === 'diagnostics' && !props.state?.rule && !props.state?.issue;
  const diagnosticAttempt = props.state?.attempt;
  const diagnosticRequest = props.state?.request;
  const diagnosticRule = props.state?.diagnosticRule;
  // A rule filter that changes in place is no arrival: Diagnostics hands on the focus of the filter row and of the list it replaces.
  // It does end the arrival before it, so nothing moves the focus or the scroll afterwards.
  const endArrival = useRef<() => void>(undefined);
  useLayoutEffect(() => () => endArrival.current?.(), [diagnosticRule]);
  useLayoutEffect(() => {
    if (!diagnosticIntent || !diagnosisRef.current) return;
    const end = focusRoundSection(diagnosisRef.current);
    endArrival.current = end;
    return end;
  }, [diagnosticIntent, diagnosticAttempt, diagnosticRequest]);
  useLayoutEffect(() => {
    if (held && takeResultFocus && combinedResults && resultsRef.current) return focusRoundSection(resultsRef.current, takeResultFocus);
  }, [takeResultFocus, combinedResults, held]);
  const roundWrites = useContext(RoundWriteHold);
  const navigate = useLifecycleNavigate();
  const fill = !workspace && (view === 'diagnostics' || view === 'source' || view === 'vf-review');
  const [page, setPage] = usePageValue(props, 'requestsPage', 0);
  const requests = api.useRead<Page<RequestRow>>('requests', { roundId: r.id, page, pageSize: 25 }, !workspace || view === 'history');
  const { execution, linkedOwner, linkedGate, showLinkedGate } = props;
  const { selected, setSelected, attemptId, setAttemptId, latest, latestDetail, latestAttempt, request, requestId, attempt, sharedBasis } = execution;
  const hasLinkedRequest = props.linkedRequest !== undefined;
  const { send: sendRound } = props.protectedSurface.subject;
  const { send: sendLinkedRequest } = linkedOwner;
  const admitIssueAttachment = useCallback(() => {
    const decision = sendRound();
    return decision === 'send' ? sendLinkedRequest() : decision;
  }, [sendRound, sendLinkedRequest]);
  const vfTarget = { roundId: r.id, requestId, attemptId: attempt?.id ?? '' };
  const { requestId: ownerRequest, attemptId: ownerAttempt } = vfTarget;
  const { reportReview, visitDiscussion } = props;
  const isReview = !workspace || workspace.mode === 'review';
  const vfTabOpen = view === 'vf-review' && hasVfTarget(vfTarget);
  useLayoutEffect(() => {
    // A new request without an attempt still ends the previous Review target.
    if (!isReview) return;
    if (!ownerRequest && isReadPending(latest)) return;
    if (!ownerAttempt && isReadPending(request) && ownerRequest === props.vf.target.requestId) return;
    reportReview({ roundId: r.id, requestId: ownerRequest, attemptId: ownerAttempt }, vfTabOpen);
  }, [isReview, ownerRequest, ownerAttempt, r.id, reportReview, vfTabOpen, latest, request, props.vf.target.requestId]);
  useLayoutEffect(() => {
    if (view === 'discussion') visitDiscussion();
  }, [view, visitDiscussion]);

  const { scope: vfScope, access: vfAccess, writes: vfWrites, proof, proofOn, summaryState } = props.vf;
  const canReadVf = hasVfTarget(vfTarget);
  const ownerMatches = sameVfTarget(vfTarget, props.vf.target);
  const shareProof = proofOn && ownerMatches;
  const workspaceGate = workspace?.mode === 'gate';
  const showSummary = !workspaceGate && view !== 'workspace-validation' && !vfTabOpen && canReadVf
    && !(ownerMatches && vfAccess.withdrawn);
  const separateSummary = api.useRead<VfReview>('vfReviewItems', { ...vfTarget, limit: 1 }, showSummary && !shareProof);
  const summary = shareProof ? proof : separateSummary;
  const [vfTabAnswer, setVfTabAnswer] = useState<VfOverview | null>(null);
  const reportVfTab = useCallback((next: VfOverview | null) => setVfTabAnswer(old => JSON.stringify(old) === JSON.stringify(next) ? old : next), []);
  const vfSnapshot = vfTabOpen && ownerMatches && !vfAccess.withdrawn ? vfTabAnswer
    : showSummary ? overviewOf(summary.status, summary.data) : null;
  const vfSummaryState = vfTabOpen ? undefined : ownerMatches && vfAccess.withdrawn ? summaryState : summary.noticeLabel;

  const decisive = decisiveReference(r);
  const gateTarget = { roundId: r.id, requestId: decisive?.requestId ?? '', attemptId: decisive?.attemptId ?? '' };
  const gateMatchesOwner = sameVfTarget(gateTarget, props.vf.target);
  const showGateSummary = (workspaceGate || (gateOpen && view === 'verify' && (!hasLinkedRequest || linkedGate.subject.isHeld))) && hasVfTarget(gateTarget)
    && !(gateMatchesOwner && vfAccess.withdrawn);
  // A Gate-only read supplies counts without changing the retained Review owner's access or draft.
  const gateOwnerProof = proofOn && gateMatchesOwner ? proof : null;
  const sharedGateRead = showSummary && sameVfTarget(gateTarget, vfTarget) ? summary : gateOwnerProof;
  const separateGateRead = api.useRead<VfReview>('vfReviewItems', { ...gateTarget, limit: 1 }, showGateSummary && !sharedGateRead);
  const gateRead = sharedGateRead ?? separateGateRead;
  const gateSnapshot = showGateSummary ? overviewOf(gateRead.status, gateRead.data) : null;
  const openVf = () => pageMove(props, { view: 'vf-review' }, () => setGateOpen(false), () => setView('vf-review'));
  const openGateVf = () => {
    if (props.onWorkspaceReview) {
      props.onWorkspaceReview(gateTarget);
      return;
    }
    const changedTarget = !sameVfTarget(gateTarget, vfTarget);
    pageMove(props, {
      request: gateTarget.requestId, attempt: gateTarget.attemptId, view: 'vf-review',
      ...(changedTarget ? { rulesPage: undefined, rule: undefined, issue: undefined, diagnostic: undefined, diagnosticRule: undefined, vfItem: undefined } : {}),
    }, () => setGateOpen(false), () => {
      setSelected(gateTarget.requestId);
      setAttemptId(gateTarget.attemptId);
      setView('vf-review');
    });
  };
  // The refused-summary button leaves once the VF tab opens: a keyboard user who pressed it continues on the VF tab trigger.
  const vfTabTrigger = useRef<HTMLButtonElement>(null);
  const focusVfTab = useRef(false);
  const openVfFromSummary = (event: { currentTarget: HTMLElement }) => { focusVfTab.current = document.activeElement === event.currentTarget; openVf(); };
  useLayoutEffect(() => {
    if (view !== 'vf-review' || !focusVfTab.current) return;
    focusVfTab.current = false;
    vfTabTrigger.current?.focus();
  }, [view]);
  const openVfItem = (itemId: string) => {
    if (props.setState && itemId) props.setState({ request: requestId, attempt: vfTarget.attemptId, view: 'vf-review', vfItem: itemId, rule: undefined, issue: undefined });
    else if (props.setState) props.setState({ view: 'vf-review', vfItem: undefined });
    else setVfItem(itemId);
  };
  const resultsAddress = workspace ? 'verify' : undefined;
  // Move off the Gate address with the new detail so Back restores the Gate and the edit guard can keep it open.
  const replaceDetail = (patch: Parameters<typeof pageMove>[1], apply: () => void, local?: () => void) => {
    const perform = () => pageMove(props, { view: resultsAddress, ...patch }, () => {
      const showDetail = () => { setGateOpen(false); apply(); };
      if (roundWrites.canDispatch()) props.protectedSurface.subject.send(showDetail);
    }, local);
    if (roundWrites.canDispatch()) props.protectedSurface.subject.send(perform);
  };
  const openVfRule = (ruleId: string) => props.setState?.({
    view: resultsAddress, vfItem: undefined, request: requestId, attempt: vfTarget.attemptId, rule: ruleId, issue: undefined,
  });
  const [result, setResult] = usePageValue(props, 'result', 'problems', ['rulesPage', 'rule']);
  const [required, setRequired] = usePageValue(props, 'required', 'false', ['rulesPage', 'rule']);
  const [sort, setSort] = usePageValue(props, 'sort', 'ruleId', ['rulesPage', 'rule']);
  // A copied Review drawer starts with the exact attempt's rule labels, like the old Round entry.
  // Other embedded visits start reading the table when Results is first opened.
  const resultsOpen = !workspaceGate && (view === 'verify' || combinedResults);
  const [resultsVisited, setResultsVisited] = useState(resultsOpen || (view === 'vf-review' && !!vfItem));
  if (resultsOpen && !resultsVisited) setResultsVisited(true);
  const readsActive = !workspaceGate && (!workspace || resultsVisited || resultsOpen);
  const resultsAttempt = readsActive && request.data?.id === requestId && request.data.roundId === r.id
    && attempt?.outcome === 'succeeded' ? attempt : undefined;
  const ruleRead = useRuleTableRead(props, resultsAttempt, { result, required: required === 'true', sort });
  const ruleProof = proveRead(ruleRead.query, data => data?.rows ?? null);
  const ruleRows = hasReadAnswer(ruleProof) ? ruleProof.value : undefined;
  const { ruleCodes, vfRuleLabels } = useMemo(() => {
    const rows = ruleRows ?? [];
    return {
      ruleCodes: Object.fromEntries(rows.map(rule => [rule.id, rule.ruleId])),
      vfRuleLabels: Object.fromEntries(rows.map(({ id, ruleId: code, expected }) => {
        const name = expected?.trim();
        if (code && name) return [id, `${shortUuidsIn(code)} · ${name}`];
        if (code) return [id, vfText.openRule(shortUuidsIn(code))[lang]];
        return [id, name ?? ''];
      })),
    };
  }, [ruleRows, lang, shortUuidsIn]);
  const [issue, setIssue] = usePageValue(props, 'issue', '', ['rule']);
  const { issueComposing, setIssueComposing } = props;
  const [savedIssue, setSavedIssue] = useState<{ id: string; valid(): boolean } | null>(null);
  const [issueCursors, setIssueCursors] = useState<string[]>([]);
  const issueCursor = issueCursors.at(-1);
  const firstIssuePage = useCallback(() => setIssueCursors(old => old.length ? [] : old), []);
  const issueRead = useIssueTableRead(api, r.id, issueCursor, firstIssuePage, readsActive);
  const issueProof = proveRead(issueRead, data => data?.rows ?? null);
  const currentIssueRows = hasReadAnswer(issueProof) ? issueProof.value : undefined;
  const issueLabels = useMemo(() => Object.fromEntries((currentIssueRows ?? []).flatMap(row =>
    issueNo(row.displayNo) ? [[row.id, `${issueNo(row.displayNo)} ${row.title}`]] : [])), [currentIssueRows]);
  const canContribute = props.canContribute === true;
  const issueRegisterRef = useRef<HTMLButtonElement>(null);
  // The card that loads and the table each draw this button, so the new one takes over the focus of the old one in the same commit.
  const registerHeldFocus = useRef(false);
  const bindIssueRegister = useCallback((button: HTMLButtonElement | null) => {
    if (!button) return;
    issueRegisterRef.current = button;
    const { ownerDocument: doc } = button;
    if (registerHeldFocus.current && isFocusUnclaimed(doc)) button.focus({ preventScroll: true });
    registerHeldFocus.current = false;
    return () => {
      issueRegisterRef.current = null;
      registerHeldFocus.current = doc.activeElement === button;
      queueMicrotask(() => { registerHeldFocus.current = false; });
    };
  }, []);
  const issueRegister = canContribute ? <Button ref={bindIssueRegister} variant="secondary" size="toolbar" onClick={() => replaceDetail({ rule: undefined, issue: undefined }, () => setIssueComposing(true), () => setIssue(''))}>{tx(roundText.registerItem)}</Button> : null;
  const issueDescription = <p className="text-xs text-text-secondary">{tx(roundText.issuesDescription)}</p>;
  const defectsHome = useFocusHome<HTMLDivElement>();
  const defectsRef = defectsHome.ref;
  // The page buttons leave with the table while the other page is read.
  const vfHome = useFocusHome<HTMLDivElement>();
  const [defectJump, setDefectJump] = useState(0);
  const lastDefectJump = useRef(0);
  useEffect(() => {
    if (defectJump !== lastDefectJump.current && resultsOpen && defectsRef.current) {
      lastDefectJump.current = defectJump;
      defectsRef.current.focus({ preventScroll: true });
      defectsRef.current.scrollIntoView({ block: 'start' });
    }
  }, [defectJump, resultsOpen, defectsRef]);
  const openSource = (order: number, line: number) => {
    const location = { view: 'source', sourceFocus: `${order}:${line}`, sourceDrawer: 'record' } as const;
    if (props.setState) props.setState({ ...location, sourceTab: undefined });
    else if (workspace) navigate('round', r.projectId, r.id, location);
    else setView('source');
  };
  const openDiagnostic = (ruleResultId: string) => {
    props.setState?.({ view: 'diagnostics', diagnosticRule: ruleResultId, diagnostic: undefined, ...(workspace ? { rule: undefined } : {}) });
  };
  const issueReturnFocusRef = useRef<HTMLElement | null>(null);
  // The issue whose row is the focus return target, and the drawn row buttons by issue: a protected list refresh replaces a
  // row's button even when the same issue stays open, and the replacement takes over as the target.
  const issueReturnRow = useRef<string | null>(null);
  const issueRows = useRef(new Map<string, HTMLElement>());
  // Once the issue really closed (its drawer already handed focus back), no row is the target any more.
  useLayoutEffect(() => { if (!issue) issueReturnRow.current = null; }, [issue]);
  const returnToRow = (id: string, fallback: HTMLElement | null) => {
    issueReturnRow.current = id;
    issueReturnFocusRef.current = issueRows.current.get(id) ?? fallback;
  };
  const openDefect = (id: string, opener: HTMLElement) => replaceDetail({ rule: undefined, issue: id }, () => {
    setIssueComposing(false);
    returnToRow(id, opener);
  }, () => setIssue(id));
  const openIssue = (id: string) => replaceDetail({ vfItem: undefined, rule: undefined, issue: id }, () => {
    setIssueComposing(false);
    issueReturnRow.current = null;
    issueReturnFocusRef.current = null;
  }, () => {
    setView('verify');
    setIssue(id);
  });
  const revealSavedIssue = useEffectEvent(() => {
    if (!savedIssue) return;
    if (!savedIssue.valid()) { setSavedIssue(null); return; }
    if (!props.protectedSurface.subject.subject.isHeld || !roundWrites.canDispatch()) return;
    setSavedIssue(null);
    openIssue(savedIssue.id);
  });
  useEffect(() => revealSavedIssue(), [savedIssue, props.protectedSurface.subject.subject.isHeld, roundWrites.locked]);
  /**
   * The VF item's linked 사람 등록 항목 (#3809, lead triage Q36): one URL change, like `openVfRule`, from the VF tab to the
   * results view with that issue open. Closing it returns focus to the issue's row in the 사람 등록 항목 table when the row is
   * drawn, else to the table region.
   */
  const openVfIssue = (issueId: string) => replaceDetail({ vfItem: undefined, request: requestId, attempt: vfTarget.attemptId, rule: undefined, issue: issueId }, () => {
    setIssueComposing(false);
    returnToRow(issueId, defectsRef.current);
  });
  const defectHandlers = useRef(openDefect);
  useLayoutEffect(() => { defectHandlers.current = openDefect; });
  const defectColumns = useMemo<TableParts<ValidationIssueRow>['columns']>(() => [
          { id: 'no', header: roundText.colIssueNo[lang], size: DEFECT_COL_SIZE[lang].no, sortable: false, cell: d => <span className="font-mono">{issueNo(d.displayNo)}</span>, exportValue: d => issueNo(d.displayNo) },
          { id: 'title', header: roundText.colIssueDetail[lang], size: 300, sortable: false, cell: d => <Button variant="link" size="toolbar" className="h-auto max-w-full justify-start whitespace-normal text-left" ref={node => {
            if (!node) return;
            issueRows.current.set(d.id, node);
            if (issueReturnRow.current === d.id) issueReturnFocusRef.current = node;
            return () => { if (issueRows.current.get(d.id) === node) issueRows.current.delete(d.id); };
          }} onClick={event => defectHandlers.current(d.id, event.currentTarget)}>{d.title}</Button> },
          { id: 'state', header: roundText.colIssueState[lang], size: DEFECT_COL_SIZE[lang].state, sortable: false, cell: d => issueStateText(d.state)[lang] },
          { id: 'assignee', header: roundText.colAssignee[lang], size: DEFECT_COL_SIZE[lang].assignee, sortable: false, cell: d => d.assigneeActorId ? <ActorName api={api} id={d.assigneeActorId} /> : roundText.noAssignee[lang] },
          { id: 'comments', header: roundText.colComments[lang], size: DEFECT_COL_SIZE[lang].comments, sortable: false, cell: d => sharedText.itemCount(d.commentCount)[lang] },
          { id: 'occurrences', header: roundText.colOccurrences[lang], size: DEFECT_COL_SIZE[lang].occurrences, sortable: false, cell: d => d.occurrenceCount ? roundText.occurrenceSummary(d.occurrenceCount, d.roundCount)[lang] : roundText.noLinks[lang] },
          { id: 'activity', header: roundText.colLastActivity[lang], size: 140, sortable: false, cell: d => <FeatureTimestamp at={d.lastActivityAt} notation="list" /> },
        ], [api, lang]);
  const resultsVisible = view === 'verify' || combinedResults;
  const { closedRound } = props;
  const admittedGate = linkedGate.subject.value;
  const canOpenResultsGate = closedRound
    ? admittedGate && Object.values(admittedGate.gateAvailability.decisions).some(decision => decision.allowed)
    : props.canGate;

  const overlay = props.historyForm !== null || issueComposing;
  const vfContent = vfAccess.withdrawn ? vfAccess.withdrawnNotice ?? <VfWithdrawn reason={vfAccess.withdrawn} retry={vfAccess.retry} /> :
    <VfReviewPanel api={api} ui={ui} writes={vfWrites}
      projectId={r.projectId} target={vfTarget} itemId={vfItem} roundSeq={r.seq} attemptNo={attempt?.attemptNo} roundOpen={r.status === 'open'}
      ruleLabels={vfRuleLabels} issueLabels={issueLabels} drawerAvailable={!overlay && (!workspace || !gateOpen)}
      resolveVfReport={props.resolveVfReport}
      onItem={openVfItem} onOpenRule={openVfRule} onOpenIssue={openVfIssue} onAnswer={reportVfTab} onWithdraw={vfAccess.withdraw} />;
  // A refused read takes the whole panel away, with the frame that holds its focus.
  const vfReview = <div className="grid min-w-0 grid-cols-1 gap-2 outline-hidden" data-testid="vf-review-region" {...vfHome}>
    <div key={`${vfScope}:${vfAccess.epoch}`} className="contents">{vfContent}</div>
  </div>;
  const gatePanel = (controller = props.gateController, inPage = false) => <GatePanel inPage={inPage} key={String(props.canGate)} api={api} ui={ui} round={r} actorId={props.actorId} completedAt={props.roundProof.completedAt ?? null} sharedBasis={sharedBasis}
    basisSurface={{ ui: props.protectedSurface.ui, subject: props.protectedSurface.subject.subject }}
    {...(attempt ? { selectedAttempt: { id: attempt.id, attemptNo: attempt.attemptNo } } : {})} controller={controller}
    readOnly={workspace?.mode === 'gate' && (!props.canGate || r.status === 'closed')}
    {...(workspace?.mode === 'gate' && props.onWorkspaceGateDetail ? {
      openRule: (requestId, attemptId, rule) => props.onWorkspaceGateDetail?.({ request: requestId, attempt: attemptId, rule }),
      openIssue: issue => props.onWorkspaceGateDetail?.({ issue }),
      openResults: () => props.onWorkspaceGateDetail?.({}),
    } : {})}
    vfSummary={gateSnapshot ? <Button size="toolbar" variant="link" className="h-auto justify-start whitespace-normal text-left"
      onClick={openGateVf}>{tx(vfText.gateSummary(gateSnapshot))}</Button> : null} />;
  if (workspaceGate) {
    const surface = props.protectedSurface;
    return <>
      {surface.announce && <HeldRegion ui={surface.ui} subject={surface.subject.subject} outcome={surface.outcome}>{() => null}</HeldRegion>}
      {gatePanel(props.gateController, true)}
    </>;
  }
  let vfBody: ReactNode;
  if (view === 'vf-review') {
    if (canReadVf && ownerMatches) vfBody = <>{workspace && <ReadView query={request} empty={tx(roundText.noRoundRequests)}>{() => null}</ReadView>}{vfReview}</>;
    else if (requestId) vfBody = <ReadView query={request} empty={tx(vfText.notFound)}>{detail => <p role="status" className="text-sm text-text-secondary">{matchesRoundRequest(detail, r, requestId) && !vfItem ? tx(vfText.noSnapshot) : tx(vfText.notFound)}</p>}</ReadView>;
    else vfBody = <ReadView query={latest} empty={tx(vfText.noSnapshot)}>{() => <p role="status" className="text-sm text-text-secondary">{tx(vfText.noSnapshot)}</p>}</ReadView>;
  }
  const completed = workspace && view === 'workspace-validation' ? decisiveReference(r) : null;
  const navigation = [
    ['verify', roundText.tabVerify], ['discussion', roundText.tabDiscussion],
    ['source', roundText.tabSource], ['history', roundText.tabHistory],
  ] as const;
  const defaultWorkspaceView = workspace?.mode === 'validate' ? 'workspace-validation' : 'vf-review';
  const gateDrawerParts = { title: tx(roundText.gateDecision),
    subtitle: props.protectedSurface.subject.subject.isHeld ? tx(roundText.gateSubtitle(r.seq)) : undefined,
    returnFocusRef: props.gateFocus.returnFocusRef, requestClose: () => {
      setGateOpen(false);
      if (props.state?.view === 'gate') props.setState?.({ view: resultsAddress });
    } };
  const issueForm = issueComposing && resultsVisible ? <IssueRegister ui={ui} round={r} controller={discussion}
    withholdRound={!props.protectedSurface.subject.subject.isHeld || roundWrites.locked}
    returnFocusRef={issueRegisterRef} onClose={() => { setSavedIssue(null); setIssueComposing(false); }}
    onSaved={id => {
      setIssueCursors([]);
      setSavedIssue({ id, valid: props.protectedSurface.subject.isCurrent });
    }} /> : null;
  const showGate = (resultsVisible || !!workspace) && !overlay && gateOpen;
  // Keep the write owner for the visited subject while the presentation and its reads are closed.
  const gateDrawer = showLinkedGate
    ? !linkedGate.subject.isLost && ui.drawer({
      ...gateDrawerParts, subject: linkedGate.subject, fallbackTitle: gateDrawerParts.title,
      body: linkedGate.subject.isHeld ? gatePanel(props.linkedGateController)
        : <ReadView query={request}>{() => props.protectedSurface.outcome}</ReadView>,
    })
    : showGate && !hasLinkedRequest && ui.drawer({ ...gateDrawerParts, draft: true, body: gatePanel() });
  const selectedIssue = resultsVisible && !gateOpen && !overlay &&
    (linkedOwner.subject.isHeld || linkedOwner.subject.keepsHeldOutput) ? issue : '';
  const workbenchBody = <div className={view === 'source' ? 'flex min-h-0 min-w-0 flex-1 flex-col gap-2 break-keep' : fill ? 'flex min-w-0 flex-1 flex-col gap-2 break-keep' : 'grid min-w-0 gap-2 break-keep'} data-testid="result-first-workbench">
    {props.roundsNotice}
    {!workspace && <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
      <FieldList layout="inline"><FieldRow label={tx(projectText.software)}>{project.softwareLabel ?? tx(sharedText.unassigned)}</FieldRow><FieldRow label={tx(roundText.attempt)}><span aria-label={tx(roundText.selectedVerdictLabel)} className="inline-flex flex-wrap items-center gap-1">{attempt ? <><span>{tx(roundText.attemptHash(attempt.attemptNo))}<span className="font-mono text-xs" title={requestId}>{tx(roundText.requestShort(shortId(requestId, { style: 'prefix' })))}</span></span><StateBadge value={attempt.verdict ?? 'none'} /></> : tx(sharedText.noCompletedAttempt)}</span></FieldRow><FieldRow label={tx(roundText.latestExecution)}><ReadView query={latest}>{() => latest.data?.rows.length ? <ReadView query={latestDetail}>{() => { const latestState = STATE_TEXT[latest.data?.rows[0]?.state ?? '']; return <span aria-label={tx(roundText.latestRunLabel)} className="text-xs text-text-secondary">{latestAttempt ? tx(roundText.attemptPrefix(latestAttempt.attemptNo)) : ''}{latestState ? tx(latestState) : tx(roundText.unknownState)} · <FeatureTimestamp at={latestAttempt?.endedAt ?? latest.data?.rows[0]?.createdAt} notation="summary" />{attempt?.outcome === 'succeeded' && latestAttempt?.id !== attempt.id ? ` · ${tx(roundText.completedResult(attempt.attemptNo))}` : ''}</span>; }}</ReadView> : tx(roundText.noRequests)}</ReadView></FieldRow></FieldList>
      <span aria-label={tx(roundText.gateStateLabel)} className="inline-flex items-center gap-1 text-xs">{tx(roundText.gate)}<GateBadge decision={r.gateDecisions.at(-1)?.decision} /></span>
      {attempt && attempt.requiredUnchecked > 0 ? <StatusBadge tone="warning">{tx(roundText.requiredUnchecked(attempt.requiredUnchecked))}</StatusBadge> : null}
      <Button size="toolbar" variant="secondary" onClick={() => { setView('verify'); setDefectJump(value => value + 1); }}>{tx(roundText.issueJump)}</Button>
      {vfSnapshot ? <Button size="toolbar" variant="secondary" onClick={openVf}>{tx(vfText.summary(vfSnapshot))}</Button> : null}
      {/* The summary button's place, size and action: the summary read's outcome by its short name; the VF tab it opens shows the full notice. */}
      {vfSummaryState ? <Button size="toolbar" variant="secondary" onClick={openVfFromSummary}>{tx(vfText.summaryName)} · {vfSummaryState}</Button> : null}
      {attempt && !attempt.manifestMatches ? <p role="alert" className="text-xs text-text-warning-label">{tx(roundText.manifestMismatch)}</p> : null}
    </div>}
      <Tabs value={combinedResults ? 'verify' : view} onValueChange={setView} activationMode={workspace ? "manual" : "automatic"} className={view === 'source' ? 'flex min-h-0 min-w-0 flex-1 flex-col' : fill ? 'flex min-w-0 flex-1 flex-col' : 'min-w-0'}>
      {workspace ? <>
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        <TabsList className="w-auto max-w-full flex-wrap" aria-label={tx(roundText.viewsLabel)}>
          <TabsTrigger ref={vfTabTrigger} value={defaultWorkspaceView}>{tx(workspace.mode === 'validate' ? workspaceText.details : vfText.title)}</TabsTrigger>
          {navigation.map(([id, label]) => <TabsTrigger key={id} value={id}>{tx(label)}</TabsTrigger>)}
        </TabsList>
      </div>
      {view === 'workspace-validation' && <TabsContent value="workspace-validation"><WorkspaceValidation key={JSON.stringify([workspace.round.latestAttempt?.id, completed?.attemptId])} api={api} ui={ui} round={r} summary={workspace.round} completed={completed}
        formatCount={workspace.formatCount} onOpenSource={openSource} previewEvidence={workspace.previewEvidence}
        excerpt={(id, index, onClose) => <Excerpt api={api} ui={ui} ruleResultId={id} evidenceIndex={index} onClose={onClose} />} /></TabsContent>}
      </> : <TabsList className={lang === 'en' ? 'shrink-0 self-start flex-wrap' : 'shrink-0 self-start'} aria-label={tx(roundText.viewsLabel)}><TabsTrigger value="verify">{tx(roundText.tabVerify)}</TabsTrigger><TabsTrigger ref={vfTabTrigger} value="vf-review">{tx(vfText.title)}{vfSnapshot && vfSnapshot.counts.pending > 0 ? <Badge variant="secondary">{vfSnapshot.counts.pending}</Badge> : null}</TabsTrigger><TabsTrigger value="diagnostics">{tx(diagnosticMessages.diagnostics)}</TabsTrigger><TabsTrigger value="discussion">{tx(roundText.tabDiscussion)}</TabsTrigger><TabsTrigger value="source">{tx(roundText.tabSource)}</TabsTrigger><TabsTrigger value="history">{tx(roundText.tabHistory)}</TabsTrigger></TabsList>}
      <View embedded={!!workspace} active={resultsVisible} value="verify" forceMount hidden={!resultsVisible}><div ref={resultsRef} tabIndex={workspace ? -1 : undefined} className={`grid min-w-0 gap-4 ${roundSectionFocus}`}>
        {combinedResults && <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {attempt && <span aria-label={tx(roundText.selectedVerdictLabel)} className="inline-flex flex-wrap items-center gap-1 text-sm">
            {tx(roundText.attemptHash(attempt.attemptNo))}<span className="font-mono text-xs" title={requestId}>{tx(roundText.requestShort(shortId(requestId, { style: 'prefix' })))}</span>
            <StateBadge value={attempt.verdict ?? 'none'} />
          </span>}
          <Button variant="link" size="toolbar" onClick={() => {
            if (view !== 'diagnostics') props.setState?.({ view: 'diagnostics', rule: undefined, issue: undefined });
            else if (diagnosisRef.current) {
              diagnosisRef.current.focus({ preventScroll: true });
              diagnosisRef.current.scrollIntoView({ block: 'start' });
            }
          }}>{tx(diagnosticMessages.jumpToDiagnostics)}</Button>
          {canOpenResultsGate && !gateOpen && props.setState && <Button ref={props.gateFocus.bindGateOpener} variant="secondary" size="toolbar" onClick={event => {
            const opener = event.currentTarget;
            sendRound(() => pageMove(props, {
              stage: 'review', view: 'gate', vfItem: undefined, rule: undefined, issue: undefined,
            }, () => props.gateFocus.rememberGateOpener(opener)));
          }}>{tx(roundText.gateDecision)}</Button>}
        </div>}
        {combinedResults && attempt && !attempt.manifestMatches && <p role="alert" className="text-xs text-text-warning-label">{tx(roundText.manifestMismatch)}</p>}
        {requestId ? <ReadView query={request}>{detail => !matchesRoundRequest(detail, r, requestId) ? <p role="alert">{tx(roundText.wrongRoundRequest)}</p> : attempt?.outcome === 'succeeded' ? <RuleTable key={attempt.id} {...props} workspaceEmbedded={!!workspace} round={r} attempt={attempt} requestId={requestId} result={result} onResultChange={setResult} required={required === 'true'} sort={sort} detailVisible={resultsVisible && !gateOpen && !issue && !overlay} excerptLocator={excerptLocator} setExcerptLocator={setExcerptLocator} discussion={discussion} read={ruleRead} onOpenDiagnostic={openDiagnostic} onOpenIssue={openIssue} onOpenDetail={(patch, apply, local) => replaceDetail({ ...patch, issue: undefined }, apply, () => { if (issue) setIssue(''); local?.(); })} {...(ui.sourceView ? { onOpenSource: openSource } : {})} /> : <p role="status" className="text-sm text-text-secondary">{attemptId ? tx(roundText.noResultsSelected) : tx(roundText.noResultsYet)}</p>}</ReadView> : <p className="text-sm text-text-secondary">{tx(roundText.noResultsYet)}</p>}
        <div role="region" aria-label={tx(roundText.issuesTitle)} className={`grid min-w-0 grid-cols-1 gap-3 ${roundSectionFocus}`} {...defectsHome}>
          <IssueTablePage query={issueRead} cursor={issueCursor} onRefresh={firstIssuePage} pageControls={issueRegister} description={issueDescription}>{data => {
            const next = data.nextCursor;
            const pagination = issueCursor || next ? <div className="flex items-center justify-end gap-2 text-xs">
              <span>{tx(roundText.pageNum(issueCursors.length + 1))}</span>
              <Button variant="secondary" size="toolbar" {...pageEnd(!issueCursor)} onClick={() => { if (issueCursor) setIssueCursors(old => old.slice(0, -1)); }}>{tx(sharedText.previous)}</Button>
              <Button variant="secondary" size="toolbar" {...pageEnd(!next)} onClick={() => { if (next) setIssueCursors(old => [...old, next]); }}>{tx(sharedText.next)}</Button>
            </div> : null;
            return ui.table({
              title: tx(roundText.issuesTitle), compact: true, compactDescription: issueDescription, pageControls: issueRegister,
              fill: !workspace, preferenceKey: 'log-lifecycle-validation-issues', rows: data.rows,
              activeRowId: issue, summary: `${tx(sharedText.issueTotalUnavailable)} · ${tx(roundText.recentActivityOrder)}`, pagination, columns: defectColumns,
            });
          }}</IssueTablePage>
        </div>
        {combinedResults && <section ref={diagnosisRef} tabIndex={-1} aria-label={tx(diagnosticMessages.diagnostics)} className={`grid min-w-0 gap-2 ${roundSectionFocus}`}>
          <h3 className="text-sm font-semibold">{tx(diagnosticMessages.diagnostics)}</h3>
          {requestId ? <ReadView query={request}>{detail => matchesRoundRequest(detail, r, requestId) ? <Diagnostics {...props} inResults round={r} attempt={attempt} ruleLabels={ruleCodes} {...(ui.sourceView ? { onOpenSource: openSource } : {})} /> : null}</ReadView>
            : <Diagnostics {...props} inResults round={r} attempt={undefined} ruleLabels={{}} />}
        </section>}
      </div></View>
      <View embedded={!!workspace} active={view === "vf-review"} value="vf-review" className={workspace ? undefined : 'min-w-0'}>
        {vfBody}
      </View>
      {!workspace && <View embedded={false} active={view === "diagnostics"} value="diagnostics" className="min-w-0 flex-1 flex-col data-[state=active]:flex">{view === 'diagnostics' && <>
        {requestId ? <ReadView query={request}>{detail => matchesRoundRequest(detail, r, requestId) ? <Diagnostics {...props} round={r} attempt={attempt} ruleLabels={ruleCodes} {...(ui.sourceView ? { onOpenSource: openSource } : {})} /> : <p role="alert">{tx(roundText.wrongRoundRequest)}</p>}</ReadView> : null}
        {!requestId ? <Diagnostics {...props} round={r} attempt={undefined} ruleLabels={{}} /> : null}
      </>}</View>}
      <View embedded={!!workspace} active={view === "discussion"} value="discussion"><RoundDiscussion api={api} round={r} canContribute={canContribute} controller={discussion} /></View>
      <View embedded={!!workspace} active={view === "source"} value="source" className="min-h-0 min-w-0 flex-1 flex-col data-[state=active]:flex">{ui.sourceView ? ui.sourceView({ roundId: r.id, sampleSet: r.sampleSet }) : <p className="text-sm text-text-secondary">{tx(roundText.sourceUnavailableMsg)}</p>}</View>
      <View embedded={!!workspace} active={view === "history"} value="history"><div className="grid min-w-0 gap-4">
        <div className="flex flex-wrap items-center gap-2"><p className="text-xs">{tx(projectText.roundSeq(r.seq))} · {tx(r.status === 'open' ? roundText.statusOpen : roundText.statusClosed)}</p>{canRound && r.status === 'open' ? <><Button variant="secondary" size="toolbar" onClick={() => props.onOpenHistoryForm('close')}>{tx(roundText.roundClose)}</Button><Button variant="primary" size="toolbar" onClick={() => props.onOpenHistoryForm('register')}>{tx(requestsText.register)}</Button></> : null}</div>
        <Section title={tx(roundText.samplesSpecTitle)}><p className="text-xs">{tx(roundText.samplesSummary(r.sampleSet.files.length, r.sampleSet.sourceOwner))}</p><ol className="grid gap-2 text-xs">{r.sampleSet.files.map(file => <li key={file.order} className="break-all">{file.order}. {file.fileRef}</li>)}</ol><p className="text-xs" title={r.specPin?.revisionId}>{tx(roundText.specLabel(shortUuidsIn(r.specPin?.revisionId ?? tx(roundText.unpinned))))}</p><Disclosure label={tx(roundText.hashSpecDisclosure)}><div className="grid gap-2 text-xs">{r.sampleSet.files.map(file => <p key={file.order} className="break-all font-mono">{tx(roundText.sampleShaRow(file.order, file.sha256))}</p>)}<p className="break-all">{tx(roundText.specDigestRow(r.specPin?.changeSetDigest ?? tx(roundText.unpinned)))}</p><p className="break-all">manifest digest {r.sampleManifestDigest}</p></div></Disclosure>{r.note ? <p className="text-xs">{r.note}</p> : null}</Section>
        <Section title={tx(roundText.requestsAttemptsTitle)}><QueueWindow api={api} /><ReadView query={requests}>{data => data.rows.length === 0 ? <p className="text-xs text-text-secondary">{tx(roundText.noRoundRequests)}</p> : ui.table({ title: tx(roundText.roundRequestsTitle), fill: !workspace, rows: data.rows, activeRowId: selected, preferenceKey: 'log-lifecycle-round-requests', pagination: <Pager page={page} total={data.total} onChange={setPage} />, columns: [
          { id: 'request', header: tx(requestsText.colRequest), sortable: false, cell: q => <Button variant="link" size="toolbar" title={q.id} onClick={() => setSelected(q.id)}>{shortId(q.id, { style: 'prefix' })}</Button> },
          { id: 'state', header: tx(requestsText.colState), sortable: false, cell: q => <StateBadge value={q.state} /> },
          { id: 'engineProfile', header: tx(requestsText.engineProfile), sortable: false, cell: q => <span className="whitespace-pre-wrap break-all">{engineProfileLabel(q.engineProfileRef, tx(requestsText.noEngineProfile))}</span> },
          { id: 'lease', header: tx(roundText.colLease), sortable: false, cell: q => <FeatureTimestamp at={q.leaseExpiresAt} notation="list" /> },
          { id: 'heartbeat', header: tx(roundText.colHeartbeat), sortable: false, cell: q => q.lastHeartbeatAt ? <FeatureTimestamp at={q.lastHeartbeatAt} notation="list" /> : tx(sharedText.none) },
        ] })}</ReadView>{requestId ? <ReadView query={request}>{detail => matchesRoundRequest(detail, r, requestId) ? <Attempts attempts={detail.attempts} selected={attempt?.id} onSelect={setAttemptId} ui={ui} RuleSetLink={props.RuleSetLink} /> : <p role="alert">{tx(roundText.wrongRoundRequest)}</p>}</ReadView> : null}</Section>
        <div className="flex flex-wrap items-center gap-3"><label htmlFor="rules-required" className="flex items-center gap-2 text-xs"><Checkbox id="rules-required" checked={required === 'true'} onCheckedChange={value => setRequired(String(value === true))} />{tx(roundText.requiredOnly)}</label><Choice label={tx(roundText.sortResults)} value={sort} onChange={setSort} options={[['ruleId', tx(roundText.sortRuleId)], ['result', tx(roundText.sortResult)], ['required', tx(roundText.sortRequired)]]} /></div>
      </div></View>
    </Tabs>
    {selectedIssue ? ui.issueDetail?.({
      issueId: selectedIssue, expectedProjectId: r.projectId, hostRoundId: r.id, returnFocusRef: issueReturnFocusRef, onClose: () => setIssue(''),
      ...(props.linkedRequest ? { linkedRequest: props.linkedRequest } : {}),
      ...(ui.sourceView ? { source: { roundId: r.id, files: r.sampleSet.files, open: openSource } } : {}),
    }) : null}
  </div>;
  const surface = props.protectedSurface;
  // Measure the whole flowing answer and let the hold's scroll keeper own the reveal offset.
  const regionLayout = workspace || fill ? 'min-h-0' : 'min-h-min [overflow-anchor:none]';
  const className = `flex ${regionLayout} min-w-0 flex-1 flex-col [&>[data-detail-held-body]:not([hidden])]:flex [&>[data-detail-held-body]]:min-h-0 [&>[data-detail-held-body]]:min-w-0 [&>[data-detail-held-body]]:flex-1 [&>[data-detail-held-body]]:flex-col`;
  const subject = surface.subject.subject;
  const protectedBody = workspace
    ? <HeldRegion ui={surface.ui} subject={subject} outcome={surface.outcome} announce={surface.announce ?? true} className={className}>{() => workbenchBody}</HeldRegion>
    // Update the live readers inside the SDK's retained element while its body is hidden.
    : <RoundHeldContent.Provider value={workbenchBody}>
        {/* Let the measured region overflow Main without making a pending table enlarge the fill container. */}
        <div className={`flex min-h-0 min-w-0 flex-1 flex-col ${roundWrites.locked && !fill ? '[contain:size]' : ''}`}>
          {surface.ui.region({
            identity: subject.key, reading: roundWrites.locked || subject.keepsHeldOutput,
            terminal: !subject.isHeld && !subject.keepsHeldOutput, className,
            children: !subject.isHeld && !subject.keepsHeldOutput ? surface.outcome : <CurrentRoundContent />,
          })}
        </div>
      </RoundHeldContent.Provider>;
  const issueOwner = ui.issueAttachmentOwner?.({
    issueId: subject.isLost || subject.gateClosed ? '' : selectedIssue,
    admitRound: hasLinkedRequest ? admitIssueAttachment : sendRound,
    children: protectedBody,
  });
  return <>
    {issueOwner ?? protectedBody}
    {gateDrawer}{issueForm}
  </>;

}

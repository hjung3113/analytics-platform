import { useCallback, useId, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { Button, Select, SelectContent, SelectItem, SelectTrigger, SelectValue, StatusBadge, Tabs, TabsContent, TabsList, TabsTrigger, personFallbackLabel, useDetachFocusFallback } from '@ap/ui';
import { ChevronDown } from 'lucide-react';
import { useHostText, type HostText } from '../../lib/host/host-text';
import { isClosedProjectStage, STAGE_TEXT, type Project, type ProtectedLifecycleApi, type ProtectedPresentation, type Page, type ProjectEvent, type ReadState, type RoundDetail, type RoundWorkspace, type ScreenProps, type Params, type WriteResult } from './contracts';
import { useLifecycleNavigate } from './host';
import { pageMove, usePageValue } from './usePageValue';
import { HeldRegion, Pager, ReadView, Section, usePagerShown, writeFailure } from './presentation';
import { LifecycleForm } from './forms';
import { gatePermissionWithdrawn } from './GatePanel';
import { evaluateSubject, isReadPending, proveRead, requireRight, type SubjectHandle } from './readAdmission';
import { useSubject } from './protectedSubject';
import type { LeaveRound } from './RoundLeave';
import { RoundFrame, RoundHistoryDraft, useRoundHistorySubject, type HistoryForm } from './RoundScreen';
import { CurrentRoundContent, RoundHeldContent, RoundWriteHold, useRoundHold } from './roundHold';
import { RequestRegister } from './RequestsScreen';
import { projectText, sharedText, workspaceText } from './messages';
import { WorkspaceAction, WorkspaceKickoff, WorkspaceStages } from './WorkspaceStages';
import { isWorkspaceStage, workspaceStages, type WorkspaceStage } from './workspace-stages';
import type { PreviewWorkspaceEvidence } from './WorkspaceValidation';
import { WorkspaceSendPanel, type WorkspaceSendSlots } from './WorkspaceSendPanel';

export const workspaceRoundPanelAddress = {
  view: undefined, requestsPage: undefined, rulesPage: undefined, result: undefined, required: undefined, sort: undefined,
  request: undefined, attempt: undefined, rule: undefined, issue: undefined, vfItem: undefined,
  sourceFocus: undefined, sourceDrawer: undefined, sourceTab: undefined, diagnosticRule: undefined, diagnostic: undefined,
  sourceLogType: undefined, sourceModule: undefined, sourceEvent: undefined, sourceContextKey: undefined, sourceContextValue: undefined, sourceText: undefined,
} as const;

type WorkspaceSlots = {
  materials(projectId: string, rows: RoundWorkspace['materials']['rows'] | null): ReactNode;
  materialUpload(projectId: string, subject: SubjectHandle<RoundWorkspace['project']>): ReactNode;
  logUpload(projectId: string, project: RoundWorkspace['project'] | null, recovery: {
    refresh(): void; onHandoffActiveChange(active: boolean): void; onRoundOpened(roundId: string | undefined): void;
  }): ReactNode;
  logs(round: RoundWorkspace['rounds'][number], options: { suspended: boolean }): ReactNode;
  formatCount?(value: number): string;
  previewEvidence?: PreviewWorkspaceEvidence;
  resultSend?: WorkspaceSendSlots;
};
type ProjectProps = ScreenProps & { projectId: string; canReview?: boolean; protectedRegion: Pick<ProtectedPresentation, 'region'>; api: ProtectedLifecycleApi };
type WorkspaceProps = ProjectProps & { files?: WorkspaceSlots; recoverLogsAddress?: () => void };
type Form = { name: 'projectSetStage' | 'projectUpdate' | 'projectReopen'; initial: Params; version: string; label: HostText };
type WorkspaceHistoryDraft = { form: HistoryForm; round: Pick<RoundDetail, 'id' | 'seq' | 'version'> };

export function ProjectScreen(props: WorkspaceProps & { roundId?: string }) {
  if (props.roundId) return <ProjectRound key={props.roundId} {...props} roundId={props.roundId} />;
  return <ProjectWorkspace key={JSON.stringify([props.projectId, props.sessionGeneration ?? props.actorId, props.workspaceId])} {...props} />;
}
function ProjectRound(props: ProjectProps & { roundId: string }) {
  const projectQuery = props.api.useRead<Project>('projectDetail', { projectId: props.projectId });
  return <RoundFrame {...props} projectQuery={projectQuery} />;
}

function ProjectWorkspace(props: WorkspaceProps) {
  const { tx } = useHostText();
  const { api, ui, projectId, files } = props;
  const query = api.useRead<RoundWorkspace>('roundWorkspace', { projectId });
  const [tab, setTab] = usePageValue(props, 'tab', 'rounds');
  const [page, setPage] = usePageValue(props, 'page', 0);
  const events = api.useRead<Page<ProjectEvent>>('projectEvents', { projectId, page, pageSize: 25 }, tab === 'history');
  const answeredEventsTotal = events.status === 'done' && events.data ? events.data.total : null;
  const eventsPagerShown = usePagerShown(
    JSON.stringify([props.sessionGeneration ?? props.actorId, projectId, props.workspaceId]),
    answeredEventsTotal !== null,
    events.status !== 'loading' || !!events.denied,
  );
  const historyRegionRef = useRef<HTMLDivElement>(null);
  const watchHistoryRegion = useDetachFocusFallback(() => {
    historyRegionRef.current?.focus({ preventScroll: true });
  }, { mode: 'region' });
  const navigate = useLifecycleNavigate();
  const [manage, setManage] = useState(false);
  const returnFocus = useRef<HTMLButtonElement>(null);
  const workspaceRoot = useRef<HTMLDivElement>(null);
  const kickoffAction = api.useAction('projectSetStage');
  const [completedKickoff, setCompletedKickoff] = useState<{ fromVersion: string; expired: boolean } | null>(null);
  const kickoffFocus = useRef<AbortController | null>(null);
  const identity = JSON.stringify([props.sessionGeneration ?? props.actorId, projectId, props.workspaceId]);
  const exactWorkspace = evaluateSubject(identity, proveRead(query, answer => answer?.project.id === projectId ? answer : null));
  const workspaceOwner = useSubject(exactWorkspace);
  const projectQuery = { ...query, data: query.data?.project ?? null };
  const exactProject = evaluateSubject(identity, proveRead(projectQuery, answer => answer?.id === projectId ? answer : null));
  const data = exactWorkspace.value;
  const [admitted, setAdmitted] = useState(false);
  // A recheck suspends access while the admitted project's draft owners stay mounted.
  const keepWorkspace = !!data || admitted && !exactWorkspace.isLost;
  if (admitted !== keepWorkspace) setAdmitted(keepWorkspace);
  const projectDetail = api.useRead<Project>('projectDetail', { projectId }, manage && keepWorkspace);
  const detailProof = proveRead(projectDetail, answer => answer?.id === projectId ? answer : null);
  const workspaceProof = proveRead(query, answer => answer?.project.id === projectId ? answer : null);
  const managementRead = evaluateSubject(identity, detailProof, workspaceProof);
  const management = useSubject(evaluateSubject(identity, detailProof, workspaceProof, requireRight(props.canProject)));
  const keepManagement = manage && keepWorkspace;
  if (manage && !keepManagement) setManage(false);
  const history = tab === 'history';
  const address = props.state;
  const showingRoundTabs = !history && address?.stage !== 'gate' && address?.stage !== 'logs' && address?.stage !== 'send'
    && !(address?.vfItem && address.request && address.attempt);
  const roundHistoryOpen = showingRoundTabs && address?.view === 'history';
  const sourceOpen = showingRoundTabs && address?.view === 'source';
  // Closing a Round refreshes the Project first. Keep History held until its exact readers settle too.
  const hold = useRoundHold(api, admitted && exactWorkspace.keepsHeldOutput, !!data, roundHistoryOpen);
  // The draft is a sibling of held Main, so its panel stays present while its exact reads recheck.
  const [{ draft: historyDraft, generation: draftGeneration }, setHistoryDraft] = useState<{
    draft: WorkspaceHistoryDraft | null; generation: number;
  }>({ draft: null, generation: 0 });
  const closeHistoryDraft = () => setHistoryDraft(current =>
    current.generation === draftGeneration ? { ...current, draft: null } : current);
  const draftRound = historyDraft?.round.id ?? '';
  const draftStage = address?.stage;
  const draftWorkbench = draftStage === 'validate' || draftStage === 'review' || (!draftStage && address?.view === 'history');
  const draftAddressMatches = !!draftRound && address?.round === draftRound
    && draftWorkbench && address.view !== 'gate';
  const draftReadKey = `history-draft:${draftGeneration}`;
  const draftRead = hold.trackedApi.useRead<RoundDetail>('roundDetail', { roundId: draftRound }, draftAddressMatches, draftReadKey);
  const historyOwner = useRoundHistorySubject(JSON.stringify([identity, draftRound, draftReadKey]), projectId, draftRound, draftRead, projectQuery,
    props.canRound && draftAddressMatches && (!data || data.rounds.some(round => round.id === draftRound && round.status === 'open')));
  if (historyDraft && historyOwner.subject.isLost) closeHistoryDraft();
  const retryDraftRead = historyOwner.retry;
  const draftReadNotice = draftAddressMatches && (isReadPending(draftRead) || draftRead.protection?.outcome === 'blocked')
    ? <ReadView query={{ ...draftRead, retry: retryDraftRead, notice: draftRead.renderNotice?.(retryDraftRead) }}>{() => null}</ReadView>
    : null;
  const sourcePane = sourceOpen ? 'flex min-h-0 min-w-0 flex-1 flex-col' : '';
  const stillRegistered = data?.project.stage === 'registered' && data.project.version === completedKickoff?.fromVersion;
  if (completedKickoff && !completedKickoff.expired && data && !stillRegistered && data.project.stage !== 'kickoff') {
    setCompletedKickoff({ ...completedKickoff, expired: true });
  }

  useLayoutEffect(() => () => kickoffFocus.current?.abort(), []);
  useLayoutEffect(() => {
    const focus = kickoffFocus.current;
    if (!focus || !completedKickoff || query.status === 'loading' || stillRegistered) return;
    kickoffFocus.current = null;
    if (focus.signal.aborted) return;
    focus.abort();
    const target = returnFocus.current ?? workspaceRoot.current;
    if (target && target.ownerDocument.activeElement === target.ownerDocument.body) target.focus({ preventScroll: true });
  }, [completedKickoff, query.status, stillRegistered]);

  function trackKickoffFocus(button: HTMLButtonElement) {
    setCompletedKickoff(null);
    kickoffFocus.current?.abort();
    const focus = new AbortController();
    kickoffFocus.current = focus;
    const doc = button.ownerDocument;
    if (doc.activeElement !== button) focus.abort();
    // Native disabling or detaching the opener may leave focus on body. A newer interaction ends our claim to focus.
    const cancel = () => focus.abort();
    doc.addEventListener('focusin', cancel, { capture: true, signal: focus.signal });
    doc.addEventListener('pointerdown', cancel, { capture: true, signal: focus.signal });
    return cancel;
  }

  const kickoffStatus = kickoffAction.pending ? tx(workspaceText.kickoffPending)
    : keepWorkspace && completedKickoff && !completedKickoff.expired ? tx(workspaceText.kickoffSuccess) : '';
  const title = isReadPending(query)
    ? tx(projectText.project)
    : tx(projectText.projectTitle(data?.project.model?.code ?? tx(projectText.unknownModel)));
  const body = <div ref={workspaceRoot} tabIndex={-1} className={`${sourcePane || 'grid min-w-0'} gap-3 break-keep`} data-testid="log-model-project">
      <p role="status" className="text-sm text-text-secondary empty:absolute">{kickoffStatus}</p>
      {(!keepWorkspace || history) && <HeldRegion ui={props.protectedRegion} subject={exactWorkspace}
        outcome={<ReadView query={{ ...query, data }}>{() => null}</ReadView>}>{() => null}</HeldRegion>}
      {keepWorkspace && <Tabs value={history ? 'history' : 'rounds'} onValueChange={setTab} className={sourcePane}>
        <div className="flex shrink-0 items-center gap-2">
          <TabsList className="min-w-0 flex-1" aria-label={tx(projectText.tabsLabel)}><TabsTrigger value="rounds">{tx(projectText.workspace)}</TabsTrigger><TabsTrigger value="history">{tx(projectText.tabHistory)}</TabsTrigger></TabsList>
          {data && <Button ref={returnFocus} variant="outline" size="toolbar" onClick={() => workspaceOwner.send(() => setManage(true))}>{tx(projectText.manage)}</Button>}
        </div>
        <TabsContent value="rounds" forceMount hidden={history} className={sourcePane}>
          <WorkspaceBody {...props} data={data} workspaceOwner={workspaceOwner} projectSubject={exactProject} projectQuery={projectQuery}
            roundApi={hold.trackedApi} sourcePane={sourcePane} visible={!history} kickoffAction={kickoffAction} onKickoffStart={trackKickoffFocus}
            historyDraft={historyDraft} onHistoryDraft={draft => setHistoryDraft(current => ({ draft, generation: current.generation + 1 }))}
            onKickoffComplete={fromVersion => setCompletedKickoff({ fromVersion, expired: false })} onRefresh={query.retry} {...(files ? { files } : {})} />
        </TabsContent>
        <TabsContent value="history" forceMount hidden={!history}>
          {history && <div ref={node => { historyRegionRef.current = node; watchHistoryRegion(node); }} role="region" aria-label={tx(projectText.historyTitle)} tabIndex={-1} className="outline-none"><Section title={tx(projectText.historyTitle)}>
            {data ? <>
              <ReadView query={events}>{result => ui.timeline(result.rows, projectId, data.rounds)}</ReadView>
              {eventsPagerShown && <Pager page={page} total={answeredEventsTotal} busy={events.status === 'loading'} onChange={setPage} />}
            </> : <ReadView query={{ ...query, data }}>{() => null}</ReadView>}
          </Section></div>}
        </TabsContent>
      </Tabs>}
      {keepManagement && <ProjectManagement {...props} query={{ ...projectDetail, data: managementRead.value }}
        workspaceRead={{ ...query, data }} management={management} returnFocus={returnFocus} onClose={() => setManage(false)} />}
    </div>;
  return ui.page({
    title,
    // Keep the SDK body mounted across tabs. Only Source's flex chain shrinks to the remaining height.
    layout: 'fill',
    trust: { reasons: [], completedAt: data ? query.completedAt : null },
    secondaryActions: data && !hold.holding ? [
      { label: tx(projectText.profile), onSelect: () => workspaceOwner.send(current => navigate('model-profile', current.project.modelId, current.project.softwareId ?? undefined)) },
    ] : [],
    children: <RoundWriteHold.Provider value={hold.writes}>
      <RoundHeldContent.Provider value={body}>
        {props.protectedRegion.region({
          identity,
          reading: hold.holding,
          terminal: false,
          className: sourcePane
            ? `${sourcePane} [&>[data-detail-held-body]:not([hidden])]:flex [&>[data-detail-held-body]]:min-h-0 [&>[data-detail-held-body]]:flex-1 [&>[data-detail-held-body]]:flex-col`
            : `min-w-0 shrink-0${roundHistoryOpen ? ' [overflow-anchor:none]' : ''}`,
          children: <CurrentRoundContent />,
        })}
      </RoundHeldContent.Provider>
      {historyDraft && !historyOwner.subject.isLost && <RoundHistoryDraft key={draftReadKey} {...props} api={hold.trackedApi}
        form={historyDraft.form} round={historyOwner.subject.value ?? historyDraft.round} owner={historyOwner}
        readNotice={draftReadNotice} hidden={history} onClose={closeHistoryDraft} />}
    </RoundWriteHold.Provider>,
  });
}

function WorkspaceBody({ data, workspaceOwner, projectSubject, projectQuery, roundApi, sourcePane, visible, files, recoverLogsAddress, kickoffAction, onKickoffStart, onKickoffComplete, onRefresh, historyDraft, onHistoryDraft, ...props }: WorkspaceProps & {
  data: RoundWorkspace | null;
  roundApi: ProtectedLifecycleApi;
  sourcePane: string;
  workspaceOwner: ReturnType<typeof useSubject<RoundWorkspace>>; projectSubject: SubjectHandle<RoundWorkspace['project']>; projectQuery: ReadState<RoundWorkspace['project']>; visible: boolean;
  kickoffAction: ReturnType<ProjectProps['api']['useAction']>;
  onKickoffStart(button: HTMLButtonElement): () => void;
  onKickoffComplete(fromVersion: string): void;
  onRefresh(): void;
  historyDraft: WorkspaceHistoryDraft | null;
  onHistoryDraft(draft: WorkspaceHistoryDraft): void;
}) {
  const workspace = visible ? data : null;
  const { lang, tx } = useHostText();
  const project = workspace?.project;
  const [kickoffResult, setKickoffResult] = useState<WriteResult | null>(null);
  const kickoffError = project?.stage === 'registered' && kickoffResult && kickoffResult.outcome !== 'ok' ? kickoffResult : null;
  // ProjectWorkspace unmounts this owner when admission ends. While refreshing, retain its Round without exposing its data.
  const [heldWorkspace, setHeldWorkspace] = useState(data);
  if (data && data !== heldWorkspace) setHeldWorkspace(data);
  const panelWorkspace = data ?? heldWorkspace;
  const [receiptRoundId, setReceiptRoundId] = useState<string | null>(null);
  const [localRound, setLocalRound] = useState<string>();
  const addressRound = props.state ? props.state.round : localRound;
  const resolvingReceipt = data !== null && receiptRoundId !== null;
  const requestedRound = resolvingReceipt ? receiptRoundId : addressRound;
  const selection = requestedRound?.toLowerCase();
  const rights = { canRound: props.canRound, canGate: props.canGate === true, canReview: props.canReview === true };
  const stages = panelWorkspace ? workspaceStages(panelWorkspace, selection, rights) : null;
  const { open, selected: defaultSelection } = stages ?? {};
  const [stageValue, setStageValue] = usePageValue(props, 'stage', '', []);
  const [recoveringLogs, setRecoveringLogs] = useState(false);
  const [roundAddressWarning, setRoundAddressWarning] = useState<{ round: string | undefined; stage: string } | null>(null);
  const hasRoundAddress = Object.keys(workspaceRoundPanelAddress).some(key => props.state?.[key] !== undefined);
  const unavailableRound = addressRound !== undefined && defaultSelection?.id !== selection;
  const recoverLogs = !resolvingReceipt && (!!recoverLogsAddress || (unavailableRound && stageValue === 'logs'));
  const keepUnavailable = !resolvingReceipt && unavailableRound && !recoverLogs;
  const selected = keepUnavailable ? undefined : defaultSelection;
  const discardRoundAddress = resolvingReceipt || unavailableRound || !selected;
  // Ignore orphaned keys in the same render that resolves the fallback Round.
  const roundState = discardRoundAddress && props.state
    ? Object.fromEntries(Object.entries(props.state).filter(([key]) => !Object.hasOwn(workspaceRoundPanelAddress, key)))
    : props.state;
  const { setState } = props;
  const workspaceBody = useRef<HTMLDivElement>(null);
  const stickySummary = useRef<HTMLElement>(null);
  const [resultJump, setResultJump] = useState<string | null>(null);
  const takeResultFocus = useCallback(() => setResultJump(null), []);
  useLayoutEffect(() => {
    const root = workspaceBody.current;
    const sticky = stickySummary.current;
    if (!root || !sticky) return;
    const measure = () => root.style.setProperty('--round-sticky-offset', `calc(${sticky.offsetHeight}px + var(--spacing) * 2)`);
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure);
    observer?.observe(sticky);
    return () => observer?.disconnect();
  }, []);
  const view = roundState?.view ?? (roundState?.vfItem && roundState.request && roundState.attempt ? 'vf-review' : undefined)
    ?? (roundState?.rule || roundState?.issue ? 'verify' : undefined);
  const linkedGate = view === 'gate' && stageValue === 'review';
  let selectedStage: WorkspaceStage = recoveringLogs && !addressRound ? 'logs' : stages?.next ?? 'logs';
  if (!resolvingReceipt) {
    if (view === 'gate') selectedStage = linkedGate || (!rights.canGate && roundState?.rule) ? 'review' : 'gate';
    else if (isWorkspaceStage(stageValue)) selectedStage = stageValue;
    else if (view) selectedStage = view === 'vf-review' || view === 'verify' ? 'review' : 'validate';
  }
  // The address names the Round its panels or its Gate belong to, so a later move to the same Round is no change of Round.
  const showsRound = hasRoundAddress || selectedStage === 'gate';
  useLayoutEffect(() => {
    if (!data) return;
    if (receiptRoundId !== null) {
      setReceiptRoundId(null);
      if (!setState) { setLocalRound(selected?.id === receiptRoundId ? receiptRoundId : undefined); setStageValue(''); }
      setState?.({ ...workspaceRoundPanelAddress, round: selected?.id === receiptRoundId ? receiptRoundId : undefined, stage: undefined });
      return;
    }
    if (recoverLogs) {
      const round = selected?.id;
      const stage = round ? 'logs' : 'validate';
      setRoundAddressWarning({ round, stage });
      setState?.({ ...workspaceRoundPanelAddress, round, stage }, { replace: true });
      recoverLogsAddress?.();
    } else if (keepUnavailable) return;
    else if (!selected && hasRoundAddress) setState?.({ ...workspaceRoundPanelAddress, round: undefined }, { replace: true });
    else if (addressRound === undefined && showsRound && selected) setState?.({ round: selected.id }, { replace: true });
  }, [data, receiptRoundId, addressRound, keepUnavailable, hasRoundAddress, showsRound, selected, setStageValue, setState, recoverLogs, recoverLogsAddress]);
  function selectOpenedRound(roundId: string | undefined) {
    if (roundId === undefined) {
      setLocalRound(undefined);
      setState?.({ ...workspaceRoundPanelAddress, round: undefined, stage: undefined });
      return;
    }
    // Start a read after the receipt arrives so even a previous refresh cannot settle this selection.
    setReceiptRoundId(roundId);
    onRefresh();
  }
  const roundMode = selectedStage === 'send' || selectedStage === 'logs' ? undefined : selectedStage;
  const setRoundState: ScreenProps['setState'] = props.setState && ((patch, options) => {
    // Navigation from an inferred step pins its owner in the same history entry.
    const stage = roundMode === 'gate' ? 'review' : roundMode ?? 'validate';
    props.setState?.({ ...(Object.hasOwn(patch, 'view') ? { stage } : {}), ...patch, round: selected?.id }, options);
  });
  const formatCount = files?.formatCount ?? ((value: number) => new Intl.NumberFormat(lang).format(value));
  const materialsId = useId();
  const fromMaterialsAddress = stageValue === 'materials';
  const [materialsDisclosure, setMaterialsDisclosure] = useState({ fromAddress: fromMaterialsAddress, open: fromMaterialsAddress });
  if (materialsDisclosure.fromAddress !== fromMaterialsAddress) {
    setMaterialsDisclosure({ fromAddress: fromMaterialsAddress, open: fromMaterialsAddress });
  }
  const materialsOpen = materialsDisclosure.open;
  const panelProject = panelWorkspace?.project;
  const uploadTarget = !!panelProject && !panelProject.openRound && !isClosedProjectStage(panelProject.stage);
  const showUpload = !addressRound && !recoverLogs && !resolvingReceipt && selectedStage === 'logs' && (uploadTarget || recoveringLogs);
  const lastRound = panelWorkspace?.rounds[0];
  const nextSeq = props.canRound ? panelProject?.nextRoundSeq : undefined;
  const uploadLabel = tx(nextSeq != null && uploadTarget ? workspaceText.nextUpload(nextSeq) : workspaceText.unnumberedUpload);

  const leaveRound = useRef<LeaveRound | null>(null);
  /** A move inside the Round, asked about first when it drops text typed there. */
  function sendMove(patch: Parameters<LeaveRound>[0], perform: () => void) {
    // The click was admitted below. A saved decision has the workspace read again, so the held move needs its subject, not its answer.
    const send = () => { if (workspaceOwner.isCurrent()) perform(); };
    workspaceOwner.send(() => { if (leaveRound.current) leaveRound.current(patch, send); else perform(); });
  }
  function move(stage: WorkspaceStage, target: string | undefined, apply: () => void = () => {}) {
    const view = stage === 'gate' && target ? 'gate' : undefined;
    const patch = { ...workspaceRoundPanelAddress, stage: view ? undefined : stage, view, round: target };
    sendMove(patch, () => {
      setRoundAddressWarning(null);
      pageMove(props, patch, () => { workspaceOwner.send(apply); }, () => { setLocalRound(target); setStageValue(stage); });
    });
  }
  function selectStage(stage: WorkspaceStage) {
    const enteringRoundFiles = stage === 'logs' && !showUpload && !open;
    move(stage, stage === 'gate' || enteringRoundFiles ? selected?.id : addressRound);
  }
  function openRequiredResults({ requestId, attemptId }: NonNullable<RoundWorkspace['rounds'][number]['latestCompletedRequiredUncheckedSubject']>) {
    if (!selected) return;
    const patch = {
      ...workspaceRoundPanelAddress, round: selected.id, stage: 'validate', view: 'verify', request: requestId, attempt: attemptId, required: 'true',
    };
    sendMove(patch, () => pageMove(props, patch, () => setResultJump(selected.id)));
  }
  function chooseRound(id: string) {
    if (id === 'upload') move('logs', undefined);
    else if (id !== selected?.id || showUpload) move(showUpload || selectedStage === 'gate' ? 'logs' : selectedStage, id);
  }
  function openRoundDetails(id: string, gate = false) {
    const stage = gate ? 'review' : 'validate';
    const patch = { ...workspaceRoundPanelAddress, stage, view: gate ? 'gate' : 'verify', round: id };
    sendMove(patch, () => pageMove(props, patch, () => setRoundAddressWarning(null), () => { setLocalRound(id); setStageValue(stage); }));
  }
  async function runKickoff(button: HTMLButtonElement, fromVersion: string, write: () => Promise<WriteResult>) {
    const cancelFocus = onKickoffStart(button);
    try {
      const result = await write();
      if (result.outcome === 'ok') {
        setKickoffResult(null);
        onKickoffComplete(fromVersion);
        return;
      }
      cancelFocus();
      setKickoffResult(result);
      if (result.outcome === 'conflict' || result.fieldErrors.some(field => field.code === 'open_round_exists')) onRefresh();
    } catch (cause) {
      cancelFocus();
      const failure = writeFailure(cause);
      if (failure) setKickoffResult(failure);
    }
  }
  const startKickoff = (event: MouseEvent<HTMLButtonElement>) => {
    if (!project || project.stage !== 'registered' || project.openRound || !props.canProject || kickoffAction.pending) return;
    setKickoffResult(null);
    void runKickoff(event.currentTarget, project.version, () => kickoffAction.run({ id: project.id, toStage: 'kickoff', reason: tx(workspaceText.kickoffReason) }, { expectedVersion: project.version }));
  };
  const retryKickoff = (event: MouseEvent<HTMLButtonElement>) => {
    const retry = kickoffError?.retry;
    if (project && retry && !kickoffAction.pending) void runKickoff(event.currentTarget, project.version, retry);
  };
  const roundLabel = (label: HostText) => selected ? tx(projectText.roundAction(selected.seq, label)) : tx(label);
  const showSend = !!workspace && selectedStage === 'send';
  const showLogs = !!workspace && selectedStage === 'logs';
  const keepLogTable = visible && selectedStage === 'logs' && !showUpload;
  const stage = project && Object.hasOwn(STAGE_TEXT, project.stage) ? STAGE_TEXT[project.stage] : undefined;
  const [requestRound, setRequestRound] = useState<string | null>(null);
  const [closingRound, setClosingRound] = useState<string | null>(null);
  const closeOpener = useRef<HTMLButtonElement>(null);
  const requestAllowed = !!selected && selected.status === 'open' && props.canRound && (selectedStage === 'validate' || selectedStage === 'logs');
  const closeAllowed = selected?.status === 'open' && props.canRound && selectedStage === 'send';
  const canWriteLinkedGate = rights.canGate && !!selected &&
    (open?.id !== selected.id || !gatePermissionWithdrawn(panelWorkspace?.project.gateAvailability?.reasons));
  const canWriteGate = canWriteLinkedGate && (selected.status === 'open' || linkedGate);
  if (requestRound && (!requestAllowed || selected?.id !== requestRound)) setRequestRound(null);
  const closeSubject = closingRound && closeAllowed && selected?.id === closingRound && visible ? closingRound : null;
  const sendRoundId = visible && selectedStage === 'send' ? selected?.id : undefined;
  const closeRead = props.api.useRead<RoundDetail>('roundDetail', { roundId: sendRoundId ?? closeSubject ?? '' }, !!(sendRoundId || closeSubject));
  const closeOwner = useSubject(evaluateSubject(closeSubject ?? '', proveRead(closeRead, round =>
    round?.id === closeSubject && round.projectId === props.projectId && round.status === 'open' ? round : null),
  proveRead(projectQuery, project => project?.id === props.projectId ? project : null), requireRight(props.canRound)));
  const closeIntentActive = !!closeSubject && !closeOwner.subject.isLost;
  const registerRead = props.api.useRead<RoundDetail>('roundDetail', { roundId: requestRound ?? '' },
    !!requestRound && requestRound === selected?.id);
  const registerOwner = useSubject(evaluateSubject(requestRound ?? '', proveRead(registerRead, round =>
    round?.id === requestRound && round.projectId === props.projectId && round.status === 'open' ? round : null),
  proveRead(projectQuery, project => project?.id === props.projectId ? project : null), requireRight(props.canRound)));
  if (requestRound && registerOwner.subject.isLost) setRequestRound(null);
  if (closingRound && !closeIntentActive) setClosingRound(null);
  const kickoff = !keepUnavailable && workspace && project?.stage === 'registered' && (!project.openRound || open?.id === selected?.id && !!open)
    ? <WorkspaceKickoff workspace={workspace} allowed={props.canProject} canGate={rights.canGate} pending={kickoffAction.pending}
      error={kickoffError} onStart={startKickoff} onRetry={retryKickoff}
      onOpenRound={id => openRoundDetails(id, rights.canGate)} />
    : null;
  const actionHere = !keepUnavailable && workspace && stages && (selectedStage === stages.next || showLogs && stages.next === 'validate' && stages.action.kind === 'validate')
    ? <WorkspaceAction workspace={workspace} progress={stages} onRequest={() => {
      const openRegister = () => { if (selected) setRequestRound(selected.id); };
      workspaceOwner.send(openRegister);
    }} />
    : null;
  const sectionSurface = 'gap-3 rounded-md border border-border-subtle bg-surface-card p-4';
  const sectionClass = `grid min-w-0 ${sectionSurface}`;
  const recoveryRound = recoveringLogs && open ? open : undefined;
  const uploadLink = recoveryRound
    ? <Button variant="link" size="toolbar" onClick={() => openRoundDetails(recoveryRound.id)}>{tx(projectText.roundResults)}</Button>
    : lastRound && <Button variant="link" size="toolbar" onClick={() => move('logs', lastRound.id)}>{tx(workspaceText.lastFiles(lastRound.seq))}</Button>;
  const filesLink = selected && <Button variant="link" size="toolbar" onClick={() => openRoundDetails(selected.id)}>{tx(projectText.roundResults)}</Button>;
  const filesTitle = selected ? roundLabel(workspaceText.logs) : tx(projectText.receivedLogs);
  const hold = (content: ReactNode, announce = false, outcome: ReactNode = null) =>
    <HeldRegion ui={props.protectedRegion} subject={workspaceOwner.subject} announce={announce} outcome={outcome}>{() => content}</HeldRegion>;
  const keepRoundPanel = !keepUnavailable && !!roundMode && visible;
  return <div ref={workspaceBody} className={`${sourcePane || 'grid min-w-0'} gap-3`}>
    {workspace && (keepUnavailable || (roundAddressWarning?.round === addressRound && roundAddressWarning?.stage === stageValue)) &&
      <p role="alert" className="text-xs text-text-secondary">{tx(workspaceText.roundAddressUnavailable)}</p>}
    <section ref={stickySummary} className={`sticky top-0 z-10 shrink-0 ${sectionClass}`}>
      {hold(<div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        {project && <div data-testid="workspace-summary" className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1 text-sm">
          <span className="font-semibold">
            {project.model ? <><span>{project.model.name}</span> · {project.model.code}</> : tx(projectText.unknownModel)} · <span>
              {tx(project.softwareLabel == null ? projectText.softwareNotSet : projectText.softwareVersion(project.softwareLabel))}
            </span>
          </span>
          <StatusBadge tone="neutral">{stage ? tx(stage) : project.stage}</StatusBadge>
          <span className="text-xs text-text-secondary"><span>{project.model?.vendorName || tx(sharedText.unknownName)}</span> · <span>{personFallbackLabel({ id: project.owner.id, displayName: project.owner.displayName, unavailableText: tx(sharedText.unknownName) })}</span></span>
        </div>}
        {workspace && <div className="flex shrink-0 items-center gap-2">
          <Button type="button" variant="outline" size="toolbar" aria-expanded={materialsOpen} aria-controls={materialsId}
            onClick={() => setMaterialsDisclosure({ fromAddress: fromMaterialsAddress, open: !materialsOpen })}>
            {tx(workspaceText.materialsCount(formatCount(workspace.materials.rows.length)))}
            <ChevronDown aria-hidden className={`size-4 transition-transform${materialsOpen ? ' rotate-180' : ''}`} />
          </Button>
          {(selected || workspace.rounds.length > 0 || uploadTarget || recoveringLogs) && <Select value={showUpload ? 'upload' : selected?.id ?? ''} onValueChange={chooseRound}>
            <SelectTrigger aria-label={tx(projectText.tabRounds)} density="compact" className="w-fit"><SelectValue placeholder={tx(workspaceText.noRound)} /></SelectTrigger>
            <SelectContent>
              {workspace.rounds.map(item => <SelectItem key={item.id} value={item.id}>
                {tx(item.status === 'open' ? workspaceText.roundOpen(item.seq) : workspaceText.roundClosed(item.seq))}
              </SelectItem>)}
              {(uploadTarget || recoveringLogs) && <SelectItem value="upload">{uploadLabel}</SelectItem>}
            </SelectContent>
          </Select>}
        </div>}
      </div>, true, <ReadView query={{ ...projectQuery, data: null }}>{() => null}</ReadView>)}
      <div id={materialsId} hidden={!materialsOpen} className="grid min-w-0 gap-2">
        {visible && panelWorkspace && files?.materials(props.projectId, workspace?.materials.rows ?? null)}
        {files?.materialUpload(props.projectId, projectSubject)}
      </div>
      {hold(!keepUnavailable && workspace && stages && <WorkspaceStages workspace={workspace} progress={stages} selected={selectedStage} upload={showUpload} onStage={selectStage} onRequiredResults={openRequiredResults} />)}
    </section>
    {workspace && selected?.status === 'closed' && !showUpload && <p className="text-xs text-text-secondary">
      {tx(workspaceText.pastRound(selected.seq))}
      {open && <Button type="button" variant="link" size="toolbar" onClick={() => chooseRound(open.id)}>{tx(workspaceText.returnToRound(open.seq))}</Button>}
    </p>}
    {panelWorkspace && (selected || roundMode) &&
      <section hidden={!keepRoundPanel} className={sourcePane && keepRoundPanel
        ? `${sourcePane} ${sectionSurface}`
        : sectionClass}>
        {hold(roundMode && <>
          <h2 className="text-sm font-semibold">{roundLabel(workspaceText[roundMode])}</h2>
          {project?.openRound && kickoff}
          {actionHere}
          {!selected && <p className="text-sm text-text-secondary">{tx(workspaceText.noRoundOpenHint)}</p>}
        </>)}
        {selected && <RoundFrame key={selected.id} {...props} api={roundApi}
          {...(roundState && view ? { state: { ...roundState, view: roundMode === 'review' && view === 'gate' && !rights.canGate ? 'verify' : view } } : {})} {...(setRoundState ? { setState: setRoundState } : {})}
          canRound={rights.canRound && selected.status === 'open'} canGate={canWriteGate} canContribute={props.canContribute === true && selected.status === 'open'}
          canLink={props.canLink === true && selected.status === 'open'} roundId={selected.id}
          projectQuery={projectQuery}
          workspaceRound={{ mode: roundMode, round: selected, formatCount, suspended: !visible, hidden: !visible, previewEvidence: files?.previewEvidence, linkedGate, canWriteLinkedGate,
            ...(props.setState ? { history: { form: historyDraft?.round.id === selected.id ? historyDraft.form : null,
              open: (form, round) => onHistoryDraft({ form, round }) } } : {}),
            ...(resultJump === selected.id && view === 'verify' ? { takeResultFocus } : {}) }}
          leaveRef={leaveRound}
          {...(roundMode === 'gate' ? { onWorkspaceReview: ({ requestId, attemptId }: { requestId: string; attemptId: string }) => {
            const patch = { ...workspaceRoundPanelAddress, round: selected.id, stage: 'review', view: 'vf-review', request: requestId, attempt: attemptId };
            sendMove(patch, () => pageMove(props, patch, () => setRoundAddressWarning(null), () => setStageValue('review')));
          }, onWorkspaceGateDetail: (detail: Record<string, string>) => {
            const patch = { ...workspaceRoundPanelAddress, ...detail, round: selected.id, stage: 'review', view: 'verify' };
            sendMove(patch, () => props.setState?.(patch));
          } } : {})} />}
      </section>}
    {panelWorkspace && (selected || showSend) &&
      <section hidden={!showSend && !(visible && selectedStage === 'send')} className={sectionClass}>
        {selected ? <WorkspaceSendPanel key={`${selected.id}:${props.canRound}`} api={props.api} round={selected} project={panelWorkspace.project} suspended={!showSend}
          active={visible && selectedStage === 'send'}
          protectedSurface={{ ui: props.protectedRegion, project: projectQuery, round: closeRead }} canRound={props.canRound} slots={files?.resultSend} formatCount={formatCount}
          intro={({ roundPermissionDescribed }) => {
            if (!showSend) return null;
            const duplicate = roundPermissionDescribed && stages?.action.kind === 'send' && stages.action.reason === 'roundPermission';
            return <>{project?.openRound && kickoff}{!duplicate && actionHere}</>;
          }}>
          {showSend && closeAllowed && <Button type="button" ref={closeOpener} variant="outline" size="toolbar" className="justify-self-start"
            onClick={() => move('send', selected.id, () => setClosingRound(selected.id))}>{tx(workspaceText.closeRound)}</Button>}
        </WorkspaceSendPanel> : <>
          <h2 className="text-sm font-semibold">{roundLabel(workspaceText.send)}</h2>
          {project?.openRound && kickoff}
          {actionHere}
          <p className="text-sm text-text-secondary">{tx(workspaceText.noRoundOpenHint)}</p>
        </>}
        {closeIntentActive && <WorkspaceRoundClose {...props} query={closeRead} closeOwner={closeOwner}
          suspended={!workspace} returnFocus={closeOpener} onClose={() => setClosingRound(null)} />}
      </section>}
    {panelWorkspace && <section hidden={!showLogs} aria-label={tx(projectText.receivedLogs)} className={sectionClass}>
      {showLogs && <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">{showUpload ? uploadLabel : filesTitle}</h2>
        {showUpload ? uploadLink : filesLink}
      </div>}
      {showLogs && kickoff}
      {showUpload && !selected && <p className="text-xs text-text-secondary">{tx(workspaceText.noRoundOpenHint)}</p>}
      {showLogs && actionHere}
      <div hidden={!showUpload}>
        {files?.logUpload(props.projectId, project ?? null, { refresh: onRefresh, onHandoffActiveChange: setRecoveringLogs, onRoundOpened: selectOpenedRound })}
      </div>
      {keepLogTable && selected && files?.logs(selected, { suspended: !workspace })}
      {showLogs && !showUpload && !selected && <p className="text-sm text-text-secondary">{tx(workspaceText.noRound)}</p>}
    </section>}
    {requestAllowed && requestRound === selected.id && <RequestRegister {...props} fixedRound={selected} hidden={!visible}
      suspended={!registerOwner.subject.isHeld}
      protectedApi={props.api} fixedRoundOwner={registerOwner} onClose={() => setRequestRound(null)} />}
  </div>;
}

function WorkspaceRoundClose({ query, closeOwner, suspended, returnFocus, onClose, ...props }: ProjectProps & {
  query: ReadState<RoundDetail>; closeOwner: ReturnType<typeof useSubject<RoundDetail>>; suspended: boolean; returnFocus: React.RefObject<HTMLButtonElement | null>; onClose(): void;
}) {
  const { tx } = useHostText();
  const title = tx(workspaceText.closeRound);
  const [heldRound, setHeldRound] = useState<RoundDetail | null>(null);
  const round = closeOwner.subject.value ?? heldRound;
  if (round !== heldRound) setHeldRound(round);
  if (round) {
    return <LifecycleForm {...props} name="roundClose" title={title} initial={{ id: round.id }} version={round.version}
      suspended={suspended || !closeOwner.subject.isHeld}
      canDispatch={closeOwner.canSend} isCurrent={closeOwner.isCurrent} returnFocusRef={returnFocus} onClose={onClose}
      readNotice={query.status === 'error' ? <ReadView query={query}>{() => null}</ReadView> : null} />;
  }
  return props.ui.drawer({ draft: true, title, returnFocusRef: returnFocus, requestClose: onClose,
    body: <ReadView query={query}>{() => <p role="status">{tx(workspaceText.noRound)}</p>}</ReadView> });
}

function ProjectManagement({ onClose, returnFocus, query, workspaceRead, management, ...props }: ProjectProps & {
  onClose(): void; returnFocus: React.RefObject<HTMLElement | null>;
  query: ReadState<Project>; workspaceRead: ReadState<RoundWorkspace>; management: ReturnType<typeof useSubject<Project>>;
}) {
  const { ui, canProject } = props;
  const { tx } = useHostText();
  const [form, setForm] = useState<Form | null>(null);
  if (form && management.subject.isLost) setForm(null);
  const workspace = workspaceRead.data;
  const project = query.data;
  const pendingRead = !workspace ? workspaceRead : query;
  const suspended = !workspace || !project;
  const readNotice = suspended ? <ReadView<unknown> query={pendingRead}>{() => null}</ReadView> : null;
  if (form && canProject) {
    const stillAllowed = !project || (form.name === 'projectUpdate' ? project.nextStages.length > 0
      : form.name === 'projectReopen' ? !!project.reopenTo : project.nextStages.includes(String(form.initial.toStage)));
    return <LifecycleForm {...props} {...form} title={tx(form.label)} suspended={suspended || !stillAllowed}
      canDispatch={management.canSend} isCurrent={management.isCurrent} leaves="path"
      readNotice={readNotice} returnFocusRef={returnFocus} onClose={onClose} />;
  }
  const drawer = { draft: true as const, title: tx(projectText.manage), requestClose: onClose, returnFocusRef: returnFocus };
  if (!workspace || !project) return ui.drawer({ ...drawer, body: readNotice });
  const openRound = workspaceStages(workspace).open;
  const gateOwnsMove = openRound?.status === 'open' && openRound.id === project.openRound?.id && openRound.stage === project.stage;
  const controls: Form[] = project.nextStages.filter(stage => stage === 'cancelled' || (stage !== 'kickoff' && !gateOwnsMove)).map(stage => ({
    name: 'projectSetStage', label: stage === 'cancelled' ? projectText.cancel : projectText.move(STAGE_TEXT[stage] ? tx(STAGE_TEXT[stage]) : stage),
    initial: { id: project.id, toStage: stage, reason: '' }, version: project.version,
  }));
  if (project.nextStages.length) controls.unshift({ name: 'projectUpdate', label: projectText.projectUpdate,
    initial: { id: project.id, ownerActorId: project.owner.id, softwareId: project.softwareId ?? '', targetDate: project.targetDate ?? '' }, version: project.version });
  if (project.reopenTo) controls.push({ name: 'projectReopen', label: projectText.reopen, initial: { id: project.id, reason: '' }, version: project.version });
  return ui.drawer({ ...drawer, body: <div className="grid justify-items-start gap-2">
    {!canProject && <p className="text-sm">{tx(projectText.projectPermission)}</p>}
    {controls.map(control => <Button key={tx(control.label)} variant="outline" disabled={!canProject} onClick={() => management.send(() => setForm(control))}>{tx(control.label)}</Button>)}
  </div> });
}

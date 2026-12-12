import { useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { isUuid } from '@ap/contracts';
import { Button, FieldList, FieldRow, Tabs, TabsContent, TabsList, TabsTrigger } from '@ap/ui';
import { useHostText, type HostText } from '../../lib/host/host-text';
import { STAGE_TEXT, type Project, type Page, type ProjectEvent, type RoundWorkspace, type ScreenProps, type Params, type WriteResult } from './contracts';
import { useLifecycleNavigate } from './host';
import { pageMove, usePageValue } from './usePageValue';
import { Pager, ReadView, Section, writeFailure } from './presentation';
import { LifecycleForm } from './forms';
import { RoundFrame } from './RoundScreen';
import { RequestRegister } from './RequestsScreen';
import { projectText, sharedText, workspaceText } from './messages';
import { WorkspaceStages } from './WorkspaceStages';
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
  materials(projectId: string, rows: RoundWorkspace['materials']['rows']): ReactNode;
  materialUpload(projectId: string): ReactNode;
  logUpload(projectId: string, project: RoundWorkspace['project'] | null, recovery: {
    refresh(): void; onHandoffActiveChange(active: boolean): void; onRoundOpened(roundId: string | undefined): void;
  }): ReactNode;
  logs(round: RoundWorkspace['rounds'][number]): ReactNode;
  formatCount?(value: number): string;
  previewEvidence?: PreviewWorkspaceEvidence;
  resultSend?: WorkspaceSendSlots;
};
type ProjectProps = ScreenProps & { projectId: string; canReview?: boolean };
type Form = { name: 'projectSetStage' | 'projectUpdate' | 'projectReopen'; initial: Params; label: HostText };

export function ProjectScreen(props: ProjectProps & { roundId?: string; files?: WorkspaceSlots }) {
  if (props.roundId) return <ProjectRound key={props.roundId} {...props} roundId={props.roundId} />;
  return <ProjectWorkspace {...props} />;
}
function ProjectRound(props: ProjectProps & { roundId: string }) {
  const projectQuery = props.api.useRead<Project>('projectDetail', { projectId: props.projectId });
  return <RoundFrame {...props} projectQuery={projectQuery} />;
}

function ProjectWorkspace(props: ProjectProps & { files?: WorkspaceSlots }) {
  const { tx } = useHostText();
  const { api, ui, projectId, files } = props;
  const query = api.useRead<RoundWorkspace>('roundWorkspace', { projectId });
  const [tab, setTab] = usePageValue(props, 'tab', 'rounds');
  const [page, setPage] = usePageValue(props, 'page', 0);
  const events = api.useRead<Page<ProjectEvent>>('projectEvents', { projectId, page, pageSize: 25 }, tab === 'history');
  const navigate = useLifecycleNavigate();
  const [manage, setManage] = useState(false);
  const returnFocus = useRef<HTMLButtonElement>(null);
  const workspaceRoot = useRef<HTMLDivElement>(null);
  const kickoffAction = api.useAction('projectSetStage');
  const [completedKickoff, setCompletedKickoff] = useState<{ fromVersion: string; expired: boolean } | null>(null);
  const kickoffFocus = useRef<AbortController | null>(null);
  const data = query.status === 'done' && query.data?.project.id === projectId ? query.data : null;
  const [admitted, setAdmitted] = useState(false);
  // Retain data-independent controls and upload owners while rechecking an admitted project.
  const keepWorkspace = !!data || (admitted && query.refreshing === true);
  if (admitted !== keepWorkspace) setAdmitted(keepWorkspace);
  const history = tab === 'history';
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
  return ui.page({
    title: tx(projectText.projectTitle(data?.project.model?.code ?? tx(projectText.unknownModel))),
    trust: { reasons: [], completedAt: query.completedAt },
    secondaryActions: data ? [
      { label: tx(projectText.profile), onSelect: () => navigate('model-profile', data.project.modelId, data.project.softwareId ?? undefined) },
    ] : [],
    children: <div ref={workspaceRoot} tabIndex={-1} className="grid min-w-0 gap-3 break-keep" data-testid="log-model-project">
      <p role="status" className="text-sm text-text-secondary empty:absolute">{kickoffStatus}</p>
      {!data && <ReadView query={{ ...query, data }}>{() => null}</ReadView>}
      {keepWorkspace && <Tabs value={history ? 'history' : 'rounds'} onValueChange={setTab}>
        <div className="flex items-center gap-2">
          <TabsList className="min-w-0 flex-1" aria-label={tx(projectText.tabsLabel)}><TabsTrigger value="rounds">{tx(projectText.workspace)}</TabsTrigger><TabsTrigger value="history">{tx(projectText.tabHistory)}</TabsTrigger></TabsList>
          {data && <Button ref={returnFocus} variant="outline" size="toolbar" onClick={() => setManage(true)}>{tx(projectText.manage)}</Button>}
        </div>
        <TabsContent value="rounds" forceMount hidden={history || !data}>
          <WorkspaceBody {...props} data={data} visible={!history} kickoffAction={kickoffAction} onKickoffStart={trackKickoffFocus}
            onKickoffComplete={fromVersion => setCompletedKickoff({ fromVersion, expired: false })} onRefresh={query.retry} {...(files ? { files } : {})} />
        </TabsContent>
        {data && <TabsContent value="history"><Section title={tx(projectText.historyTitle)}><ReadView query={events}>{result => <>{ui.timeline(result.rows, projectId)}<Pager page={page} total={result.total} onChange={setPage} /></>}</ReadView></Section></TabsContent>}
      </Tabs>}
      {data && manage && <ProjectManagement {...props} openRound={workspaceStages(data).open} returnFocus={returnFocus} onClose={() => setManage(false)} />}
    </div>,
  });
}

function WorkspaceBody({ data, visible, files, kickoffAction, onKickoffStart, onKickoffComplete, onRefresh, ...props }: ProjectProps & {
  data: RoundWorkspace | null; visible: boolean; files?: WorkspaceSlots;
  kickoffAction: ReturnType<ProjectProps['api']['useAction']>;
  onKickoffStart(button: HTMLButtonElement): () => void;
  onKickoffComplete(fromVersion: string): void;
  onRefresh(): void;
}) {
  const workspace = visible ? data : null;
  const { lang, tx } = useHostText();
  const navigate = useLifecycleNavigate();
  const project = workspace?.project;
  const [kickoffResult, setKickoffResult] = useState<WriteResult | null>(null);
  const kickoffError = project?.stage === 'registered' && kickoffResult && kickoffResult.outcome !== 'ok' ? kickoffResult : null;
  // ProjectWorkspace unmounts this owner when admission ends. While refreshing, retain its Round without exposing its data.
  const [heldWorkspace, setHeldWorkspace] = useState(data);
  if (data && data !== heldWorkspace) setHeldWorkspace(data);
  const panelWorkspace = data ?? heldWorkspace;
  const [receiptRoundId, setReceiptRoundId] = useState<string | null>(null);
  const addressRound = props.state?.round;
  const resolvingReceipt = data !== null && receiptRoundId !== null;
  const requestedRound = resolvingReceipt ? receiptRoundId : addressRound;
  const selection = requestedRound && isUuid(requestedRound) ? requestedRound.toLowerCase() : undefined;
  const rights = { canRound: props.canRound, canGate: props.canGate === true, canReview: props.canReview === true };
  const stages = panelWorkspace ? workspaceStages(panelWorkspace, selection, rights) : null;
  const { open, selected } = stages ?? {};
  const [stageValue, setStageValue] = usePageValue(props, 'stage', '', []);
  const [recoveringLogs, setRecoveringLogs] = useState(false);
  const roundPanel = useRef<HTMLElement>(null);
  const hasRoundAddress = Object.keys(workspaceRoundPanelAddress).some(key => props.state?.[key] !== undefined);
  const unavailableRound = addressRound !== undefined && (!selection || selected?.id !== selection);
  const discardRoundAddress = resolvingReceipt || unavailableRound || !selected;
  // Ignore orphaned keys in the same render that resolves the fallback Round.
  const roundState = discardRoundAddress && props.state
    ? Object.fromEntries(Object.entries(props.state).filter(([key]) => !Object.hasOwn(workspaceRoundPanelAddress, key)))
    : props.state;
  const { setState } = props;
  useLayoutEffect(() => {
    if (!data) return;
    if (receiptRoundId !== null) {
      setReceiptRoundId(null);
      setState?.({ ...workspaceRoundPanelAddress, round: selected?.id === receiptRoundId ? receiptRoundId : undefined, stage: undefined });
      return;
    }
    if (unavailableRound || (!selected && hasRoundAddress)) setState?.({ ...workspaceRoundPanelAddress, round: undefined }, { replace: true });
    else if (addressRound === undefined && hasRoundAddress && selected) setState?.({ round: selected.id }, { replace: true });
  }, [data, receiptRoundId, addressRound, unavailableRound, hasRoundAddress, selected, setState]);
  function selectOpenedRound(roundId: string | undefined) {
    if (roundId === undefined) {
      setState?.({ ...workspaceRoundPanelAddress, round: undefined, stage: undefined });
      return;
    }
    // Start a read after the receipt arrives so even a previous refresh cannot settle this selection.
    setReceiptRoundId(roundId);
    onRefresh();
  }
  const view = roundState?.view;
  const reviewView = view === 'vf-review' || view === 'verify' || view === 'gate';
  let selectedStage: WorkspaceStage = stages?.next ?? 'materials';
  if (!resolvingReceipt && isWorkspaceStage(stageValue)) selectedStage = stageValue;
  else if (view) selectedStage = reviewView ? 'review' : 'validate';
  const roundMode = selectedStage === 'review' ? 'review' : 'validate';
  const setRoundState: ScreenProps['setState'] = props.setState && ((patch, options) => {
    // Navigation from a default or inferred stage makes its owner explicit in the same history entry.
    props.setState?.({ ...patch, round: selected?.id, ...(Object.hasOwn(patch, 'view') ? { stage: roundMode } : {}) }, options);
  });
  const formatCount = files?.formatCount ?? ((value: number) => new Intl.NumberFormat(lang).format(value));
  const materials = useRef<HTMLElement>(null);
  const logs = useRef<HTMLElement>(null);
  const round = (id: string, view?: 'history' | 'vf-review' | 'gate') => navigate('round', props.projectId, id, view ? { view } : undefined);
  function chooseRound(id: string) {
    if (id !== selected?.id) setState?.({ ...workspaceRoundPanelAddress, round: id });
  }
  function selectStage(stage: WorkspaceStage, options?: { view: 'gate' | 'history' | 'verify'; roundId?: string }) {
    const view = options?.view;
    const target = options?.roundId ?? (view ? selected?.id : addressRound);
    pageMove(props, { ...workspaceRoundPanelAddress, stage, view, round: target }, () => {
      if (stage === 'materials') materials.current?.focus();
      if (stage === 'logs') logs.current?.focus();
      if (view === 'history' || view === 'verify') roundPanel.current?.focus();
    }, () => setStageValue(stage));
  }
  function openRoundDetails(id: string, view?: 'gate' | 'history') {
    if (recoveringLogs && id === open?.id) {
      selectStage(view === 'gate' ? 'review' : 'validate', { view: view ?? 'verify', roundId: id });
    } else {
      round(id, view);
    }
  }
  function next(kind: ReturnType<typeof workspaceStages>['action']['kind'] | 'materials') {
    switch (kind) {
      case 'materials': materials.current?.focus(); break;
      case 'logs': logs.current?.focus(); break;
      case 'returnToOpen': if (open) chooseRound(open.id); break;
      case 'review': selectStage('review'); break;
      case 'gate': selectStage('review', { view: 'gate' }); break;
      case 'send': selectStage('send'); break;
    }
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
  const stage = project && Object.hasOwn(STAGE_TEXT, project.stage) ? STAGE_TEXT[project.stage] : undefined;
  return <div className="grid min-w-0 gap-3">
    {workspace && stages?.showRounds && <ul aria-label={tx(projectText.tabRounds)} className="flex flex-wrap gap-2">{workspace.rounds.map(item =>
      <li key={item.id}><Button variant={item.id === selected?.id ? 'toggle' : 'outline'} size="toolbar" aria-pressed={item.id === selected?.id} onClick={() => chooseRound(item.id)}>{tx(projectText.roundSeq(item.seq))}</Button></li>)}</ul>}
    {workspace && <WorkspaceStages key={selected?.id} workspace={workspace} selection={selected?.id} rights={rights} selected={selectedStage} onStage={selectStage} onSelect={next}
      requestForm={selected?.status === 'open' && props.canRound ? onClose => <RequestRegister {...props} fixedRound={selected} onClose={onClose} /> : undefined} kickoff={{
      allowed: props.canProject,
      pending: kickoffAction.pending,
      error: kickoffError,
      onStart: startKickoff,
      onRetry: retryKickoff,
      onOpenRound: (roundId, options) => openRoundDetails(roundId, options?.gate ? 'gate' : undefined),
    }} />}
    {panelWorkspace && (selectedStage === 'validate' || selectedStage === 'review') &&
      <section ref={roundPanel} tabIndex={-1} hidden={!workspace} className="grid min-w-0 gap-3 rounded-md border border-border-subtle bg-surface-card p-4">
        <h2 className="text-sm font-semibold">{roundLabel(workspaceText[selectedStage])}</h2>
        {!selected && <p className="text-sm text-text-secondary">{tx(workspaceText.noRoundOpenHint)}</p>}
        {selected && <RoundFrame key={`${selected.id}:${selected.status}:${roundMode}`} {...props}
          {...(roundState ? { state: roundState } : {})} {...(setRoundState ? { setState: setRoundState } : {})}
          canRound={rights.canRound && selected.status === 'open'} canGate={rights.canGate && selected.status === 'open'} canContribute={props.canContribute === true && selected.status === 'open'}
          canLink={props.canLink === true && selected.status === 'open'} roundId={selected.id}
          projectQuery={{ status: 'done', data: panelWorkspace.project, retry: () => undefined }}
          workspaceRound={{ mode: roundMode, round: selected, formatCount, suspended: !workspace, previewEvidence: files?.previewEvidence }} />}
      </section>}
    {panelWorkspace && (selected || showSend) &&
      <section hidden={!showSend} className="grid min-w-0 gap-3 rounded-md border border-border-subtle bg-surface-card p-4">
        {showSend && <h2 className="text-sm font-semibold">{roundLabel(workspaceText.send)}</h2>}
        {selected ? <WorkspaceSendPanel key={`${selected.id}:${props.canRound}`} api={props.api} round={selected} project={panelWorkspace.project} suspended={!showSend}
          canRound={props.canRound} slots={files?.resultSend} formatCount={formatCount} />
          : <p className="text-sm text-text-secondary">{tx(workspaceText.noRoundOpenHint)}</p>}

      </section>}
    <div className="grid min-w-0 items-stretch grid-cols-2 gap-3">
      {project && <section className="grid min-w-0 content-start gap-2 rounded-md border border-border-subtle bg-surface-card p-3">
        <h2 className="text-sm font-semibold">{tx(projectText.modelSummary)}</h2>
        <FieldList>
          <FieldRow label={tx(projectText.model)}>{project.model?.name ?? tx(projectText.unknownModel)}</FieldRow>
          <FieldRow label={tx(projectText.software)}>{project.softwareLabel ?? tx(sharedText.unassigned)}</FieldRow>
          <FieldRow label={tx(projectText.owner)}>{project.owner.displayName || tx(sharedText.unknownName)}</FieldRow>
          <FieldRow label={tx(sharedText.stage)}>{stage ? tx(stage) : project.stage}</FieldRow>
        </FieldList>
      </section>}
      <section ref={materials} tabIndex={-1} aria-label={tx(projectText.materials)} className="grid min-w-0 content-start gap-2 rounded-md border border-border-subtle bg-surface-card p-3">
        {workspace && files?.materials(props.projectId, workspace.materials.rows)}
        {files?.materialUpload(props.projectId)}
      </section>
    </div>
    <section ref={logs} tabIndex={-1} aria-label={tx(projectText.receivedLogs)} className="grid min-w-0 gap-2">
      {workspace && <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">{selected ? tx(projectText.roundSeq(selected.seq)) : tx(projectText.receivedLogs)}</h2>
        {selected && <Button variant="link" size="toolbar" onClick={() => openRoundDetails(selected.id)}>{tx(projectText.roundResults)}</Button>}
      </div>}
      {files?.logUpload(props.projectId, project ?? null, { refresh: onRefresh, onHandoffActiveChange: setRecoveringLogs,
        onRoundOpened: selectOpenedRound })}
      {workspace && selected && files?.logs(selected)}
    </section>
  </div>;
}

function ProjectManagement({ onClose, returnFocus, openRound, ...props }: ProjectProps & { onClose(): void; returnFocus: React.RefObject<HTMLElement | null>; openRound: RoundWorkspace['rounds'][number] | undefined }) {
  const { api, projectId, ui, canProject } = props;
  const { tx } = useHostText();
  const query = api.useRead<Project>('projectDetail', { projectId });
  const [form, setForm] = useState<Form | null>(null);
  if (form && query.data?.id === projectId) {
    return <LifecycleForm {...props} {...form} title={tx(form.label)} version={query.data.version} returnFocusRef={returnFocus} onClose={onClose} />;
  }
  return ui.drawer({ title: tx(projectText.manage), requestClose: onClose, returnFocusRef: returnFocus, body: <ReadView query={query}>{p => {
    if (p.id !== projectId) return null;
    const gateOwnsMove = openRound?.status === 'open' && openRound.id === p.openRound?.id && openRound.stage === p.stage;
    const controls: Form[] = p.nextStages.filter(stage => stage === 'cancelled' || (stage !== 'kickoff' && !gateOwnsMove)).map(stage => ({
      name: 'projectSetStage', label: stage === 'cancelled' ? projectText.cancel : projectText.move(STAGE_TEXT[stage] ? tx(STAGE_TEXT[stage]) : stage),
      initial: { id: p.id, toStage: stage, reason: '' },
    }));
    if (p.nextStages.length) controls.unshift({ name: 'projectUpdate', label: projectText.projectUpdate,
      initial: { id: p.id, ownerActorId: p.owner.id, softwareId: p.softwareId ?? '', targetDate: p.targetDate ?? '' } });
    if (p.reopenTo) controls.push({ name: 'projectReopen', label: projectText.reopen, initial: { id: p.id, reason: '' } });
    return <div className="grid justify-items-start gap-2">
      {!canProject && <p className="text-sm">{tx(projectText.projectPermission)}</p>}
      {controls.map(control => <Button key={tx(control.label)} variant="outline" disabled={!canProject} onClick={() => setForm(control)}>{tx(control.label)}</Button>)}
    </div>;
  }}</ReadView> });
}

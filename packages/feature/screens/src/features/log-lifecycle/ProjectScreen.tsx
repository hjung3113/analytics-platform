import type { RoundWorkspace } from '@ap/contracts';
import { useRef, useState, type ReactNode } from 'react';
import { Button, FieldList, FieldRow, Tabs, TabsContent, TabsList, TabsTrigger } from '@ap/ui';
import { useHostText, type HostText } from '../../lib/host/host-text';
import { STAGE_TEXT, type Project, type Page, type ProjectEvent, type ScreenProps, type Params } from './contracts';
import { useLifecycleNavigate } from './host';
import { usePageValue } from './usePageValue';
import { Pager, ReadView, Section } from './presentation';
import { LifecycleForm } from './forms';
import { RoundFrame } from './RoundScreen';
import { RequestRegister } from './RequestsScreen';
import { projectText, sharedText } from './messages';
import { WorkspaceStages } from './WorkspaceStages';
import { workspaceStages, type workspaceNext } from './workspace-stages';

type WorkspaceSlots = {
  materials(projectId: string, rows: RoundWorkspace['materials']['rows']): ReactNode;
  materialUpload(projectId: string): ReactNode;
  logUpload(projectId: string, project: RoundWorkspace['project'] | null): ReactNode;
  logs(round: RoundWorkspace['rounds'][number]): ReactNode;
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
  const data = query.status === 'done' && query.data?.project.id === projectId ? query.data : null;
  const [admitted, setAdmitted] = useState(false);
  // Only retain the project upload owners during a read of the already admitted project.
  const keepWorkspace = !!data || (admitted && query.refreshing === true);
  if (admitted !== keepWorkspace) setAdmitted(keepWorkspace);
  const history = tab === 'history';
  return ui.page({
    title: tx(projectText.projectTitle(data?.project.model?.code ?? tx(projectText.unknownModel))),
    trust: { reasons: [], completedAt: query.completedAt },
    secondaryActions: data ? [
      { label: tx(projectText.profile), onSelect: () => navigate('model-profile', data.project.modelId, data.project.softwareId ?? undefined) },
    ] : [],
    children: <div className="grid min-w-0 gap-3 break-keep" data-testid="log-model-project">
      {!data && <ReadView query={{ ...query, data }}>{() => null}</ReadView>}
      {keepWorkspace && <Tabs value={history ? 'history' : 'rounds'} onValueChange={setTab}>
        {data && <div className="flex items-center gap-2">
          <TabsList className="min-w-0 flex-1" aria-label={tx(projectText.tabsLabel)}><TabsTrigger value="rounds">{tx(projectText.workspace)}</TabsTrigger><TabsTrigger value="history">{tx(projectText.tabHistory)}</TabsTrigger></TabsList>
          <Button ref={returnFocus} variant="outline" size="toolbar" onClick={() => setManage(true)}>{tx(projectText.manage)}</Button>
        </div>}
        <TabsContent value="rounds" forceMount hidden={history || !data}>
          <WorkspaceBody {...props} workspace={history ? null : data} {...(files ? { files } : {})} />
        </TabsContent>
        {data && <TabsContent value="history"><Section title={tx(projectText.historyTitle)}><ReadView query={events}>{result => <>{ui.timeline(result.rows, projectId)}<Pager page={page} total={result.total} onChange={setPage} /></>}</ReadView></Section></TabsContent>}
      </Tabs>}
      {data && manage && <ProjectManagement {...props} returnFocus={returnFocus} onClose={() => setManage(false)} />}
    </div>,
  });
}

function WorkspaceBody({ workspace, files, ...props }: ProjectProps & { workspace: RoundWorkspace | null; files?: WorkspaceSlots }) {
  const { tx } = useHostText();
  const navigate = useLifecycleNavigate();
  const project = workspace?.project;
  const rounds = workspace?.rounds ?? [];
  const stages = workspace ? workspaceStages(workspace) : null;
  const open = stages?.open;
  const [selection, setSelection] = useState('');
  const [register, setRegister] = useState(false);
  const materials = useRef<HTMLElement>(null);
  const logs = useRef<HTMLElement>(null);
  const selected = rounds.find(round => round.id === selection) ?? stages?.latest;
  const round = (id: string, view?: 'history' | 'vf-review' | 'gate') => navigate('round', props.projectId, id, view ? { view } : undefined);
  function next(kind: ReturnType<typeof workspaceNext>['kind']) {
    switch (kind) {
      case 'materials': materials.current?.focus(); break;
      case 'logs': setSelection(''); logs.current?.focus(); break;
      case 'closeRound': if (open) round(open.id, 'history'); break;
      case 'validate': case 'restart': setRegister(true); break;
      case 'review':
        if (open?.vfSnapshot) navigate('round', props.projectId, open.id, { view: 'vf-review', request: open.vfSnapshot.requestId, attempt: open.vfSnapshot.attemptId });
        break;
      case 'gate': if (open) round(open.id, 'gate'); break;
      case 'send': if (open) round(open.id); break;
    }
  }
  const stage = project && Object.hasOwn(STAGE_TEXT, project.stage) ? STAGE_TEXT[project.stage] : undefined;
  return <div className="grid min-w-0 gap-3">
    {workspace && <WorkspaceStages workspace={workspace} rights={{ canRound: props.canRound, canGate: props.canGate === true, canReview: props.canReview === true }} onSelect={next} />}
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
      {stages?.showRounds && <ul aria-label={tx(projectText.tabRounds)} className="flex flex-wrap gap-2">{rounds.map(item =>
        <li key={item.id}><Button variant="outline" size="toolbar" aria-pressed={item.id === selected?.id} onClick={() => setSelection(item.id)}>{tx(projectText.roundSeq(item.seq))}</Button></li>)}</ul>}
      {workspace && <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">{selected ? tx(projectText.roundSeq(selected.seq)) : tx(projectText.receivedLogs)}</h2>
        {selected && <Button variant="link" size="toolbar" onClick={() => round(selected.id)}>{tx(projectText.roundResults)}</Button>}
      </div>}
      {files?.logUpload(props.projectId, project ?? null)}
      {selected && files?.logs(selected)}
    </section>
    {register && open && <RequestRegister {...props} fixedRound={open} onClose={() => setRegister(false)} />}
  </div>;
}

function ProjectManagement({ onClose, returnFocus, ...props }: ProjectProps & { onClose(): void; returnFocus: React.RefObject<HTMLElement | null> }) {
  const { api, projectId, ui, canProject } = props;
  const { tx } = useHostText();
  const query = api.useRead<Project>('projectDetail', { projectId });
  const [form, setForm] = useState<Form | null>(null);
  if (form && query.data?.id === projectId) {
    return <LifecycleForm {...props} {...form} title={tx(form.label)} version={query.data.version} returnFocusRef={returnFocus} onClose={onClose} />;
  }
  return ui.drawer({ title: tx(projectText.manage), requestClose: onClose, returnFocusRef: returnFocus, body: <ReadView query={query}>{p => {
    if (p.id !== projectId) return null;
    const controls: Form[] = p.nextStages.map(stage => ({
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

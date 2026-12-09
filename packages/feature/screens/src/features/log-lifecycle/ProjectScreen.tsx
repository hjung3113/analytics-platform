import { useLifecycleNavigate } from './host';
import { usePageValue } from './usePageValue';
import { useRef, useState } from 'react';
import { Button, FieldList, FieldRow, Tabs, TabsContent, TabsList, TabsTrigger } from '@ap/ui';
import { STAGE_TEXT, type Params, type Page, type Project, type ProjectEvent, type Round, type ScreenProps } from './contracts';
import { GateBadge, Pager, ReadView, Section, StageBadge, StageStepper } from './presentation';
import { LifecycleForm } from './forms';
import { RoundFrame } from './RoundScreen';
import { RoundSummaryCell } from './RoundExecution';
import { projectText, sharedText } from './messages';
import type { PageAction } from './contracts';
import { useHostText, type HostText } from '../../lib/host/host-text';

const PROJECT_ROUND_COL_SIZE = {
  round: 96, execution: 136, verdict: 132, counts: 132, gate: 132,
} as const;

type ProjectForm = { initial: Params } & (
  | { name: 'roundOpen' }
  | { name: 'projectSetStage'; stage: string; version: string }
  | { name: 'projectUpdate' | 'projectReopen'; version: string }
);

function projectFormTitle(tx: (text: HostText) => string, form: ProjectForm): string {
  switch (form.name) {
    case 'roundOpen': return tx(projectText.roundOpen);
    case 'projectUpdate': return tx(projectText.projectUpdate);
    case 'projectReopen': return tx(projectText.reopen);
    case 'projectSetStage': {
      const { stage } = form;
      if (stage === 'cancelled') return tx(projectText.cancel);
      const stageLabel = STAGE_TEXT[stage] ? tx(STAGE_TEXT[stage]) : stage;
      return tx(projectText.move(stageLabel));
    }
  }
}

export function ProjectScreen(props: ScreenProps & { projectId: string; roundId?: string }) {
  const { lang, tx } = useHostText();
  const { api, ui, projectId, roundId, canProject, canRound } = props;
  const navigate = useLifecycleNavigate();
  const project = api.useRead<Project>('projectDetail', { projectId });
  const rounds = api.useRead<{ rows: Round[] }>('rounds', { projectId });
  const [tab, setTab] = usePageValue(props, 'tab', 'rounds');
  const [eventPage, setEventPage] = usePageValue(props, 'page', 0);
  const events = api.useRead<Page<ProjectEvent>>('projectEvents', { projectId, page: eventPage, pageSize: 25 }, tab === 'history' && !roundId);
  const [form, setForm] = useState<ProjectForm | null>(null);
  const actionReturnFocusRef = useRef<HTMLElement>(null);
  if (roundId) return <RoundFrame key={roundId} {...props} roundId={roundId} projectId={projectId} projectQuery={project} roundsNotice={rounds.notice} />;
  const p = project.status === 'done' ? project.data : null;
  const secondaryActions: PageAction[] = [];
  let primaryAction: PageAction | undefined;
  if (p && !roundId) {
    const forward = p.nextStages.find(stage => stage !== 'cancelled');
    const formAction = (form: ProjectForm, allowed: boolean, reason: string): PageAction => ({
      label: projectFormTitle(tx, form), allowed, reason, onSelect: () => setForm(form),
    });
    const projectPermission = tx(projectText.projectPermission);
    const stageAction = (stage: string) => formAction({ name: 'projectSetStage', stage, initial: { id: p.id, toStage: stage, reason: '' }, version: p.version }, canProject, projectPermission);
    const active = !['completed', 'cancelled'].includes(p.stage);
    const openRound = formAction({ name: 'roundOpen', initial: { projectId } }, canRound && p.openRound === null, canRound ? tx(projectText.openRound) : tx(projectText.roundPermission));
    if (canProject && forward) primaryAction = stageAction(forward);
    else if (canRound && active && p.openRound === null) primaryAction = openRound;
    if (active && primaryAction !== openRound) secondaryActions.push(openRound);
    if (p.nextStages.length > 0) secondaryActions.push(formAction({ name: 'projectUpdate', initial: { id: p.id, ownerActorId: p.owner.id, softwareId: p.softwareId ?? '', targetDate: p.targetDate ?? '' }, version: p.version }, canProject, projectPermission));
    secondaryActions.push(...p.nextStages.filter(stage => !(canProject && stage === forward)).map(stageAction));
    if (p.reopenTo) secondaryActions.push(formAction({ name: 'projectReopen', initial: { id: p.id, reason: '' }, version: p.version }, canProject, projectPermission));
    secondaryActions.push({ label: tx(projectText.profile), onSelect: () => navigate('model-profile', p.modelId, p.softwareId ?? undefined) });
  }
  return ui.page({ title: tx(projectText.projectTitle(p?.model?.code ?? tx(projectText.unknownModel))), primaryAction, secondaryActions, actionReturnFocusRef, trust: { reasons: [], completedAt: project.completedAt }, children: <div className="grid min-w-0 gap-3 break-keep" data-testid="log-model-project"><ReadView query={project}>{p => <>
    <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2"><FieldList layout="inline"><FieldRow label={tx(projectText.software)}>{p.softwareLabel ?? (p.softwareId ? tx(projectText.unknownVersion) : tx(sharedText.unassigned))}</FieldRow><FieldRow label={tx(projectText.owner)}>{p.owner.displayName || tx(sharedText.unknownName)}</FieldRow><FieldRow label={tx(projectText.target)}>{p.targetDate ?? tx(projectText.undecided)}</FieldRow></FieldList><div className="w-max max-w-full flex-auto"><StageStepper stage={p.stage} /></div>{p.stage === 'cancelled' ? <StageBadge stage={p.stage} /> : null}<GateBadge decision={p.gate.latest?.decision} /></div>
      <Tabs value={tab} onValueChange={setTab}><TabsList aria-label={tx(projectText.tabsLabel)}><TabsTrigger value="rounds">{tx(projectText.tabRounds)}</TabsTrigger><TabsTrigger value="history">{tx(projectText.tabHistory)}</TabsTrigger></TabsList><TabsContent value="rounds"><ReadView query={rounds}>{data => data.rows.length === 0 ? <p className="text-sm text-text-secondary">{tx(projectText.noOpenRounds)}</p> : ui.table({ title: tx(projectText.roundsTableTitle), preferenceKey: 'log-lifecycle-rounds', rows: data.rows, columns: [
        { id: 'round', ...(lang === 'en' ? { size: PROJECT_ROUND_COL_SIZE.round } : {}), header: tx(projectText.colRound), sortable: false, cell: r => <Button variant="link" size="toolbar" onClick={() => navigate('round', projectId, r.id)}>Round {r.seq}</Button> },
        { id: 'execution', ...(lang === 'en' ? { size: PROJECT_ROUND_COL_SIZE.execution } : {}), header: tx(projectText.colExecution), sortable: false, cell: r => <RoundSummaryCell api={api} roundId={r.id} field="execution" /> },
        { id: 'verdict', ...(lang === 'en' ? { size: PROJECT_ROUND_COL_SIZE.verdict } : {}), header: tx(projectText.colVerdict), sortable: false, cell: r => <RoundSummaryCell api={api} roundId={r.id} field="verdict" /> },
        { id: 'counts', ...(lang === 'en' ? { size: PROJECT_ROUND_COL_SIZE.counts } : {}), header: tx(projectText.colCounts), sortable: false, cell: r => <RoundSummaryCell api={api} roundId={r.id} field="counts" /> },
        { id: 'gate', ...(lang === 'en' ? { size: PROJECT_ROUND_COL_SIZE.gate } : {}), header: tx(projectText.colGate), sortable: false, cell: r => <GateBadge decision={r.gateDecision} /> },
      ] })}</ReadView></TabsContent><TabsContent value="history"><Section title={tx(projectText.historyTitle)}><ReadView query={events}>{data => <>{ui.timeline(data.rows, projectId)}<Pager page={eventPage} total={data.total} onChange={setEventPage} /></>}</ReadView></Section></TabsContent></Tabs>
  </>}</ReadView>{form ? <LifecycleForm key={JSON.stringify([form.name, form.initial])} {...props} {...form} title={projectFormTitle(tx, form)} returnFocusRef={actionReturnFocusRef} onClose={() => setForm(null)} /> : null}</div> });
}

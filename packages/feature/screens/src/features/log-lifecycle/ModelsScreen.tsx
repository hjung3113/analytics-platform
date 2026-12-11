import { useHostIds } from '../../lib/host/host-seam';
import { useLifecycleNavigate } from './host';
import { FeatureTimestamp } from '../../components/FeatureTimestamp';
import { usePageValue } from './usePageValue';
import { useState, type ComponentType } from 'react';
import { Button, Input, useImeEnterGuard } from '@ap/ui';
import { STAGES, STAGE_TEXT, STATE_TEXT, type Model, type Page, type ProjectOwnerInput, type ProjectSoftwarePickerProps, type ScreenProps } from './contracts';
import { Choice, Disclosure, GateBadge, Pager, ReadView, StageBadge, StateBadge } from './presentation';
import { CatalogChoice } from './CatalogChoice';
import { LifecycleForm } from './forms';
import { modelsText, sharedText } from './messages';
import { useHostText } from '../../lib/host/host-text';

const MODEL_COL_SIZE = {
  ko: { validation: 110, gate: 90 },
  en: { validation: 132, gate: 118 },
} as const;

export function ModelsScreen({ title, projectOwner, ProjectSoftwarePicker, ...props }: ScreenProps & { projectOwner?: ProjectOwnerInput; ProjectSoftwarePicker?: ComponentType<ProjectSoftwarePickerProps> | undefined; /** The screen's name from the host (the menu label); the package default when absent. */ title?: string }) {
  const { shortUuidsIn } = useHostIds();
  const { lang, tx } = useHostText();
  const ime = useImeEnterGuard();
  const { api, ui, canProject } = props;
  const navigate = useLifecycleNavigate();
  const [modelId, setModelId] = usePageValue(props, 'modelId', '');
  const [q, setQ] = usePageValue(props, 'q', '');
  const [draft, setDraft] = useState({ applied: q, text: q });
  if (draft.applied !== q) setDraft({ applied: q, text: q });
  const [stage, setStage] = usePageValue(props, 'stage', 'all');
  const [validation, setValidation] = usePageValue(props, 'validation', 'all');
  const [vendorId, setVendorId] = usePageValue(props, 'vendorId', 'all');
  const [processId, setProcessId] = usePageValue(props, 'processId', 'all');
  const [active, setActive] = usePageValue(props, 'active', 'all');
  const [sort, setSort] = usePageValue(props, 'sort', 'code');
  const [page, setPage] = usePageValue(props, 'page', 0);
  const [creating, setCreating] = useState<Model | null>(null);
  const query = api.useRead<Page<Model>>('models', { includeClosedProjects: true, q: q || null, page, pageSize: 25, sorting: [{ id: sort, desc: sort === 'updatedAt' }], filters: [...(vendorId === 'all' ? [] : [{ id: 'vendorId', op: 'in', value: [vendorId] }]), ...(processId === 'all' ? [] : [{ id: 'processes', op: 'in', value: [processId] }]), ...(active === 'all' ? [] : [{ id: 'active', op: 'in', value: [active] }]), ...(stage === 'all' ? [] : [{ id: 'stage', op: stage === 'empty' ? 'isEmpty' : 'in', ...(stage === 'empty' ? {} : { value: [stage] }) }]), ...(validation === 'all' ? [] : [{ id: 'validation', op: 'in', value: [validation] }])] });
  return ui.page({ title: title ?? tx(modelsText.title), trust: { reasons: [], completedAt: query.completedAt }, children: <div className="grid min-w-0 grid-cols-1 gap-4 break-keep" data-testid="log-models">
    <div className="flex min-w-0 flex-wrap items-end gap-3"><form onKeyDown={ime.onKeyDown} onCompositionStart={ime.onCompositionStart} onCompositionEnd={ime.onCompositionEnd} className="min-w-0 max-w-sm flex-1" onSubmit={e => { e.preventDefault(); setQ(draft.text.trim()); }}><Input inputSize="toolbar" type="search" aria-label={tx(modelsText.search)} placeholder={tx(modelsText.search)} value={draft.text} onChange={e => setDraft({ applied: q, text: e.target.value })} /></form><Disclosure label={tx(modelsText.filters)}>
      <Choice label={tx(modelsText.stage)} value={stage} onChange={setStage} options={[[ 'all', tx(modelsText.allStages) ], ...STAGES.map(s => [s, STAGE_TEXT[s] ? tx(STAGE_TEXT[s]) : s] as const), ['cancelled', STAGE_TEXT.cancelled ? tx(STAGE_TEXT.cancelled) : 'cancelled'], ['empty', tx(modelsText.noProject)]]} /><Choice label={tx(modelsText.validation)} value={validation} onChange={setValidation} options={['all', 'fail', 'incomplete', 'claimed', 'queued', 'pass', 'none'].map(v => [v, v === 'all' ? tx(modelsText.allStates) : (STATE_TEXT[v] ? tx(STATE_TEXT[v]) : v)])} />
      <CatalogChoice api={api} name="vendors" label={tx(modelsText.maker)} value={vendorId} onChange={setVendorId} /><CatalogChoice api={api} name="processes" label={tx(modelsText.process)} value={processId} onChange={setProcessId} /><Choice label={tx(modelsText.active)} value={active} onChange={setActive} options={[[ 'all', tx(sharedText.all) ], ['true', tx(modelsText.activeTrue)], ['false', tx(modelsText.activeFalse)]]} /><Choice label={tx(modelsText.sort)} value={sort} onChange={setSort} options={[[ 'code', tx(modelsText.sortCode) ], ['vendorName', tx(modelsText.sortMaker) ], ['stage', tx(modelsText.sortStage)], ['updatedAt', tx(modelsText.sortUpdated)]]} />
    </Disclosure></div>
    {modelId && <div className="flex flex-wrap items-center gap-2 text-sm"><span title={modelId}>{tx(modelsText.modelId(shortUuidsIn(modelId)))}</span><Button variant="secondary" size="toolbar" onClick={() => setModelId('')}>{tx(modelsText.clearModelId)}</Button></div>}
    <ReadView query={query}>{data => data.rows.length === 0 ? <p role="status" className="text-sm text-text-secondary">{modelId || q || stage !== 'all' || validation !== 'all' || vendorId !== 'all' || processId !== 'all' || active !== 'all' ? tx(modelsText.emptyFiltered) : tx(modelsText.empty)}</p> : ui.table({ title: tx(modelsText.title), rows: data.rows, preferenceKey: 'log-lifecycle-models', summary: tx(modelsText.summary(data.total)), pagination: <Pager page={page} total={data.total} onChange={setPage} />, columns: [
      { id: 'model', size: 110, header: tx(modelsText.colModel), sortable: false, cell: m => <Button variant="link" size="toolbar" onClick={() => m.project ? navigate('project', m.project.projectId) : navigate('model-profile', m.id)}>{m.code}</Button> },
      { id: 'vendorName', size: 130, header: tx(modelsText.colMaker), sortable: false, cell: m => m.vendorName },
      { id: 'processes', size: 110, header: tx(modelsText.process), sortable: false, cell: m => m.processes.map(p => p.name).join(' · ') || tx(modelsText.unclassified) },
      { id: 'stage', size: 110, header: tx(modelsText.stage), sortable: false, cell: m => m.project ? <StageBadge stage={m.project.stage} /> : <span className="text-xs text-text-muted">{tx(modelsText.noProject)}</span> },
      { id: 'validation', size: MODEL_COL_SIZE[lang].validation, header: tx(modelsText.validation), sortable: false, cell: m => <StateBadge value={m.validation} /> },
      { id: 'gate', size: MODEL_COL_SIZE[lang].gate, header: 'Gate', sortable: false, cell: m => <GateBadge decision={m.gateDecision} /> },
      { id: 'pending', size: 80, header: tx(modelsText.colPending), sortable: false, cell: m => m.pendingRequests },
      // Reserved column slot: roundStatus (차수 상태), log-lifecycle design §15.
      { id: 'updatedAt', size: 130, header: tx(modelsText.colUpdated), sortable: false, cell: m => <FeatureTimestamp at={m.updatedAt} notation="list" /> },
    ], rowAction: m => (!m.project || ['completed', 'cancelled'].includes(m.project.stage)) && canProject && m.active !== false ? <Button variant="secondary" size="toolbar" onClick={() => setCreating(m)}>{tx(modelsText.createProject)}</Button> : null })}</ReadView>
    {creating ? <LifecycleForm key={creating.id} {...props} name="projectCreate" title={tx(modelsText.createProject)} model={creating} initial={{ modelId: creating.id, kind: creating.project ? 'redevelopment' : 'new' }} projectOwner={projectOwner} ProjectSoftwarePicker={ProjectSoftwarePicker} onClose={() => setCreating(null)} onSuccess={r => { if (typeof r.data?.projectId === 'string') navigate('project', r.data.projectId); }} /> : null}
  </div> });
}

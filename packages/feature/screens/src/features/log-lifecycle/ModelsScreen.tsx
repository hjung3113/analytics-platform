import { useHostIds } from '../../lib/host/host-seam';
import { useLifecycleNavigate } from './host';
import { FeatureTimestamp } from '../../components/FeatureTimestamp';
import { usePageValue } from './usePageValue';
import { useCallback, useId, useRef, type ReactNode } from 'react';
import { Button, SearchInput, useImeEnterGuard } from '@ap/ui';
import { STAGES, STAGE_TEXT, STATE_TEXT, isClosedProjectStage, type Model, type Page, type ScreenProps, type ProtectedLifecycleApi } from './contracts';
import { useCommittedSearchDraft } from '../../lib/useCommittedSearchDraft';
import { Choice, Disclosure, GateBadge, Pager, ReadEmpty, ReadView, StageBadge, StateBadge } from './presentation';
import { evaluateSubject, proveRead } from './readAdmission';
import { useSubject } from './protectedSubject';
import { CatalogChoice } from './CatalogChoice';
import { modelsText, sharedText } from './messages';
import { useHostText } from '../../lib/host/host-text';

const MODEL_COL_SIZE = {
  ko: { validation: 110, gate: 90 },
  en: { validation: 132, gate: 118 },
} as const;
export const MODEL_SEARCH_MAX_LENGTH = 200;

const validSearchDraft = (draft: string) => draft.trim().length <= MODEL_SEARCH_MAX_LENGTH;

type ModelScreenProps = ScreenProps & { title?: string; emptySearchAction?: ReactNode };

export function ProtectedModelsScreen(props: Omit<ModelScreenProps, 'api'> & { api: ProtectedLifecycleApi }) {
  if (!props.api?.useSharedRead) throw new Error('Models requires the protected lifecycle reader');
  return <ModelsScreen {...props} protectedApi={props.api} />;
}

export function ModelsScreen({ title, emptySearchAction, protectedApi, ...props }: ModelScreenProps & { protectedApi?: ProtectedLifecycleApi }) {
  const { isUuid, shortUuidsIn } = useHostIds();
  const { lang, tx } = useHostText();
  const ime = useImeEnterGuard();
  const { api, ui, canProject } = props;
  const navigate = useLifecycleNavigate();
  const [modelId, setModelId] = usePageValue(props, 'modelId', '');
  const proofModelId = isUuid(modelId) ? modelId.toLowerCase() : modelId;
  const [q, setQ] = usePageValue(props, 'q', '');
  const writeSearch = useCallback((text: string) => {
    const next = text.trim();
    if (next === q) return false;
    setQ(next, { replace: true });
    return true;
  }, [q, setQ]);
  const { draft, setDraft, commit } = useCommittedSearchDraft({ committed: q, validate: validSearchDraft, preserveWhitespace: true, write: writeSearch });
  const searchError = !validSearchDraft(draft);
  const searchErrorId = useId();
  const describeSearchError = useCallback((input: HTMLInputElement | null) => {
    if (!input) return;
    if (searchError) {
      input.setAttribute('aria-invalid', 'true');
      input.setAttribute('aria-describedby', searchErrorId);
    } else {
      input.removeAttribute('aria-invalid');
      input.removeAttribute('aria-describedby');
    }
  }, [searchError, searchErrorId]);
  const [stage, setStage] = usePageValue(props, 'stage', 'all');
  const [validation, setValidation] = usePageValue(props, 'validation', 'all');
  const [vendorId, setVendorId] = usePageValue(props, 'vendorId', 'all');
  const [processId, setProcessId] = usePageValue(props, 'processId', 'all');
  const [active, setActive] = usePageValue(props, 'active', 'all');
  const [sort, setSort] = usePageValue(props, 'sort', 'code');
  const [page, setPage] = usePageValue(props, 'page', 0);
  const useRead = protectedApi?.useRead ?? api.useRead;
  const useLookup = protectedApi?.useSharedRead ?? api.useRead;
  const query = useRead<Page<Model>>('models', { includeClosedProjects: true, q: q || null, page, pageSize: 25, sorting: [{ id: sort, desc: sort === 'updatedAt' }], filters: [...(vendorId === 'all' ? [] : [{ id: 'vendorId', op: 'in', value: [vendorId] }]), ...(processId === 'all' ? [] : [{ id: 'processes', op: 'in', value: [processId] }]), ...(active === 'all' ? [] : [{ id: 'active', op: 'in', value: [active] }]), ...(stage === 'all' ? [] : [{ id: 'stage', op: stage === 'empty' ? 'isEmpty' : 'in', ...(stage === 'empty' ? {} : { value: [stage] }) }]), ...(validation === 'all' ? [] : [{ id: 'validation', op: 'in', value: [validation] }])] });
  const subject = evaluateSubject(query.protection?.key ?? 'models', proveRead(query, (data, empty) => {
    if (Array.isArray(data?.rows) && (!proofModelId || data.rows.every(row => row.id === proofModelId))) return data;
    return empty ? { rows: [], total: 0 } : null;
  }));
  const { send } = useSubject(subject);
  function withModel(row: Model, action: (current: Model) => void) {
    if (!protectedApi) { action(row); return; }
    send(data => {
      const current = data.rows.find(model => model.id === row.id);
      if (current) action(current);
    });
  }

  const empty = tx(modelId || q || stage !== 'all' || validation !== 'all' || vendorId !== 'all' || processId !== 'all' || active !== 'all' ? modelsText.emptyFiltered : modelsText.empty);
  const registration = q.trim() ? emptySearchAction : undefined;
  const eligible = (model: Model) => (!model.project || isClosedProjectStage(model.project.stage)) && canProject && model.active !== false;
  const protectedTable = protectedApi ? { withholdRows: true, loading: subject.keepsHeldOutput, filterKey: subject.key } : undefined;
  const renderResults = (data: Page<Model> | null) => data && data.rows.length === 0
    ? <ReadEmpty text={empty} action={data.total === 0 ? registration : undefined} />
    : ui.table({ title: tx(modelsText.title), rows: data?.rows ?? [], preferenceKey: 'log-lifecycle-models', summary: data && tx(modelsText.summary(data.total)), pagination: data && <Pager page={page} total={data.total} onChange={setPage} />, ...protectedTable, columns: [
      { id: 'model', size: 110, header: tx(modelsText.colModel), sortable: false, cell: m => <Button variant="link" size="toolbar" onClick={() => withModel(m, current => current.project ? navigate('project', current.project.projectId) : navigate('model-profile', current.id))}>{m.code}</Button> },
      { id: 'vendorName', size: 130, header: tx(modelsText.colMaker), sortable: false, cell: m => m.vendorName },
      { id: 'processes', size: 110, header: tx(modelsText.process), sortable: false, cell: m => m.processes.map(p => p.name).join(' · ') || tx(modelsText.unclassified) },
      { id: 'stage', size: 110, header: tx(modelsText.stage), sortable: false, cell: m => m.project ? <StageBadge stage={m.project.stage} /> : <span className="text-xs text-text-muted">{tx(modelsText.noProject)}</span> },
      { id: 'validation', size: MODEL_COL_SIZE[lang].validation, header: tx(modelsText.validation), sortable: false, cell: m => <StateBadge value={m.validation} /> },
      { id: 'gate', size: MODEL_COL_SIZE[lang].gate, header: 'Gate', sortable: false, cell: m => <GateBadge decision={m.gateDecision} /> },
      { id: 'pending', size: 80, header: tx(modelsText.colPending), sortable: false, cell: m => m.pendingRequests },
      // Reserved column slot: roundState (차수 상태), log-lifecycle design §15.
      { id: 'updatedAt', size: 130, header: tx(modelsText.colUpdated), sortable: false, cell: m => <FeatureTimestamp at={m.updatedAt} notation="list" /> },
    ], rowAction: m => eligible(m) ? <Button variant="secondary" size="toolbar" onClick={() => withModel(m, current => { if (eligible(current)) props.setState?.({ register: current.id }, { focus: 'page' }); })}>{tx(modelsText.createProject)}</Button> : null });
  const resultRegion = useRef<HTMLElement>(null);
  const retry = () => {
    resultRegion.current?.focus({ preventScroll: true });
    query.retry();
  };
  const resultRead = protectedApi && query.status === 'error'
    ? { ...query, retry, notice: query.renderNotice?.(retry) ?? query.notice }
    : query;
  let results: ReactNode;
  if (protectedApi && (subject.isHeld || subject.keepsHeldOutput)) results = renderResults(subject.value);
  else results = <ReadView query={resultRead} empty={empty} emptyAction={registration}>{data => protectedApi
    ? <ReadEmpty text={tx(sharedText.loadError)} /> : renderResults(data)}</ReadView>;
  const completedAt = protectedApi && !subject.isHeld ? null : query.completedAt;
  return ui.page({ title: title ?? tx(modelsText.title), trust: { reasons: [], completedAt }, children: <div className="grid min-w-0 grid-cols-1 gap-4 break-keep" data-testid="log-models">
    <div className="flex min-w-0 flex-wrap items-start gap-3">
      <form role="search" className="min-w-0 max-w-sm flex-1"
        onKeyDown={ime.onKeyDown} onCompositionStart={ime.onCompositionStart} onCompositionEnd={ime.onCompositionEnd}
        onSubmit={event => { event.preventDefault(); commit(); }}
        onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) commit(); }}>
        <SearchInput size="toolbar" aria-label={tx(modelsText.search)} placeholder={tx(modelsText.search)} clearLabel={tx(sharedText.clear)} value={draft} onValueChange={setDraft} inputRef={describeSearchError} />
        {searchError && <p id={searchErrorId} role="alert" className="text-xs text-text-danger-label">{tx(modelsText.searchTooLong(MODEL_SEARCH_MAX_LENGTH))}</p>}
      </form>
      <Disclosure label={tx(modelsText.filters)}>
        <Choice label={tx(modelsText.stage)} value={stage} onChange={setStage} options={[[ 'all', tx(modelsText.allStages) ], ...STAGES.map(s => [s, STAGE_TEXT[s] ? tx(STAGE_TEXT[s]) : s] as const), ['cancelled', STAGE_TEXT.cancelled ? tx(STAGE_TEXT.cancelled) : 'cancelled'], ['empty', tx(modelsText.noProject)]]} /><Choice label={tx(modelsText.validation)} value={validation} onChange={setValidation} options={['all', 'fail', 'incomplete', 'claimed', 'queued', 'pass', 'none'].map(v => [v, v === 'all' ? tx(modelsText.allStates) : (STATE_TEXT[v] ? tx(STATE_TEXT[v]) : v)])} />
        <CatalogChoice useRead={useLookup} name="vendors" label={tx(modelsText.maker)} value={vendorId} onChange={setVendorId} /><CatalogChoice useRead={useLookup} name="processes" label={tx(modelsText.process)} value={processId} onChange={setProcessId} /><Choice label={tx(modelsText.active)} value={active} onChange={setActive} options={[[ 'all', tx(sharedText.all) ], ['true', tx(modelsText.activeTrue)], ['false', tx(modelsText.activeFalse)]]} /><Choice label={tx(modelsText.sort)} value={sort} onChange={setSort} options={[[ 'code', tx(modelsText.sortCode) ], ['vendorName', tx(modelsText.sortMaker) ], ['stage', tx(modelsText.sortStage)], ['updatedAt', tx(modelsText.sortUpdated)]]} />
      </Disclosure>
    </div>
    {modelId && <div className="flex flex-wrap items-center gap-2 text-sm"><span title={modelId}>{tx(modelsText.modelId(shortUuidsIn(modelId)))}</span><Button variant="secondary" size="toolbar" onClick={() => setModelId('')}>{tx(modelsText.clearModelId)}</Button></div>}
    {protectedApi
      ? <section ref={resultRegion} tabIndex={-1} aria-label={tx(modelsText.title)} className="min-w-0">{results}</section>
      : results}
  </div> });
}

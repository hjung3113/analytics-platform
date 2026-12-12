import { useCallback, useEffect, useEffectEvent, useId, useMemo, useRef, useState, type RefObject } from 'react';
import { shortId, encodeFilterParams, type ActionResult, type ActionSpec, type ApiResponse, type PageResult } from '@ap/contracts';
import { PlatformLink, useI18n, useMenuAction, useMenuFetch, useMenuQuery, usePlatform, useUnsavedGuard } from '@ap/kernel';
import { DetailDrawer, OutcomeView } from '@ap/components';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
  Button, Callout, Combobox, FieldLabel, Input, MultiCombobox, StatusBadge, useImeEnterGuard, useValidatedSubmit,
} from '@ap/ui';
import {
  modelCreate, modelSetActive, modelUpdate, modelsEndpoint, processCreate, processSetActive, processUpdate, processesEndpoint, softwareCreate, softwareSetActive, softwareUpdate,
  softwareVersionsEndpoint, vendorCreate, vendorSetActive, vendorUpdate, vendorsEndpoint, type CatalogPageParams, type CatalogSummary, type ModelRow, type SoftwareRow,
} from '../endpoints';
import { ACTIVE_ONLY, PROJECT_MODEL_CREATE, failureText, fieldErrorText, impactText, mapFieldErrors, type Banner, type CatalogKind, type CatalogRow } from './catalogModel';
import { catalogMessages as c, commonMessages as k, PARENT_LABEL_TEXT, TAB_LABEL_TEXT } from '../messages';
import { toOption, useOptionPicker, usePickerMemory, type NamedCatalogRow, type Option } from './useCatalogOptions';
import { closeGuardCopy, useCloseGuard, type GuardedLeave } from './items/ItemFormParts';
import { MissingModelRegistration } from './MissingModelRegistration';
import { withFieldsSummary } from './fieldRejection';

type Write = ActionSpec<Record<string, unknown>, CatalogSummary>;
const asWrite = (spec: unknown) => spec as Write;
const ACTIONS: Record<CatalogKind, { create: Write; update: Write; setActive: Write; fields: readonly string[] }> = {
  vendor: { create: asWrite(vendorCreate), update: asWrite(vendorUpdate), setActive: asWrite(vendorSetActive), fields: ['code', 'name'] },
  process: { create: asWrite(processCreate), update: asWrite(processUpdate), setActive: asWrite(processSetActive), fields: ['code', 'name'] },
  model: { create: asWrite(modelCreate), update: asWrite(modelUpdate), setActive: asWrite(modelSetActive), fields: ['vendorId', 'code', 'name', 'processIds'] },
  software: { create: asWrite(softwareCreate), update: asWrite(softwareUpdate), setActive: asWrite(softwareSetActive), fields: ['modelId', 'versionLabel', 'name'] },
};
const ENDPOINTS = { vendor: vendorsEndpoint, process: processesEndpoint, model: modelsEndpoint, software: softwareVersionsEndpoint } as const;
const NO_ROW = 'new';

type Lookup = { state: 'loading' } | { state: 'ready'; row: CatalogRow | null } | { state: 'missing' } | { state: 'error'; response: ApiResponse<unknown> };
type Held = { key: string; lookup: Lookup };

/**
 * The row behind `focus=<id>`: from the pages the table already read, else one read with `id in [focus]` (no paging, no scan).
 * The result is scoped to (kind, focus): a result held for another row is never returned, so the form never shows or writes another row.
 * `reload()` skips the cache (a conflict or a save needs the server's row) and starts over for the next row.
 */
export function useCatalogRow(kind: CatalogKind, focus: string, rowsRef: RefObject<Map<string, CatalogRow>>) {
  const endpoint = ENDPOINTS[kind] as unknown as Parameters<typeof useMenuFetch<CatalogPageParams, PageResult<CatalogRow>>>[0];
  const { fetch } = useMenuFetch(endpoint);
  const fetchRef = useRef(fetch);
  useEffect(() => { fetchRef.current = fetch; });
  const key = `${kind}:${focus}`;
  const [held, setHeld] = useState<Held>(() => ({ key, lookup: focus === NO_ROW ? { state: 'ready', row: null } : { state: 'loading' } }));
  const [reloads, setReloads] = useState({ key, n: 0 });
  const n = reloads.key === key ? reloads.n : 0;
  useEffect(() => {
    if (focus === NO_ROW) { setHeld({ key, lookup: { state: 'ready', row: null } }); return; }
    const cached = n === 0 ? rowsRef.current.get(focus.toLowerCase()) : undefined;
    if (cached) { setHeld({ key, lookup: { state: 'ready', row: cached } }); return; }
    const controller = new AbortController();
    // A reload of the same row keeps the row on screen until the server answers; any other row starts empty.
    setHeld(prev => (prev.key === key && prev.lookup.state === 'ready' && n > 0 ? prev : { key, lookup: { state: 'loading' } }));
    const settle = (lookup: Lookup) => { if (!controller.signal.aborted) setHeld({ key, lookup }); };
    (async () => {
      const res: ApiResponse<PageResult<CatalogRow>> = await fetchRef.current({ q: null, page: 0, pageSize: 1, sorting: [{ id: 'createdAt', desc: false }], filters: [{ id: 'id', op: 'in', value: [focus.toLowerCase()] }] }, controller.signal);
      if (controller.signal.aborted) return;
      if (res.outcome !== 'ok') {
        rowsRef.current.delete(focus.toLowerCase());
        settle({ state: 'error', response: res });
        return;
      }
      const found = res.data?.rows.find(r => r.id === focus.toLowerCase());
      if (found) { rowsRef.current.set(found.id, found); settle({ state: 'ready', row: found }); } else settle({ state: 'missing' });
    })().catch(() => {
      // An adapter rejection has no verified recovery action.
      settle({ state: 'error', response: { outcome: 'error', data: null, assessments: [], trust: null, correlationId: '' } });
    });
    return () => controller.abort();
  }, [kind, focus, key, n, rowsRef]);
  const lookup: Lookup = held.key === key ? held.lookup : focus === NO_ROW ? { state: 'ready', row: null } : { state: 'loading' };
  return { lookup, reload: useCallback(() => setReloads(r => ({ key, n: (r.key === key ? r.n : 0) + 1 })), [key]) };
}

function Field({ id, label, error, hint, required, children }: { id: string; label: string; error?: string; hint?: string; required?: boolean; children: React.ReactNode }) {
  return <div className="grid gap-1.5">
    <FieldLabel htmlFor={id} required={required}>{label}</FieldLabel>
    {children}
    {hint && !error && <p id={`${id}-hint`} className="text-xs text-text-muted">{hint}</p>}
    {error && <p id={`${id}-error`} className="text-xs text-text-danger-label">{error}</p>}
  </div>;
}

type PickerProps = { id: string; invalid: boolean; describedBy: string | undefined };
/** 설비사 / 모델 chooser of a new row: server search over the declared read, the chosen one kept visible while the text changes. */
function ParentPicker({ kind, value, onChange, id, invalid, describedBy }: PickerProps & { kind: 'model' | 'software'; value: string; onChange: (value: string) => void }) {
  const { t, tx, lang } = useI18n();
  const label = tx(PARENT_LABEL_TEXT[kind]);
  const picker = useOptionPicker(kind === 'model' ? vendorsEndpoint : modelsEndpoint);
  const { remembered: picked, remember: setPicked } = usePickerMemory<NamedCatalogRow | undefined>(picker.labelGeneration, undefined);
  const fallbackId = value && picked?.id !== value && !picker.options.some(option => option.value === value) ? value : undefined;
  const emptyModelSearch = kind === 'software' && picker.emptySearch;
  return <><div title={fallbackId}><Combobox id={id} options={picker.options} getLabel={id => picked?.id === id ? toOption(picked, lang).label : shortId(id)} loading={picker.loading} hasMore={picker.hasMore} onLoadMore={picker.loadMore} moreLabel={tx(k.loadMoreOf(label))} value={value || null} filterOptions={false}
    onChange={next => { setPicked(picker.rows.find(row => row.id === next)); onChange(next); }} onSearchChange={picker.setSearch}
    placeholder={tx(k.select(label))} searchPlaceholder={tx(k.searchIn(label))} listboxLabel={tx(k.list(label))} emptyText={picker.answer ? '' : picker.loading ? t('loading') : tx(c.noResults)}
    emptyContent={emptyModelSearch ? <MissingModelRegistration emptyText={tx(c.noResults)} /> : undefined}
    aria-invalid={invalid} aria-describedby={describedBy} /></div>
    {picker.answer && !emptyModelSearch && <OutcomeView response={picker.answer} onRetry={picker.retry} compact emptyText={tx(c.noResults)}>{() => null}</OutcomeView>}</>;
}

/** 공정 chooser: server search and load-more; chips of chosen processes keep their names while the list changes. */
function ProcessPicker({ values, onChange, known, id, invalid, describedBy }: PickerProps & { values: string[]; onChange: (values: string[]) => void; known: ReadonlyMap<string, string> }) {
  const { t, tx, lang } = useI18n();
  const picker = useOptionPicker(processesEndpoint);
  const [initialGeneration] = useState(picker.labelGeneration);
  const knownIsCurrent = initialGeneration === picker.labelGeneration;
  const [cache, setCache] = useState(() => ({ generation: picker.labelGeneration, rows: picker.rows, seen: new Map<string, NamedCatalogRow>() }));
  const seen = cache.generation === picker.labelGeneration ? cache.seen : new Map<string, NamedCatalogRow>();
  if (cache.generation !== picker.labelGeneration || cache.rows !== picker.rows) {
    const next = new Map(seen);
    for (const row of picker.rows) next.set(row.id, row);
    setCache({ generation: picker.labelGeneration, rows: picker.rows, seen: next });
  }
  const rememberedOption = (id: string): Option => {
    const row = seen.get(id);
    const name = knownIsCurrent ? known.get(id) : undefined;
    return row ? toOption(row, lang) : { value: id, label: name ?? shortId(id), disabled: false };
  };
  const rememberedValues = values.filter(value => (knownIsCurrent || seen.has(value)) && !picker.options.some(o => o.value === value));
  const options = [...picker.options, ...rememberedValues.map(rememberedOption)];
  const process = tx(k.process);
  const fallbackIds = values.filter(value => !seen.has(value) && !known.has(value) && !picker.options.some(option => option.value === value));
  return <><div title={fallbackIds.length > 0 ? fallbackIds.join(' · ') : undefined}><MultiCombobox id={id} label={process} values={values} onValuesChange={onChange} options={options} getLabel={value => rememberedOption(value).label}
    search={picker.search} onSearchChange={picker.setSearch} loading={picker.loading}
    hasMore={picker.hasMore} onLoadMore={picker.loadMore}
    listboxLabel={tx(k.list(process))} emptyText={picker.answer ? '' : tx(c.noResults)} loadingText={t('loading')} retryLabel={t('retry')} placeholder={tx(k.select(process))} searchPlaceholder={tx(k.searchIn(process))}
    selectedSummaryLabel={n => tx(c.processCount(n))} moreLabel={tx(c.loadMore)} clearAllLabel={tx(c.clearAll)} removeLabel={name => tx(c.remove(name))}
    aria-invalid={invalid} aria-describedby={describedBy} /></div>
    {picker.answer && <OutcomeView response={picker.answer} onRetry={picker.retry} compact emptyText={tx(c.noResults)}>{() => null}</OutcomeView>}</>;
}

function ModelSoftware({ modelId }: { modelId: string }) {
  const params = useMemo<CatalogPageParams>(() => ({ q: null, page: 0, pageSize: 20, sorting: [{ id: 'createdAt', desc: true }], filters: [{ id: 'modelId', op: 'in', value: [modelId] }] }), [modelId]);
  const { response, refetch } = useMenuQuery(softwareVersionsEndpoint, params);
  const rows = response?.outcome === 'ok' ? (response.data as PageResult<SoftwareRow>).rows : null;
  const total = response?.outcome === 'ok' ? (response.data as PageResult<SoftwareRow>).total : 0;
  const { t, tx } = useI18n();
  const { linkTo } = usePlatform();
  const href = linkTo('log-knowledge-catalog', { page: { tab: 'software', filter: encodeFilterParams([ACTIVE_ONLY, { id: 'modelId', op: 'in', value: [modelId] }]) } });
  if (!response) return <p className="text-sm text-text-muted">{t('loading')}</p>;
  if (!rows) return <OutcomeView compact response={response} onRetry={refetch} emptyText={tx(c.swEmpty)}>{() => null}</OutcomeView>;
  return <div className="grid gap-3">
    {rows.length === 0 ? <p className="text-sm text-text-muted">{tx(c.swEmpty)}</p>
      : <ul className="grid gap-1.5">{rows.map(r => <li key={r.id} className="flex items-center gap-2 text-sm">
        <span className="t-mono">{r.versionLabel}</span><span className="text-text-secondary">{r.name}</span>
        <StatusBadge tone={r.active ? 'success' : 'neutral'}>{tx(r.active ? k.active : k.inactive)}</StatusBadge>
      </li>)}</ul>}
    {total > rows.length && <p className="text-xs text-text-muted">{tx(c.moreCount(total - rows.length))}</p>}
    <Button asChild size="sm" variant="secondary"><PlatformLink href={href}>{tx(c.viewInSwTab)}</PlatformLink></Button>
  </div>;
}

function CatalogForm({ kind, row, options, onWritten, onCreated, onReload, onClose, markDirty, released }: {
  kind: CatalogKind; row: CatalogRow | null; options: { vendors: Option[]; processes: Option[]; models: Option[] };
  onWritten: () => void; onCreated?: (id: string) => void; onReload: () => void; onClose: () => void; markDirty: (dirty: boolean) => void; released: boolean;
}) {
  const { setPage, toast } = usePlatform();
  const { t, tx, lang } = useI18n();
  const actions = ACTIONS[kind];
  const create = useMenuAction(actions.create), update = useMenuAction(actions.update), setActive = useMenuAction(actions.setActive);
  const uid = useId(), ime = useImeEnterGuard();
  const isNew = row === null;
  const model = kind === 'model' ? (row as ModelRow | null) : null;
  const [values, setValues] = useState<Record<string, string>>(() => ({
    code: row && kind !== 'software' ? row.code : '', versionLabel: row && kind === 'software' ? row.code : '', name: row?.name ?? '',
    vendorId: model?.vendorId ?? '', modelId: kind === 'software' ? ((row as SoftwareRow | null)?.modelId ?? '') : '',
  }));
  const [processIds, setProcessIds] = useState<string[]>(() => model?.processes.map(p => p.id) ?? []);
  const [banner, setBanner] = useState<Banner | null>(null);
  // Counts failed answers: the banner's alert is keyed by it, so a repeated identical failure mounts a new alert and is announced
  // again, while 다시 시도 stays mounted and keeps focus.
  const [failures, setFailures] = useState(0);
  const [confirming, setConfirming] = useState(false);
  const busy = create.pending || update.pending || setActive.pending;
  const set = (field: string, value: string) => { setValues(v => ({ ...v, [field]: value })); check.clearError(field); };
  // ADR-0115: typed input differs from what the form opened with. Esc, the close button and 취소 ask through the drawer's close guard;
  // any other address change (Back, a link, another row) asks through the platform guard. The guard is off once the person confirmed the
  // discard (`released`) or a new row was created, and the focus write happens after that commit so the shell never asks a second time.
  const snapshot = JSON.stringify({ values, processIds });
  const [start] = useState(snapshot);
  const dirty = snapshot !== start;
  const [createdId, setCreatedId] = useState<string | null>(null);
  useEffect(() => { markDirty(dirty); }, [dirty, markDirty]);
  useEffect(() => () => markDirty(false), [markDirty]);
  useUnsavedGuard(dirty && !released && createdId === null, { leaves: 'address' });
  const openCreated = useEffectEvent((id: string) => {
    if (onCreated) onCreated(id);
    else setPage({ focus: id });
  });
  useEffect(() => { if (createdId !== null) openCreated(createdId); }, [createdId]);

  function settle(res: ActionResult<CatalogSummary>, onOk: (data: CatalogSummary | null) => void) {
    // ok, conflict and unknown may have changed the rows: the table reads again.
    if (res.outcome === 'ok' || res.outcome === 'conflict' || res.outcome === 'unknown') onWritten();
    if (res.outcome === 'ok') { setBanner(null); check.setServerErrors({}); onOk(res.data); return; }
    setFailures(n => n + 1);
    if (res.outcome === 'conflict') { setBanner({ kind: 'conflict' }); return; }
    // The banner line is the one announcement; a rejection mapped only onto fields reads the summary there.
    const fieldErrors = res.outcome === 'invalid' ? res.fieldErrors : [];
    const { form: _formError, ...fields } = mapFieldErrors(fieldErrors, actions.fields);
    // The validator owns error focus and clearing. The copy is resolved with the current language at render.
    check.setServerErrors(Object.fromEntries(Object.keys(fields).map(field => [field, 'server'])));
    setBanner({ kind: 'failed', outcome: res.outcome, fieldErrors, ...(res.retry ? { retry: () => { const retry = res.retry; if (retry) void retry().then(next => settle(next, onOk)).catch(() => undefined); } } : {}) });
  }
  const input = (): Record<string, unknown> => {
    const base = kind === 'software' ? { versionLabel: values['versionLabel'], name: values['name'] } : { code: values['code'], name: values['name'] };
    const parent = kind === 'model' ? { vendorId: values['vendorId'] } : kind === 'software' ? { modelId: values['modelId'] } : {};
    const processes = kind === 'model' ? { processIds } : {};
    return row ? { id: row.id, ...base, ...processes } : { ...parent, ...base, ...processes };
  };
  // #2574: required inputs are checked on submit, before the server, with focus on the first empty one. A new vendor, process or
  // model may leave 코드 blank (the server derives it from the name); 버전 표기 and an existing row's 코드 are always required.
  const codeField = kind === 'software' ? 'versionLabel' : 'code';
  const parentField = kind === 'model' ? 'vendorId' : 'modelId';
  const codeRequired = !isNew || kind === 'software';
  const required = [
    ...(isNew && (kind === 'model' || kind === 'software') ? [parentField] : []),
    ...(codeRequired ? [codeField] : []),
    ...(kind === 'software' ? [] : ['name']),
  ];
  const check = useValidatedSubmit<Record<string, string>>({
    validate: v => Object.fromEntries(required.filter(field => !(v[field] ?? '').trim()).map(field => [field, 'required'])),
    onValid: () => save(),
  });
  const rejection = banner?.kind === 'failed' ? withFieldsSummary(mapFieldErrors(banner.fieldErrors, actions.fields, lang), [], lang) : {};
  const save = () => {
    const run = row ? update.run(input(), { expectedVersion: row.version }) : create.run(input());
    void run.then(res => settle(res, data => {
      toast(row ? tx(c.saved) : tx(c.added(tx(TAB_LABEL_TEXT[kind]))));
      if (row) onReload(); else if (data) setCreatedId(data.id);
    })).catch(() => undefined);
  };
  const toggle = (active: boolean) => {
    if (!row) return;
    setConfirming(false);
    void setActive.run({ id: row.id, active }, { expectedVersion: row.version }).then(res => settle(res, () => { toast(active ? tx(c.reactivated) : tx(c.deactivated)); onReload(); })).catch(() => undefined);
  };

  const err = (field: string) => {
    const error = check.errors[field];
    if (error === 'server') return rejection[field];
    if (error === 'required') return fieldErrorText(error, field, lang);
    return undefined;
  };
  // The error while there is one, else the field's hint (Field renders one or the other).
  const describedBy = (field: string, hint = false) => (err(field) ? `${uid}-${field}-error` : hint ? `${uid}-${field}-hint` : undefined);
  const parentLabel = tx(PARENT_LABEL_TEXT[kind === 'software' ? 'software' : 'model']);
  const processLabel = tx(k.process);
  const knownProcesses = new Map((model?.processes ?? []).map(p => [p.id, p.name] as const));
  return <form className="flex min-h-full flex-col gap-4" noValidate onKeyDown={ime.onKeyDown} onCompositionStart={ime.onCompositionStart} onCompositionEnd={ime.onCompositionEnd} onSubmit={event => { if (busy) { event.preventDefault(); return; } check.handleSubmit(values)(event); }}>
    {row && !row.active && <div role="status" className="grid gap-2 rounded-md border border-border-subtle bg-surface-sunken p-3">
      <p className="text-sm font-semibold">{tx(c.inactiveRow(tx(TAB_LABEL_TEXT[kind])))}</p>
      <p className="text-xs text-text-secondary">{tx(c.inactiveNote)}</p>
      <div><Button type="button" size="sm" variant="secondary" disabled={busy} onClick={() => toggle(true)}>{tx(c.reactivate)}</Button></div>
    </div>}
    {banner?.kind === 'conflict' && <Callout tone="amber" title={tx(k.changedFirst)} action={<Button type="button" size="sm" variant="secondary" onClick={() => { setBanner(null); check.setServerErrors({}); onReload(); }}>{tx(c.reload)}</Button>}>
      <span key={failures} role="alert">{tx(c.reloadLosesInput)}</span>
    </Callout>}
    {banner?.kind === 'failed' && <Callout tone="red" title={tx(c.couldNotSave)} action={banner.retry ? <Button type="button" size="sm" variant="secondary" onClick={banner.retry}>{t('retry')}</Button> : undefined}><span key={failures} role="alert">{rejection['form'] ?? failureText(banner.outcome, lang)}</span></Callout>}
    {(kind === 'model' || kind === 'software') && <Field id={`${uid}-${parentField}`} label={parentLabel} required error={err(parentField)}
      hint={isNew ? undefined : tx(c.parentFixedHint(kind, PARENT_LABEL_TEXT[kind]))}>
      {isNew
        ? <ParentPicker kind={kind} id={`${uid}-${parentField}`} value={values[parentField] ?? ''} onChange={value => set(parentField, value)} invalid={err(parentField) !== undefined} describedBy={describedBy(parentField)} />
        : <p className="text-sm" id={`${uid}-${parentField}`}>{kind === 'model' ? model?.vendorName : options.models.find(o => o.value === values[parentField])?.label ?? values[parentField]}</p>}
    </Field>}
    <div className="grid grid-cols-2 gap-3">
      <Field id={`${uid}-${codeField}`} label={tx(kind === 'software' ? c.versionLabel : codeRequired ? k.code : c.codeOptional)} required={codeRequired} error={err(codeField)}
        {...(codeRequired ? {} : { hint: tx(c.codeDerived) })}>
        <Input id={`${uid}-${codeField}`} value={values[codeField]} onChange={e => set(codeField, e.target.value)} aria-invalid={err(codeField) !== undefined} aria-describedby={describedBy(codeField, !codeRequired)} />
      </Field>
      <Field id={`${uid}-name`} label={tx(kind === 'software' ? c.nameOptional : k.name)} required={kind !== 'software'} error={err('name')}>
        <Input id={`${uid}-name`} value={values['name']} onChange={e => set('name', e.target.value)} aria-invalid={err('name') !== undefined} aria-describedby={describedBy('name')} />
      </Field>
    </div>
    {kind === 'model' && <Field id={`${uid}-processIds`} label={processLabel} error={err('processIds')} hint={tx(c.processHint)}>
      <ProcessPicker id={`${uid}-processIds`} values={processIds} onChange={next => { setProcessIds(next); check.clearError('processIds'); }} known={knownProcesses} invalid={err('processIds') !== undefined} describedBy={describedBy('processIds', true)} />
    </Field>}
    <div className="sticky bottom-0 z-10 -mx-5 mt-auto flex items-center justify-between gap-2 border-t border-border-subtle bg-surface-detail px-5 py-3">
      <div>{row?.active && <Button type="button" variant="secondary" disabled={busy} onClick={() => setConfirming(true)}>{tx(c.deactivate)}</Button>}</div>
      <div className="flex gap-2">
        <Button type="button" variant="secondary" onClick={onClose}>{t('cancel')}</Button>
        <Button type="submit" disabled={busy}>{busy ? tx(k.saving) : tx(k.save)}</Button>
      </div>
    </div>
    {row && <AlertDialog open={confirming} onOpenChange={setConfirming}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{tx(c.deactivateTitle(row.code))}</AlertDialogTitle>
          <AlertDialogDescription>{impactText(kind, row, lang)} {tx(c.deactivateKept)}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t('cancel')}</AlertDialogCancel>
          <AlertDialogAction onClick={() => toggle(false)}>{tx(c.deactivate)}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>}
  </form>;
}

export function CatalogDrawer({ kind, focus, rowsRef, options, onWritten, onCreated, leaveRef }: {
  kind: CatalogKind; focus: string; rowsRef: RefObject<Map<string, CatalogRow>>;
  options: { vendors: Option[]; processes: Option[]; models: Option[] }; onWritten: () => void; onCreated?: (id: string) => void;
  /** Filled with the guard's `leave` while the drawer is open, so a page view that replaces the drawer (가져오기) asks first (#1542). */
  leaveRef: RefObject<((next: GuardedLeave) => void) | null>;
}) {
  const { setPage } = usePlatform();
  const { t, tx } = useI18n();
  const isNew = focus === PROJECT_MODEL_CREATE || focus === NO_ROW;
  const { lookup, reload } = useCatalogRow(kind, isNew ? NO_ROW : focus, rowsRef);
  const [tab, setTab] = useState('info');
  // A local confirmation releases the address guard before closing or opening Import.
  const [departure, setDeparture] = useState<(() => void) | null>(null);
  useEffect(() => { departure?.(); }, [departure]);
  const release = (run: () => void) => setDeparture(() => run);
  const guard = useCloseGuard(() => release(() => setPage({ focus: null })), closeGuardCopy(t, tx));
  const { leave } = guard;
  useEffect(() => {
    leaveRef.current = next => leave({ ...next, run: () => release(next.run) });
    return () => { leaveRef.current = null; };
  }, [leaveRef, leave]);
  // The SW 버전 tab unmounts the 정보 form, so switching away from it asks like closing (#1542).
  const changeTab = (next: string) => {
    if (tab !== 'info' || next === 'info') { setTab(next); return; }
    // Tabs activate on focus, and the question returns focus to whatever held it when it opened: hand focus back to the selected 정보 tab
    // first, or 계속 작성 would refocus SW 버전 and ask again.
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && focused.getAttribute('role') === 'tab') focused.closest('[role="tablist"]')?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus();
    guard.leave({ run: () => setTab(next), title: tx(c.switchTabTitle), message: tx(c.switchTabMessage), confirmLabel: tx(c.switchTabConfirm) });
  };
  const row = lookup.state === 'ready' ? lookup.row : null;
  const body = lookup.state === 'loading' ? <p className="text-sm text-text-muted">{t('loading')}</p>
    : lookup.state === 'missing' ? <p role="alert" className="text-sm">{tx(c.rowMissing)}</p>
    : lookup.state === 'error' ? <OutcomeView response={lookup.response} onRetry={reload} compact emptyText={tx(c.rowMissing)}>{() => null}</OutcomeView>
    : <CatalogForm key={`${focus}:${row?.version ?? 'new'}`} kind={kind} row={row} options={options} onWritten={onWritten} onCreated={onCreated} onReload={reload} onClose={guard.request} markDirty={guard.markDirty} released={departure !== null} />;
  const tabs = kind === 'model' && row
    ? [{ id: 'info', label: tx(k.info), content: body }, { id: 'software', label: tx(k.swVersion), content: <ModelSoftware modelId={row.id} /> }]
    : [{ id: 'info', label: tx(k.info), content: body }];
  return <><DetailDrawer key={focus} id={row?.code} title={isNew ? tx(c.add(tx(TAB_LABEL_TEXT[kind]))) : row?.name ?? tx(TAB_LABEL_TEXT[kind])}
    subtitle={tx(c.subtitle)} copyPage={isNew ? null : undefined} onClose={guard.request} tab={tabs.some(t => t.id === tab) ? tab : 'info'} onTabChange={changeTab} tabs={tabs} />
    {guard.dialog}
  </>;
}

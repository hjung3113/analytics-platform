import { useCallback, useEffect, useRef, useState } from 'react';
import { useI18n, useMenuFetch } from '@ap/kernel';
import { rulesMessages } from '../messages';
import { Button, Combobox, FieldLabel, type ComboboxOption } from '@ap/ui';
import { modelOptionsEndpoint, softwareOptionsEndpoint, type ModelOption, type SoftwareOption } from '../endpoints';
import { shortId, isAnswered } from '@ap/contracts';

const PAGE = 20;
const MODEL_BASE = '__model_base__';
const m = rulesMessages;
const modelLabel = (option: ModelOption, lang: 'ko' | 'en') => `${option.name || option.code}${option.vendorName ? ` · ${option.vendorName}` : ''}${option.active ? '' : m.inactiveSuffix[lang]}`;
const softwareLabel = (option: SoftwareOption, lang: 'ko' | 'en') => `${option.versionLabel}${option.name ? ` · ${option.name}` : ''}${option.active ? '' : m.inactiveSuffix[lang]}`;

/** Server-searched, server-paged model options. A page that fails is a retry row, never a silent empty list. */
function useModelOptions() {
  const { fetch } = useMenuFetch(modelOptionsEndpoint);
  const fetchRef = useRef(fetch);
  useEffect(() => { fetchRef.current = fetch; });
  const [search, setSearch] = useState('');
  const [nonce, setNonce] = useState(0);
  const [state, setState] = useState({ search: '', rows: [] as ModelOption[], total: 0, page: -1, loading: true, failed: false });
  const run = useCallback(async (text: string, page: number, signal: AbortSignal) => {
    setState(s => ({ ...s, loading: true, failed: false }));
    try {
      const res = await fetchRef.current({ q: text.trim() === '' ? null : text.trim(), page, pageSize: PAGE }, signal);
      if (signal.aborted) return;
      if (!isAnswered(res.outcome) || !res.data) { setState(s => ({ ...s, loading: false, failed: true })); return; }
      const next = res.data.rows;
      const total = res.data.total;
      setState(s => ({ search: text, rows: page === 0 ? next : [...s.rows, ...next.filter(o => !s.rows.some(x => x.id === o.id))], total, page, loading: false, failed: false }));
    } catch { if (!signal.aborted) setState(s => ({ ...s, loading: false, failed: true })); }
  }, []);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => {
    const next = new AbortController();
    controller.current?.abort(); controller.current = next;
    void run(search, 0, next.signal);
    return () => next.abort();
  }, [search, nonce, run]);
  const loadMore = () => { if (state.loading) return; const next = new AbortController(); controller.current = next; void run(search, state.page + 1, next.signal); };
  return { ...state, setSearch, loadMore, retry: () => setNonce(n => n + 1), hasMore: state.search === search && (state.page + 1) * PAGE < state.total };
}

function useSoftwareOptions(modelId: string | null) {
  const { fetch } = useMenuFetch(softwareOptionsEndpoint);
  const fetchRef = useRef(fetch);
  useEffect(() => { fetchRef.current = fetch; });
  const [nonce, setNonce] = useState(0);
  const [state, setState] = useState<{ modelId: string | null; rows: SoftwareOption[]; failed: boolean }>({ modelId: null, rows: [], failed: false });
  useEffect(() => {
    if (modelId === null) return;
    const controller = new AbortController();
    void fetchRef.current({ modelId }, controller.signal).then(res => {
      if (controller.signal.aborted) return;
      const rows = isAnswered(res.outcome) ? res.data?.rows : undefined;
      setState({ modelId, rows: rows ?? [], failed: !rows });
    }).catch(() => { if (!controller.signal.aborted) setState({ modelId, rows: [], failed: true }); });
    return () => controller.abort();
  }, [modelId, nonce]);
  const retry = () => { setState(s => ({ ...s, failed: false })); setNonce(n => n + 1); };
  return { ...(state.modelId === modelId ? state : { modelId, rows: [], failed: false }), retry };
}

/**
 * The Coverage tab's model → SW version picker (#1496). The address keeps the UUID keys `modelId` / `softwareId`; a chosen id that the list
 * cannot label (an old link, a model beyond the first page) shows a short id. Choosing a model drops the SW version.
 */
export function CoveragePicker({ modelId, softwareId, onChange }: { modelId: string | null; softwareId: string | null; onChange: (next: { modelId: string; softwareId: string | null }) => void }) {
  const models = useModelOptions();
  const software = useSoftwareOptions(modelId);
  const { lang, t } = useI18n();
  // The chosen row is kept as server data, so a retained option is labelled in the language of this render, not of the choice.
  const [picked, setPicked] = useState<ModelOption | null>(null);
  const modelRows: ComboboxOption[] = models.rows.map(row => ({ value: row.id, label: modelLabel(row, lang) }));
  const retainedModelLabel = (id: string) => picked?.id === id ? modelLabel(picked, lang) : shortId(id);
  const retained: ComboboxOption | null = modelId && !models.rows.some(o => o.id === modelId) ? { value: modelId, label: retainedModelLabel(modelId) } : null;
  const modelOptions = retained ? [retained, ...modelRows] : modelRows;
  const fallbackModelId = retained && picked?.id !== modelId ? retained.value : undefined;
  const fallbackSoftwareId = softwareId && !software.rows.some(o => o.id === softwareId) ? softwareId : undefined;
  const softwareOptions: ComboboxOption[] = [{ value: MODEL_BASE, label: m.modelBasisOption[lang] }, ...(fallbackSoftwareId ? [{ value: fallbackSoftwareId, label: shortId(fallbackSoftwareId) }] : []), ...software.rows.map(row => ({ value: row.id, label: softwareLabel(row, lang) }))];
  return <div className="flex min-w-0 flex-wrap items-center gap-2">
    <div className="flex min-w-0 items-center gap-2" title={fallbackModelId}>
      <FieldLabel htmlFor="coverage-model">{m.model[lang]}</FieldLabel>
      {/* eslint-disable-next-line shadcn/no-restyle -- Combobox has no toolbar size yet; this row is 32px toolbar controls (DESIGN.md), the conductor chose className over an SDK prop */}
      <Combobox id="coverage-model" className="h-8 w-80 bg-surface-sunken px-2.5 py-0" options={modelOptions} value={modelId} filterOptions={false} onSearchChange={models.setSearch}
        onChange={next => {
          const fetched = models.rows.find(row => row.id === next);
          setPicked(previous => fetched ?? (previous?.id === next ? previous : null));
          onChange({ modelId: next, softwareId: null });
        }}
        placeholder={m.selectModel[lang]} searchPlaceholder={m.searchModel[lang]} listboxLabel={m.modelList[lang]}
        {...(models.hasMore ? { footerText: m.partialList[lang] } : {})}
        emptyText={models.loading ? t('loading') : models.failed ? m.couldNotLoad[lang] : m.noResults[lang]} />
      {models.failed && <><span role="alert" className="text-xs text-text-danger-label">{m.modelListFailed[lang]}</span><Button type="button" size="toolbar" variant="ghost" onClick={models.retry}>{t('retry')}</Button></>}
      {!models.failed && models.hasMore && <Button type="button" size="toolbar" variant="ghost" disabled={models.loading} onClick={models.loadMore}>{models.loading ? t('loading') : m.moreModels[lang]}</Button>}
    </div>
    <div className="flex min-w-0 items-center gap-2" title={fallbackSoftwareId}>
      <FieldLabel htmlFor="coverage-software">{m.swVersionOptional[lang]}</FieldLabel>
      {/* eslint-disable-next-line shadcn/no-restyle -- Combobox has no toolbar size yet; this row is 32px toolbar controls (DESIGN.md), the conductor chose className over an SDK prop */}
      <Combobox id="coverage-software" className="h-8 w-64 bg-surface-sunken px-2.5 py-0" options={softwareOptions} value={softwareId ?? MODEL_BASE} disabled={modelId === null}
        onChange={next => modelId && onChange({ modelId, softwareId: next === MODEL_BASE ? null : next })}
        placeholder={m.modelBasis[lang]} searchPlaceholder={m.searchVersion[lang]} listboxLabel={m.swVersionList[lang]}
        emptyText={m.noSwVersions[lang]} />
      {software.failed && <><span role="alert" className="text-xs text-text-danger-label">{m.swListFailed[lang]}</span><Button type="button" size="toolbar" variant="ghost" onClick={software.retry}>{t('retry')}</Button></>}
    </div>
  </div>;
}

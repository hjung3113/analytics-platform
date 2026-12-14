import { useCallback, useEffect, useRef, useState } from 'react';
import { useI18n, useMenuFetch, useMenuQuery, usePlatform } from '@ap/kernel';
import { rulesMessages } from '../messages';
import { Button, Combobox, FieldLabel, type ComboboxOption } from '@ap/ui';
import { modelOptionsEndpoint, softwareOptionsEndpoint, type ModelOption, type SoftwareOption } from '../endpoints';
import { clientCorrelationId, isAnswered, shortId, type ApiResponse } from '@ap/contracts';
import { MissingModelRegistration } from './MissingModelRegistration';
import { OutcomeView } from '@ap/components';

const PAGE = 20;
const MODEL_BASE = '__model_base__';
const m = rulesMessages;
const modelLabel = (option: ModelOption, lang: 'ko' | 'en') => `${option.name || option.code}${option.vendorName ? ` · ${option.vendorName}` : ''}${option.active ? '' : m.inactiveSuffix[lang]}`;
const softwareLabel = (option: SoftwareOption, lang: 'ko' | 'en') => `${option.versionLabel}${option.name ? ` · ${option.name}` : ''}${option.active ? '' : m.inactiveSuffix[lang]}`;

/** Server-searched, server-paged model options. A page that fails retains its outcome for the picker. */
function useModelOptions() {
  const { fetch } = useMenuFetch(modelOptionsEndpoint);
  const fetchRef = useRef(fetch);
  useEffect(() => { fetchRef.current = fetch; });
  const [search, setSearch] = useState('');
  const [nonce, setNonce] = useState(0);
  const [state, setState] = useState({ search: '', rows: [] as ModelOption[], total: 0, page: -1, loading: true, answer: null as ApiResponse<unknown> | null });
  const run = useCallback(async (text: string, page: number, signal: AbortSignal) => {
    setState(s => ({ ...s, loading: true, answer: null }));
    try {
      const res = await fetchRef.current({ q: text.trim() === '' ? null : text.trim(), page, pageSize: PAGE }, signal);
      if (signal.aborted) return;
      if (!isAnswered(res.outcome) || !res.data) {
        setState(s => ({
          ...s, loading: false, answer: res,
          ...(res.outcome === 'forbidden' ? { rows: [], total: 0 } : {}),
          ...(res.outcome === 'empty' && page === 0 ? { search: text, rows: [], total: 0, page: 0 } : {}),
        }));
        return;
      }
      const next = res.data.rows;
      const total = res.data.total;
      setState(s => ({ search: text, rows: page === 0 ? next : [...s.rows, ...next.filter(o => !s.rows.some(x => x.id === o.id))], total, page, loading: false, answer: res }));
    } catch {
      // Cancellation is superseded work. An unexpected rejection has no server recovery policy.
      if (!signal.aborted) {
        const answer: ApiResponse<unknown> = { outcome: 'error', data: null, assessments: [], trust: null, correlationId: clientCorrelationId() };
        setState(s => ({ ...s, loading: false, answer }));
      }
    }
  }, []);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => {
    const next = new AbortController();
    controller.current?.abort(); controller.current = next;
    void run(search, 0, next.signal);
    return () => controller.current?.abort();
  }, [search, nonce, run]);
  const loadMore = () => { if (state.loading) return; const next = new AbortController(); controller.current = next; void run(search, state.page + 1, next.signal); };
  const emptySearch = !state.loading && search.trim() !== '' && state.search === search && state.total === 0 && state.rows.length === 0;
  return { ...state, setSearch, emptySearch, loadMore, retry: () => setNonce(n => n + 1), hasMore: state.search === search && (state.page + 1) * PAGE < state.total };
}

function useSoftwareOptions(modelId: string | null) {
  const query = useMenuQuery(softwareOptionsEndpoint, { modelId: modelId ?? '' }, { enabled: modelId !== null });
  const answer = modelId !== null && query.status === 'done' ? query.response : null;
  const rows = answer?.outcome === 'ok' ? answer.data?.rows ?? [] : [];
  return { rows, answer, retry: query.refetch };
}

/**
 * The Coverage tab's model → SW version picker (#1496). The address keeps the UUID keys `modelId` / `softwareId`; a chosen id that the list
 * cannot label (an old link, a model beyond the first page) shows a short id. Choosing a model drops the SW version.
 */
type CoveragePickerProps = { modelId: string | null; softwareId: string | null; onChange: (next: { modelId: string; softwareId: string | null }) => void };

export function CoveragePicker(props: CoveragePickerProps) {
  const { user, revision, scope } = usePlatform();
  return <CoverageOptions key={JSON.stringify([user.id, revision, scope.scopeId])} {...props} />;
}

function CoverageOptions({ modelId, softwareId, onChange }: CoveragePickerProps) {
  const models = useModelOptions();
  const software = useSoftwareOptions(modelId);
  const { lang, t } = useI18n();
  // The chosen row is kept as server data, so a retained option is labelled in the language of this render, not of the choice.
  const [picked, setPicked] = useState<ModelOption | null>(null);
  const { answer: modelAnswer } = models;
  const { answer: softwareAnswer } = software;
  const modelRefused = modelAnswer?.outcome === 'forbidden';
  useEffect(() => { if (modelRefused) setPicked(null); }, [modelRefused]);
  const modelRows: ComboboxOption[] = models.rows.map(row => ({ value: row.id, label: modelLabel(row, lang) }));
  const retainedModelLabel = (id: string) => picked?.id === id && !modelRefused ? modelLabel(picked, lang) : shortId(id);
  const offPageModelId = modelId && !models.rows.some(row => row.id === modelId) ? modelId : undefined;
  const fallbackModelId = picked?.id === offPageModelId && !modelRefused ? undefined : offPageModelId;
  const fallbackSoftwareId = softwareId && !software.rows.some(o => o.id === softwareId) ? softwareId : undefined;
  const emptyModelSearch = models.emptySearch && modelAnswer !== null && isAnswered(modelAnswer.outcome);
  // Keep the retained choice selectable while preserving the settled empty search and its registration action.
  const modelOptions = offPageModelId && !modelRefused && !emptyModelSearch
    ? [{ value: offPageModelId, label: retainedModelLabel(offPageModelId) }, ...modelRows]
    : modelRows;
  const modelNotice = modelAnswer && modelAnswer.outcome !== 'ok' && (modelAnswer.outcome !== 'empty' || models.rows.length === 0);
  const softwareNotice = softwareAnswer && softwareAnswer.outcome !== 'ok';
  const softwareOptions: ComboboxOption[] = [{ value: MODEL_BASE, label: m.modelBasisOption[lang] }, ...(fallbackSoftwareId ? [{ value: fallbackSoftwareId, label: shortId(fallbackSoftwareId) }] : []), ...software.rows.map(row => ({ value: row.id, label: softwareLabel(row, lang) }))];
  return <div className="flex min-w-0 flex-wrap items-center gap-2">
    <div className="flex min-w-0 items-center gap-2" title={fallbackModelId}>
      <FieldLabel htmlFor="coverage-model">{m.model[lang]}</FieldLabel>
      {/* eslint-disable-next-line shadcn/no-restyle -- Combobox has no toolbar size yet; this row is 32px toolbar controls (packages/sdk/components/src/table/DESIGN.md), the conductor chose className over an SDK prop */}
      <Combobox id="coverage-model" className="h-8 w-80 bg-surface-sunken px-2.5 py-0" options={modelOptions} getLabel={retainedModelLabel} value={modelId} filterOptions={false} onSearchChange={models.setSearch}
        onChange={next => {
          const fetched = models.rows.find(row => row.id === next);
          setPicked(previous => fetched ?? (previous?.id === next ? previous : null));
          onChange({ modelId: next, softwareId: null });
        }}
        placeholder={m.selectModel[lang]} searchPlaceholder={m.searchModel[lang]} listboxLabel={m.modelList[lang]}
        {...(models.hasMore ? { footerText: m.partialList[lang] } : {})}
        emptyText={models.loading ? t('loading') : m.noResults[lang]}
        emptyContent={emptyModelSearch ? <MissingModelRegistration emptyText={m.noResults[lang]} /> : undefined} />
      {modelNotice && !emptyModelSearch && <OutcomeView compact response={modelAnswer} onRetry={models.retry} emptyText={m.noResults[lang]}>{() => null}</OutcomeView>}
      {!modelNotice && models.hasMore && <Button type="button" size="toolbar" variant="ghost" disabled={models.loading} onClick={models.loadMore}>{models.loading ? t('loading') : m.moreModels[lang]}</Button>}
    </div>
    <div className="flex min-w-0 items-center gap-2" title={fallbackSoftwareId}>
      <FieldLabel htmlFor="coverage-software">{m.swVersionOptional[lang]}</FieldLabel>
      {/* eslint-disable-next-line shadcn/no-restyle -- Combobox has no toolbar size yet; this row is 32px toolbar controls (packages/sdk/components/src/table/DESIGN.md), the conductor chose className over an SDK prop */}
      <Combobox id="coverage-software" className="h-8 w-64 bg-surface-sunken px-2.5 py-0" options={softwareOptions} value={softwareId ?? MODEL_BASE} disabled={modelId === null}
        onChange={next => modelId && onChange({ modelId, softwareId: next === MODEL_BASE ? null : next })}
        placeholder={m.modelBasis[lang]} searchPlaceholder={m.searchVersion[lang]} listboxLabel={m.swVersionList[lang]}
        emptyText={m.noSwVersions[lang]} />
      {softwareNotice && <OutcomeView compact response={softwareAnswer} onRetry={software.retry} emptyText={m.noSwVersions[lang]}>{() => null}</OutcomeView>}
    </div>
  </div>;
}

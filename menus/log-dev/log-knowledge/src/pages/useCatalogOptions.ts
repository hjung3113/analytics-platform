import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useI18n, useMenuFetch, useMenuQuery, usePlatform, type Lang, type QueryState } from '@ap/kernel';
import type { ApiResponse, ColumnFilter, PageResult, Text } from '@ap/contracts';
import type { TableFilterField } from '@ap/components';
import { modelsEndpoint, processesEndpoint, softwareVersionsEndpoint, vendorsEndpoint, type CatalogPageParams, type ModelRow, type ProcessRow, type VendorRow } from '../endpoints';
import { isAnswered } from '@ap/contracts';
import { catalogMessages, commonMessages } from '../messages';

/** The lists the filter row chooses from: one read of up to 200 rows by name (the server's page-size cap), inactive ones included but disabled. */
const OPTION_PARAMS: CatalogPageParams = { q: null, page: 0, pageSize: 200, sorting: [{ id: 'name', desc: false }] };
const PICKER_PAGE = 50;

export type Option = { value: string; label: string; disabled: boolean };
export type NamedCatalogRow = { id: string; name: string; code: string; active: boolean };
/** `lang` defaults to Korean (the text of the tests). */
export const toOption = (r: NamedCatalogRow, lang: Lang = 'ko'): Option => ({ value: r.id, label: `${r.name || r.code}${r.active ? '' : catalogMessages.inactiveOption[lang]}`, disabled: !r.active });
const toOptions = (rows: readonly NamedCatalogRow[] | undefined, lang: Lang): Option[] => (rows ?? []).map(r => toOption(r, lang));

function optionsAnswer({ response, refetch }: Pick<QueryState<unknown>, 'response' | 'refetch'>): TableFilterField['optionsAnswer'] {
  return response ? { response, retry: refetch } : undefined;
}

/**
 * Reads only what the open tab needs. Writes invalidate these reads, so the options follow a save. The list is bounded (first 200 by name);
 * `filterSpecsFor` adds the values the address already chose. `labels` remembers picker rows by id so their inactive suffix
 * follows the displayed language (#3761), and stores plain names for count links.
 */
export function useCatalogOptions(need: { vendors: boolean; processes: boolean; models: boolean }) {
  // keepPrevious not used (#1365, ADR-0114): these reads never change their params (`OPTION_PARAMS`), a tab only opens or closes their gate, and a closed gate keeps nothing.
  const { lang } = useI18n();
  const vendors = useMenuQuery(vendorsEndpoint, OPTION_PARAMS, need.vendors);
  const processes = useMenuQuery(processesEndpoint, OPTION_PARAMS, need.processes);
  const models = useMenuQuery(modelsEndpoint, OPTION_PARAMS, need.models);
  const rows = <T,>(q: { response: { outcome: string; data: { rows: T[] } | null } | null }): T[] | undefined => (q.response && ['ok', 'empty'].includes(q.response.outcome) ? q.response.data?.rows : undefined);
  const vendorRows = rows<VendorRow>(vendors), processRows = rows<ProcessRow>(processes), modelRows = rows<ModelRow>(models);
  const [labels] = useState(() => new Map<string, string | NamedCatalogRow>());
  const rememberLinkLabel = useCallback((id: string, label: string) => {
    labels.set(id, label);
  }, [labels]);
  const reads: { label: Text; enabled: boolean; query: QueryState<PageResult<NamedCatalogRow>> }[] = [{ label: commonMessages.vendor, enabled: need.vendors, query: vendors }, { label: commonMessages.process, enabled: need.processes, query: processes }, { label: commonMessages.model, enabled: need.models, query: models }];
  const failed = reads.filter(({ enabled, query }) => enabled && query.response && !isAnswered(query.response.outcome)).map(r => r.label.ko);
  const result = useMemo(() => ({
    vendors: toOptions(vendorRows, lang), processes: toOptions(processRows, lang), models: toOptions(modelRows, lang),
    loading: (need.vendors && !vendors.response) || (need.processes && !processes.response) || (need.models && !models.response),
  }), [vendorRows, processRows, modelRows, need.vendors, need.processes, need.models, vendors.response, processes.response, models.response, lang]);
  useEffect(() => {
    for (const { id, name, code, active } of [...vendorRows ?? [], ...processRows ?? [], ...modelRows ?? []]) {
      labels.set(id, { id, name, code, active });
    }
  }, [vendorRows, processRows, modelRows, labels]);
  const answers = {
    vendorId: need.vendors ? optionsAnswer(vendors) : undefined,
    processes: need.processes ? optionsAnswer(processes) : undefined,
    modelId: need.models ? optionsAnswer(models) : undefined,
  };
  return { ...result, labels, rememberLinkLabel, failed, answers };
}

type Endpoint = typeof vendorsEndpoint | typeof processesEndpoint | typeof modelsEndpoint | typeof softwareVersionsEndpoint;
type PickerRow = NamedCatalogRow & { versionLabel?: string };

/** An SW version reads as its version label (the name is optional), not the name. */
const toSoftwareOption = (r: PickerRow): Option => ({ value: r.id, label: `${r.versionLabel || r.code}${r.name ? ` · ${r.name}` : ''}`, disabled: !r.active });

/** Server search and load-more over the active rows of one endpoint. */
export function useOptionPicker(endpoint: Endpoint, enabled = true, extraFilters?: readonly ColumnFilter[]) {
  const { lang } = useI18n();
  const { adapter, session, revision } = usePlatform();
  const filterKey = JSON.stringify(extraFilters ?? []);
  const identity = useMemo(() => ({ adapter, session, revision, endpoint, filterKey, enabled }), [adapter, session, revision, endpoint, filterKey, enabled]);
  const { fetch } = useMenuFetch(endpoint as unknown as Parameters<typeof useMenuFetch<CatalogPageParams, { rows: PickerRow[]; total: number }>>[0]);
  const fetchRef = useRef(fetch);
  useEffect(() => { fetchRef.current = fetch; });
  const filtersRef = useRef(extraFilters);
  useEffect(() => { filtersRef.current = extraFilters; });
  const [search, setSearch] = useState('');
  const [nonce, setNonce] = useState(0);
  const initial = useMemo(() => ({ identity, search: '', rows: [] as PickerRow[], total: 0, page: -1, loading: false, labelGeneration: {}, answer: null as ApiResponse<unknown> | null }), [identity]);
  const [stored, setState] = useState(initial);
  const state = stored.identity === identity ? stored : initial;
  const run = useCallback(async (text: string, page: number, signal: AbortSignal) => {
    const update = (next: (previous: typeof initial) => typeof initial) => {
      setState(s => s.identity === identity ? next(s) : s);
    };
    update(s => ({ ...s, loading: true, answer: null }));
    const fail = (answer: ApiResponse<unknown>) => {
      const refused = answer.outcome === 'forbidden' || answer.outcome === 'too_large';
      update(s => ({ ...s, search: text, rows: [], total: 0, page: -1, loading: false, answer,
        labelGeneration: refused ? {} : s.labelGeneration }));
    };
    try {
      const params: CatalogPageParams = { q: text.trim() === '' ? null : text.trim(), page, pageSize: PICKER_PAGE, sorting: [{ id: 'name', desc: false }], filters: [{ id: 'active', op: 'in', value: ['true'] }, ...(filtersRef.current ?? [])] };
      const res = await fetchRef.current(params, signal);
      if (signal.aborted) return;
      if (!isAnswered(res.outcome)) { fail(res); return; }
      if (res.outcome === 'ok' && !res.data) { fail({ ...res, outcome: 'error' }); return; }
      const { rows = [], total = 0 } = res.data ?? {};
      update(s => {
        if (page > 0 && s.search !== text) return s;
        const existing = new Set(s.rows.map(r => r.id));
        const next = page === 0 ? rows : [...s.rows, ...rows.filter(r => !existing.has(r.id))];
        return { ...s, search: text, rows: next, total, page, loading: false, answer: page === 0 && res.outcome === 'empty' ? res : null };
      });
    } catch {
      // An adapter rejection has no verified recovery action.
      if (!signal.aborted) fail({ outcome: 'error', data: null, assessments: [], trust: null, correlationId: '' });
    }
  }, [identity]);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => {
    if (!enabled) return;
    setState(s => s.identity === initial.identity ? s : initial);
    const next = new AbortController();
    controller.current?.abort();
    controller.current = next;
    void run(search, 0, next.signal);
    return () => controller.current?.abort();
  }, [enabled, initial, search, nonce, run]);
  const loadMore = () => {
    if (!hasMore || state.loading) return;
    const next = new AbortController();
    controller.current = next;
    void run(search, state.page + 1, next.signal);
  };
  const hasMore = state.search === search && (state.page + 1) * PICKER_PAGE < state.total;
  const emptySearch = !state.loading && state.page >= 0 && state.search === search
    && search.trim() !== '' && state.total === 0 && state.rows.length === 0;
  const options = useMemo(() => endpoint === softwareVersionsEndpoint ? state.rows.map(toSoftwareOption) : toOptions(state.rows, lang), [endpoint, state.rows, lang]);
  return { options, rows: state.rows, search, setSearch, loading: state.loading, labelGeneration: state.labelGeneration, answer: state.answer, emptySearch, hasMore, loadMore, retry: () => setNonce(n => n + 1) };
}

/** Names copied out of a picker answer have the same lifetime as that answer's access generation. */
export function usePickerMemory<T>(generation: object, empty: T) {
  const [memory, setMemory] = useState({ generation, value: empty });
  const current = memory.generation === generation;
  if (!current) setMemory({ generation, value: empty });
  const remember = useCallback((value: T) => setMemory({ generation, value }), [generation]);
  return { remembered: current ? memory.value : empty, remember };
}

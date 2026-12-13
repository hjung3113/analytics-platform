import { useMemo, useState, type RefObject } from 'react';
import { PanelRight } from 'lucide-react';
import { type ApiResponse, type ColumnFilterSpec, type GroupedPageResult, type TableQuery, type Text } from '@ap/contracts';
import { formatListTime, useI18n, useMenuFetch, usePlatform, type Lang } from '@ap/kernel';
import { PlatformDataTable, RowAction, TableUrlWarning, useTableUrlState, type PlatformColumn, type TableFilterField } from '@ap/components';
import { Button, SearchInput, StatusBadge } from '@ap/ui';
import {
  MODEL_SORT_IDS, PROCESS_SORT_IDS, SOFTWARE_SORT_IDS, VENDOR_SORT_IDS, modelFilterSpecs, modelsEndpoint, processFilterSpecs, processesEndpoint,
  softwareFilterSpecs, softwareVersionsEndpoint, vendorFilterSpecs, vendorsEndpoint, type CatalogPageParams, type ModelRow, type ProcessRow, type VendorRow,
} from '../endpoints';
import { modelSearchResult, childLink, chosenIds, isRowMuted, softwareSummary, tabPatch, type CatalogKind, type CatalogRow } from './catalogModel';
import { catalogMessages as c, commonMessages as k, TAB_LABEL_TEXT } from '../messages';
import { MissingModelRegistration } from './MissingModelRegistration';
import { toOption, type NamedCatalogRow, type Option, type useCatalogOptions } from './useCatalogOptions';

/**
 * «수정일» is a date-only column of a server instant: the date part of the Kernel list notation (`YYYY-MM-DD HH:mm`, viewer zone,
 * kernel.md §6.3), not the instant's UTC date, which is the previous day for a Seoul viewer after 15:00Z (#2587).
 */
const updatedDate = (at: string): string => formatListTime(at).slice(0, 10);

const ENDPOINTS = { vendor: vendorsEndpoint, process: processesEndpoint, model: modelsEndpoint, software: softwareVersionsEndpoint } as const;
const SORT_IDS = { vendor: VENDOR_SORT_IDS, process: PROCESS_SORT_IDS, model: MODEL_SORT_IDS, software: SOFTWARE_SORT_IDS } as const;
const SPECS = { vendor: vendorFilterSpecs, process: processFilterSpecs, model: modelFilterSpecs, software: softwareFilterSpecs } as const;
const FIELD_NAME = c.fieldName;
const NOUN: Record<CatalogKind, Text> = TAB_LABEL_TEXT;

/**
 * The ids the URL codec and the filter line know for a tab: the wire specs with the lists the screen reads for the id fields. Each list is bounded
 * (first 200 by name), so the values the address already chose are always added to it (named from `labels`, else by exact id).
 */
export function filterSpecsFor(
  kind: CatalogKind, options: { vendors: Option[]; processes: Option[]; models: Option[] }, chosen: Record<string, string[]> = {}, labels?: ReadonlyMap<string, string | NamedCatalogRow>, lang: Lang = 'ko',
): Record<string, ColumnFilterSpec> {
  // Every catalog spec's `active` is the enum `activeSpec`; its two option labels are shown in the filter row, so they follow the language.
  const active = SPECS[kind].active as Extract<ColumnFilterSpec, { kind: 'enum' }>;
  const specs: Record<string, ColumnFilterSpec> = { ...SPECS[kind], active: { ...active, options: active.options.map(o => ({ ...o, label: o.value === 'true' ? k.active[lang] : k.inactive[lang] })) } };
  const withOptions = (id: string, list: Option[]) => {
    const spec = specs[id];
    if (!spec) return;
    const known = new Set(list.map(o => o.value));
    const extra = [...new Set(chosen[id] ?? [])].filter(v => !known.has(v)).map(value => {
      const row = labels?.get(value);
      if (typeof row === 'string' || row === undefined) return { value, label: row ?? value };
      return { value, label: toOption(row, lang).label };
    });
    specs[id] = { ...spec, options: [...list.map(({ value, label }) => ({ value, label })), ...extra] } as ColumnFilterSpec;
  };
  withOptions('vendorId', options.vendors); withOptions('processes', options.processes); withOptions('modelId', options.models);
  return specs;
}

type CatalogOptions = Pick<ReturnType<typeof useCatalogOptions>, 'vendors' | 'processes' | 'models' | 'answers'>;
const OPTION_FIELD_IDS = ['vendorId', 'processes', 'modelId'] as const;

/** Turn the ID specs and their matching reads into the catalog's pinned fields. */
export function catalogOptionFields(specs: Record<string, ColumnFilterSpec>, answers: CatalogOptions['answers']): TableFilterField[] {
  return OPTION_FIELD_IDS.flatMap((id, i) => {
    const spec = specs[id];
    const optionsAnswer = answers[id];
    return spec ? [{ id, label: FIELD_NAME[id], spec, pinned: i + 2, ...(optionsAnswer ? { optionsAnswer } : {}) }] : [];
  });
}

function Count({ n, label, text, onOpen }: { n: number; label: string; text?: string; onOpen: () => void }) {
  return <span className="tabular"><Button type="button" variant="link" size="sm" aria-label={label} onClick={onOpen}>{text ?? n}</Button></span>;
}

export function CatalogTable({ kind, q, focus, rowsRef, options, labels, rememberLinkLabel, onImport, cacheKey }: {
  kind: CatalogKind; q: string; focus: string | null;
  /** 「가져오기」 in the toolbar line (maker, process and model tabs only); absent = no button. */
  onImport?: (() => void) | undefined;
  /** Rows of the pages this tab has read, by id: the drawer opens a row from here before it asks the server. */
  rowsRef: RefObject<Map<string, CatalogRow>>;
  options: CatalogOptions;
  /** Names seen so far by id, for chosen filter values the bounded option list lacks. */
  labels: ReadonlyMap<string, string | NamedCatalogRow>;
  rememberLinkLabel: (id: string, label: string) => void;
  /** Kept-page key for the table (#2380): the screen changes it after a write so every tab reads again. */
  cacheKey?: string;
}) {
  const { setPage, pageParams } = usePlatform();
  const { tx, lang } = useI18n();
  const noun = tx(NOUN[kind]);
  const tabLabel = tx(TAB_LABEL_TEXT[kind]);
  const statusText = useMemo(() => (active: boolean) => tx(active ? k.active : k.inactive), [tx]);
  const fieldName = useMemo(() => Object.fromEntries(Object.entries(FIELD_NAME).map(([id, text]) => [id, tx(text)])) as Record<string, string>, [tx]);
  const endpoint = ENDPOINTS[kind] as unknown as Parameters<typeof useMenuFetch<CatalogPageParams, GroupedPageResult<CatalogRow>>>[0];
  const pages = useMenuFetch(endpoint);
  const chosenKey = pageParams('filter').join('\n');
  const specs = useMemo(() => filterSpecsFor(kind, options, chosenIds(chosenKey === '' ? [] : chosenKey.split('\n')), labels, lang), [kind, options, chosenKey, labels, lang]);
  const urlFilters = useMemo(() => ({ key: 'filter', specs, labels: fieldName }), [specs, fieldName]);
  const { urlState, invalid, sentences, recoverKeys, cause } = useTableUrlState(SORT_IDS[kind], { filters: urlFilters });
  const [draft, setDraft] = useState<{ applied: string; text: string }>({ applied: q, text: q });
  if (draft.applied !== q) setDraft({ applied: q, text: q });
  const commit = () => { if (draft.text.trim() !== q) setPage({ q: draft.text.trim() === '' ? null : draft.text.trim(), page: null }); };
  const searchInput = <SearchInput placeholder={tx(c.searchPlaceholder(noun))} value={draft.text} onValueChange={text => setDraft({ applied: q, text })} onCommit={commit} />;
  // 가져오기 goes in the table's page-control slot, not the search slot: the search slot has one field's width, and a
  // button beside the field there cut its placeholder to «모델 코드·이름 검» (#3764).
  const importAction = onImport ? <Button type="button" size="sm" variant="secondary" onClick={onImport}>{tx(c.import)}</Button> : undefined;

  const columns = useMemo<PlatformColumn<CatalogRow>[]>(() => {
    const open = (row: CatalogRow) => { rememberLinkLabel(row.id, row.name || row.code); setPage(tabPatch(childLink(row, kind))); };
    const code: PlatformColumn<CatalogRow> = { id: 'code', header: tx(kind === 'software' ? c.version : k.code), size: 112, cell: r => <span className="t-mono">{r.code}</span> };
    const status: PlatformColumn<CatalogRow> = {
      id: 'active', header: tx(k.status), size: 116, filter: specs.active, filterPinned: 1, exportValue: r => statusText(r.active),
      cell: r => <StatusBadge tone={r.active ? 'success' : 'neutral'}>{statusText(r.active)}</StatusBadge>,
    };
    const name: PlatformColumn<CatalogRow> = { id: 'name', header: tx(k.name), size: 168, cell: r => r.name || '—' };
    const updated: PlatformColumn<CatalogRow> = { id: 'updatedAt', header: tx(c.modified), size: 120, cell: r => <span className="tabular whitespace-nowrap">{updatedDate(r.updatedAt)}</span> };
    if (kind === 'vendor' || kind === 'process') {
      return [code, status, name, {
        id: 'modelCount', header: tx(c.modelCount), size: 96, align: 'right', exportValue: r => (r as VendorRow | ProcessRow).modelCount,
        cell: r => <Count n={(r as VendorRow | ProcessRow).modelCount} label={tx(c.viewModelsOf(r.name))} onOpen={() => open(r)} />,
      }, updated];
    }
    if (kind === 'model') {
      const models = (r: CatalogRow) => r as ModelRow;
      return [code, status, name,
        { id: 'vendorName', header: tx(k.vendor), size: 140, cell: r => models(r).vendorName },
        { id: 'processNames', header: tx(k.process), size: 176, sortable: false, exportValue: r => models(r).processes.map(p => p.name).join(', '),
          cell: r => models(r).processes.length === 0 ? <span className="text-text-muted">{tx(k.unclassified)}</span>
            : <span className="flex flex-wrap gap-1">{models(r).processes.map(p => <StatusBadge key={p.id} tone="info">{p.name}</StatusBadge>)}</span> },
        { id: 'softwareCount', header: tx(k.swVersion), size: 140, exportValue: r => softwareSummary(models(r), lang),
          cell: r => models(r).softwareCount === 0 ? '—' : <span className="inline-flex items-baseline gap-1.5">
            <span className="t-mono">{models(r).latestSoftwareLabel}</span>
            {models(r).softwareCount > 1 && <Count n={models(r).softwareCount - 1} text={tx(c.others(models(r).softwareCount - 1))} label={tx(c.viewSwOf(r.name, models(r).softwareCount))} onOpen={() => open(r)} />}
          </span> },
        updated];
    }
    return [{ ...code, id: 'versionLabel' }, status, name, updated];
  }, [kind, specs, setPage, rememberLinkLabel, tx, lang, statusText]);

  const fields = useMemo(() => catalogOptionFields(specs, options.answers), [specs, options.answers]);

  if (invalid) return <TableUrlWarning search={importAction ? <div className="flex min-w-0 items-center gap-2"><div className="min-w-0 flex-1">{searchInput}</div>{importAction}</div> : searchInput} sentences={sentences} recoverKeys={recoverKeys} cause={cause} />;
  const loadPage = async (query: TableQuery, signal: AbortSignal): Promise<ApiResponse<GroupedPageResult<CatalogRow>>> => {
    const response = await pages.fetch({ q: q === '' ? null : q, ...query }, signal);
    if (response.outcome === 'ok' && response.data) {
      for (const row of response.data.rows) rowsRef.current.set(row.id, row);
    }
    return modelSearchResult(response, kind === 'model' && q.trim() !== '');
  };
  return <PlatformDataTable<CatalogRow>
    title={tx(k.list(tabLabel))} ariaLabel={tx(k.list(tabLabel))} columns={columns} getRowId={r => r.id}
    filterKey={q} preferenceKey={`log-knowledge-catalog:${kind}:v1`} activeRowId={focus} pageSize={25} urlState={urlState}
    additionalEmptyAction={kind === 'model' && q.trim() ? <MissingModelRegistration /> : undefined} loadPage={loadPage} search={searchInput} pageControls={importAction} filterFields={fields} isRowMuted={isRowMuted} {...(cacheKey ? { cacheKey } : {})}
    rowAction={(r, { compact }) => <RowAction compact={compact} icon={PanelRight} label={tx(c.editCode(r.code))} text={tx(c.edit)} onClick={() => setPage({ focus: r.id })} />}
  />;
}

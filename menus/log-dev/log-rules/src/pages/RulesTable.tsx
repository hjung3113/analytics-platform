import { shortUuidsIn, parseFilterParams, type ColumnFilter, type ColumnFilterSpec } from '@ap/contracts';
import { useMemo, useState } from 'react';
import { formatText, useI18n, useMenuFetch, useMenuQuery, usePlatform } from '@ap/kernel';
import { TableUrlWarning, useTableUrlState, type PlatformColumn, type TableFilterField, type FilterValueCheck } from '@ap/components';
import { Button, Input, useImeEnterGuard } from '@ap/ui';
import { RULE_SORT_IDS, SUPPORTS, ruleFilterSpecs, rulesEndpoint, ruleSetsEndpoint, type RuleRow } from '../endpoints';
import { rulesMessages } from '../messages';
import { IdLabel, ScopeText, SupportBadge } from './presentation';
import { SnapshotTable } from './SnapshotTable';
import { usePageWriter } from './usePageWriter';

const m = rulesMessages;
/** Initial column widths per language, wide enough for each header at 1440×900 (the English «Support», «Support scope summary» and «Requirement IDs» are longer). */
const COL_SIZE = { support: { ko: 100, en: 140 }, scopeSummary: { ko: 180, en: 220 }, requirementIdCount: { ko: 130, en: 160 } } as const;

const FIELD_LABELS = { ruleSetKey: 'RuleSet', support: m.field.support, scope: m.field.scope, requirementIds: m.field.requirementIds, targetCount: m.field.targetText } as const;
const unsafe = (value: string) => value.includes('\u0000') || /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(value);
const validate: FilterValueCheck = filter => {
  if (filter.op === 'in' || filter.op === 'notIn') {
    if (filter.id === 'support' && !filter.value.every(value => (SUPPORTS as readonly string[]).includes(value))) return { ko: '지원 값이 올바르지 않습니다.', en: 'Invalid support value.' };
    if (filter.id === 'ruleSetKey' && !filter.value.every(value => value.trim() !== '' && value.length <= 200 && !unsafe(value))) return { ko: 'RuleSet은 200자 이하의 비어 있지 않은 값이어야 합니다.', en: 'RuleSet must be nonblank text of at most 200 characters.' };
  }
  if (filter.id === 'targetCount' && filter.op === 'contains' && (filter.value.length > 200 || unsafe(filter.value))) return { ko: '대상 범위 원문은 200자 이하로 입력해 주세요.', en: 'Target text must be at most 200 characters.' };
  return null;
};
/** Only the server's declared filters travel in filters; target text has its own existing parameter. */
export function ruleRequestFilters(filters: ColumnFilter[]) {
  const target = filters.find(filter => filter.id === 'targetCount');
  return { targetQ: target?.op === 'contains' ? target.value : null, filters: filters.filter(filter => filter.id !== 'targetCount') };
}
export function CommittedSearch({ pageKey, placeholder }: { pageKey: string; placeholder: string }) {
  const { pageParam, setPage } = usePlatform();
  const q = pageParam(pageKey) ?? '';
  const [draft, setDraft] = useState({ applied: q, text: q });
  const ime = useImeEnterGuard();
  if (draft.applied !== q) setDraft({ applied: q, text: q });
  const commit = () => { if ((draft.text.trim() || null) === (q || null)) return; setPage({ [pageKey]: draft.text.trim() || null, page: null }); };
  return <Input type="search" inputSize="toolbar" placeholder={placeholder} aria-label={placeholder} value={draft.text}
    onChange={event => setDraft({ applied: q, text: event.target.value })} onBlur={commit} onCompositionStart={ime.onCompositionStart} onCompositionEnd={ime.onCompositionEnd} onKeyDown={event => {
      if (event.defaultPrevented || ime.isComposingEnter(event)) return;
      if (event.key === 'Enter') commit();
      if (event.key === 'Escape' && draft.text !== '') { event.preventDefault(); setDraft({ applied: q, text: '' }); }
    }} />;
}
export function RulesTable({ onOpen, activeRule }: { onOpen: () => void; activeRule?: { ruleSetKey: string; ruleKey: string | null } | null }) {
  const { pageParam, pageParams } = usePlatform();
  const { lang } = useI18n();
  const fieldLabels = useMemo(() => ({ ruleSetKey: FIELD_LABELS.ruleSetKey, support: m.field.support[lang], scope: m.field.scope[lang], requirementIds: m.field.requirementIds[lang], targetCount: m.field.targetText[lang] }), [lang]);
  const setPage = usePageWriter();
  const q = pageParam('q');
  const rules = useMenuFetch(rulesEndpoint);
  const sets = useMenuQuery(ruleSetsEndpoint, { page: 0, pageSize: 200 });
  const setResponse = sets.response;
  const setData = setResponse?.outcome === 'ok' ? setResponse.data : null;
  const chosen = pageParams('filter').join('\n');
  const specs = useMemo(() => {
    const options = new Set(setData?.rows.map(r => r.ruleSetKey) ?? []);
    // Dynamic options retain ids already chosen by the URL, using the shared codec.
    const parsed = parseFilterParams(chosen ? chosen.split('\n') : [], ruleFilterSpecs);
    if (parsed.ok) for (const filter of parsed.filters) if (filter.id === 'ruleSetKey' && (filter.op === 'in' || filter.op === 'notIn')) for (const id of filter.value) options.add(id);
    return { ...ruleFilterSpecs, support: { ...ruleFilterSpecs.support, options: SUPPORTS.map(value => ({ value, label: m.support[value][lang] })) }, ruleSetKey: { ...ruleFilterSpecs.ruleSetKey, options: [...options].map(value => ({ value, label: value })) } };
  }, [setData, chosen, lang]);
  const filters = useMemo(() => ({ key: 'filter', specs, labels: fieldLabels, validate }), [specs, fieldLabels]);
  const url = useTableUrlState(RULE_SORT_IDS, { filters });
  const columns = useMemo<PlatformColumn<RuleRow>[]>(() => [
    { id: 'ruleSetKey', header: 'RuleSet', size: 130, filter: specs.ruleSetKey, filterPinned: 1,
      ...(setResponse ? { filterOptionsAnswer: { response: setResponse, retry: sets.refetch } } : {}),
      cell: r => <Button type="button" variant="link" size="sm" title={r.ruleSetKey} aria-label={formatText(m.ruleSetHistoryOf(shortUuidsIn(r.ruleSetKey)), lang)} onClick={() => { onOpen(); setPage({ ruleSetKey: r.ruleSetKey, ruleKey: null }); }}>{shortUuidsIn(r.ruleSetKey)}</Button> },
    { id: 'ruleKey', header: 'Rule', size: 110, cell: r => <Button type="button" variant="link" size="sm" title={r.ruleKey} aria-label={formatText(m.viewDetailOf(shortUuidsIn(r.ruleKey)), lang)} onClick={() => { onOpen(); setPage({ ruleSetKey: r.ruleSetKey, ruleKey: r.ruleKey }); }}>{shortUuidsIn(r.ruleKey)}</Button> },
    { id: 'title', header: m.colShortName[lang], size: 180, cell: r => <span className="block truncate break-keep">{r.title}</span> },
    { id: 'support', header: m.colSupport[lang], size: COL_SIZE.support[lang], filter: specs.support, filterPinned: 2, cell: r => <SupportBadge value={r.support} /> },
    { id: 'scopeSummary', header: m.colScopeSummary[lang], size: COL_SIZE.scopeSummary[lang], sortable: false, cell: r => <ScopeText scope={r.scope} summary lang={lang} /> },
    { id: 'targetCount', header: m.colDeclaredTargets[lang], size: 250, filter: specs.targetCount, filterPinned: 4, filterLabel: m.field.targetText[lang], cell: r => r.firstTarget ? <span className="t-mono block truncate">{r.firstTarget.format} · {r.firstTarget.target}{r.targetCount > 1 ? m.moreTargets(r.targetCount - 1)[lang] : ''}</span> : m.noneDeclared[lang] },
    { id: 'requirementIdCount', header: m.colRequirementIdCount[lang], size: COL_SIZE.requirementIdCount[lang], align: 'right' },
    { id: 'revision', header: 'Revision', size: 110, cell: r => <IdLabel value={r.revision} /> },
  ], [specs, setResponse, sets.refetch, setPage, onOpen, lang]);
  const fields = useMemo<TableFilterField[]>(() => (['scope', 'requirementIds'] as const).map((id, i) => ({ id, label: FIELD_LABELS[id], spec: specs[id], pinned: id === 'requirementIds' ? 3 : false, order: i })), [specs]);
  const search = <CommittedSearch pageKey="q" placeholder={m.searchPlaceholder[lang]} />;
  if (url.invalid) return <TableUrlWarning search={search} sentences={url.sentences} recoverKeys={url.recoverKeys} cause={url.cause} />;
  return <>
    {setData && setData.total > 200 && <p className="text-xs text-text-secondary">{m.ruleSetLimit[lang]}</p>}
    <SnapshotTable<RuleRow> title={m.catalogTitle[lang]} ariaLabel={m.catalogTitle[lang]} columns={columns} getRowId={r => JSON.stringify([r.ruleSetKey, r.ruleKey])}
    preferenceKey="log-rules:v1" filterKey={JSON.stringify([q])} pageSize={50} urlState={url.urlState} filterFields={fields}
    activeRowId={activeRule?.ruleKey ? JSON.stringify([activeRule.ruleSetKey, activeRule.ruleKey]) : null}
    loadPage={async (query, signal) => {
      const response = await rules.fetch({ q, page: query.page, pageSize: query.pageSize, sorting: query.sorting, ...ruleRequestFilters(query.filters ?? []) }, signal);
      return response.outcome === 'ok' && response.data?.total === 0 ? { ...response, outcome: 'empty' as const } : response;
    }} search={search} emptyAction={<Button type="button" variant="secondary" size="toolbar" onClick={() => setPage({ q: null, filter: null, page: null })}>{m.clearFilters[lang]}</Button>} /></>;
}

import { useEffect, useId, useMemo, useState } from 'react';
import { X } from 'lucide-react';
import { PlatformLink, useI18n, useMenuFetch, useMenuQuery, usePlatform, usePlatformQuery, useRecentVisits } from '@ap/kernel';
import { PageKeyWarning, PlatformPage, usePageKeyRules } from '@ap/components';
import { Button, Callout, Checkbox, EmptyState, ListToolbar, ObjectRow, RadioGroup, RadioGroupItem, SearchInput, Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue, useImeEnterGuard } from '@ap/ui';
import type { ApiResponse } from '@ap/contracts';
import { isUuid, itemDetailEndpoint, modelProfileEndpoint, searchEndpoint, searchSuggestEndpoint, type ItemDetail, type ModelProfileData, type SearchDirection, type SearchKind, type SearchRelation } from '../../endpoints';
import { EventKeyPicker } from '../items/EventKeyPicker';
import { OwnerChip, StateBadges, TypeBadge } from '../items/ItemBadges';
import { searchMessages as s } from '../../messages';
import { parseSearchAddress, plainQuery, recentKnowledgeTargets, SEARCH_KEY_RULES, SEARCH_KIND_LABEL } from './searchModel';
import { SearchMore, SearchOutcome, SearchRows } from './SearchResults';
function useSuggestions(text: string) {
  const [debounced, setDebounced] = useState('');
  useEffect(() => { const timer = setTimeout(() => setDebounced(text.trim().slice(0, 200)), 200); return () => clearTimeout(timer); }, [text]);
  const query = useMenuQuery(searchSuggestEndpoint, { q: debounced }, text.trim() !== '' && debounced === text.trim());
  return query.response?.outcome === 'ok' ? query.response.data?.suggestions ?? [] : [];
}
function KindSelect({ value, onChange, compact = false }: { value: SearchKind; onChange: (kind: SearchKind) => void; compact?: boolean }) {
  const { tx } = useI18n();
  return <Select value={value} onValueChange={next => onChange(next as SearchKind)}><SelectTrigger density={compact ? 'compact' : 'default'} aria-label={tx(s.kind)}><SelectValue /></SelectTrigger>
    <SelectContent><SelectGroup>{Object.entries(SEARCH_KIND_LABEL).map(([kind, label]) => <SelectItem key={kind} value={kind}>{tx(label)}</SelectItem>)}</SelectGroup></SelectContent>
  </Select>;
}
function OrderSelector({ direction, kind, onSearch }: { direction: SearchDirection | null; kind: SearchKind; onSearch: (relation: SearchRelation, kind: SearchKind) => void }) {
  const { tx } = useI18n(), uid = useId();
  const [source, setSource] = useState(direction?.source ?? ''), [target, setTarget] = useState(direction?.target ?? '');
  const [predicate, setPredicate] = useState<'before' | 'after'>('before'), [chosenKind, setKind] = useState(kind);
  const [sourceQuery, setSourceQuery] = useState(''), [targetQuery, setTargetQuery] = useState('');
  const sourceOptions = useSuggestions(sourceQuery), targetOptions = useSuggestions(targetQuery);
  return <section aria-label={tx(s.orderSearch)} className="grid gap-2">
    <h2 className="text-sm font-medium">{tx(s.orderSearch)}</h2><p className="text-xs text-text-secondary">{tx(s.orderHelp)}</p>
    <form className="flex flex-wrap items-end gap-2" onSubmit={e => { e.preventDefault(); if (source.trim() && target.trim()) onSearch({ source: source.trim(), target: target.trim(), predicate }, chosenKind); }}>
      <div className="grid min-w-0 flex-1 gap-1"><label htmlFor={`${uid}-a`} className="text-xs text-text-secondary">Event A</label><EventKeyPicker id={`${uid}-a`} compact value={source} onChange={setSource} options={sourceOptions.filter(s => s.kind === 'eventKey').map(s => s.text)} onSearchChange={setSourceQuery} /></div>
      <RadioGroup appearance="segmented" aria-label={tx(s.order)} value={predicate} onValueChange={next => setPredicate(next === 'after' ? 'after' : 'before')}>
        <RadioGroupItem appearance="segmented" value="before">{tx(s.before)}</RadioGroupItem><RadioGroupItem appearance="segmented" value="after">{tx(s.after)}</RadioGroupItem>
      </RadioGroup>
      <div className="grid min-w-0 flex-1 gap-1"><label htmlFor={`${uid}-b`} className="text-xs text-text-secondary">Event B</label><EventKeyPicker id={`${uid}-b`} compact value={target} onChange={setTarget} options={targetOptions.filter(s => s.kind === 'eventKey').map(s => s.text)} onSearchChange={setTargetQuery} /></div>
      <div className="w-28"><KindSelect compact value={chosenKind} onChange={setKind} /></div>
      <Button type="submit" size="toolbar" variant="secondary" disabled={!source.trim() || !target.trim()}>{tx(s.searchOrder)}</Button>
    </form>
  </section>;
}

type RecentOverview = { items: ItemDetail[]; models: ModelProfileData[] };
function apiFailure(response: ApiResponse<unknown>): ApiResponse<RecentOverview> {
  return { ...response, data: null } as ApiResponse<RecentOverview>;
}
function RecentSections({ data, loading, failed }: { data: RecentOverview | null; loading: boolean; failed: boolean }) {
  const { tx } = useI18n(), { linkTo } = usePlatform();
  return <div className="grid gap-4">
    {loading && <p role="status" className="text-sm text-text-secondary">{tx(s.recentLoading)}</p>}
    {failed && <p role="alert" className="text-sm text-text-danger-label">{tx(s.recentFailed)}</p>}
    {data && data.items.length > 0 && <section aria-label={tx(s.recentItems)} className="overflow-clip rounded-md border border-border-subtle bg-surface-card">
      <ListToolbar title={tx(s.recentItems)} />
      {data.items.slice(0, 5).map(detail => <ObjectRow key={detail.item.id} density="default"
        title={<PlatformLink href={linkTo('log-knowledge-item', { params: { itemId: detail.item.id }, returnTo: true })} className="hover:underline">{detail.revision.title}</PlatformLink>}
        meta={<span className="t-mono">KI-{detail.item.itemNo}</span>}
        badges={<><OwnerChip owner={detail.item.owner} /><TypeBadge code={detail.revision.typeCode} /><StateBadges item={detail.item} /></>} />)}
    </section>}
    {data && data.models.length > 0 && <section aria-label={tx(s.frequentModels)} className="overflow-clip rounded-md border border-border-subtle bg-surface-card">
      <ListToolbar title={tx(s.frequentModels)} />
      {data.models.slice(0, 4).map(profile => <ObjectRow key={profile.model.id} density="default"
        title={<PlatformLink href={linkTo('log-knowledge-model', { params: { modelId: profile.model.id }, returnTo: true })} className="hover:underline">{profile.model.name}</PlatformLink>}
        meta={<span className="text-sm text-text-secondary"><span className="t-mono">{profile.model.code}</span> · {profile.model.vendor.name}</span>} />)}
    </section>}
  </div>;
}

/** Confirmed selector row (A), #1509. URL inputs and every read stay within the Kernel query lifecycle. */
export default function KnowledgeSearch() {
  const { tx } = useI18n(), uid = useId(), { pageParam, setPage, linkTo } = usePlatform();
  const q = pageParam('q') ?? '', relation = pageParam('relation'), kind = pageParam('kind'), opposite = pageParam('opposite');
  const keys = usePageKeyRules(SEARCH_KEY_RULES);
  const address = parseSearchAddress({ q, relation, kind, opposite });
  const visits = useRecentVisits();
  const targets = useMemo(() => recentKnowledgeTargets(visits), [visits]);
  const hasHistoryTargets = targets.items.length > 0 || targets.models.length > 0;
  const targetKey = JSON.stringify(targets);
  const itemRead = useMenuFetch(itemDetailEndpoint), modelRead = useMenuFetch(modelProfileEndpoint);
  const history = usePlatformQuery(async signal => {
    const itemResults = await Promise.all(targets.items.map(async target => ({ target, response: await itemRead.fetch({ itemId: target.id }, signal) })));
    const items = new Map<string, ItemDetail>();
    const modelRanks = new Map<string, { count: number; newestVisit: number }>();
    const addModelVisit = (modelId: string, visitIndex: number) => {
      if (!isUuid(modelId)) return;
      const rank = modelRanks.get(modelId);
      modelRanks.set(modelId, { count: (rank?.count ?? 0) + 1, newestVisit: Math.min(rank?.newestVisit ?? visitIndex, visitIndex) });
    };
    for (const { target, response } of itemResults) {
      if (response.outcome === 'forbidden' || response.outcome === 'ok' && response.data === null) continue;
      if (response.outcome !== 'ok' || !response.data) return apiFailure(response);
      items.set(target.id, response.data);
      for (const visitIndex of target.visitIndexes) addModelVisit(response.data.item.owner.modelId, visitIndex);
    }
    for (const visit of targets.models) addModelVisit(visit.id, visit.visitIndex);
    const rankedIds = [...modelRanks].sort(([, left], [, right]) => left.count === right.count ? left.newestVisit - right.newestVisit : right.count - left.count).map(([id]) => id);
    const profileResults = await Promise.all(rankedIds.map(async id => ({ id, response: await modelRead.fetch({ modelId: id }, signal) })));
    const profiles = new Map<string, ModelProfileData>();
    for (const { id, response } of profileResults) {
      if (response.outcome === 'forbidden' || response.outcome === 'ok' && response.data === null) continue;
      if (response.outcome !== 'ok' || !response.data) return apiFailure(response);
      profiles.set(id, response.data);
    }
    return { outcome: 'ok', data: {
      items: [...targets.items].flatMap(target => { const detail = items.get(target.id); return detail ? [detail] : []; }),
      models: rankedIds.flatMap(id => { const profile = profiles.get(id); return profile ? [profile] : []; }),
    }, assessments: [], trust: null, correlationId: 'recent-knowledge' } as ApiResponse<RecentOverview>;
  }, { pageInputs: targetKey, enabled: !address.active && !keys.invalid && hasHistoryTargets });
  const [draft, setDraft] = useState({ applied: q, text: q }), [filtersOpen, setFiltersOpen] = useState(false), [orderOpen, setOrderOpen] = useState(false);
  const ime = useImeEnterGuard();
  if (draft.applied !== q) setDraft({ applied: q, text: q });
  const query = useMenuQuery(searchEndpoint, address.params, address.active && !keys.invalid);
  const response = query.response, data = response?.outcome === 'ok' ? response.data : null;
  const interpretationKey = JSON.stringify([q, relation, kind]);
  const [interpretation, setInterpretation] = useState<{ key: string; direction: SearchDirection | null }>({ key: '', direction: null });
  if (data && (interpretation.key !== interpretationKey || JSON.stringify(interpretation.direction) !== JSON.stringify(data.interpretation.direction))) {
    setInterpretation({ key: interpretationKey, direction: data.interpretation.direction });
  }
  // Interpretation is derived only from submitted text, not from protected result data. Keep its toggle mounted while the opposite read loads.
  const direction = data?.interpretation.direction ?? (interpretation.key === interpretationKey ? interpretation.direction : null);
  const suggestions = useSuggestions(draft.text === q ? '' : draft.text);
  const commit = (text = draft.text) => {
    if (text.trim().length > 200) return;
    if (text.trim() === q && !relation && !opposite) query.refetch();
    else setPage({ q: text.trim() || null, relation: null, opposite: null });
  };
  const clearDirection = () => setPage({ q: plainQuery(q) || null, relation: null, opposite: null });
  const reset = () => setPage({ q: plainQuery(q) || null, relation: null, kind: null, opposite: null });
  const resultTitle = data?.items.length ? tx(s.resultsTitle(Boolean(data.hasMore))) : undefined;
  const lag = data?.indexLag.lagSeconds !== null && data?.indexLag.lagSeconds !== undefined;
  return <PlatformPage description={tx(s.description)}>
    <div className="flex flex-col gap-3 break-keep">
      {data?.indexLag.backfill.state === 'running' && <Callout tone="blue" title={tx(s.indexing(data.indexLag.backfill.percent))}>{tx(s.indexNote)}</Callout>}
      <form className="flex items-center gap-2" onSubmit={event => { event.preventDefault(); commit(); }} onCompositionStart={ime.onCompositionStart} onCompositionEnd={ime.onCompositionEnd} onKeyDown={event => {
        if (ime.isComposingEnter(event)) { event.preventDefault(); return; }
        if (event.key === 'Enter' && event.target instanceof HTMLInputElement && event.target.type === 'search') { event.preventDefault(); commit(); }
      }}><SearchInput size="toolbar" className="min-w-0 flex-1" aria-label={tx(s.queryLabel)}
        placeholder={tx(s.queryPlaceholder)} clearLabel={tx(s.clearQuery)}
        value={draft.text} onValueChange={text => setDraft({ applied: q, text })} />
        <Button type="submit" variant="secondary" size="toolbar" disabled={draft.text.trim().length > 200}>{tx(s.search)}</Button></form>
      {draft.text.length > 200 && <p role="alert" className="text-xs text-text-danger-label">{tx(s.queryTooLong)}</p>}
      {suggestions.length > 0 && <div aria-label={tx(s.suggestions)} className="flex flex-wrap items-center gap-2">{suggestions.map(hit => <Button type="button" variant="secondary" size="toolbar" key={`${hit.kind}:${hit.text}`} aria-label={tx(s.suggestion(hit.text))} onClick={() => commit(hit.text)}>{hit.text}</Button>)}</div>}
      <Button type="button" variant="secondary" size="toolbar" aria-expanded={orderOpen} aria-controls={`${uid}-order-search`} onClick={() => setOrderOpen(open => !open)}>{tx(s.orderSearch)}</Button>
      <div id={`${uid}-order-search`} hidden={!orderOpen}>{orderOpen && <OrderSelector key={JSON.stringify([direction, kind])} direction={direction} kind={address.params.kind ?? 'all'} onSearch={(next, nextKind) => {
        if (relation === JSON.stringify(next) && kind === nextKind && !opposite) query.refetch();
        else setPage({ relation: JSON.stringify(next), kind: nextKind, opposite: null });
      }} />}</div>
      {direction && <div className="flex flex-wrap items-center gap-2"><span className="inline-flex min-w-0 items-center gap-1 rounded bg-accent-primary-soft px-2 text-xs text-accent-primary">
        <span className="py-1">{tx(s.interpreted)} <span className="break-all">{direction.source} → {direction.target}</span> ({tx(SEARCH_KIND_LABEL[direction.kind])})</span>
        <Button type="button" variant="ghost" size="icon-xs" aria-label={tx(s.turnOffDirection)} onClick={clearDirection}><X className="size-3" aria-hidden /></Button>
        </span><Button type="button" variant="link" size="sm" onClick={reset}>{tx(s.resetFilters)}</Button></div>}
      {keys.invalid ? <PageKeyWarning sentences={keys.sentences} onRecover={keys.recover} /> : !address.active ? <>
        <RecentSections data={history.response?.outcome === 'ok' ? history.response.data : null} loading={hasHistoryTargets && history.status === 'loading'} failed={hasHistoryTargets && history.response !== null && history.response.outcome !== 'ok'} />
        <section aria-label={tx(s.modelBrowser)} className="rounded-md border border-border-subtle bg-surface-card p-4">
          <p className="text-sm text-text-secondary">{tx(s.browseByModel)}</p>
          <Button asChild variant="link" size="sm"><PlatformLink href={linkTo('log-knowledge-models')}>{tx(s.modelBrowser)}</PlatformLink></Button>
        </section>
      </> : <>
      <section aria-label={tx(s.results)} aria-busy={query.status === 'loading' || query.status === 'refreshing'} className="overflow-clip rounded-md border border-border-subtle bg-surface-card">
        <ListToolbar title={resultTitle} action={<div className="flex flex-wrap items-center gap-3">
          {data?.capped && <span className="text-xs text-text-secondary">{tx(s.manyMatches)}</span>}
          <Button type="button" variant="secondary" size="toolbar" aria-expanded={filtersOpen} aria-controls={`${uid}-filters`} onClick={() => setFiltersOpen(open => !open)}>{tx(s.filters)}</Button>
          {direction && <label className="flex items-center gap-2 text-xs text-text-secondary"><Checkbox checked={address.params.includeOpposite === true} onCheckedChange={checked => setPage({ opposite: checked === true ? 'true' : null })} />{tx(s.includeOpposite)}</label>}
        </div>} />
        {filtersOpen && <div id={`${uid}-filters`} className="flex flex-wrap items-end gap-3 border-b border-border-subtle p-3"><div className="w-28"><KindSelect compact value={address.params.kind ?? 'all'} onChange={next => setPage({ kind: next })} /></div>{!direction && <Button type="button" size="sm" variant="link" onClick={reset}>{tx(s.resetFilters)}</Button>}</div>}
        {!response ? <p role="status" className="p-6 text-center text-sm text-text-secondary">{tx(s.searching)}</p>
          : <SearchOutcome response={response} onRetry={query.refetch} emptyText={tx(s.noMatch)}>{result =>
            !result?.items.length ? <EmptyState size="sm" title={tx(s.noMatch)} body={tx(s.noMatchBody)} />
              : <><SearchRows items={result.items} lag={lag} />{query.status === 'done' && <SearchMore key={JSON.stringify([address.params, query.completedAt])} params={address.params} data={result} restart={query.refetch} />}</>
          }</SearchOutcome>}
      </section>
      {direction && address.params.includeOpposite && data?.opposite && <section aria-label={tx(s.opposite)} className="overflow-clip rounded-md border border-border-subtle bg-surface-card">
        <ListToolbar title={tx(s.opposite)} />
        <p className="px-5 py-3 text-xs text-text-secondary">{tx(s.oppositeNote)}</p>
        {data.opposite.length > 0 ? <SearchRows items={data.opposite} lag={lag} /> : <EmptyState size="sm" title={tx(s.noOpposite)} />}
        {data.oppositeHasMore && <p className="px-5 py-3 text-xs text-text-secondary">{tx(s.oppositeMore)}</p>}
      </section>}
      </>}
    </div>
  </PlatformPage>;
}

import { useEffect, useId, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { formatNumber } from '@ap/contracts';
import { useI18n, useMessages } from '@ap/kernel';
import { Button, Checkbox, Dialog, DialogContent, DialogDescription, DialogTitle, Input, Label, SkeletonRows, StatusBadge, cn } from '@ap/ui';
import { SegmentedRadio } from '../RadioGroup';
import { COMPONENTS_MESSAGES } from '../messages';
import { buildFacetedSetIndex, evaluateFacetedSet, facetUniverse, facetValues, normalizeFacetedRule, outsideFixedIds, requiredRulePicks, rulePicks, sameFacetedRule, type FacetedSetFacet, type FacetedSetItem, type FacetedSetValue } from './facetedSet';
import { itemAt } from '../itemAt';

export interface FacetedSetDialogProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  title: string;
  facets: readonly FacetedSetFacet[];
  /** Complete, authorized dataset; stable identity avoids rebuilding the index. IDs must be unique. */
  items: readonly FacetedSetItem[];
  /** Snapshot used on each open. To replace an open editing session, remount with a caller session key. */
  value: FacetedSetValue;
  onApply(next: FacetedSetValue): void;
  /** Hide fixed-ID selection for callers that apply rules only. Defaults to true. */
  allowFixed?: boolean;
  /**
   * Opt-in (default false), with `allowFixed`: a tri-state «select all found» checkbox in the result header and a «clear
   * found» action. Both act on the whole queried result set, not the rendered rows, and turn it into fixed IDs (ADR-0164:
   * checking rows makes a fixed selection; applying without checks keeps the rule). Fixed IDs outside the result stay.
   * Blocked while the result is stale or loading, so an old result is never selected in bulk.
   */
  selectAllResults?: boolean;
  /** In direct mode the results and Apply follow the settled draft without a separate Query action. */
  applyMode?: 'manual' | 'direct';
  /** Open this facet first when present; otherwise expand the facets in the initial value. */
  initialFacet?: string;
  /** Caller settings staged alongside the current rule, above the footer. Can block Apply while invalid. */
  settingsSlot?(props: { value: FacetedSetValue; ready: boolean }): { content: ReactNode; applyDisabled?: boolean };
  resultColumns?: readonly string[];
  valueLabel?(facetId: string, value: string): string;
  itemKindLabel?: string;
  formatCount?(n: number): string;
  status?: 'loading' | 'error' | 'ready';
  onRetry?(): void;
  /** One caller line under the description, e.g. what the counts are based on. */
  note?: string;
  /** Caller reason shown under the generic error text while `status` is `error`. */
  errorDetail?: string;
  save?: {
    shareOptions: readonly { value: string; label: string }[];
    defaultShare: string;
    author?: string;
    onSave(input: { name: string; share: string; value: FacetedSetValue }): Promise<void>;
  };
  /** Optional footer UI for caller-owned actions such as saving a custom target group. Takes precedence over `save` when both are given. */
  saveSlot?: (props: { value: FacetedSetValue; ready: boolean; invalid: boolean; onSaved(selection: { facetId: string; value: string }): void }) => ReactNode;
}
const SETTLE_RESULTS_MS = 120;
const UNKNOWN_ROW_COUNT = -1;
const ROW_HEIGHT = 36;
const INITIAL_RESULT_HEIGHT = 360;
const INITIAL_RESULT_WIDTH = 1100;
const SEARCH_PAGE_SIZE = 30;
const identityLabel = (_facet: string, value: string) => value;
const plainCount = (count: number) => String(count);
const EMPTY_PICKS: ReadonlySet<string> = new Set();
type SaveState = 'closed' | 'editing' | 'pending' | 'error' | 'saved';
type Index = ReturnType<typeof buildFacetedSetIndex>;
type RuleDraft = {
  rule: FacetedSetValue['rule'];
  /** Facets edited as a set can still treat the complete value list as All. */
  allValuesFacets: ReadonlySet<string>;
};

function normalizeDraft(index: Index, draft: RuleDraft) {
  return normalizeFacetedRule(index, draft.rule, draft.allValuesFacets);
}

function facetCheckedState(rule: FacetedSetValue['rule'], facet: string, defaultSelection: 'all' | 'none', universeSize: number): boolean | 'indeterminate' {
  if (!Object.hasOwn(rule, facet)) return defaultSelection === 'all';
  const picks = requiredRulePicks(rule, facet);
  if (!picks.length) return false;
  return picks.length === universeSize ? true : 'indeterminate';
}

export function FacetedSetDialog(props: FacetedSetDialogProps) {
  const index = useMemo(() => buildFacetedSetIndex(props.items, props.facets), [props.items, props.facets]);
  return <Dialog open={props.open} onOpenChange={props.onOpenChange}>
    {props.open && <FacetedSetBody {...props} index={index} />}
  </Dialog>;
}

function FacetedSetBody({ index, title, facets, value, onApply, onOpenChange, allowFixed = true, selectAllResults = false, applyMode = 'manual', initialFacet, resultColumns, valueLabel = identityLabel,
  itemKindLabel, formatCount = plainCount, status = 'ready', onRetry, note, errorDetail, save, saveSlot, settingsSlot }: FacetedSetDialogProps & { index: Index }) {
  const m = useMessages(COMPONENTS_MESSAGES);
  const { t, lang } = useI18n();
  const direct = applyMode === 'direct';
  const id = useId();
  const [draft, setDraft] = useState<{ selection: RuleDraft; fixed: FacetedSetValue['fixed'] }>(() => ({
    selection: {
      rule: Object.fromEntries(Object.entries(value.rule).map(([facet, picks]) => [facet, [...new Set(picks)]])),
      allValuesFacets: new Set(),
    },
    fixed: allowFixed && value.fixed?.length ? [...new Set(value.fixed)] : null,
  }));
  const rule = useMemo(() => normalizeDraft(index, draft.selection), [index, draft.selection]);
  const current = useMemo(() => ({ rule, fixed: allowFixed ? draft.fixed : null }), [rule, allowFixed, draft.fixed]);
  const [queriedDraft, setQueriedDraft] = useState(draft.selection);
  const queriedRule = useMemo(() => normalizeDraft(index, queriedDraft), [index, queriedDraft]);
  const stale = !sameFacetedRule(rule, queriedRule);
  const ready = status === 'ready';
  const awaitingCount = direct && (!ready || stale);
  const [expanded, setExpanded] = useState(() => new Set(initialFacet && facets.some(facet => facet.id === initialFacet)
    ? [initialFacet] : Object.keys(value.rule).filter(key => {
      const picks = value.rule[key];
      if (picks === undefined) throw new TypeError('Missing facet picks');
      return picks.length;
    })));
  useEffect(() => {
    if (!direct || !stale || status !== 'ready') return;
    const timer = setTimeout(() => {
      setQueriedDraft({ rule, allValuesFacets: draft.selection.allValuesFacets });
      setTargetId(null);
      if (scroll.current) scroll.current.scrollTop = 0;
    }, SETTLE_RESULTS_MS);
    return () => clearTimeout(timer);
  }, [direct, stale, status, rule, draft.selection.allValuesFacets]);
  const [search, setSearch] = useState('');
  const [searchLimit, setSearchLimit] = useState(SEARCH_PAGE_SIZE);
  const [targetId, setTargetId] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<SaveState>('closed');
  const [name, setName] = useState('');
  const [share, setShare] = useState(save?.defaultShare ?? '');
  const applyStarted = useRef(false);
  const saveStarted = useRef(false);
  const scroll = useRef<HTMLDivElement>(null);
  const rows = useRef(new Map<string, HTMLDivElement>());
  const evaluation = useMemo(() => evaluateFacetedSet(index, rule), [index, rule]);
  const queried = useMemo(() => evaluateFacetedSet(index, queriedRule), [index, queriedRule]);
  const fixed = useMemo(() => new Set(current.fixed ?? []), [current.fixed]);
  const outside = useMemo(() => outsideFixedIds(index, queried.matches, current.fixed ?? []), [index, queried.matches, current.fixed]);
  const columns = (resultColumns ?? facets.slice(0, 4).map(facet => facet.id)).map(key => facets.find(facet => facet.id === key)).filter((facet): facet is FacetedSetFacet => !!facet);
  const virtual = useVirtualizer({
    count: queried.matches.length, getScrollElement: () => scroll.current, estimateSize: () => ROW_HEIGHT,
    getItemKey: position => itemAt(index.items, itemAt(queried.matches, position)).id,
    overscan: 5, initialRect: { height: INITIAL_RESULT_HEIGHT, width: INITIAL_RESULT_WIDTH },
  });
  const visibleRows = virtual.getVirtualItems();
  useEffect(() => {
    if (!targetId) return;
    const node = rows.current.get(targetId);
    if (node) { node.focus({ preventScroll: true }); setTargetId(null); }
  }, [targetId, visibleRows]);
  const count = current.fixed ? current.fixed.length : evaluation.matches.length;
  // One Set per facet so each option's checked state is O(1), even with thousands of picks (review C1).
  const draftRule = draft.selection.rule;
  const universes = useMemo(() => new Map(facets.map(facet => [facet.id, facetUniverse(index, draftRule, facet.id)])), [index, facets, draftRule]);
  const pickedSets = useMemo(() => new Map(facets.map(facet => [facet.id, new Set(Object.hasOwn(rule, facet.id) ? rulePicks(rule, facet.id) : facet.defaultSelection === 'none' ? [] : universes.get(facet.id))])), [facets, rule, universes]);
  const invalidRule = Object.values(rule).some(picks => !picks.length);
  const mode = current.fixed ? m('fsFixed', { count: formatCount(count) }) : m('fsRule', { count: formatCount(count) });
  const applyLabel = current.fixed ? m('fsApplyFixed', { count: formatCount(count) }) : m('fsApplyRule', { count: formatCount(count) });
  const pending = saveState === 'pending';
  const setPicks = (previous: RuleDraft, facet: string, picks: readonly string[]): RuleDraft => {
    const next = { rule: { ...previous.rule, [facet]: picks }, allValuesFacets: new Set([...previous.allValuesFacets, facet]) };
    return { ...next, rule: normalizeDraft(index, next) };
  };
  const changePick = (facet: string, pick: string) => {
    setDraft(previous => {
      const { rule } = previous.selection;
      const facetDefinition = facets.find(item => item.id === facet);
      const picks = Object.hasOwn(rule, facet) ? requiredRulePicks(rule, facet) : facetDefinition?.defaultSelection === 'none' ? [] : facetUniverse(index, rule, facet);
      const next = picks.includes(pick) ? picks.filter(value => value !== pick) : [...picks, pick];
      return { ...previous, selection: setPicks(previous.selection, facet, next) };
    });
  };
  const addPick = (facet: string, pick: string) => {
    setDraft(previous => ({ ...previous, selection: setPicks(previous.selection, facet, [...requiredRulePicks(previous.selection.rule, facet), pick]) }));
    setExpanded(previous => new Set([...previous, facet])); setSearch('');
  };
  const onlyPick = (facet: string, pick: string) => setDraft(previous => {
    const allValuesFacets = new Set(previous.selection.allValuesFacets);
    allValuesFacets.delete(facet);
    return { ...previous, selection: { rule: { ...previous.selection.rule, [facet]: [pick] }, allValuesFacets } };
  });
  const toggleAll = (facet: string) => setDraft(previous => {
    const allValuesFacets = new Set([...previous.selection.allValuesFacets, facet]);
    const rule = { ...normalizeFacetedRule(index, previous.selection.rule, allValuesFacets) };
    const facetDefinition = facets.find(item => item.id === facet);
    if (facetDefinition?.defaultSelection === 'none') {
      const universe = facetUniverse(index, previous.selection.rule, facet);
      const current = Object.hasOwn(rule, facet) ? requiredRulePicks(rule, facet) : [];
      if (current.length !== universe.length) return { ...previous, selection: { rule: { ...rule, [facet]: universe }, allValuesFacets } };
    } else if (!Object.hasOwn(rule, facet)) {
      return { ...previous, selection: { rule: { ...rule, [facet]: [] }, allValuesFacets } };
    }
    delete rule[facet];
    return { ...previous, selection: { rule, allValuesFacets } };
  });
  const toggleItem = (item: string) => setDraft(previous => {
    const next = new Set(previous.fixed ?? []);
    if (next.has(item)) next.delete(item); else next.add(item);
    return { ...previous, fixed: next.size ? [...next] : null };
  });
  const clear = () => { setDraft({ selection: { rule: {}, allValuesFacets: new Set() }, fixed: null }); setSearch(''); };
  // «Select all found» works on the whole queried result, never on the rows the virtualizer happens to render.
  const resultIds = useMemo(() => queried.matches.map(position => itemAt(index.items, position).id), [index, queried.matches]);
  const selectedInResults = useMemo(() => resultIds.reduce((total, item) => total + (fixed.has(item) ? 1 : 0), 0), [resultIds, fixed]);
  const bulk = allowFixed && selectAllResults;
  const bulkBlocked = status !== 'ready' || stale;
  const resultsChecked = selectedInResults === 0 ? false : selectedInResults === resultIds.length ? true : 'indeterminate';
  const setResults = (select: 'toggle' | 'clear') => {
    if (bulkBlocked) return;
    setDraft(previous => {
      const next = new Set(previous.fixed ?? []);
      const add = select === 'toggle' && resultIds.some(item => !next.has(item));
      for (const item of resultIds) if (add) next.add(item); else next.delete(item);
      return { ...previous, fixed: next.size ? [...next] : null };
    });
  };
  const query = search.trim().toLocaleLowerCase();
  const suggestions = useMemo(() => {
    if (!query || !ready) return [];
    const values: { key: string; label: string; facet?: string; value: string }[] = [];
    for (const facet of facets) {
      for (const [pick, amount] of evaluation.counts.get(facet.id) ?? []) {
        const label = valueLabel(facet.id, pick);
        if (`${facet.label} ${label}`.toLocaleLowerCase().includes(query)) values.push({
          key: JSON.stringify([facet.id, pick]), facet: facet.id, value: pick,
          label: m('fsValueSuggestion', { facet: facet.label, value: label, count: formatCount(amount) }),
        });
      }
    }
    if (awaitingCount) return values;
    for (const itemIndex of queried.matches) {
      const item = itemAt(index.items, itemIndex);
      if (item.id.toLocaleLowerCase().includes(query)) values.push({ key: JSON.stringify([item.id]), value: item.id,
        label: m('fsItemSuggestion', { kind: itemKindLabel ?? m('fsItem'), id: item.id }) });
    }
    return values;
  }, [query, ready, facets, evaluation.counts, awaitingCount, queried.matches, index, valueLabel, formatCount, itemKindLabel, m]);
  const onSaved = (selection: { facetId: string; value: string }) => {
    const { facetId, value } = selection;
    const appendSaved = (previous: RuleDraft) => ({
      rule: { ...previous.rule, [facetId]: [...new Set([...requiredRulePicks(previous.rule, facetId), value])] },
      allValuesFacets: new Set([...previous.allValuesFacets, facetId]),
    });
    setDraft(previous => ({ ...previous, selection: appendSaved(previous.selection) }));
    setQueriedDraft(appendSaved);
    setExpanded(previous => new Set([...previous, facetId]));
  };
  const submitSave = async () => {
    if (!save || !name.trim() || !save.shareOptions.some(option => option.value === share) || saveStarted.current || status !== 'ready' || invalidRule) return;
    saveStarted.current = true; setSaveState('pending');
    try {
      await save.onSave({ name: name.trim(), share, value: current });
      setSaveState('saved');
    } catch {
      // The caller owns transport details; keep the full draft and show a localized retryable failure.
      setSaveState('error');
    } finally { saveStarted.current = false; }
  };
  const applyLoading = awaitingCount && status !== 'error';
  const showApplyCount = ready && !awaitingCount;
  const [settledApplyLabel, setSettledApplyLabel] = useState<string | null>(() => (showApplyCount ? applyLabel : null));
  if (showApplyCount && settledApplyLabel !== applyLabel) {
    setSettledApplyLabel(applyLabel);
  }
  let applyContent: ReactNode = m('fsApply');
  if (showApplyCount) {
    applyContent = applyLabel;
  } else if (applyLoading && settledApplyLabel) {
    applyContent = (
      <span className="inline-grid place-items-center">
        <span className="col-start-1 row-start-1">{m('fsApply')}</span>
        <span aria-hidden="true" className="col-start-1 row-start-1 opacity-0">{settledApplyLabel}</span>
      </span>
    );
  }
  const settings = settingsSlot?.({ value: current, ready });
  const applyDisabled = !ready || pending || invalidRule || settings?.applyDisabled;
  const facetButtons = facets.map((facet, position) => {
    const open = expanded.has(facet.id);
    const picks = requiredRulePicks(rule, facet.id);
    let first: string | null = null;
    for (const pick of picks) {
      first = valueLabel(facet.id, pick);
      break;
    }
    const count = Object.hasOwn(rule, facet.id) ? picks.length : (universes.get(facet.id)?.length ?? 0);
    let caption = ready ? m('fsFacetCount', { count }) : '—';
    if (first !== null) caption = picks.length === 1 ? first : m('fsFacetMore', { first, count: picks.length - 1 });
    return <li key={facet.id} className="grid min-w-0 max-w-full gap-1">
      <Button variant="secondary" size="toolbar" className="min-w-0 justify-start" aria-expanded={open} id={`${id}-facet-trigger-${position}`} aria-controls={`${id}-facet-${position}`} onClick={() => setExpanded(previous => {
        const next = new Set(previous);
        if (next.has(facet.id)) next.delete(facet.id); else next.add(facet.id);
        return next;
      })}><span aria-hidden>{open ? '−' : '+'}</span>{facet.label}<span className="truncate text-text-secondary" title={caption}>{caption}</span></Button>
    </li>;
  });
  return <DialogContent closeLabel={direct ? t('close') : m('fsCancel')} aria-describedby={`${id}-description`}
    onEscapeKeyDown={direct ? event => {
      const facet = [...expanded].at(-1);
      if (!facet) return;
      event.preventDefault();
      setExpanded(previous => new Set([...previous].filter(key => key !== facet)));
      document.getElementById(`${id}-facet-trigger-${facets.findIndex(item => item.id === facet)}`)?.focus();
    } : undefined}
    className="flex h-196 max-h-screen w-full max-w-6xl flex-col gap-3 overflow-hidden">
    <DialogTitle>{title}</DialogTitle>
    <DialogDescription id={`${id}-description`}>
      {m('fsDescription')}
      <span className="block">{m('fsFacetNameHint')}</span>
    </DialogDescription>
    {note && <p className="shrink-0 text-sm text-text-secondary">{note}</p>}
    {invalidRule && <p id={`${id}-invalid`} className="shrink-0 text-sm text-text-danger-label">{m('fsPickRequired')}</p>}
    <fieldset disabled={!ready || pending} className="min-h-0 min-w-0 flex flex-1 flex-col gap-3">
      <Label htmlFor={`${id}-search`}>{m('fsSearch')}</Label>
      <Input className="shrink-0" id={`${id}-search`} value={search} onChange={event => { setSearch(event.target.value); setSearchLimit(SEARCH_PAGE_SIZE); }} />
      {query && ready && (!awaitingCount || suggestions.length > 0) && <div role="group" aria-label={m('fsSuggestions')} className="max-h-40 shrink-0 overflow-auto rounded-md border border-border-subtle p-2">
        {!awaitingCount && <p className="text-xs text-text-secondary">{m('fsSuggestionCount', { count: formatNumber(suggestions.length, lang) })}</p>}
        {suggestions.slice(0, searchLimit).map(suggestion => <Button key={suggestion.key} variant="ghost" className="w-full justify-start" onClick={() => {
          if (suggestion.facet !== undefined) addPick(suggestion.facet, suggestion.value);
          else {
            const position = queried.matches.findIndex(item => itemAt(index.items, item).id === suggestion.value);
            if (position >= 0) { virtual.scrollToIndex(position, { align: 'center' }); setTargetId(suggestion.value); }
            setSearch('');
          }
        }}>{suggestion.label}</Button>)}
        {suggestions.length > searchLimit && <Button variant="secondary" onClick={() => setSearchLimit(previous => previous + SEARCH_PAGE_SIZE)}>{m('fsMoreSuggestions', { count: formatNumber(suggestions.length - searchLimit, lang) })}</Button>}
      </div>}
      <ul className="flex max-h-36 shrink-0 list-none flex-wrap items-start gap-2 overflow-auto" aria-label={m('fsFacets')}>
        {facetButtons}
      </ul>
      {ready && <div className="flex shrink-0 gap-3 overflow-x-auto">
        {facets.map((facet, position) => { if (!expanded.has(facet.id)) return null; const picked = pickedSets.get(facet.id) ?? EMPTY_PICKS; return <div key={facet.id} id={`${id}-facet-${position}`} role="group" aria-label={facet.label} className="max-h-48 w-80 shrink-0 overflow-y-auto rounded-md border border-border-subtle p-3">
          <label className="flex items-center gap-2 border-b border-border-subtle pb-2 text-sm">
            <Checkbox aria-label={m('fsAll')} checked={facetCheckedState(rule, facet.id, facet.defaultSelection ?? 'all', universes.get(facet.id)?.length ?? 0)} onCheckedChange={() => toggleAll(facet.id)} />{m('fsAll')}
          </label>
          {(universes.get(facet.id) ?? []).map(pick => {
            const amount = evaluation.counts.get(facet.id)?.get(pick) ?? 0;
            const label = valueLabel(facet.id, pick);
            return <div key={pick} className={cn('flex items-center gap-2 py-1 text-sm', amount === 0 && 'text-text-muted')}>
              <Checkbox aria-label={label} className="relative before:absolute before:-inset-1"
                checked={picked.has(pick)} onCheckedChange={() => changePick(facet.id, pick)} />
              <Button type="button" variant="link" size="sm" aria-label={m('fsOnlyValue', { value: label })}
                className="h-auto min-h-8 min-w-0 flex-1 justify-start text-left whitespace-normal wrap-anywhere"
                onClick={() => onlyPick(facet.id, pick)}>
                <span className={amount === 0 ? 'text-text-muted' : undefined}>{label}</span>
              </Button>
              <span className="w-16 shrink-0 text-right tabular-nums">{formatCount(amount)}</span>
            </div>;
          })}
        </div>; })}
      </div>}
      {ready && <>
        <div className="flex shrink-0 items-center gap-3" role="status">
          <StatusBadge tone="neutral">{awaitingCount ? m('fsUpdating') : mode}</StatusBadge>
          <span aria-hidden={awaitingCount || undefined} className={awaitingCount ? 'invisible' : undefined}>{m('fsResults', { count: formatCount(queried.matches.length) })}</span>
          {bulk && <Button variant="ghost" size="sm" disabled={bulkBlocked || selectedInResults === 0} onClick={() => setResults('clear')}>{m('fsClearResults', { kind: itemKindLabel ?? m('fsItem') })}</Button>}
          {!direct && <Button variant="secondary" disabled={!stale} onClick={() => { setQueriedDraft({ rule, allValuesFacets: draft.selection.allValuesFacets }); setTargetId(null); virtual.scrollToOffset(0); }}>{m('fsQuery')}</Button>}
        </div>
        {bulk && <p className="shrink-0 text-sm text-text-secondary">{m('fsSelectAllHint')}</p>}
        {stale && <p id={`${id}-stale`} aria-live="polite" className="shrink-0 text-sm text-text-secondary">{m(direct ? 'fsUpdating' : 'fsStale')}</p>}
        {allowFixed && !awaitingCount && outside.length > 0 && <div className="max-h-24 shrink-0 overflow-auto rounded-md border border-border-subtle p-2">
          <p>{m('fsOutside', { count: formatCount(outside.length) })}</p>
          {outside.map(item => <label key={item} className="mr-4 inline-flex items-center gap-2"><Checkbox checked aria-label={m('fsOutsideItem', { id: item })} onCheckedChange={() => toggleItem(item)} />{item}</label>)}
        </div>}
      </>}
      {status === 'loading' && <div role="status" aria-label={m('fsLoading')} className="flex-1 space-y-3"><SkeletonRows count={5} size="regular" /></div>}
      {status === 'error' && <div role="alert" className="flex flex-1 flex-col items-start gap-3"><p>{m('fsError')}</p>{errorDetail && <p className="text-sm text-text-secondary">{errorDetail}</p>}</div>}
      {ready && <div role="table" aria-label={m('fsResultTable')} aria-describedby={stale ? `${id}-stale` : undefined} data-stale={stale} aria-rowcount={awaitingCount ? UNKNOWN_ROW_COUNT : queried.matches.length + 1} aria-colcount={columns.length + (allowFixed ? 2 : 1)} className={cn('flex min-h-0 flex-1 flex-col overflow-hidden rounded-md border border-border-subtle', stale && 'text-text-muted')}>
        <div role="row" aria-rowindex={1} className="flex shrink-0 items-center border-b border-border-subtle bg-surface-sunken text-sm font-semibold h-9">
          {allowFixed && <span role="columnheader" className="w-12 shrink-0 px-3">{bulk
            ? <Checkbox checked={resultsChecked} disabled={bulkBlocked || resultIds.length === 0} onCheckedChange={() => setResults('toggle')}
              aria-label={awaitingCount
                ? m('fsSelectAllResultsWithoutCount', { kind: itemKindLabel ?? m('fsItem') })
                : m('fsSelectAllResults', { kind: itemKindLabel ?? m('fsItem'), count: formatCount(resultIds.length) })} />
            : m('fsSelect')}</span>}<span role="columnheader" className="min-w-0 flex-1 px-3">{m('fsId')}</span>
          {columns.map(column => <span key={column.id} role="columnheader" className="min-w-0 flex-1 px-3">{column.label}</span>)}
        </div>
        <div ref={scroll} data-faceted-results className="min-h-0 flex-1 overflow-auto">
          {!awaitingCount && queried.matches.length === 0 && <div className="flex h-full flex-col items-center justify-center gap-3 p-4"><p>{m('fsEmpty')}</p><Button variant="secondary" onClick={clear}>{m('fsClear')}</Button></div>}
          <div className="relative w-full h-(--fs-total-height)" style={{ '--fs-total-height': `${virtual.getTotalSize()}px` } as CSSProperties}>
            {visibleRows.map(row => {
              const item = itemAt(index.items, itemAt(queried.matches, row.index));
              return <div key={item.id} ref={node => { if (node) rows.current.set(item.id, node); else rows.current.delete(item.id); }} role="row" aria-rowindex={row.index + 2} tabIndex={-1}
                aria-label={item.id} className="absolute left-0 top-0 flex w-full h-(--fs-row-height) translate-y-(--fs-row-offset) items-center border-b border-border-subtle text-sm focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring"
                style={{ '--fs-row-height': `${row.size}px`, '--fs-row-offset': `${row.start}px` } as CSSProperties}>
                {allowFixed && <span role="cell" className="w-12 shrink-0 px-3"><Checkbox checked={fixed.has(item.id)} aria-label={m('fsSelectItem', { id: item.id })} onCheckedChange={() => toggleItem(item.id)} /></span>}
                <span role="cell" className="min-w-0 flex-1 truncate px-3" title={item.id}>{item.id}</span>
                {columns.map(column => { const text = facetValues(item.facets[column.id]).map(pick => valueLabel(column.id, pick)).join(', '); return <span key={column.id} role="cell" className="min-w-0 flex-1 truncate px-3" title={text}>{text}</span>; })}
              </div>;
            })}
          </div>
        </div>
      </div>}
    </fieldset>
    {status === 'error' && onRetry && <Button variant="secondary" onClick={onRetry}>{m('fsRetry')}</Button>}
    {!saveSlot && save && saveState !== 'closed' && <form aria-busy={pending} className="shrink-0 space-y-2 rounded-md border border-border-subtle p-3" onSubmit={event => { event.preventDefault(); void submitSave(); }}>
      <p>{ready ? mode : m('fsUnavailable')}</p>
      <fieldset disabled={pending || !ready} className="flex flex-wrap items-end gap-3">
        <div className="space-y-1"><Label htmlFor={`${id}-name`}>{m('fsName')}</Label><Input id={`${id}-name`} value={name} onChange={event => setName(event.target.value)} required /></div>
        <SegmentedRadio label={m('fsShare')} value={share} onChange={setShare} options={save.shareOptions} />
        {save.author && <p>{m('fsAuthor', { author: save.author })}</p>}
        <Button type="submit" aria-describedby={invalidRule ? `${id}-invalid` : undefined} disabled={invalidRule || !name.trim() || !save.shareOptions.some(option => option.value === share)}>{pending ? m('fsSaving') : m('fsSave')}</Button>
      </fieldset>
      {saveState === 'error' && <p role="alert" className="text-text-danger-label">{m('fsSaveError')}</p>}
      {saveState === 'saved' && <p role="status">{m('fsSaved')}</p>}
    </form>}
    {settings && <div className="shrink-0 border-t border-border-subtle pt-2">{settings.content}</div>}
    <div className="flex shrink-0 items-center gap-2 border-t border-border-subtle pt-3">
      <Button variant="ghost" disabled={!ready || pending} onClick={clear}>{m('fsClear')}</Button>
      {!saveSlot && save && saveState === 'closed' && <Button variant="secondary" disabled={!ready || invalidRule} onClick={() => setSaveState('editing')}>{m('fsSaveGroup')}</Button>}
      {saveSlot?.({ value: current, ready, invalid: invalidRule, onSaved })}
      <div className="flex-1" />
      <Button variant="secondary" onClick={() => onOpenChange(false)}>{m('fsCancel')}</Button>
      <Button aria-describedby={invalidRule ? `${id}-invalid` : undefined} loading={applyLoading} disabled={applyDisabled} onClick={() => {
        if (applyStarted.current || applyDisabled || awaitingCount) return;
        applyStarted.current = true; onApply(current); onOpenChange(false);
      }}>{applyContent}</Button>
    </div>
  </DialogContent>;
}

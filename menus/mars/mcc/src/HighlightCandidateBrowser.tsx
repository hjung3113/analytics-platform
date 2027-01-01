import {
  useCallback, useId, useLayoutEffect, useMemo, useRef, useState,
  type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject,
} from 'react';
import { VirtualList, type VirtualListHandle } from '@ap/components';
import { formatNumber } from '@ap/contracts';
import { useI18n, useMessages } from '@ap/kernel';
import { Checkbox, cn, ToggleGroup, ToggleGroupItem } from '@ap/ui';
import { highlightUsesWaferData, type HighlightTarget } from './barHighlight';
import { MAX_HIGHLIGHT_LINES, type AddHighlightsResult, type HighlightColor } from './highlightList';
import type { HighlightLineView } from './highlightLineView';
import {
  buildExactHighlightIndex, findHighlightCandidatesInIndex, HIGHLIGHT_KINDS, suggestHighlightCandidates,
  type HighlightCandidate, type HighlightKind,
} from './highlightSearch';
import { MCC_MESSAGES } from './messages';
import {
  chosenBlockHeight, chosenBlockWantedHeight, PICKER_CHOSEN_PADDING, PICKER_RESULTS_MAX_HEIGHT, PICKER_RESULTS_MIN_HEIGHT, PICKER_ROW_HEIGHT,
} from './pickerLayout';

const SPLIT = /[,，\r\n]+/;
const BAR_ONLY_KINDS: readonly HighlightKind[] = ['Module', 'Motion'];
const SELECT_ALL_KEY = '__select_all__';

export const piecesOf = (text: string) => text.split(SPLIT).map(piece => piece.trim()).filter(Boolean);
export const candidateKey = (target: Pick<HighlightTarget, 'field' | 'value'>) => `${target.field}\0${target.value}`;

/** Injective HTML-safe DOM ID encoding over all strings (COM-09 / C6). */
export function optionDomId(listId: string, navKey: string): string {
  return `${listId}-${navKey.replace(/[^A-Za-z0-9-]/gu, ch => `_${(ch.codePointAt(0) ?? 0).toString(16)}_`)}`;
}

export type WaferVisitsReadStatus = 'loading' | 'ready' | 'visits-failed' | 'denied';
export type EmptyResultReason = 'missing' | 'loading' | 'not-checked';

export type ChosenBarTarget = {
  readonly target: HighlightTarget;
  readonly detail?: string;
  readonly shortDetail?: string;
  readonly disambiguator?: string;
};

export type ChosenBarHighlightInfo = {
  readonly barId: string;
  readonly targets: readonly ChosenBarTarget[];
  readonly linksLoading: boolean;
};

type OptionRowDescriptor = {
  readonly key: string;
  readonly domId: string;
  readonly label: string;
  readonly detail?: string;
  readonly fullDetail?: string;
  readonly disambiguator?: string;
  readonly checked: boolean;
  readonly existing: HighlightLineView | undefined;
  readonly candidateValue?: string;
  readonly maxLabelClass: string;
  readonly onToggle: () => void;
};

function Swatch({ color, off }: { color: HighlightColor; off: boolean }) {
  return <span aria-hidden className={cn('inline-block size-2.5 shrink-0 rounded-xs', off && 'opacity-40')}
    // eslint-disable-next-line shadcn/no-inline-styles -- MCC highlight palette variables (--mcc-highlight-1..5)
    style={{ backgroundColor: `rgb(var(--mcc-highlight-${color}))` }} />;
}

function OptionRow({
  row, active, posInSet, setSize, style, className,
}: {
  row: OptionRowDescriptor;
  active: boolean;
  posInSet: number;
  setSize: number;
  style?: CSSProperties;
  className?: string;
}) {
  const hasRight = Boolean(row.detail || row.disambiguator);
  return <div
    id={row.domId} role="option" aria-selected={row.checked} aria-posinset={posInSet} aria-setsize={setSize}
    data-active={active ? 'true' : undefined} data-candidate-value={row.candidateValue} style={style}
    onPointerDown={event => { event.preventDefault(); }} onClick={row.onToggle}
    className={cn(
      'flex h-7 w-full cursor-pointer items-center gap-2 rounded-md px-1.5 text-left text-xs hover:bg-surface-row-hover',
      active && 'popup-search-option-active forced-active-outline', className,
    )}
  >
    <Checkbox tabIndex={-1} aria-hidden checked={row.checked} onCheckedChange={() => {}} className="pointer-events-none shrink-0" />
    {row.existing && <Swatch color={row.existing.line.color} off={row.existing.line.off} />}
    <span className={cn('min-w-0 font-medium text-text-primary', hasRight ? `${row.maxLabelClass} shrink truncate` : 'flex-1 truncate')} title={row.label}>
      {row.label}
    </span>
    {hasRight && (
      <span className="ml-auto flex min-w-0 shrink items-center gap-1 tabular-nums text-text-muted" title={row.fullDetail ?? row.detail ?? row.disambiguator}>
        {row.detail && <span className="min-w-0 truncate text-right">{row.detail}</span>}
        {row.disambiguator && (
          <span data-disambiguator="" className="shrink-0 whitespace-nowrap font-medium text-text-secondary">
            {row.detail ? `· ${row.disambiguator}` : row.disambiguator}
          </span>
        )}
      </span>
    )}
  </div>;
}

export function useCandidateBrowser({
  text, room, candidates, lines, waferDenied, waferVisitsStatus, chosenBar,
  onAddMany, onAddChosenBarTarget, onRemove, onRemoveMany,
}: {
  text: string;
  room: number;
  candidates: readonly HighlightCandidate[];
  lines: readonly HighlightLineView[];
  waferDenied: boolean;
  waferVisitsStatus: WaferVisitsReadStatus;
  chosenBar: ChosenBarHighlightInfo | null;
  onAddMany: (targets: readonly HighlightTarget[]) => AddHighlightsResult;
  onAddChosenBarTarget: (target: HighlightTarget) => AddHighlightsResult;
  onRemove: (id: string) => void;
  onRemoveMany: (ids: readonly string[]) => void;
}) {
  const listId = useId();
  const [selectedKind, setSelectedKind] = useState<HighlightKind>('Module');
  const [pickedForQuery, setPickedForQuery] = useState<string | null>(null);
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [limitAlert, setLimitAlert] = useState(false);

  const chosenBarId = chosenBar?.barId ?? null;
  const chosenBarLinksLoading = chosenBar?.linksLoading ?? false;
  const chosenBarTargets = useMemo(() => chosenBar?.targets ?? [], [chosenBar]);

  // The mounted window and chosen bar own the block height, independently of notices (C7 / C16).
  const initialChosenHeight = chosenBlockHeight(room, chosenBlockWantedHeight(chosenBarTargets.length, chosenBarLinksLoading));
  const [latchedChosen, setLatchedChosen] = useState(() => ({
    barId: chosenBarId, height: initialChosenHeight,
  }));
  if (latchedChosen.barId !== chosenBarId) {
    setLatchedChosen({ barId: chosenBarId, height: initialChosenHeight });
  }

  const availableKinds = waferDenied ? BAR_ONLY_KINDS : HIGHLIGHT_KINDS;
  const rawPieces = useMemo(() => piecesOf(text), [text]);
  const isMultiPaste = rawPieces.length > 1;
  const searchTerm = isMultiPaste ? rawPieces.join(', ') : (rawPieces[0] ?? '');
  const showChosenBarBlock = searchTerm.length === 0 && chosenBarTargets.length > 0;
  const chosenHeight = showChosenBarBlock ? latchedChosen.height : 0;

  const lineByKey = useMemo(() => new Map(lines.map(item => [candidateKey(item.line.target), item] as const)), [lines]);
  const exactIndex = useMemo(() => buildExactHighlightIndex(candidates), [candidates]);

  const multiResult = useMemo(() => {
    if (!isMultiPaste) return { matches: [] as HighlightCandidate[], unmatched: [] as string[] };
    const seenTokens = new Set<string>(), seenKeys = new Set<string>();
    const matches: HighlightCandidate[] = [], unmatched: string[] = [];
    for (const token of rawPieces) {
      const lower = token.toLowerCase();
      if (seenTokens.has(lower)) continue;
      seenTokens.add(lower);
      const hits = findHighlightCandidatesInIndex(exactIndex, token);
      if (hits.length === 0) unmatched.push(token);
      else for (const hit of hits) {
        const key = candidateKey(hit.target);
        if (!seenKeys.has(key)) { seenKeys.add(key); matches.push(hit); }
      }
    }
    return { matches, unmatched };
  }, [isMultiPaste, rawPieces, exactIndex]);

  const byKind = useMemo(() => {
    const grouped: Record<HighlightKind, HighlightCandidate[]> = { Module: [], Motion: [], Lot: [], wafer: [] };
    if (isMultiPaste) return grouped;
    const pool = searchTerm ? suggestHighlightCandidates(candidates, searchTerm, candidates.length).list : candidates;
    for (const candidate of pool) grouped[candidate.target.field].push(candidate);
    return grouped;
  }, [isMultiPaste, searchTerm, candidates]);

  const counts: Record<HighlightKind, number> = {
    Module: byKind.Module.length, Motion: byKind.Motion.length, Lot: byKind.Lot.length, wafer: byKind.wafer.length,
  };

  const baseKind: HighlightKind = availableKinds.includes(selectedKind) ? selectedKind : 'Module';
  /** The person's pick holds for its own text and only while that kind is there; the kind shown instead is nobody's choice. */
  const pickHolds = pickedForQuery === searchTerm && availableKinds.includes(selectedKind);
  const effectiveKind: HighlightKind = useMemo(() => {
    if (isMultiPaste) return baseKind;
    if (searchTerm && !pickHolds && byKind[baseKind].length === 0) {
      return availableKinds.find(k => byKind[k].length > 0) ?? baseKind;
    }
    return baseKind;
  }, [isMultiPaste, searchTerm, pickHolds, byKind, baseKind, availableKinds]);

  const personPickedBarKind = !isMultiPaste && pickHolds && !highlightUsesWaferData(selectedKind);
  const emptyReason: EmptyResultReason = (!waferDenied && waferVisitsStatus === 'ready') || personPickedBarKind
    ? 'missing'
    : !waferDenied && waferVisitsStatus === 'loading'
      ? 'loading'
      : 'not-checked';

  const displayed = isMultiPaste ? multiResult.matches : byKind[effectiveKind];

  const { paintedInDisplayed, absentInDisplayed } = useMemo(() => {
    let painted = 0, absent = 0;
    for (const item of displayed) {
      const existing = lineByKey.get(candidateKey(item.target));
      if (!existing) absent += 1;
      else if (!existing.line.off) painted += 1;
    }
    return { paintedInDisplayed: painted, absentInDisplayed: absent };
  }, [displayed, lineByKey]);

  const showSelectAll = searchTerm.length > 0 && displayed.length > 0 && displayed.length <= MAX_HIGHLIGHT_LINES
    && (paintedInDisplayed === displayed.length || lines.length + absentInDisplayed <= MAX_HIGHLIGHT_LINES);
  const selectAllChecked: boolean | 'indeterminate' = paintedInDisplayed === 0 ? false
    : paintedInDisplayed === displayed.length ? true : 'indeterminate';

  const pickKind = useCallback((kind: HighlightKind) => {
    setSelectedKind(kind);
    setPickedForQuery(searchTerm);
    setActiveKey(null);
  }, [searchTerm]);

  const toggleTarget = useCallback((target: HighlightTarget, fromChosenBar: boolean) => {
    const existing = lineByKey.get(candidateKey(target));
    if (existing && !existing.line.off) {
      setLimitAlert(false);
      onRemove(existing.id);
    } else {
      const result = fromChosenBar ? onAddChosenBarTarget(target) : onAddMany([target]);
      setLimitAlert(Boolean(result.full));
    }
  }, [lineByKey, onAddMany, onAddChosenBarTarget, onRemove]);

  const toggleSelectAll = useCallback(() => {
    if (!displayed.length) return;
    if (paintedInDisplayed === displayed.length) {
      setLimitAlert(false);
      onRemoveMany(displayed.map(item => lineByKey.get(candidateKey(item.target))?.id).filter((id): id is string => id !== undefined));
    } else {
      const toPaint = displayed.filter(item => { const e = lineByKey.get(candidateKey(item.target)); return !e || e.line.off; }).map(item => item.target);
      setLimitAlert(Boolean(onAddMany(toPaint).full));
    }
  }, [displayed, paintedInDisplayed, lineByKey, onAddMany, onRemoveMany]);

  const describeRow = useCallback((section: 'chosen' | 'candidate', index: number): OptionRowDescriptor | null => {
    const item = section === 'chosen' ? chosenBarTargets[index] : displayed[index];
    if (!item) return null;
    const key = candidateKey(item.target);
    const existing = lineByKey.get(key);
    const isChosen = section === 'chosen';
    return {
      key,
      domId: optionDomId(listId, `${isChosen ? 'c' : 'o'}:${key}`),
      label: isChosen || isMultiPaste ? `${item.target.field} ${item.target.name}` : item.target.name,
      detail: item.shortDetail ?? (item.disambiguator ? undefined : item.detail),
      fullDetail: item.detail,
      disambiguator: item.disambiguator,
      checked: Boolean(existing && !existing.line.off),
      existing,
      candidateValue: isChosen ? undefined : item.target.value,
      maxLabelClass: isChosen ? 'max-w-[52%]' : 'max-w-[46%]',
      onToggle: () => toggleTarget(item.target, isChosen),
    };
  }, [chosenBarTargets, displayed, lineByKey, listId, isMultiPaste, toggleTarget]);

  const chosenCount = showChosenBarBlock ? chosenBarTargets.length : 0;
  const candOffset = chosenCount + (showSelectAll ? 1 : 0);
  const totalNavRows = candOffset + displayed.length;

  const navKeyAt = useCallback((navIndex: number): string | null => {
    if (navIndex < chosenCount) return chosenBarTargets[navIndex] ? `c:${candidateKey(chosenBarTargets[navIndex].target)}` : null;
    if (showSelectAll && navIndex === chosenCount) return SELECT_ALL_KEY;
    const candidate = displayed[navIndex - candOffset];
    return candidate ? `o:${candidateKey(candidate.target)}` : null;
  }, [chosenCount, chosenBarTargets, showSelectAll, displayed, candOffset]);

  const { clampedActive, resolvedActiveKey } = useMemo(() => {
    if (activeKey === null) return { clampedActive: -1, resolvedActiveKey: null as string | null };
    if (activeKey === SELECT_ALL_KEY) return showSelectAll ? { clampedActive: chosenCount, resolvedActiveKey: SELECT_ALL_KEY } : { clampedActive: -1, resolvedActiveKey: null };
    if (activeKey.startsWith('c:')) {
      if (!showChosenBarBlock) return { clampedActive: -1, resolvedActiveKey: null };
      const idx = chosenBarTargets.findIndex(item => candidateKey(item.target) === activeKey.slice(2));
      return idx >= 0 ? { clampedActive: idx, resolvedActiveKey: activeKey } : { clampedActive: -1, resolvedActiveKey: null };
    }
    if (activeKey.startsWith('o:')) {
      const idx = displayed.findIndex(item => candidateKey(item.target) === activeKey.slice(2));
      return idx >= 0 ? { clampedActive: candOffset + idx, resolvedActiveKey: activeKey } : { clampedActive: -1, resolvedActiveKey: null };
    }
    return { clampedActive: -1, resolvedActiveKey: null };
  }, [activeKey, showSelectAll, showChosenBarBlock, chosenCount, chosenBarTargets, displayed, candOffset]);

  const setActiveIndex = useCallback((index: number) => { setActiveKey(index >= 0 ? navKeyAt(index) : null); }, [navKeyAt]);

  const activateNavIndex = useCallback((navIndex: number) => {
    if (navIndex < chosenCount) { describeRow('chosen', navIndex)?.onToggle(); return; }
    if (showSelectAll && navIndex === chosenCount) { toggleSelectAll(); return; }
    describeRow('candidate', navIndex - candOffset)?.onToggle();
  }, [chosenCount, describeRow, showSelectAll, toggleSelectAll, candOffset]);

  const handleListKeyDown = useCallback((event: ReactKeyboardEvent<HTMLElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (totalNavRows === 0) return;
      const step = event.key === 'ArrowDown' ? 1 : -1;
      const next = clampedActive < 0 ? (step > 0 ? 0 : totalNavRows - 1) : (clampedActive + step + totalNavRows) % totalNavRows;
      setActiveIndex(next);
      return;
    }
    if (event.key === ' ' && clampedActive >= 0) {
      event.preventDefault();
      activateNavIndex(clampedActive);
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      if (activeKey !== null) {
        if (clampedActive >= 0) activateNavIndex(clampedActive);
        else setActiveKey(null);
      } else if (searchTerm.length === 0) {
        return;
      } else if (isMultiPaste) {
        if (showSelectAll) toggleSelectAll();
      } else if (displayed.length > 0) {
        describeRow('candidate', 0)?.onToggle();
      }
    }
  }, [totalNavRows, clampedActive, activeKey, setActiveIndex, activateNavIndex, searchTerm.length, isMultiPaste, showSelectAll, toggleSelectAll, displayed.length, describeRow]);

  return {
    listId, searchTerm, isMultiPaste, availableKinds, waferVisitsStatus, emptyReason, effectiveKind, pickKind, counts,
    displayed, chosenBarTargets, showChosenBarBlock, chosenHeight, unmatchedNames: multiResult.unmatched,
    showSelectAll, selectAllChecked, toggleSelectAll, describeRow,
    activeIndex: clampedActive,
    activeCandidateIndex: clampedActive >= candOffset ? clampedActive - candOffset : -1,
    totalNavRows, setActiveIndex,
    activeDescendantId: resolvedActiveKey !== null ? optionDomId(listId, resolvedActiveKey) : undefined,
    limitAlert, clearLimitAlert: useCallback(() => setLimitAlert(false), []),
    handleListKeyDown,
  };
}

export type CandidateBrowserModel = ReturnType<typeof useCandidateBrowser>;

function revealInContainer(container: HTMLElement | null, target: HTMLElement) {
  if (!container) return;
  const cRect = container.getBoundingClientRect();
  const tRect = target.getBoundingClientRect();
  if (cRect.height <= 0 || tRect.height <= 0) return;
  if (tRect.top < cRect.top) container.scrollTop += tRect.top - cRect.top;
  else if (tRect.bottom > cRect.bottom) container.scrollTop += tRect.bottom - cRect.bottom;
}

export function HighlightCandidateBrowser({
  model, surfaceRef, sharedScroll, className, footer,
}: {
  model: CandidateBrowserModel;
  surfaceRef: RefObject<HTMLElement | null>;
  sharedScroll: boolean;
  className?: string;
  footer?: ReactNode;
}) {
  const m = useMessages(MCC_MESSAGES);
  const { lang } = useI18n();
  const virtualListRef = useRef<VirtualListHandle>(null);
  const chosenListRef = useRef<HTMLDivElement>(null);
  const chosenCount = model.showChosenBarBlock ? model.chosenBarTargets.length : 0;
  const candOffset = chosenCount + (model.showSelectAll ? 1 : 0);

  const getKey = useCallback((index: number) => {
    const item = model.displayed[index];
    return item ? candidateKey(item.target) : String(index);
  }, [model.displayed]);

  // C13: one picker-owned scroll controller for both active-row reveal and query/kind reset (never scrolls ancestors outside the picker).
  const movePickerScroll = useCallback((action: { kind: 'top' } | { kind: 'reveal'; id: string; candidateIndex: number }) => {
    const surface = surfaceRef.current;
    if (action.kind === 'top') {
      if (surface) surface.scrollTop = 0;
      if (!sharedScroll) virtualListRef.current?.scrollToTop();
      return;
    }
    if (!sharedScroll && action.candidateIndex >= 0) {
      virtualListRef.current?.scrollToIndex(action.candidateIndex, { align: 'auto' });
    }
    const row = document.getElementById(action.id);
    if (!row) return;
    if (!sharedScroll && chosenListRef.current?.contains(row)) revealInContainer(chosenListRef.current, row);
    revealInContainer(surface, row);
  }, [sharedScroll, surfaceRef]);

  useLayoutEffect(() => {
    if (!model.activeDescendantId) return;
    movePickerScroll({ kind: 'reveal', id: model.activeDescendantId, candidateIndex: model.activeCandidateIndex });
  }, [model.activeDescendantId, model.activeCandidateIndex, movePickerScroll]);

  const prevScrollResetKey = useRef(`${model.effectiveKind}\0${model.searchTerm}`);
  useLayoutEffect(() => {
    const nextKey = `${model.effectiveKind}\0${model.searchTerm}`;
    if (prevScrollResetKey.current !== nextKey) {
      prevScrollResetKey.current = nextKey;
      movePickerScroll({ kind: 'top' });
    }
  }, [model.effectiveKind, model.searchTerm, movePickerScroll]);

  const notCheckedNames = model.isMultiPaste ? model.unmatchedNames.join(', ') : model.searchTerm;
  const emptyListText = model.emptyReason === 'missing'
    ? m('highlightNoCandidates')
    : model.emptyReason === 'loading'
      ? null
      : notCheckedNames
        ? m('highlightNotChecked', { names: notCheckedNames })
        : m('waferVisitsFailed');

  const countVisibilityClass = 'sr-only group-data-[state=on]:not-sr-only @[304px]/kinds:not-sr-only';

  const renderKindCount = (kind: HighlightKind) => {
    if (highlightUsesWaferData(kind) && (model.waferVisitsStatus === 'loading' || model.waferVisitsStatus === 'visits-failed')) {
      const loading = model.waferVisitsStatus === 'loading';
      return <span className={cn(countVisibilityClass, 'text-text-muted group-data-[state=on]:text-text-secondary')}>
        <span aria-hidden>{loading ? '…' : '—'}</span>
        <span className="sr-only">{m(loading ? 'highlightLoading' : 'waferVisitsFailed')}</span>
      </span>;
    }
    return <span className={cn(countVisibilityClass, 'tabular-nums text-text-muted group-data-[state=on]:text-text-secondary')}>
      {formatNumber(model.counts[kind], lang)}
    </span>;
  };

  const chosenHeight = sharedScroll
    ? Math.max(model.chosenHeight, chosenCount * PICKER_ROW_HEIGHT + PICKER_CHOSEN_PADDING + 1)
    : model.chosenHeight;
  return <div className={cn('relative flex flex-1 flex-col', className)}>
    {!model.isMultiPaste && (
      <div
        // eslint-disable-next-line shadcn/no-inline-styles -- aligned directly below the chosen-bar block
        style={model.showChosenBarBlock ? { top: chosenHeight } : undefined}
        className={cn('@container/kinds flex h-10 shrink-0 items-center border-b border-border-subtle bg-surface-card px-1', model.showChosenBarBlock && 'absolute inset-x-0 z-10')}
      >
        <ToggleGroup
          type="single" size="sm" appearance="filter" aria-label={m('highlightKindGroup')}
          value={model.effectiveKind} onValueChange={next => { if (next) model.pickKind(next as HighlightKind); }}
          className="flex min-w-0 flex-1 items-center @[312px]/kinds:mx-1"
        >
          {model.availableKinds.map(kind => (
            <ToggleGroupItem
              key={kind} value={kind} appearance="selected-filter"
              onPointerDown={event => { event.preventDefault(); }}
              className="group h-7 min-w-0 flex-auto whitespace-nowrap"
            >
              <span className="inline-flex items-center gap-1 text-xs">
                <span>{kind}</span>
                {renderKindCount(kind)}
              </span>
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>
    )}

    <div
      id={model.listId} role="listbox" aria-multiselectable="true" aria-label={m('highlightCandidates')}
      className="flex flex-1 flex-col"
    >
      {model.showChosenBarBlock && (
        <>
          <div
            ref={chosenListRef}
            role="group" aria-label={m('highlightChosenBarNames')} data-chosen-bar-targets=""
            // eslint-disable-next-line shadcn/no-inline-styles -- latched chosen-bar block height (C7 / C16)
            style={{ height: chosenHeight }}
            className={cn('shrink-0 border-b border-border-subtle p-1', !sharedScroll && 'scrollbar-panel overflow-y-auto')}
          >
            {model.chosenBarTargets.map((_, i) => {
              const row = model.describeRow('chosen', i);
              return row ? <OptionRow key={row.key} row={row} active={model.activeIndex === i} posInSet={i + 1} setSize={model.totalNavRows} /> : null;
            })}
          </div>
          {!model.isMultiPaste && <div aria-hidden className="h-10 shrink-0" />}
        </>
      )}

      {model.showSelectAll && (
        <div
          id={optionDomId(model.listId, SELECT_ALL_KEY)} role="option"
          aria-selected={model.selectAllChecked === true} aria-posinset={chosenCount + 1} aria-setsize={model.totalNavRows}
          data-active={model.activeIndex === chosenCount ? 'true' : undefined}
          data-state={model.selectAllChecked === 'indeterminate' ? 'mixed' : model.selectAllChecked ? 'checked' : 'unchecked'}
          onPointerDown={event => { event.preventDefault(); }} onClick={() => model.toggleSelectAll()}
          className={cn(
            'flex h-7 shrink-0 cursor-pointer items-center gap-2 border-b border-border-subtle px-2.5 text-xs font-medium text-text-primary hover:bg-surface-row-hover',
            model.activeIndex === chosenCount && 'popup-search-option-active forced-active-outline',
          )}
        >
          <Checkbox tabIndex={-1} aria-hidden checked={model.selectAllChecked} onCheckedChange={() => {}} className="pointer-events-none" />
          <span className="truncate">
            {m('highlightSearchResults', { count: formatNumber(model.displayed.length, lang) })}
            {model.selectAllChecked === 'indeterminate' && <span className="sr-only"> · {m('highlightSearchResultsMixed')}</span>}
          </span>
        </div>
      )}

      <VirtualList
        count={model.displayed.length} getKey={getKey} rowHeight={PICKER_ROW_HEIGHT} padding={4}
        pinnedIndex={model.activeCandidateIndex} overscan={8} handle={virtualListRef}
        scrollParentRef={sharedScroll ? surfaceRef : undefined}
        style={sharedScroll || (model.displayed.length === 0 && emptyListText === null) ? undefined
          // eslint-disable-next-line shadcn/no-inline-styles -- results keep at least 1.5 rows and cap at 288px
          : { minHeight: PICKER_RESULTS_MIN_HEIGHT, maxHeight: PICKER_RESULTS_MAX_HEIGHT }}
        empty={emptyListText && <p className="px-2 py-3 text-xs text-text-muted">{emptyListText}</p>}
        renderItem={vRow => {
          const row = model.describeRow('candidate', vRow.index);
          if (!row) return null;
          const navIndex = candOffset + vRow.index;
          return <OptionRow
            key={row.key} row={row} active={model.activeIndex === navIndex} posInSet={navIndex + 1} setSize={model.totalNavRows}
            // eslint-disable-next-line shadcn/no-inline-styles -- VirtualList row positioning
            style={{ height: vRow.size, transform: `translateY(${vRow.start}px)` }}
            className="absolute left-0 top-0"
          />;
        }}
      />
    </div>

    {footer}
  </div>;
}

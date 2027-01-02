import {
  useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState,
  type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject,
} from 'react';
import { VirtualList, type VirtualListItem } from '@ap/components';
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
import { CHOSEN_LOADING_HEIGHT_PX, chosenBlockWantedHeight, PICKER_KINDS_HEIGHT, PICKER_ROW_HEIGHT, SEARCH_BLOCK_HEIGHT_PX } from './pickerLayout';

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

const ACTIVE_OPTION = 'popup-search-option-active outline-1 -outline-offset-1 outline-focus-ring forced-active-outline';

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
      active && ACTIVE_OPTION, className,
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
  text, candidates, lines, waferDenied, waferVisitsStatus, chosenBar,
  onAddMany, onAddChosenBarTarget, onRemove, onRemoveMany,
}: {
  text: string;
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

  // Keep the placeholder from opening or collapsing when a small link read settles.
  const openingHeight = Math.min(CHOSEN_LOADING_HEIGHT_PX, chosenBlockWantedHeight(chosenBarTargets.length, chosenBarLinksLoading));
  const [chosenOpening, setChosenOpening] = useState(() => ({ barId: chosenBarId, height: openingHeight }));
  if (chosenOpening.barId !== chosenBarId) {
    setChosenOpening({ barId: chosenBarId, height: openingHeight });
  }

  const availableKinds = waferDenied ? BAR_ONLY_KINDS : HIGHLIGHT_KINDS;
  const rawPieces = useMemo(() => piecesOf(text), [text]);
  const isMultiPaste = rawPieces.length > 1;
  const searchTerm = isMultiPaste ? rawPieces.join(', ') : (rawPieces[0] ?? '');
  const showChosenBarBlock = searchTerm.length === 0 && chosenBarTargets.length > 0;
  const chosenHeight = showChosenBarBlock
    ? Math.max(chosenOpening.height, chosenBlockWantedHeight(chosenBarTargets.length, false))
    : 0;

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
    listId, text, searchTerm, isMultiPaste, availableKinds, waferVisitsStatus, emptyReason, effectiveKind, pickKind, counts,
    displayed, chosenCount, chosenHeight, unmatchedNames: multiResult.unmatched,
    showSelectAll, selectAllChecked, toggleSelectAll, describeRow, navKeyAt,
    activeIndex: clampedActive,
    totalNavRows, setActiveIndex,
    activeDescendantId: resolvedActiveKey !== null ? optionDomId(listId, resolvedActiveKey) : undefined,
    limitAlert, clearLimitAlert: useCallback(() => setLimitAlert(false), []),
    handleListKeyDown,
  };
}

export type CandidateBrowserModel = ReturnType<typeof useCandidateBrowser>;

export function HighlightCandidateBrowser({
  model, surfaceRef, stickyControls, search, footer,
}: {
  model: CandidateBrowserModel;
  surfaceRef: RefObject<HTMLElement | null>;
  stickyControls: boolean;
  search: ReactNode;
  footer?: ReactNode;
}) {
  const m = useMessages(MCC_MESSAGES);
  const { lang } = useI18n();
  const searchHeader = useRef<HTMLDivElement>(null);
  const kindHeader = useRef<HTMLDivElement>(null);
  const results = useRef<HTMLDivElement>(null);
  const [pastFirstPage, setPastFirstPage] = useState(false);
  const { chosenCount, chosenHeight, navKeyAt, activeDescendantId, activeIndex, text } = model;
  const kindHeight = model.isMultiPaste ? 0 : PICKER_KINDS_HEIGHT;

  useEffect(() => {
    const surface = surfaceRef.current;
    if (!stickyControls || !surface) return;
    const readScroll = () => setPastFirstPage(surface.scrollTop > 0 && surface.scrollTop >= surface.clientHeight);
    readScroll();
    surface.addEventListener('scroll', readScroll, { passive: true });
    return () => surface.removeEventListener('scroll', readScroll);
  }, [stickyControls, surfaceRef]);

  // One structural row reserves the space between the chosen names and candidates.
  // It has no option ID and is skipped by keyboard navigation.
  const getKey = useCallback((index: number) => index === chosenCount
    ? 'group-boundary'
    : navKeyAt(index < chosenCount ? index : index - 1) ?? String(index), [chosenCount, navKeyAt]);
  const getRowHeight = useCallback((index: number) => index === chosenCount
    ? chosenHeight - chosenCount * PICKER_ROW_HEIGHT + kindHeight
    : PICKER_ROW_HEIGHT, [chosenCount, chosenHeight, kindHeight]);

  const previousText = useRef(text);
  useLayoutEffect(() => {
    if (previousText.current !== text && surfaceRef.current) surfaceRef.current.scrollTop = 0;
    previousText.current = text;
  }, [text, surfaceRef]);

  const chooseKind = (value: string) => {
    if (!value) return;
    model.pickKind(value as HighlightKind);
    if (value === model.effectiveKind) return;
    const surface = surfaceRef.current;
    if (!surface || !results.current) return;
    // Use the results' flow position even when the visible kind strip is sticky.
    const viewportTop = surface.getBoundingClientRect().top + surface.clientTop;
    const controlsHeight = kindHeight + (stickyControls ? SEARCH_BLOCK_HEIGHT_PX : 0);
    surface.scrollTop += results.current.getBoundingClientRect().top - viewportTop - controlsHeight;
  };

  useLayoutEffect(() => {
    const surface = surfaceRef.current;
    const row = activeDescendantId && document.getElementById(activeDescendantId);
    if (!surface || !row || !surface.contains(row)) return;
    const viewport = surface.getBoundingClientRect();
    const rect = row.getBoundingClientRect();
    if (viewport.height <= 0 || rect.height <= 0) return;
    let top = viewport.top + surface.clientTop;
    if (stickyControls) {
      top = Math.max(top, searchHeader.current?.getBoundingClientRect().bottom ?? top);
      const kinds = kindHeader.current?.getBoundingClientRect();
      if (kinds && kinds.top <= top + 1) top = Math.max(top, kinds.bottom);
    }
    if (rect.top < top) surface.scrollTop += rect.top - top;
    else if (rect.bottom > viewport.bottom) surface.scrollTop += rect.bottom - viewport.bottom;
  }, [activeDescendantId, activeIndex, stickyControls, surfaceRef]);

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

  const renderOption = (item: VirtualListItem) => {
    const chosen = item.index < chosenCount;
    const navIndex = chosen ? item.index : item.index - 1;
    const offset = chosen ? 0 : chosenHeight + kindHeight;
    const selectedAll = !chosen && model.showSelectAll && navIndex === chosenCount;
    const start = item.start - offset + (selectedAll ? 0 : 4);
    const position = { '--mcc-option-start': `${start}px` } as CSSProperties;
    if (selectedAll) {
      return (
        <div
          key={item.key} style={position}
          id={optionDomId(model.listId, SELECT_ALL_KEY)} role="option"
          aria-selected={model.selectAllChecked === true} aria-posinset={chosenCount + 1} aria-setsize={model.totalNavRows}
          data-active={model.activeIndex === chosenCount ? 'true' : undefined}
          data-state={model.selectAllChecked === 'indeterminate' ? 'mixed' : model.selectAllChecked ? 'checked' : 'unchecked'}
          onPointerDown={event => { event.preventDefault(); }} onClick={() => model.toggleSelectAll()}
          className={cn(
            'absolute inset-x-0 top-(--mcc-option-start) flex h-7 shrink-0 cursor-pointer items-center gap-2 border-b border-border-subtle px-2.5 text-xs font-medium text-text-primary hover:bg-surface-row-hover',
            model.activeIndex === chosenCount && ACTIVE_OPTION,
          )}
        >
          <Checkbox tabIndex={-1} aria-hidden checked={model.selectAllChecked} onCheckedChange={() => {}} className="pointer-events-none" />
          <span className="truncate">
            {m('highlightSearchResults', { count: formatNumber(model.displayed.length, lang) })}
            {model.selectAllChecked === 'indeterminate' && <span className="sr-only"> · {m('highlightSearchResultsMixed')}</span>}
          </span>
        </div>
      );
    }

    const index = chosen ? navIndex : navIndex - chosenCount - Number(model.showSelectAll);
    const row = model.describeRow(chosen ? 'chosen' : 'candidate', index);
    return row && <OptionRow
      key={item.key} row={row} active={activeIndex === navIndex} posInSet={navIndex + 1} setSize={model.totalNavRows}
      style={position} className="absolute inset-x-1 top-(--mcc-option-start) w-auto"
    />;
  };

  // The grid overlays controls at their natural positions, then lets them stick
  // over both lists. Its content column supplies their space in the normal flow.
  // A classic scrollbar can use 8 px of the picker's right inset, leaving 4 px for the search focus ring.
  return <div className={cn('grid grid-cols-1', stickyControls && 'w-[min(100cqi,calc(100%+8px))]')}>
    <div ref={searchHeader} className={cn('z-20 h-11 self-start bg-surface-card px-3 pt-2 [grid-area:1/1]', stickyControls && 'sticky top-0')}>
      {search}
    </div>
    {!model.isMultiPaste && (
      <div className="pointer-events-none z-10 px-3 [grid-area:1/1]"
        // eslint-disable-next-line shadcn/no-inline-styles -- the strip starts after the chosen names and is reachable deep within them
        style={{ paddingTop: SEARCH_BLOCK_HEIGHT_PX + 1 + (stickyControls && pastFirstPage ? 0 : chosenHeight) }}>
        <div ref={kindHeader} data-highlight-kinds="" className={cn(
          '@container/kinds pointer-events-auto mx-px flex h-10 items-center border-b border-border-subtle bg-surface-card px-1',
          stickyControls && 'sticky top-11',
        )}>
          <ToggleGroup
            type="single" size="sm" appearance="filter" aria-label={m('highlightKindGroup')}
            value={model.effectiveKind} onValueChange={chooseKind}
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
      </div>
    )}
    <div className="min-w-0 pt-11 [grid-area:1/1]">
      <div data-picker-dropdown="" className={cn('mx-3 rounded-md border border-border-subtle bg-surface-card', stickyControls ? 'border-b-transparent' : 'mb-2')}>
        <div id={model.listId} role="listbox" aria-multiselectable="true" aria-label={m('highlightCandidates')}>
          <VirtualList
            count={model.totalNavRows + 1} getKey={getKey} rowHeight={PICKER_ROW_HEIGHT} getRowHeight={getRowHeight}
            pinnedIndex={activeIndex < chosenCount ? activeIndex : activeIndex + 1} scrollParentRef={surfaceRef}
            className={model.displayed.length > 0 ? 'pb-2' : undefined}
            renderItem={renderOption} renderItems={(items, renderItem) => <>
              {chosenCount > 0 && (
                <div role="group" aria-label={m('highlightChosenBarNames')} data-chosen-bar-targets=""
                  // eslint-disable-next-line shadcn/no-inline-styles -- full chosen group height including its opening placeholder
                  style={{ height: chosenHeight }} className="relative border-b border-border-subtle">
                  {items.filter(item => item.index < chosenCount).map(renderItem)}
                </div>
              )}
              {!model.isMultiPaste && <div aria-hidden className="h-10" />}
              <div ref={results} data-highlight-results="" className="relative">
                {items.filter(item => item.index > chosenCount).map(renderItem)}
              </div>
            </>}
          />
          {model.displayed.length === 0 && emptyListText && <p className="px-2 py-3 text-xs text-text-muted">{emptyListText}</p>}
        </div>
        {footer}
      </div>
      {stickyControls && <div aria-hidden className="pointer-events-none sticky bottom-0 z-10 mx-3 -mt-px h-px rounded-b-md border-b border-border-subtle" />}
    </div>
  </div>;
}

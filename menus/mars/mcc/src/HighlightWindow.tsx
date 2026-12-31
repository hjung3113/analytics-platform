import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { ArrowDownToLine, ArrowUpToLine, Check, ChevronLeft, ChevronRight, Ellipsis, Eye, EyeOff, GripVertical, Trash2, X } from 'lucide-react';
import {
  FloatingWindow, fitsArea, useListReorder,
  type FloatingArea, type FloatingGeometry, type FloatingWindowLabels,
} from '@ap/components';
import { formatNumber } from '@ap/contracts';
import { useI18n, useMessages } from '@ap/kernel';
import {
  Button, Checkbox, cn, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
  Popover, PopoverAnchor, PopoverContent, PopoverTrigger, SearchInput, ToggleGroup, ToggleGroupItem, isFocusUnclaimed, useImeEnterGuard,
} from '@ap/ui';
import { type HighlightTarget } from './barHighlight';
import { HIGHLIGHT_COLORS, MAX_HIGHLIGHT_LINES, type AddHighlightsResult, type HighlightColor } from './highlightList';
import { waferRecoveryActions, type HighlightLineView } from './highlightLineView';
import {
  findHighlightCandidates, HIGHLIGHT_WINDOW_MIN, suggestHighlightCandidates, type HighlightCandidate,
} from './highlightSearch';
import { MCC_MESSAGES } from './messages';

const SPLIT = /[,，\r\n]+/;
const MAX_CANDIDATES = 40;
const piecesOf = (text: string) => text.split(SPLIT).map(piece => piece.trim()).filter(Boolean);
const candidateKey = (target: Pick<HighlightTarget, 'field' | 'value'>) => `${target.field}\0${target.value}`;

export type HighlightSearchDraft = {
  readonly text: string;
  readonly asked: ReadonlySet<string>;
  readonly picked: ReadonlySet<string>;
};

export const EMPTY_HIGHLIGHT_DRAFT: HighlightSearchDraft = {
  text: '',
  asked: new Set(),
  picked: new Set(),
};

function pieceAt(text: string, caret: number) {
  const from = Math.max(...[',', '，'].map(mark => text.lastIndexOf(mark, caret - 1))) + 1;
  const ends = [',', '，'].map(mark => text.indexOf(mark, caret)).filter(at => at >= 0);
  const to = ends.length ? Math.min(...ends) : text.length;
  return { from, to, text: text.slice(from, to) };
}

function HighlightSwatch({ color, round = false, className }: { color: HighlightColor | 'remainder'; round?: boolean; className?: string }) {
  if (color === 'remainder') {
    return <span aria-hidden className={cn('inline-block size-3 shrink-0 bg-chart-remainder', round ? 'rounded-full' : 'rounded-xs', className)} />;
  }
  return <span aria-hidden className={cn('inline-block size-3 shrink-0', round ? 'rounded-full' : 'rounded-xs', className)}
    // eslint-disable-next-line shadcn/no-inline-styles -- MCC highlight palette variables (--mcc-highlight-1..5)
    style={{ backgroundColor: `rgb(var(--mcc-highlight-${color}))` }} />;
}

export type HighlightWindowProps = {
  area: FloatingArea;
  geometry: FloatingGeometry;
  onGeometryChange: (next: FloatingGeometry) => void;
  onClose: () => void;
  onUndo: () => void;
  focusSearchOnOpen?: boolean;
  onFocusedSearch?: () => void;
  draft: HighlightSearchDraft;
  onDraftChange: (next: HighlightSearchDraft | ((prev: HighlightSearchDraft) => HighlightSearchDraft)) => void;
  lines: readonly HighlightLineView[];
  grey: boolean;
  candidates: readonly HighlightCandidate[];
  waferDenied: boolean;
  onRetryAccess?: () => void;
  visitsStatus: 'loading' | 'ready' | 'visits-failed' | 'denied';
  visitsTooLarge: boolean;
  linksFailed?: boolean;
  linksVersionChanged?: boolean;
  onRetryVisits: () => void;
  onRetryLinks?: () => void;
  onRefreshSummary?: () => void;
  onAddMany: (targets: readonly HighlightTarget[]) => AddHighlightsResult;
  onMove: (id: string, beforeId: string | null) => void;
  onRecolor: (id: string, color: HighlightColor) => void;
  onSetOff: (id: string, off: boolean) => void;
  onRemove: (id: string) => void;
  onSetGrey: (grey: boolean) => void;
  onStep: (lineId: string, barId: string) => void;
};

function ColorChoice({
  label, color, usedByOther, onPick,
}: {
  label: string;
  color: HighlightColor;
  usedByOther: ReadonlySet<HighlightColor>;
  onPick: (color: HighlightColor) => void;
}) {
  const m = useMessages(MCC_MESSAGES);
  const [open, setOpen] = useState(false);
  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger asChild>
      <Button type="button" size="icon-xs" variant="ghost" className="size-6"
        aria-label={m('highlightChangeColorLine', { label })} title={m('highlightChangeColor')}>
        <HighlightSwatch color={color} />
      </Button>
    </PopoverTrigger>
    <PopoverContent align="start" padding="compact" className="w-auto" aria-label={m('highlightColorGroupLine', { label })}>
      <div className="p-1 pb-2">
        <ToggleGroup type="single" appearance="swatch" arrowSelects={false} aria-label={m('highlightColorGroup')}
          value={String(color)}
          onValueChange={next => {
            const parsed = Number(next) as HighlightColor;
            if (HIGHLIGHT_COLORS.includes(parsed)) onPick(parsed);
            setOpen(false);
          }}>
          {HIGHLIGHT_COLORS.map(swatch => {
            const used = usedByOther.has(swatch);
            const name = used
              ? m('highlightColorUsed', { index: swatch })
              : m('highlightColorItem', { index: swatch });
            return <ToggleGroupItem key={swatch} value={String(swatch)} aria-label={name} title={name} className="relative">
              <HighlightSwatch color={swatch} round className="size-full" />
              {used && <span aria-hidden data-used-dot className="absolute -bottom-1.5 size-1 rounded-full bg-text-muted" />}
            </ToggleGroupItem>;
          })}
        </ToggleGroup>
      </div>
    </PopoverContent>
  </Popover>;
}

function AddNames({
  inputRef, focusOnMount, onFocused, draft, onDraftChange, lines, candidates, onAddMany,
}: {
  inputRef: React.RefObject<HTMLInputElement | null>;
  focusOnMount: boolean;
  onFocused?: () => void;
  draft: HighlightSearchDraft;
  onDraftChange: (next: HighlightSearchDraft | ((prev: HighlightSearchDraft) => HighlightSearchDraft)) => void;
  lines: readonly HighlightLineView[];
  candidates: readonly HighlightCandidate[];
  onAddMany: (targets: readonly HighlightTarget[]) => AddHighlightsResult;
}) {
  const m = useMessages(MCC_MESSAGES);
  const { lang } = useI18n();
  const { text, asked, picked } = draft;
  const [caret, setCaret] = useState(text.length);
  const [open, setOpen] = useState(false);
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [untouched, setUntouched] = useState(text.length === 0);
  const [limitAlert, setLimitAlert] = useState(false);
  const listId = useId();
  const ime = useImeEnterGuard();

  useEffect(() => {
    if (!focusOnMount) return;
    inputRef.current?.focus({ preventScroll: true });
    onFocused?.();
  }, [focusOnMount, inputRef, onFocused]);

  const piece = pieceAt(text, caret);
  const { list, count } = useMemo(
    () => open ? suggestHighlightCandidates(candidates, piece.text, MAX_CANDIDATES) : { list: [], count: 0 },
    [open, candidates, piece.text],
  );
  const shown = open && list.length > 0;
  const activeIndex = shown && activeKey !== null
    ? list.findIndex(each => candidateKey(each.target) === activeKey)
    : -1;
  const activeCandidate = activeIndex >= 0 ? list[activeIndex] : undefined;

  const left = useMemo(
    () => [...new Set(piecesOf(text))].filter(name => asked.has(name))
      .map(name => ({ name, fits: findHighlightCandidates(candidates, name) })),
    [text, asked, candidates],
  );
  const missing = left.filter(each => !each.fits.length).map(each => each.name);
  const several = left.filter(each => each.fits.length > 1);
  const currentSeveralKeys = useMemo(() => {
    const keys = new Set<string>();
    for (const { fits } of several) {
      for (const candidate of fits) keys.add(candidateKey(candidate.target));
    }
    return keys;
  }, [several]);
  const activePicked = useMemo(() => {
    const valid = new Set<string>();
    for (const key of picked) {
      if (currentSeveralKeys.has(key)) valid.add(key);
    }
    return valid;
  }, [picked, currentSeveralKeys]);
  const hasTarget = (target: HighlightTarget) =>
    lines.some(({ line }) => line.target.field === target.field && line.target.value === target.value);

  function write(next: string, nextAsked = asked, nextPicked = picked) {
    onDraftChange({ text: next, asked: nextAsked, picked: nextPicked });
    setCaret(next.length);
    setOpen(false);
    setActiveKey(null);
    setUntouched(true);
  }

  function enter(chosen?: { from: number; target: HighlightTarget }) {
    let from = 0;
    const parts = text.split(/[,，\r\n]/).map(part => {
      const at = from;
      from += part.length + 1;
      return { at, name: part.trim() };
    });
    const seen: { name: string; target?: HighlightTarget }[] = [];
    for (const { at, name } of parts) {
      if (chosen?.from === at) {
        seen.push({ name, target: chosen.target });
        continue;
      }
      if (!name) continue;
      const matches = findHighlightCandidates(candidates, name);
      seen.push({ name, target: matches.length === 1 ? matches[0]?.target : undefined });
    }
    if (!seen.length) return;

    const targets = seen.flatMap(each => each.target ? [each.target] : []);
    const result = targets.length ? onAddMany(targets) : null;
    setLimitAlert(Boolean(result?.full));

    const rest = new Set<string>();
    for (const each of seen) {
      if (!each.target) rest.add(each.name);
    }
    write([...rest].join(', '), rest, new Set());
  }

  function drop(names: readonly string[], nextPicked?: ReadonlySet<string>) {
    const remaining = piecesOf(text).filter(name => !names.includes(name));
    const nextAsked = new Set([...asked].filter(name => !names.includes(name)));
    write(remaining.join(', '), nextAsked, nextPicked ?? new Set());
    inputRef.current?.focus({ preventScroll: true });
  }

  function pickSelected() {
    const targets: HighlightTarget[] = [];
    const done: string[] = [];
    for (const { name, fits } of several) {
      const chosenTargets = fits.filter(c => activePicked.has(candidateKey(c.target))).map(c => c.target);
      if (chosenTargets.length) {
        targets.push(...chosenTargets);
        done.push(name);
      }
    }
    if (targets.length) {
      const result = onAddMany(targets);
      setLimitAlert(result.full);
    }
    drop(done, new Set());
  }

  function onKeyDown(event: ReactKeyboardEvent<HTMLInputElement>) {
    if (ime.isComposingEnter(event) || event.nativeEvent.isComposing) return;
    const by = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
    if (by) {
      event.preventDefault();
      if (!shown) {
        setOpen(true);
        return;
      }
      const nextIdx = activeIndex < 0 ? (by > 0 ? 0 : list.length - 1) : (activeIndex + by + list.length) % list.length;
      const nextCandidate = list[nextIdx];
      setActiveKey(nextCandidate ? candidateKey(nextCandidate.target) : null);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (activeKey !== null) {
        if (!activeCandidate) {
          setActiveKey(null);
          return;
        }
        enter({ from: piece.from, target: activeCandidate.target });
      } else {
        enter();
      }
    } else if (event.key === 'Escape') {
      if (shown) {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        setActiveKey(null);
      }
    }
  }

  return <div className="grid shrink-0 gap-2 px-3 py-2">
    <Popover open={shown} onOpenChange={next => { if (!next) { setOpen(false); setActiveKey(null); } }}>
      <PopoverAnchor asChild>
        <div className="flex items-center gap-1" data-untouched={untouched ? 'true' : 'false'}
          onCompositionStart={ime.onCompositionStart} onCompositionEnd={ime.onCompositionEnd}
          onPasteCapture={event => {
            const pasted = event.clipboardData.getData('text');
            if (!/[\r\n]/.test(pasted)) return;
            event.preventDefault();
            const joined = piecesOf(pasted).join(', ');
            const el = inputRef.current;
            const start = el?.selectionStart ?? text.length;
            const end = el?.selectionEnd ?? text.length;
            const next = `${text.slice(0, start)}${joined}${text.slice(end)}`;
            onDraftChange(prev => ({ ...prev, text: next }));
            setCaret(start + joined.length);
            setOpen(true);
            setActiveKey(null);
            setUntouched(false);
            setLimitAlert(false);
          }}>
          <SearchInput size="toolbar" role="combobox" aria-autocomplete="list" aria-expanded={shown}
            aria-controls={listId} aria-activedescendant={shown && activeIndex >= 0 ? `${listId}-${activeIndex}` : undefined}
            className="min-w-0 flex-1" aria-label={m('highlightSearchLabel')}
            placeholder={m('highlightSearchPlaceholder')} clearLabel={m('highlightClear')}
            value={text} inputRef={inputRef} onKeyDown={onKeyDown}
            onValueChange={next => {
              onDraftChange(prev => ({ ...prev, text: next }));
              setCaret(inputRef.current?.selectionStart ?? next.length);
              setOpen(true);
              setActiveKey(null);
              setUntouched(next.length === 0);
              setLimitAlert(false);
            }} />
          {piecesOf(text).length > 0 && (
            <Button type="button" size="toolbar" variant="secondary"
              onClick={() => { enter(); inputRef.current?.focus({ preventScroll: true }); }}>
              {m('highlightAdd')}
            </Button>
          )}
        </div>
      </PopoverAnchor>
      <PopoverContent align="end" padding="none" className="w-72"
        onOpenAutoFocus={event => { event.preventDefault(); }}
        onCloseAutoFocus={event => { event.preventDefault(); }}
        onInteractOutside={event => {
          if (event.target instanceof Node && inputRef.current?.parentElement?.contains(event.target)) {
            event.preventDefault();
          }
        }}>
        <ul id={listId} role="listbox" aria-label={m('highlightCandidates')} className="scrollbar-panel max-h-72 overflow-y-auto p-1">
          {list.map((each, i) => (
            <li key={candidateKey(each.target)} id={`${listId}-${i}`} role="option" aria-selected={i === activeIndex}
              ref={element => { if (i === activeIndex) element?.scrollIntoView?.({ block: 'nearest' }); }}
              className={cn(
                'flex cursor-pointer items-center gap-2 rounded-md px-2 py-1 text-xs hover:bg-surface-row-hover',
                i === activeIndex && 'popup-search-option-active forced-active-outline',
              )}
              onPointerDown={event => { event.preventDefault(); }}
              onClick={() => { enter({ from: piece.from, target: each.target }); }}>
              <span className="w-11 shrink-0 text-text-muted">{each.target.field}</span>
              <span className="min-w-0 flex-1">
                <span className="block break-words font-medium text-text-primary">{each.target.name}</span>
                {each.detail && <span className="block text-text-muted">{each.detail}</span>}
              </span>
              {hasTarget(each.target) && <Check className="size-3.5 shrink-0 text-text-muted" aria-label={m('highlightInList')} />}
            </li>
          ))}
        </ul>
        {count > list.length && (
          <p className="border-t border-border-subtle px-3 py-1.5 text-xs text-text-muted">
            {m('highlightCandidatesMore', { total: formatNumber(count, lang), shown: formatNumber(list.length, lang) })}
          </p>
        )}
      </PopoverContent>
    </Popover>

    {limitAlert && (
      <p role="alert" className="text-xs text-text-danger-label">
        {m('highlightLimitReached', { max: formatNumber(MAX_HIGHLIGHT_LINES, lang) })}
      </p>
    )}
    {missing.length > 0 && (
      <p role="alert" data-missing title={missing.join(', ')} className="truncate text-xs text-text-danger-label">
        {m('highlightNotFound', { names: missing.join(', ') })}
      </p>
    )}
    {several.length > 0 && (
      <div role="group" aria-label={m('highlightSameNameGroup')} data-several className="rounded-md border border-border-subtle text-xs">
        <div className="scrollbar-panel max-h-48 overflow-y-auto py-1">
          {several.map(({ name, fits }) => (
            <div key={name} role="group" aria-label={name}>
              <p className="px-2 py-1 text-text-secondary">
                <span className="font-medium text-text-primary">{name}</span> · {m('highlightSameNameCount', { count: formatNumber(fits.length, lang) })}
              </p>
              {fits.map(candidate => {
                const key = candidateKey(candidate.target);
                return <label key={key} className="flex cursor-pointer items-center gap-2 px-2 py-1 text-text-primary hover:bg-surface-row-hover">
                  <Checkbox checked={activePicked.has(key)} onCheckedChange={on => {
                    onDraftChange(prev => {
                      const next = new Set([...prev.picked].filter(id => currentSeveralKeys.has(id)));
                      if (on === true) next.add(key); else next.delete(key);
                      return { ...prev, picked: next };
                    });
                  }} />
                  <span>{candidate.detail ?? `${candidate.target.field} ${candidate.target.name}`}</span>
                </label>;
              })}
            </div>
          ))}
        </div>
        <div className="flex justify-end gap-1 border-t border-border-subtle p-1">
          <Button type="button" size="toolbar" variant="ghost" onClick={() => drop(several.map(each => each.name))}>
            {m('highlightCancel')}
          </Button>
          <Button type="button" size="toolbar" variant="secondary" disabled={!activePicked.size} onClick={pickSelected}>
            {m('highlightAddSelected', { count: formatNumber(activePicked.size, lang) })}
          </Button>
        </div>
      </div>
    )}
  </div>;
}

export function HighlightWindow(props: HighlightWindowProps) {
  const {
    area, geometry, onGeometryChange, onClose, onUndo, focusSearchOnOpen = true, onFocusedSearch,
    draft, onDraftChange, lines, grey, candidates, waferDenied, onRetryAccess,
    visitsStatus, visitsTooLarge, linksFailed = false, linksVersionChanged = false,
    onRetryVisits, onRetryLinks, onRefreshSummary,
    onAddMany, onMove, onRecolor, onSetOff, onRemove, onSetGrey, onStep,
  } = props;
  const m = useMessages(MCC_MESSAGES);
  const { lang, t } = useI18n();
  const titleId = useId();
  const windowBoxRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [movedNotice, setMovedNotice] = useState<{ readonly id: string; readonly position: number; readonly orderKey: string } | null>(null);
  const pendingFocusAfterDelete = useRef<{ kind: 'line'; id: string } | { kind: 'search' } | null>(null);
  const recoverFocusAfterUndo = useRef(false);
  const focusedRow = useRef<{ readonly id: string; readonly element: HTMLElement } | null>(null);

  const ids = useMemo(() => lines.map(item => item.id), [lines]);
  const currentOrderKey = ids.join('\0');

  const movedItem = movedNotice ? lines.find(entry => entry.id === movedNotice.id) : undefined;
  const noticeStale = Boolean(
    movedNotice && (!movedItem || movedItem.status === 'refused' || movedItem.label === null || movedNotice.orderKey !== currentOrderKey),
  );
  if (noticeStale) {
    setMovedNotice(null);
  }
  const activeMovedNotice = noticeStale ? null : movedNotice;
  const announcement = activeMovedNotice && movedItem && movedItem.label !== null
    ? m('highlightMoved', { label: movedItem.label, position: formatNumber(activeMovedNotice.position, lang) })
    : '';

  const moveByIndex = useCallback((id: string, toIndex: number) => {
    const from = ids.indexOf(id);
    if (from < 0 || from === toIndex) return;
    const beforeId = toIndex > from ? (ids[toIndex + 1] ?? null) : (ids[toIndex] ?? null);
    const nextIds = [...ids];
    const [moved] = nextIds.splice(from, 1);
    if (moved !== undefined) nextIds.splice(toIndex, 0, moved);
    onMove(id, beforeId);
    setMovedNotice({ id, position: toIndex + 1, orderKey: nextIds.join('\0') });
  }, [ids, onMove]);

  const reorder = useListReorder({ ids, onMove: moveByIndex });

  const focusRow = useCallback((id: string) => {
    const node = [...(listRef.current?.querySelectorAll<HTMLElement>('li[data-rule-id]') ?? [])]
      .find(el => el.dataset.ruleId === id);
    node?.focus({ preventScroll: true });
  }, []);

  /** Focus after a delete. The closing menu can drop it again, so a later turn repeats it unless the person has gone elsewhere since. */
  const applyPendingDeleteFocus = useCallback((later = true) => {
    const plan = pendingFocusAfterDelete.current;
    if (!plan) return;
    if (later) {
      pendingFocusAfterDelete.current = null;
      if (!isFocusUnclaimed(document) && !document.activeElement?.closest('[role="menu"][data-state="closed"]')) return;
    }
    if (plan.kind === 'line') focusRow(plan.id);
    else searchInputRef.current?.focus({ preventScroll: true });
  }, [focusRow]);

  useLayoutEffect(() => {
    if (recoverFocusAfterUndo.current) {
      recoverFocusAfterUndo.current = false;
      if (isFocusUnclaimed(document)) {
        const first = lines[0];
        if (first) focusRow(first.id);
        else searchInputRef.current?.focus({ preventScroll: true });
      }
    }
    if (pendingFocusAfterDelete.current) {
      applyPendingDeleteFocus(false);
      const frame = requestAnimationFrame(() => { applyPendingDeleteFocus(true); });
      return () => cancelAnimationFrame(frame);
    }
    const tracked = focusedRow.current;
    if (!tracked) return;
    const { id, element } = tracked;
    const doc = element.ownerDocument;
    if (!isFocusUnclaimed(doc) && doc.activeElement !== element) {
      focusedRow.current = null;
      return;
    }
    if (!element.isConnected || element.matches(':disabled')) {
      focusedRow.current = null;
      if (lines.some(entry => entry.id === id)) focusRow(id);
    }
  }, [lines, focusRow, applyPendingDeleteFocus]);

  const labels = useMemo<FloatingWindowLabels>(() => ({
    titleBar: m('highlightWindowMove'),
    menu: m('highlightWindowMenu'),
    positionGroup: m('highlightWindowPosGroup'),
    sizeGroup: m('highlightWindowSizeGroup'),
    place: {
      'top-left': m('highlightWindowTopLeft'),
      'top-right': m('highlightWindowTopRight'),
      'bottom-left': m('highlightWindowBottomLeft'),
      'bottom-right': m('highlightWindowBottomRight'),
      center: m('highlightWindowCenter'),
    },
    size: {
      small: m('highlightWindowSmall'),
      medium: m('highlightWindowMedium'),
      large: m('highlightWindowLarge'),
    },
    handle: {
      n: m('highlightWindowResize'),
      ne: m('highlightWindowResize'),
      e: m('highlightWindowResize'),
      se: m('highlightWindowResize'),
      s: m('highlightWindowResize'),
      sw: m('highlightWindowResize'),
      w: m('highlightWindowResize'),
      nw: m('highlightWindowResize'),
    },
    moved: () => m('highlightWindowMoved'),
    resized: () => m('highlightWindowResized'),
  }), [m]);

  const mode = area.width > 0 && area.height > 0 && !fitsArea(area, HIGHLIGHT_WINDOW_MIN) ? 'fill' : 'window';

  const coveredText = (item: HighlightLineView) => {
    const summary = item.summary;
    if (item.status === 'refused' || item.line.off || !summary || summary.covered <= 0) return null;
    const upper = summary.coveredBy ? lines.find(entry => entry.id === summary.coveredBy) : undefined;
    const upperLabel = upper?.label ?? undefined;
    const countText = formatNumber(summary.covered, lang);
    if (summary.covered >= summary.count) {
      return upperLabel
        ? m('highlightCoveredAllBy', { count: countText, label: upperLabel })
        : m('highlightCoveredAllUpper', { count: countText });
    }
    return upperLabel
      ? m('highlightCoveredSomeBy', { count: countText, label: upperLabel })
      : m('highlightCoveredSomeUpper', { count: countText });
  };

  function handleWindowKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.defaultPrevented) return;

    if (
      (event.code === 'KeyZ' || event.key.toLowerCase() === 'z')
      && (event.ctrlKey !== event.metaKey)
      && !event.shiftKey
      && !event.altKey
      && !event.repeat
    ) {
      const target = event.target instanceof HTMLElement ? event.target : null;
      const inEditable = target?.closest('input, textarea, [contenteditable="true"]');
      if (inEditable && !target?.closest('[data-untouched="true"]')) return;
      event.preventDefault();
      event.stopPropagation();
      recoverFocusAfterUndo.current = true;
      onUndo();
      return;
    }

    // Ignore Escape from portaled popovers/menus outside the window DOM.
    if (event.target instanceof Node && windowBoxRef.current && !windowBoxRef.current.contains(event.target)) return;

    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onClose();
    }
  }

  const isDeniedBanner = waferDenied || visitsStatus === 'denied';
  const showBanner = isDeniedBanner || visitsStatus === 'visits-failed'
    || visitsStatus === 'loading' || linksFailed || linksVersionChanged;
  const recovery = waferRecoveryActions({
    denied: isDeniedBanner,
    visitsFailed: visitsStatus === 'visits-failed',
    visitsTooLarge,
    linksRetryable: Boolean(onRetryLinks),
    linksVersionChanged,
  });
  const canRetryVisits = visitsStatus === 'visits-failed' && !visitsTooLarge;
  const retryFailedRead = () => {
    if (canRetryVisits) onRetryVisits();
    onRetryLinks?.();
  };
  const rowLabel = (item: HighlightLineView, index: number) =>
    item.label ?? m('highlightHiddenRow', { field: item.field, position: formatNumber(index + 1, lang) });
  const quiet = 'opacity-0 group-hover/line:opacity-100 has-[[data-state=open]]:opacity-100 group-has-[:focus-visible]/line:opacity-100 group-focus-visible/line:opacity-100';

  return <div ref={windowBoxRef} onKeyDown={handleWindowKeyDown}>
    <FloatingWindow
      area={area}
      geometry={geometry}
      onGeometryChange={onGeometryChange}
      minSize={HIGHLIGHT_WINDOW_MIN}
      mode={mode}
      title={m('highlight')}
      titleId={titleId}
      labels={labels}
      actions={
        <Button type="button" size="icon-xs" variant="ghost" aria-label={t('close')} title={t('close')} onClick={onClose}>
          <X className="size-3.5" aria-hidden />
        </Button>
      }
    >
      <section aria-label={m('highlightPanelLabel')} className="scrollbar-panel flex h-full min-h-0 flex-col overflow-y-auto">
        <AddNames inputRef={searchInputRef} focusOnMount={focusSearchOnOpen} onFocused={onFocusedSearch}
          draft={draft} onDraftChange={onDraftChange} lines={lines} candidates={candidates} onAddMany={onAddMany} />

        {showBanner && (
          <div className="flex shrink-0 items-center justify-between gap-2 border-t border-border-subtle bg-surface-sunken px-3 py-1.5 text-xs text-text-secondary">
            <span role={!isDeniedBanner && visitsStatus === 'loading' ? 'status' : 'alert'} className="min-w-0 truncate">
              {isDeniedBanner
                ? m('waferDenied')
                : visitsStatus === 'visits-failed'
                  ? m('waferVisitsFailed')
                  : linksVersionChanged
                    ? m('changedChunk')
                    : linksFailed
                      ? m('waferLinksFailed')
                      : m('highlightVisitsLoading')}
            </span>
            {((recovery.retryAccess && onRetryAccess) || recovery.retryRead || (recovery.refreshSummary && onRefreshSummary)) && (
              <span className="flex shrink-0 items-center gap-1">
                {recovery.retryAccess && onRetryAccess && (
                  <Button type="button" size="toolbar" variant="outline" onClick={onRetryAccess}>
                    {m('retryWafer')}
                  </Button>
                )}
                {recovery.retryRead && (
                  <Button type="button" size="toolbar" variant="outline" onClick={retryFailedRead}>
                    {m('retryWafer')}
                  </Button>
                )}
                {recovery.refreshSummary && onRefreshSummary && (
                  <Button type="button" size="toolbar" variant="outline" onClick={onRefreshSummary}>
                    {m('refreshSummary')}
                  </Button>
                )}
              </span>
            )}
          </div>
        )}

        <ul ref={listRef} aria-label={m('highlightListLabel')} className="relative flex-1 border-t border-border-subtle"
          onFocus={event => {
            if (!(event.target instanceof HTMLElement)) return;
            const rowEl = event.target.closest<HTMLElement>('li[data-rule-id]');
            if (rowEl?.dataset.ruleId) focusedRow.current = { id: rowEl.dataset.ruleId, element: event.target };
          }}
          onBlur={event => {
            const related = event.relatedTarget;
            if (related instanceof Node && !event.currentTarget.contains(related)) {
              focusedRow.current = null;
            } else if (related === null && event.target instanceof HTMLElement
              && event.target.isConnected && !event.target.matches(':disabled')
              && event.target.ownerDocument.activeElement !== event.target) {
              focusedRow.current = null;
            }
          }}>
          {!lines.length && (
            <li className="px-3 py-2 text-xs text-text-muted">{m('highlightEmptyGuide')}</li>
          )}
          {lines.map((item, i) => {
            const { line } = item;
            const isRefused = item.status === 'refused';
            const displayLabel = rowLabel(item, i);
            const row = reorder.row(item.id);
            const usedByOther = new Set(
              lines.filter(entry => entry.id !== item.id).map(entry => entry.line.color),
            );
            const covered = coveredText(item);
            const subDetail = !isRefused ? item.detail : undefined;
            const isFailedOrPartial = item.status === 'failed' || item.status === 'partial';

            return <li key={item.id} data-rule={displayLabel} data-rule-id={item.id} tabIndex={0}
              aria-label={`${displayLabel}${line.off ? ` · ${m('highlightOff')}` : ''}`}
              ref={row.rowProps.ref}
              onKeyDown={event => {
                row.rowProps.onKeyDown(event);
                if (event.defaultPrevented) return;
                if (!event.altKey && event.target === event.currentTarget && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
                  event.preventDefault();
                  const next = lines[i + (event.key === 'ArrowDown' ? 1 : -1)];
                  if (next) focusRow(next.id);
                }
              }}
              className={cn(
                'group/line relative flex min-h-8 flex-wrap items-start gap-x-1 py-1 pl-5 pr-1 text-xs hover:bg-surface-row-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus-ring',
                row.dragging && '[&>*]:opacity-50',
                row.insertion === 'before' && 'border-t-2 border-border-selected', row.insertion === 'after' && 'border-b-2 border-border-selected',
              )}>
              <span aria-hidden data-grip title={m('highlightReorder')}
                ref={row.handleProps.ref} onPointerDown={row.handleProps.onPointerDown}
                className={cn('absolute left-0.5 top-1 flex h-6 w-4 cursor-grab touch-none items-center justify-center text-text-muted', quiet)}>
                <GripVertical className="size-3.5" />
              </span>

              <Button type="button" size="icon-xs" variant="ghost" className="size-6"
                aria-label={line.off ? m('highlightTurnOnLine', { label: displayLabel }) : m('highlightTurnOffLine', { label: displayLabel })}
                title={line.off ? m('highlightTurnOn') : m('highlightTurnOff')}
                onClick={() => onSetOff(item.id, !line.off)}>
                {line.off ? <EyeOff className="size-3.5" aria-hidden /> : <Eye className="size-3.5" aria-hidden />}
              </Button>

              <span className={cn('flex h-6 items-center', line.off && 'opacity-40')}>
                <ColorChoice label={displayLabel} color={line.color} usedByOther={usedByOther}
                  onPick={next => { if (next !== line.color) onRecolor(item.id, next); }} />
              </span>

              <span className={cn('min-w-0 flex-1 break-words break-keep py-1 leading-4', line.off ? 'text-text-muted' : 'text-text-primary')}>
                {displayLabel}
              </span>

              {!isRefused && (
                <span className="inline-flex shrink-0 items-center tabular-nums text-text-secondary">
                  {item.count === 0 ? (
                    item.status === 'reading' ? (
                      <span className="px-1 text-xs text-text-muted">{m('highlightLoading')}</span>
                    ) : isFailedOrPartial ? (
                      <span className="px-1 text-xs text-text-warning-label">{m('highlightPartial')}</span>
                    ) : (
                      <span className="px-1 text-xs text-text-muted">{m('highlightNoMatch')}</span>
                    )
                  ) : (
                    <>
                      <span className={cn('flex', item.position === null && quiet)}>
                        <Button type="button" size="icon-xs" variant="ghost" className="size-6"
                          aria-label={m('highlightStepPrev', { label: displayLabel })} title={m('highlightStepPrevShort')}
                          disabled={!item.previousBarId}
                          onClick={() => { if (item.previousBarId) onStep(item.id, item.previousBarId); }}>
                          <ChevronLeft className="size-3.5" aria-hidden />
                        </Button>
                      </span>
                      <span className="min-w-12 text-right text-xs">
                        {item.position !== null
                          ? `${formatNumber(item.position, lang)}/${formatNumber(item.count, lang)}`
                          : m('highlightCount', { count: formatNumber(item.count, lang) })}
                      </span>
                      <span className={cn('flex', item.position === null && quiet)}>
                        <Button type="button" size="icon-xs" variant="ghost" className="size-6"
                          aria-label={m('highlightStepNext', { label: displayLabel })} title={m('highlightStepNextShort')}
                          disabled={!item.nextBarId}
                          onClick={() => { if (item.nextBarId) onStep(item.id, item.nextBarId); }}>
                          <ChevronRight className="size-3.5" aria-hidden />
                        </Button>
                      </span>
                    </>
                  )}
                </span>
              )}

              <span className={cn('flex', quiet)}>
                <DropdownMenu modal={false}>
                  <DropdownMenuTrigger asChild>
                    <Button type="button" size="icon-xs" variant="ghost" className="size-6"
                      aria-label={m('highlightMoreLine', { label: displayLabel })} title={m('highlightMore')}>
                      <Ellipsis className="size-3.5" aria-hidden />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" onCloseAutoFocus={event => {
                    if (pendingFocusAfterDelete.current) {
                      event.preventDefault();
                      applyPendingDeleteFocus();
                    }
                  }}>
                    <DropdownMenuItem disabled={i === 0} onSelect={() => moveByIndex(item.id, 0)}>
                      <ArrowUpToLine className="size-3.5" aria-hidden />{m('highlightMoveTop')}
                    </DropdownMenuItem>
                    <DropdownMenuItem disabled={i === lines.length - 1} onSelect={() => moveByIndex(item.id, lines.length - 1)}>
                      <ArrowDownToLine className="size-3.5" aria-hidden />{m('highlightMoveBottom')}
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onSelect={() => {
                      const next = lines[i + 1] ?? lines[i - 1];
                      pendingFocusAfterDelete.current = next ? { kind: 'line', id: next.id } : { kind: 'search' };
                      onRemove(item.id);
                    }}>
                      <Trash2 className="size-3.5" aria-hidden />{m('highlightDelete')}
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </span>

              {(isRefused || subDetail || covered || ((item.status === 'reading' || isFailedOrPartial) && item.count > 0)) && (
                <span className="basis-full pb-0.5 pl-14 pr-2 leading-4">
                  {isRefused && <span className="block text-text-warning-label">{m('highlightNoPermission')}</span>}
                  {item.status === 'reading' && item.count > 0 && <span className="block text-text-muted">{m('highlightLoading')}</span>}
                  {isFailedOrPartial && item.count > 0 && <span className="block text-text-warning-label">{m('highlightPartial')}</span>}
                  {subDetail && <span className="block text-text-muted">{subDetail}</span>}
                  {covered && <span data-covered className="block text-text-secondary">{covered}</span>}
                </span>
              )}
            </li>;
          })}
        </ul>

        <div data-all className="flex h-8 shrink-0 items-center gap-1 border-t border-border-subtle pl-5 pr-3 text-xs">
          <Button type="button" size="icon-xs" variant="ghost" className="size-6"
            aria-pressed={grey}
            aria-label={grey ? m('highlightAllTurnOff') : m('highlightAllTurnOn')}
            title={grey ? m('highlightAllToOriginal') : m('highlightAllToGrey')}
            onClick={() => onSetGrey(!grey)}>
            {grey ? <Eye className="size-3.5" aria-hidden /> : <EyeOff className="size-3.5" aria-hidden />}
          </Button>
          <span className={cn('mx-1 flex', !grey && 'opacity-40')}>
            <HighlightSwatch color="remainder" />
          </span>
          <span className={grey ? 'text-text-primary' : 'text-text-muted'}>{m('highlightAll')}</span>
        </div>

        <div role="status" aria-live="polite" className="sr-only">{announcement}</div>
      </section>
    </FloatingWindow>
  </div>;
}

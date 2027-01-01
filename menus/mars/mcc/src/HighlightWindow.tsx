import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { ArrowDownToLine, ArrowUpToLine, ChevronLeft, ChevronRight, Ellipsis, Eye, EyeOff, GripVertical, Undo2, X } from 'lucide-react';
import {
  FloatingWindow, fitsArea, useListReorder, useTimelineCanUndo,
  type FloatingArea, type FloatingGeometry, type FloatingWindowLabels, type TimelineView,
} from '@ap/components';
import { formatNumber } from '@ap/contracts';
import { useI18n, useMessages } from '@ap/kernel';
import {
  Button, cn, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
  Popover, PopoverContent, PopoverTrigger, SearchInput, ToggleGroup, ToggleGroupItem, isFocusUnclaimed, useFocusHome, useImeEnterGuard, useRowRemoval,
} from '@ap/ui';
import { type HighlightTarget } from './barHighlight';
import { HIGHLIGHT_COLORS, MAX_HIGHLIGHT_LINES, type AddHighlightsResult, type HighlightColor } from './highlightList';
import { type HighlightLineView, type WaferProblem } from './highlightLineView';
import { HIGHLIGHT_WINDOW_MIN, type HighlightCandidate } from './highlightSearch';
import { PICKER_RESERVED_HEIGHT } from './pickerLayout';
import {
  HighlightCandidateBrowser, piecesOf, useCandidateBrowser,
  type ChosenBarHighlightInfo, type WaferVisitsReadStatus,
} from './HighlightCandidateBrowser';
import { MCC_MESSAGES } from './messages';

export type HighlightSearchDraft = {
  readonly text: string;
};

export const EMPTY_HIGHLIGHT_DRAFT: HighlightSearchDraft = {
  text: '',
};

const PICKER_MAX_HEIGHT_PX = 212;
const TITLE_HEIGHT_PX = 40;
const SEARCH_BLOCK_HEIGHT_PX = 44;
// Keep room for the title, search, gap, one selected row, footer and window border.
const NON_PICKER_HEIGHT_PX = TITLE_HEIGHT_PX + SEARCH_BLOCK_HEIGHT_PX + 4 + 32 + 32 + 2;

function HighlightSwatch({ color, round = false, className }: { color: HighlightColor | 'remainder'; round?: boolean; className?: string }) {
  if (color === 'remainder') {
    return <span aria-hidden className={cn('inline-block size-3 shrink-0 bg-chart-remainder', round ? 'rounded-full' : 'rounded-xs', className)} />;
  }
  return <span aria-hidden className={cn('inline-block size-3 shrink-0', round ? 'rounded-full' : 'rounded-xs', className)}
    // eslint-disable-next-line shadcn/no-inline-styles -- MCC highlight palette variables (--mcc-highlight-1..5)
    style={{ backgroundColor: `rgb(var(--mcc-highlight-${color}))` }} />;
}

/** What the wafer reads say above the list, with what may help. */
export type HighlightNotice = {
  /** What can be done about it: the words may grow while the button stays the same one. */
  readonly kind: WaferProblem['kind'] | 'reading';
  readonly text: string;
  readonly action: { readonly label: string; readonly run: () => void } | null;
};

export type HighlightWindowProps = {
  area: FloatingArea;
  geometry: FloatingGeometry;
  onGeometryChange: (next: FloatingGeometry) => void;
  onClose: () => void;
  onUndo: () => void;
  view: TimelineView;
  focusSearchOnOpen?: boolean;
  onFocusedSearch?: () => void;
  draft: HighlightSearchDraft;
  onDraftChange: (next: HighlightSearchDraft | ((prev: HighlightSearchDraft) => HighlightSearchDraft)) => void;
  lines: readonly HighlightLineView[];
  grey: boolean;
  candidates: readonly HighlightCandidate[];
  /** The wafer and Lot names are read, so a name without a match does not exist in this query. */
  namesKnown: boolean;
  waferDenied: boolean;
  waferVisitsStatus: WaferVisitsReadStatus;
  chosenBar: ChosenBarHighlightInfo | null;
  notices: readonly HighlightNotice[];
  onPickerOpen?: () => void;
  onAddMany: (targets: readonly HighlightTarget[]) => AddHighlightsResult;
  onAddChosenBarTarget: (target: HighlightTarget) => AddHighlightsResult;
  onMove: (id: string, beforeId: string | null) => void;
  onRecolor: (id: string, color: HighlightColor) => void;
  onSetOff: (id: string, off: boolean) => void;
  onRemove: (id: string) => void;
  onRemoveMany: (ids: readonly string[]) => void;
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

export function HighlightWindow(props: HighlightWindowProps) {
  const {
    area, geometry, onGeometryChange, onClose, onUndo, view, focusSearchOnOpen = true, onFocusedSearch,
    draft, onDraftChange, lines, grey, candidates, namesKnown, waferDenied, waferVisitsStatus,
    chosenBar, notices, onPickerOpen,
    onAddMany, onAddChosenBarTarget, onMove, onRecolor, onSetOff, onRemove, onRemoveMany, onSetGrey, onStep,
  } = props;
  const m = useMessages(MCC_MESSAGES);
  const { lang, t } = useI18n();
  const canUndo = useTimelineCanUndo(view);
  const titleId = useId();
  const windowBoxRef = useRef<HTMLDivElement>(null);
  const undoRef = useRef<HTMLButtonElement>(null);
  const pickerFocusHome = useFocusHome<HTMLDivElement>();
  const pickerSurfaceRef = pickerFocusHome.ref;
  const pickerDropdownRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const ime = useImeEnterGuard();
  const composingRef = useRef(false);
  const ignoreComposingEscapeClear = useRef(false);
  const [pickerOpen, setPickerOpen] = useState(() => lines.length === 0 || (chosenBar?.targets.length ?? 0) > 0);
  const [movedNotice, setMovedNotice] = useState<{ readonly id: string; readonly position: number; readonly orderKey: string } | null>(null);
  const recoverFocusAfterUndo = useRef(false);
  const focusedRow = useRef<{ readonly id: string; readonly element: HTMLElement } | null>(null);
  const removal = useRowRemoval(searchInputRef);
  const wasPickerOpen = useRef(false);

  // C2: opening the picker asks again for the chosen bar's window, just like opening the bar menu.
  useEffect(() => {
    const justOpened = pickerOpen && !wasPickerOpen.current;
    wasPickerOpen.current = pickerOpen;
    if (justOpened) onPickerOpen?.();
  }, [pickerOpen, onPickerOpen]);

  const mode = area.width > 0 && area.height > 0 && !fitsArea(area, HIGHLIGHT_WINDOW_MIN) ? 'fill' : 'window';
  const windowHeight = mode === 'fill' ? area.height : area.height > 0
    ? Math.min(Math.max(geometry.height, HIGHLIGHT_WINDOW_MIN.height), area.height)
    : geometry.height;
  const windowTop = mode === 'fill' ? 0 : Math.max(0, Math.min(geometry.y, area.height - windowHeight));
  // Keep the chosen-bar group's opening size based on plot room. The window itself clips and scrolls the candidate surface.
  const chosenRoom = (area.height || windowHeight) - windowTop - TITLE_HEIGHT_PX - SEARCH_BLOCK_HEIGHT_PX - 4;

  const browser = useCandidateBrowser({
    text: draft.text,
    pickerOpen,
    room: chosenRoom,
    candidates,
    lines,
    waferDenied,
    waferVisitsStatus,
    chosenBar,
    onAddMany,
    onAddChosenBarTarget,
    onRemove,
    onRemoveMany,
  });
  const pickerHeight = Math.max(0, Math.min(
    windowHeight - NON_PICKER_HEIGHT_PX,
    Math.max(PICKER_MAX_HEIGHT_PX, browser.chosenHeight + PICKER_RESERVED_HEIGHT),
  ));

  const closePicker = useCallback(() => {
    setPickerOpen(false);
    browser.setActiveIndex(-1);
  }, [browser]);

  const keepsPickerOpen = useCallback((target: EventTarget | null) =>
    target instanceof Node && (pickerSurfaceRef.current?.contains(target) || listRef.current?.contains(target) || undoRef.current?.contains(target)), [pickerSurfaceRef]);

  // Candidate and selected rows share the window body. A press on a selected row must not move it.
  useEffect(() => {
    if (!pickerOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!keepsPickerOpen(event.target)) closePicker();
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => document.removeEventListener('pointerdown', onPointerDown, true);
  }, [pickerOpen, closePicker, keepsPickerOpen]);

  useEffect(() => {
    if (!focusSearchOnOpen) return;
    searchInputRef.current?.focus({ preventScroll: true });
    onFocusedSearch?.();
  }, [focusSearchOnOpen, onFocusedSearch]);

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

  const reorder = useListReorder({ ids, onMove: moveByIndex, animate: true });

  const focusRow = useCallback((id: string) => {
    const node = [...(listRef.current?.querySelectorAll<HTMLElement>('li[data-rule-id]') ?? [])]
      .find(el => el.dataset.ruleId === id);
    node?.focus({ preventScroll: true });
  }, []);

  useLayoutEffect(() => {
    if (recoverFocusAfterUndo.current) {
      recoverFocusAfterUndo.current = false;
      if (isFocusUnclaimed(document)) {
        const first = lines[0];
        if (first) focusRow(first.id);
        else searchInputRef.current?.focus({ preventScroll: true });
      }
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
  }, [lines, focusRow]);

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

  const hasPickerMessages = browser.limitAlert || browser.unmatchedNames.length > 0 || notices.some(notice => notice.kind !== 'reading');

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

  function handleEscape(event: ReactKeyboardEvent<HTMLElement>) {
    if (composingRef.current || event.nativeEvent.isComposing) {
      // Let the IME cancel its composition; prevent SearchInput's built-in Escape clear and window close.
      ignoreComposingEscapeClear.current = true;
      queueMicrotask(() => { ignoreComposingEscapeClear.current = false; });
      event.stopPropagation();
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    if (pickerOpen) {
      closePicker();
      searchInputRef.current?.focus({ preventScroll: true });
    } else {
      onClose();
    }
  }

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

    // Ignore Escape from portaled popovers/menus (e.g. ColorChoice, row DropdownMenu) outside the window DOM.
    if (event.target instanceof Node && windowBoxRef.current && !windowBoxRef.current.contains(event.target)) return;

    if (event.key === 'Escape') {
      handleEscape(event);
    }
  }

  const rowLabel = (item: HighlightLineView, index: number) =>
    item.label ?? m('highlightHiddenRow', { field: item.field, position: formatNumber(index + 1, lang) });
  const quiet = 'opacity-0 group-hover/line:opacity-100 has-[[data-state=open]]:opacity-100 group-has-[:focus-visible]/line:opacity-100 group-focus-visible/line:opacity-100';

  const pickerFooter = hasPickerMessages || notices.length > 0 ? (
    <div data-picker-messages={hasPickerMessages ? '' : undefined} className="grid shrink-0 gap-1 border-t border-border-subtle bg-surface-sunken px-2.5 py-1.5">
      {browser.limitAlert && (
        <p role="alert" className="text-xs text-text-danger-label">
          {m('highlightLimitReached', { max: formatNumber(MAX_HIGHLIGHT_LINES, lang) })}
        </p>
      )}
      {browser.unmatchedNames.length > 0 && !namesKnown && (
        <p role="status" title={browser.unmatchedNames.join(', ')} className="truncate text-xs text-text-secondary">
          {m('highlightNotChecked', { names: browser.unmatchedNames.join(', ') })}
        </p>
      )}
      {browser.unmatchedNames.length > 0 && namesKnown && (
        <p role="alert" data-missing title={browser.unmatchedNames.join(', ')} className="truncate text-xs text-text-danger-label">
          {m('highlightNotFound', { names: browser.unmatchedNames.join(', ') })}
        </p>
      )}
      {notices.map(({ kind, text, action }) => (
        <div key={kind} className="flex items-center justify-between gap-2 text-xs text-text-secondary">
          <span role={kind === 'reading' ? 'status' : undefined} className="min-w-0 break-words">{text}</span>
          {action && <Button type="button" size="toolbar" variant="outline" className="shrink-0" onClick={action.run}>{action.label}</Button>}
        </div>
      ))}
    </div>
  ) : null;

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
      actions={<>
        <Button ref={undoRef} type="button" size="icon-xs" variant="ghost"
          aria-label={m('highlightUndoView')} title={m('highlightUndoView')} aria-disabled={!canUndo}
          onClick={() => { if (canUndo) onUndo(); }}>
          <Undo2 className="size-3.5" aria-hidden />
        </Button>
        <Button type="button" size="icon-xs" variant="ghost" aria-label={t('close')} title={t('close')} onClick={onClose}>
          <X className="size-3.5" aria-hidden />
        </Button>
      </>}
    >
      <section aria-label={m('highlightPanelLabel')} className="flex h-full min-h-0 flex-col"
        onBlur={event => {
          if (!pickerOpen || keepsPickerOpen(event.relatedTarget)) return;
          if (!event.relatedTarget && (!event.target.isConnected || isFocusUnclaimed(event.currentTarget.ownerDocument))) return;
          closePicker();
        }}>
        {/* Rule 1 / C18: one persistent picker surface and focus home in the window DOM. */}
        <div
          ref={pickerSurfaceRef}
          tabIndex={pickerFocusHome.tabIndex}
          className="shrink-0 px-3 py-2 outline-none"
          data-untouched={draft.text.length === 0 ? 'true' : 'false'}
          onFocus={event => {
            pickerFocusHome.onFocus(event);
            if (event.target === event.currentTarget && isFocusUnclaimed(event.currentTarget.ownerDocument)) {
              searchInputRef.current?.focus({ preventScroll: true });
            }
          }}
          onBlur={pickerFocusHome.onBlur}
          onKeyDown={event => {
            if (event.key === 'Escape') handleEscape(event);
          }}
          onCompositionStart={() => {
            composingRef.current = true;
            ime.onCompositionStart();
          }}
          onCompositionEnd={event => {
            composingRef.current = false;
            ime.onCompositionEnd(event);
          }}
          onPasteCapture={event => {
            const pasted = event.clipboardData.getData('text');
            if (!/[\r\n]/.test(pasted)) return;
            event.preventDefault();
            const joined = piecesOf(pasted).join(', ');
            const el = searchInputRef.current;
            const start = el?.selectionStart ?? draft.text.length;
            const end = el?.selectionEnd ?? draft.text.length;
            const next = `${draft.text.slice(0, start)}${joined}${draft.text.slice(end)}`;
            onDraftChange({ text: next });
            setPickerOpen(true);
            browser.setActiveIndex(-1);
            browser.clearLimitAlert();
          }}
        >
          <div onPointerDown={() => { setPickerOpen(true); }} onClick={() => { setPickerOpen(true); }}>
            <SearchInput
              size="toolbar"
              role="combobox"
              aria-autocomplete="list"
              aria-expanded={pickerOpen}
              aria-controls={pickerOpen ? browser.listId : undefined}
              aria-activedescendant={pickerOpen ? browser.activeDescendantId : undefined}
              className="w-full"
              aria-label={m('highlightSearchLabel')}
              placeholder={m('highlightSearchLabel')}
              clearLabel={m('highlightClear')}
              value={draft.text}
              inputRef={searchInputRef}
              onKeyDown={event => {
                if (event.key === 'Escape') {
                  handleEscape(event);
                  return;
                }
                if (ime.isComposingEnter(event)) return;
                browser.handleListKeyDown(event, {
                  isOpen: pickerOpen,
                  openList: () => setPickerOpen(true),
                });
              }}
              onValueChange={next => {
                if (ignoreComposingEscapeClear.current) return;
                onDraftChange({ text: next });
                if (next.length > 0) setPickerOpen(true);
                browser.setActiveIndex(-1);
                browser.clearLimitAlert();
              }}
            />
          </div>

          {pickerOpen && (
            <div
              ref={pickerDropdownRef}
              data-picker-dropdown=""
              // eslint-disable-next-line shadcn/no-inline-styles -- space left in the resized window for scrolling candidates
              style={{ maxHeight: pickerHeight }}
              className="scrollbar-panel mt-1 flex flex-col overflow-y-auto rounded-md border border-border-subtle bg-surface-card"
            >
              <HighlightCandidateBrowser model={browser} surfaceRef={pickerDropdownRef} footer={pickerFooter} />
            </div>
          )}
        </div>

        <div className="scrollbar-panel flex min-h-0 flex-1 flex-col overflow-y-auto">
          {!pickerOpen && notices.map(({ kind, text, action }) => (
            <div key={kind}
              className="flex shrink-0 items-center justify-between gap-2 border-t border-border-subtle bg-surface-sunken px-3 py-1.5 text-xs text-text-secondary">
              <span role={kind === 'reading' ? 'status' : undefined} className="min-w-0 break-words">{text}</span>
              {action && <Button type="button" size="toolbar" variant="outline" className="shrink-0" onClick={action.run}>{action.label}</Button>}
            </div>
          ))}

        <ul ref={listRef} aria-label={m('highlightListLabel')} className="relative isolate flex-1 border-t border-border-subtle"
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
            const rowTargetRef = removal.target(item.id);

            return <li key={item.id} data-rule={displayLabel} data-rule-id={item.id} tabIndex={0}
              aria-label={`${displayLabel}${line.off ? ` · ${m('highlightOff')}` : ''}`}
              ref={node => {
                row.rowProps.ref(node);
                const cleanup = rowTargetRef(node);
                return () => {
                  cleanup?.();
                  row.rowProps.ref(null);
                };
              }}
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
                'group/line relative flex min-h-8 flex-wrap items-start gap-x-0.5 py-1 pl-4 pr-1 text-xs focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus-ring',
                row.dragging
                  ? 'z-10 rounded-md bg-surface-card-elevated shadow-md ring-1 ring-border-strong forced-active-outline'
                  : 'bg-surface-card hover:bg-surface-row-hover',
              )}>
              <span aria-hidden data-grip title={m('highlightReorder')}
                ref={row.handleProps.ref} onPointerDown={row.handleProps.onPointerDown}
                className={cn('absolute left-0.5 top-1 flex h-6 w-3.5 cursor-grab touch-none items-center justify-center text-text-muted', lines.length < 2 && quiet, row.dragging && 'cursor-grabbing opacity-100')}>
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
                <span className="inline-flex h-6 shrink-0 items-center tabular-nums text-text-secondary">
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
                      <span className={cn('flex h-6 items-center', item.position === null && quiet)}>
                        <Button type="button" size="icon-xs" variant="ghost" className="size-5"
                          aria-label={m('highlightStepPrev', { label: displayLabel })} title={m('highlightStepPrevShort')}
                          disabled={!item.previousBarId}
                          onClick={() => { if (item.previousBarId) onStep(item.id, item.previousBarId); }}>
                          <ChevronLeft className="size-3.5" aria-hidden />
                        </Button>
                      </span>
                      <span className="min-w-10 text-right text-xs">
                        {item.position !== null
                          ? `${formatNumber(item.position, lang)}/${formatNumber(item.count, lang)}`
                          : m('highlightCount', { count: formatNumber(item.count, lang) })}
                      </span>
                      <span className={cn('flex h-6 items-center', item.position === null && quiet)}>
                        <Button type="button" size="icon-xs" variant="ghost" className="size-5"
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

              <span className={cn('flex h-6 items-center', quiet)}>
                <DropdownMenu modal={false}>
                  <DropdownMenuTrigger asChild>
                    <Button type="button" size="icon-xs" variant="ghost" className="size-5"
                      aria-label={m('highlightMoreLine', { label: displayLabel })} title={m('highlightMore')}>
                      <Ellipsis className="size-3.5" aria-hidden />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem disabled={i === 0} onSelect={() => reorder.move(item.id, 0)}>
                      <ArrowUpToLine className="size-3.5" aria-hidden />{m('highlightMoveTop')}
                    </DropdownMenuItem>
                    <DropdownMenuItem disabled={i === lines.length - 1} onSelect={() => reorder.move(item.id, lines.length - 1)}>
                      <ArrowDownToLine className="size-3.5" aria-hidden />{m('highlightMoveBottom')}
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </span>

              <span className={cn('flex h-6 items-center', quiet)}>
                <Button type="button" size="icon-xs" variant="ghost" className="size-5"
                  ref={removal.control(item.id)}
                  aria-label={m('highlightDeleteLine', { label: displayLabel })} title={m('highlightDelete')}
                  onClick={() => onRemove(item.id)}>
                  <X className="size-3.5" aria-hidden />
                </Button>
              </span>

              {(isRefused || subDetail || covered || ((item.status === 'reading' || isFailedOrPartial) && item.count > 0)) && (
                <span className="basis-full pb-0.5 pl-13 pr-2 leading-4">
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
        </div>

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

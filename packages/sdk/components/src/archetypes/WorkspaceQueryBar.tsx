import { createContext, useCallback, useContext, useId, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { Info, Pin, PinOff, X } from 'lucide-react';
import { useI18n, useMessages } from '@ap/kernel';
import { useReadOnlyPreviewDisclosureDismissal, useReadOnlyPreviewGestures } from '@ap/kernel/host';
import { COMPONENTS_MESSAGES } from '../messages';
import { Button, cn, FocusTooltip, Popover, PopoverAnchor, PopoverContent, PopoverTrigger, TransientOverlayScope, useMovableHost, isFocusUnclaimed } from '@ap/ui';
import type { PageFilterAppliedChip, PageFilterSummaryItem } from '../filters/PageFilterBar';
import { bindInlineEditorEscape, isInlineEditor, type EditorState, type PageExtension } from './usePageExtension';
import type { PageHeadFocus } from './usePageHeadFocus';
import { useCompactPageDensity } from '../pageDensity';
import { focusPageFallback } from '../state/pageFocus';
import { useDetachFocusFallback } from '../state/useDetachFocusFallback';
import { itemAt } from '../itemAt';
import { lineFoldOrder, useLineFold } from './lineFold';

type PublishSummary = (summary: readonly PageFilterSummaryItem[]) => () => void;
/** Only the page editor publishes its filter summaries; panel-local filters never reach this line. */
export const WorkspacePageFilterSummaryContext = createContext<PublishSummary | null>(null);

type ContextLinePage = {
  active: boolean;
  extension: PageExtension | null;
  notes: readonly ReactNode[];
  noticeStatus: ReactNode;
  summary: readonly PageFilterSummaryItem[];
  pending: string;
  issues: string;
  registerToolbar: () => () => void;
};

type ChipsWatch = { watch: (lane: HTMLElement | null) => void; list: RefObject<HTMLDivElement | null> };

/** Page-owned controls reach the shell's query-bar region without a reverse package dependency. */
export const WorkspaceQueryBarContext = createContext<{
  status: ReactNode;
  parameterTarget: HTMLDivElement | null;
  setParameterTarget: (target: HTMLDivElement | null) => void;
  toolbarTarget: HTMLDivElement | null;
  setToolbarTarget: (target: HTMLDivElement | null) => void;
  legacyFolded?: boolean;
  /** Carries keyboard focus over a place change of the page head. */
  focus?: Pick<PageHeadFocus, 'controls' | 'watch' | 'isMoving'>;
  /** The page watches the applied chips and their `+n` list: focus there must outlive the whole line, which draws both. */
  chips?: ChipsWatch;
  live?: { pinnedTarget: HTMLDivElement | null };
  line?: ContextLinePage;
} | null>(null);

/**
 * The page head a one-line page puts at both ends of its conditions line; null on a page that draws its own title row. `tail` gets what
 * has no room on the line, the workspace's tools and the actions on the conditions, to put in the page's `⋯` (`menu`). Both draw nothing
 * until the line is up. `corner` is the room of a host control drawn over the end of the line: it stands beside the line, not on it.
 */
export const PageLineHeadContext = createContext<{
  lead: (tight: boolean, squeeze?: boolean) => ReactNode;
  tail: (menu: RefObject<HTMLButtonElement | null>, tools: ReactNode) => ReactNode;
  corner: ReactNode;
  /** The corner holds buttons of the host, which follow the line's own ones at their distance. */
  hosted: boolean;
} | null>(null);
/** Closes the page's `⋯` without pulling focus back to it, for a row there that opens a layer outside the menu. */
export const LeavePageMenuContext = createContext<() => void>(() => {});

const MESSAGES = {
  page: COMPONENTS_MESSAGES.workspacePageConditions,
  more: { ko: '나머지 조건', en: 'Remaining conditions' },
  moreCount: { ko: '조건 {count}개 더 보기', en: '{count} more conditions' },
  moreOne: { ko: '조건 1개 더 보기', en: '1 more condition' },
  pin: COMPONENTS_MESSAGES.pinEditor,
  unpin: COMPONENTS_MESSAGES.unpinEditor,
};

type QueryEditor =
  | { queryOpen: boolean; queryEditorId: string; onQueryChip: (event: MouseEvent<HTMLButtonElement>) => void; queryHandle: ReactNode; liveEditor?: undefined }
  | { liveEditor: { label: string; handle: { expand: string; collapse: string }; content: ReactNode; icon: ReactNode; handleRef: React.RefObject<HTMLButtonElement | null> } };

type LineProps = QueryEditor & {
  /** `onClear` puts a clear button on the chip and fills it: a condition somebody brought here, not one this screen started with. */
  query: readonly PageFilterAppliedChip[];
  selection?: ReactNode;
  pinnedTarget?: HTMLDivElement | null;
  actions: ReactNode;
  /** `actions` hold something to press now, such as a changed query to run: they stay on a one-line page's line too. */
  actionsNeeded?: boolean;
  chip: { query: string; page: string };
};

const EMPTY_LINE: LineProps = {
  query: [], queryOpen: false, queryEditorId: '', onQueryChip: () => {},
  queryHandle: null, actions: null, chip: { query: '', page: '' },
};

type Chip = PageFilterAppliedChip & { tone: 'query' | 'page' };
const chipKey = (item: Chip) => `${item.tone}:${item.key}`;
const LANE = 'flex min-w-0 items-center gap-1';
const FOCUS = 'focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring';

function ChipText({ item }: { item: PageFilterSummaryItem }) {
  return <span className="min-w-0 truncate"><span className="text-text-secondary">{item.label}</span>{' '}<span className="font-medium text-text-primary">{item.value}</span></span>;
}

function ClearChip({ item, watch }: { item: Chip; watch: (node: HTMLElement | null) => void }) {
  return <button ref={watch} type="button" aria-label={item.clearLabel} title={item.clearLabel} onClick={item.onClear}
    className={cn('grid size-6 shrink-0 place-items-center rounded-xs hover:bg-surface-row-hover', FOCUS)}><X className="size-3" aria-hidden /></button>;
}

type ChipFit = { count: number; short: readonly number[] };
const sameChipFit = (a: ChipFit, b: ChipFit) => a.count === b.count && a.short.length === b.short.length && a.short.every((item, index) => item === b.short[index]);

/** Read the real chip widths and reserve the correct width for the eventual +n count. */
function useChipFit(count: number, keys: string, beforeFit: (expectedFit: number, changed: boolean) => void) {
  const lane = useRef<HTMLDivElement>(null);
  const probe = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState<ChipFit>({ count, short: [] });
  const committedFit = useRef(fit.count);
  useLayoutEffect(() => { committedFit.current = fit.count; }, [fit.count]);
  useLayoutEffect(() => {
    const container = lane.current;
    const measure = probe.current;
    if (!container || !measure) return;
    const update = () => {
      const nodes = Array.from(measure.children);
      const width = container.getBoundingClientRect().width;
      const gap = parseFloat(getComputedStyle(measure).columnGap) || 0;
      const shortNodes = new Map<number, Element>();
      for (const node of nodes.slice(count)) {
        const shortIndex = node.getAttribute('data-context-chip-short');
        if (shortIndex !== null) shortNodes.set(Number(shortIndex), node);
      }
      let used = 0;
      let visible = 0;
      const short: number[] = [];
      for (const [index, node] of nodes.slice(0, count).entries()) {
        const lead = index > 0 ? gap : 0;
        const full = node.getBoundingClientRect().width;
        const remaining = count - index - 1;
        const more = remaining > 0 ? itemAt(nodes, count + String(remaining).length - 1).getBoundingClientRect().width + gap : 0;
        if (used + lead + full + more <= width) {
          used += lead + full;
          visible = index + 1;
          continue;
        }
        const shortNode = shortNodes.get(index);
        if (shortNode) {
          const narrow = shortNode.getBoundingClientRect().width;
          if (used + lead + narrow + more <= width) {
            used += lead + narrow;
            visible = index + 1;
            short.push(index);
            continue;
          }
        }
        used += lead + full;
      }
      const next: ChipFit = { count: visible, short };
      beforeFit(visible, visible !== committedFit.current);
      setFit(current => sameChipFit(current, next) ? current : next);
    };
    update();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', update);
      return () => window.removeEventListener('resize', update);
    }
    const observer = new ResizeObserver(update);
    observer.observe(container);
    for (const node of measure.children) observer.observe(node);
    return () => observer.disconnect();
  }, [beforeFit, count, keys]);
  return { lane, probe, measuredFit: fit.count, shortChips: fit.short };
}

function focusFirstButton(within: Element | null | undefined) {
  for (const button of within?.querySelectorAll<HTMLButtonElement>('button:enabled') ?? []) {
    if (button.closest('[hidden], [inert], [aria-hidden="true"]')) continue;
    button.focus({ preventScroll: true });
    if (document.activeElement === button) return true;
  }
  return false;
}

/**
 * The line left with its focus: go to the button that opens the query conditions, which is drawn in the same commit, or to page content.
 * A live page draws a new line in place of the old one, and there the page head's buttons can come before that button.
 */
export function focusQueryBarFallback(page: HTMLElement | null) {
  if (focusFirstButton(page?.querySelector('[data-query-conditions-handle]'))) return;
  if (!focusFirstButton(page?.querySelector('[data-query-bar]'))) focusPageFallback(page);
}

/** Return to the first usable action in the owning query row or to page content. */
export function focusQueryRowFallback(source: HTMLElement | null) {
  const row = source?.closest('[data-workspace-query-row]') ?? source?.querySelector('[data-workspace-query-row]');
  if (focusFirstButton(row)) return;
  focusPageFallback(source?.closest<HTMLElement>('[data-platform-page]') ?? source);
}

/** Shell bridge for the live page line and the registered apply workspace line. */
export function WorkspaceQueryBarRow({ render, line }: {
  render?: (active: boolean, pinText: { pin: string; unpin: string }, live?: { pinnedTarget: HTMLDivElement | null }) => ReactNode;
  line?: LineProps;
} = {}) {
  const workspace = useContext(WorkspaceQueryBarContext);
  const m = useMessages(MESSAGES);
  const compact = useCompactPageDensity();
  const setTarget = workspace?.setParameterTarget;
  const watchRow = workspace?.focus?.watch.row;
  const setRowTarget = useCallback((node: HTMLDivElement | null) => {
    setTarget?.(node);
    return () => { watchRow?.(); setTarget?.(null); };
  }, [setTarget, watchRow]);
  if (render) return render(workspace?.line?.active === true, { pin: m('pin'), unpin: m('unpin') }, workspace?.live);
  if (!workspace) return null;
  if (!workspace.line?.active) {
    if (line || workspace.legacyFolded === false) return null;
    // With no status and no page parameters the row draws nothing, so it must not push the page down either.
    return <div data-workspace-query-row className={cn(compact ? 'px-4' : 'px-3', 'pb-2', !workspace.status && 'has-[[data-page-parameters]:empty]:pb-0')}>
      <div className="flex min-w-0 items-center gap-2 break-keep">
        {workspace.status}
        <div ref={setRowTarget} data-page-parameters className="min-w-0" />
      </div>
    </div>;
  }
  return <ContextLine {...(line ?? EMPTY_LINE)} page={workspace.line} status={workspace.status}
    setParameterTarget={workspace.setParameterTarget} setToolbarTarget={workspace.setToolbarTarget} focus={workspace.focus} chips={workspace.chips} />;
}

/** The last stage: the icon buttons and the Scope chip give way before the page name. The buttons give their padding, and the chip keeps the first letters of the Scope. */
const SQUEEZED_LINE = 'gap-1 [&>button]:min-w-6 [&>button]:shrink-[99] [&>button]:px-0 [&>[data-title-lead]]:min-w-14.5 [&>[data-title-lead]]:shrink-[99] [&>[data-title-lead]:has([data-scope-mark])]:min-w-20';

function ContextLine(props: LineProps & {
  page: ContextLinePage;
  status: ReactNode;
  setParameterTarget: (node: HTMLDivElement | null) => void;
  setToolbarTarget: (node: HTMLDivElement | null) => void;
  focus: Pick<PageHeadFocus, 'controls' | 'watch' | 'isMoving'> | undefined;
  chips: ChipsWatch | undefined;
}) {
  const head = useContext(PageLineHeadContext);
  const oneLine = head !== null;
  // One set of tools moves between the line and the page's `⋯`: it stays mounted while that menu is closed and when a second screen opens or closes.
  const { host: toolsHost, adopt: adoptTools } = useMovableHost({ enabled: true, tag: 'div', className: 'contents' });
  // The same for what the line gives up when it is narrow: a layer opened from there and the state in it outlive the move.
  const { host: conditionsHost, adopt: adoptConditions } = useMovableHost({ enabled: true, tag: 'div', className: 'contents' });
  const { host: selectionHost, adopt: adoptSelection } = useMovableHost({ enabled: true, tag: 'div', className: 'contents' });
  const { query, page, actions, chip, selection, pinnedTarget, liveEditor, status, setParameterTarget, setToolbarTarget } = props;
  useLayoutEffect(() => {
    if (!(conditionsHost instanceof HTMLDivElement)) return;
    setParameterTarget(conditionsHost);
    return () => { setParameterTarget(null); };
  }, [conditionsHost, setParameterTarget]);
  useLayoutEffect(() => {
    if (!(toolsHost instanceof HTMLDivElement)) return;
    setToolbarTarget(toolsHost);
    return () => { setToolbarTarget(null); };
  }, [toolsHost, setToolbarTarget]);
  const m = useMessages(MESSAGES);
  const { t } = useI18n();
  const previewGestures = useReadOnlyPreviewGestures();
  const compact = useCompactPageDensity();
  const [fallbackPinnedTarget, setFallbackPinnedTarget] = useState<HTMLDivElement | null>(null);
  const pageEditor = useLineEditor(page.extension);
  const notesEditor = useLineEditor();
  const live = useLineEditor();
  const { trigger: pageTrigger } = pageEditor;
  const queryExpanded = props.liveEditor ? live.shown : props.queryOpen;
  const queryId = props.liveEditor ? live.id : props.queryEditorId;
  const moreTrigger = useRef<HTMLButtonElement>(null);
  const previewMoreTrigger = useRef<HTMLSpanElement>(null);
  const ownList = useRef<HTMLDivElement>(null);
  const moreContent = props.chips?.list ?? ownList;
  const visibleChips = useRef<HTMLDivElement>(null);
  const localMenu = useRef<HTMLButtonElement>(null);
  const pageMenu = props.focus?.controls.lineMenu ?? localMenu;
  const row = useRef<HTMLDivElement>(null);
  const watchLine = props.focus?.watch.line;
  const setRow = useCallback((node: HTMLDivElement | null) => {
    row.current = node;
    return () => { watchLine?.(); row.current = null; };
  }, [watchLine]);
  const hasNotes = page.notes.length > 0;
  // The line of a live page outlives its notes; their popover ends with them.
  if (!hasNotes && notesEditor.shown) notesEditor.setState('closed');
  const pageLabel = m('page');
  const pageState = [page.pending, page.issues].filter(Boolean).join(' · ');
  const [firstQuery] = query;
  const present = {
    notes: hasNotes, status: !hasNotes && Boolean(status), page: Boolean(page.extension), conditions: true, clear: Boolean(firstQuery?.onClear),
    title: true, selection: Boolean(selection), actions: Boolean(props.actionsNeeded), lead: true,
  };
  // Before the focus fallbacks below, which take a lost focus to the start of the line.
  const folded = useLineFold({
    row, enabled: oneLine, menu: pageMenu, parts: lineFoldOrder.filter(part => present[part]),
    content: [pageLabel, pageState, page.notes.length, firstQuery?.onClear ? firstQuery.value : ''].join('|'),
    keepsOwnFocus: active => Boolean(lane.current?.contains(active) || moreContent.current?.contains(active)),
  });
  const pendingFocus = useRef<{ from: HTMLElement; kind: 'chip' | 'overflow'; index: number; expectedFit: number } | null>(null);
  // Where focus was when React detached the +n trigger, one live item of its list or a visible chip, and +n's place then (the lane's
  // last child): read while the node is still in the document (React detaches a ref before it removes the node, and the list after
  // the trigger). It lives for that one commit: the restore effect clears it.
  const overflowLoss = useRef<{ from: HTMLElement; kind: 'chip' | 'overflow'; index: number; node: HTMLElement } | null>(null);
  // The trigger takes its list with it, so focus anywhere in the list counts; an item counts only focus inside itself.
  const noteOverflowDetach = useCallback((node: HTMLElement, withList: boolean, kind: 'chip' | 'overflow' = 'overflow') => {
    const active = document.activeElement;
    if (overflowLoss.current || !(active instanceof HTMLElement)) return;
    if (!node.contains(active) && !(withList && moreContent.current?.contains(active))) return;
    overflowLoss.current = { from: active, kind, index: (visibleChips.current?.children.length ?? 1) - 1, node };
  }, [moreContent]);
  const setMoreTrigger = useCallback((node: HTMLButtonElement | null) => {
    if (!node && moreTrigger.current) noteOverflowDetach(moreTrigger.current, true);
    moreTrigger.current = node;
  }, [noteOverflowDetach]);
  // A menu can drop a visible chip from the applied summary. React detaches the chip's ref before it removes the node, while the node is
  // still in the lane and still holds focus; the measurement that reads focus afterwards sees only `body`. The cleanup closes over its own
  // chip, so Strict Mode's detach of another chip (development, after the commit's passive effects) never claims this chip's focus, and
  // a chip that is attached again withdraws what its detach noted.
  const visibleChip = useCallback((chip: HTMLButtonElement) => {
    if (overflowLoss.current?.node === chip) overflowLoss.current = null;
    return () => {
      if (visibleChips.current?.contains(chip)) noteOverflowDetach(chip, false, 'chip');
    };
  }, [noteOverflowDetach]);
  // A count drop can remove the focused item while +n stays. Removing the whole list detaches `moreContent` first, so only an item
  // that leaves a still-mounted list is noted (a list closed as a whole keeps no claim on focus), and only focus inside the item counts.
  // Strict Mode (development) detaches and reattaches a newly inserted item after the commit's passive effects; if the item already has
  // focus then, its reattach withdraws what that detach noted.
  const overflowItem = useCallback((item: HTMLLIElement) => {
    if (overflowLoss.current?.node === item) overflowLoss.current = null;
    return () => {
      if (moreContent.current?.contains(item)) noteOverflowDetach(item, false);
    };
  }, [moreContent, noteOverflowDetach]);
  // The page conditions trigger, the line's first enabled button, or the page fallback when no button remains (#3600, #3684).
  const focusLineFallback = () => {
    if (previewGestures) {
      focusPageFallback(lane.current?.closest<HTMLElement>('[data-platform-page]') ?? lane.current);
      return;
    }
    if (pageTrigger.current) pageTrigger.current.focus({ preventScroll: true });
    else focusQueryRowFallback(lane.current);
  };
  // The last notice or page.extension can leave while its trigger or open layer has focus: the whole root unmounts, so focus is read on ref detach (#3600, #3684).
  const noticeContent = useRef<HTMLDivElement>(null);
  const focusAfterEditor = () => { if (!props.focus?.isMoving()) focusLineFallback(); };
  const watchNoticeTrigger = useDetachFocusFallback(focusAfterEditor, () => [noticeContent.current]);
  const pagePopoverContent = useRef<HTMLDivElement>(null);
  const pageInlineRegion = useRef<HTMLElement | null>(null);
  const watchPageEditorTrigger = useDetachFocusFallback(focusAfterEditor, () => [pagePopoverContent.current, pageInlineRegion.current]);
  const hasPageEditor = Boolean(page.extension);
  const noticeLabel = t('pageNotesCount', { count: page.notes.length });
  const chips: Chip[] = [...query.map(item => ({ ...item, tone: 'query' as const })), ...page.summary.map(item => ({ ...item, tone: 'page' as const }))];
  const beforeFit = useCallback((expectedFit: number, changed: boolean) => {
    pendingFocus.current = null;
    const active = document.activeElement;
    const lost = overflowLoss.current;
    if (lost && !lost.from.isConnected && isFocusUnclaimed()) {
      // A shorter chip list drops +n or a visible chip in the commit that renders it, before any measurement can see the focus there.
      pendingFocus.current = { ...lost, expectedFit };
      return;
    }
    if (!changed || !(active instanceof HTMLElement)) return;
    if (active === moreTrigger.current || active === previewMoreTrigger.current || moreContent.current?.contains(active)) {
      pendingFocus.current = { from: active, kind: 'overflow', index: (visibleChips.current?.children.length ?? 1) - 1, expectedFit };
    } else if (active.hasAttribute('data-context-chip') && visibleChips.current?.contains(active)) {
      pendingFocus.current = { from: active, kind: 'chip', index: 0, expectedFit };
    }
  }, [moreContent]);
  // Clearing turns the chip into a plain one, so its button leaves with the focus.
  const watchClear = useDetachFocusFallback(() => {
    const first = visibleChips.current?.querySelector<HTMLElement>('[data-context-chip]');
    const next = first ?? moreTrigger.current;
    if (next) next.focus({ preventScroll: true });
    else focusLineFallback();
  });
  // In `+n` the row stays, as text or as a button.
  const watchListedClear = useDetachFocusFallback(() => {
    const next = moreContent.current?.querySelector<HTMLElement>('button') ?? moreTrigger.current;
    if (next) next.focus({ preventScroll: true });
    else focusLineFallback();
  });
  const { lane, probe, measuredFit, shortChips } = useChipFit(chips.length, JSON.stringify(chips.map(item => [chipKey(item), item.shortValue !== undefined])), beforeFit);
  const shortSet = new Set(shortChips);
  const watchChips = props.chips?.watch;
  const setLane = useCallback((node: HTMLDivElement | null) => {
    lane.current = node;
    watchChips?.(node);
  }, [lane, watchChips]);
  const fit = Math.min(chips.length, measuredFit);
  useLayoutEffect(() => {
    overflowLoss.current = null;
    const previous = pendingFocus.current;
    // A key change can schedule the new fit during this commit's layout effects.
    if (!previous || previous.expectedFit !== measuredFit) return;
    pendingFocus.current = null;
    if (previous.from.isConnected || !isFocusUnclaimed()) return;
    if (previewGestures) {
      focusLineFallback();
      return;
    }
    const exposed = visibleChips.current?.children[previous.index];
    const next = previous.kind === 'overflow' && exposed instanceof HTMLButtonElement ? exposed : moreTrigger.current;
    if (next) next.focus({ preventScroll: true });
    else focusLineFallback();
  });
  const remaining = chips.length - fit;
  const overflowClass = cn(chip.query, 'shrink-0 tabular-nums', FOCUS);
  const overflowDigits = chips.length ? String(chips.length).length : 0;
  const chipClass = (item: Chip) => cn(chip[item.onClear ? 'page' : item.tone], 'min-w-0 shrink-0', item.onClear && 'gap-1 pr-1',
    item.tone === 'query' && item.key === 'time' ? 'w-max' : 'max-w-48', FOCUS);
  const [overflowOpen, setOverflowOpen] = useState(false);
  const overflowFocusReturnOwner = useRef<WeakRef<EventTarget> | null>(null);
  const dismissPreviewDisclosure = useCallback((target: Node) => {
    if (!previewMoreTrigger.current?.contains(target) && !moreContent.current?.contains(target)) setOverflowOpen(false);
  }, [moreContent]);
  useReadOnlyPreviewDisclosureDismissal(overflowOpen ? dismissPreviewDisclosure : null);
  useLayoutEffect(() => {
    if (remaining > 0) return;
    setOverflowOpen(false);
    overflowFocusReturnOwner.current = null;
  }, [remaining]);
  const openFromOverflow = (editor: ReturnType<typeof useLineEditor>) => {
    if (editor.toggle(moreTrigger.current)) overflowFocusReturnOwner.current = null;
    setOverflowOpen(false);
  };
  const focusPreviewTrigger = (trigger: HTMLElement) => {
    overflowFocusReturnOwner.current = null;
    trigger.focus({ preventScroll: true });
  };
  const pageName = pageState ? `${pageLabel} · ${pageState}` : pageLabel;
  const controlledOverflow = Boolean(liveEditor || previewGestures);
  const overflowLabel = m(remaining === 1 ? 'moreOne' : 'moreCount', { count: remaining });
  const overflow = remaining > 0 && <Popover open={controlledOverflow ? overflowOpen : undefined} onOpenChange={controlledOverflow ? setOverflowOpen : undefined}>
    <PopoverTrigger asChild>{previewGestures
      // The fieldset disables native buttons, and its capture handler dispatches only registered display gestures.
      ? <span role="button" tabIndex={0} className={cn(overflowClass, 'cursor-pointer')} aria-label={overflowLabel} ref={node => {
          if (!node && previewMoreTrigger.current) noteOverflowDetach(previewMoreTrigger.current, true);
          previewMoreTrigger.current = node;
          if (node) previewGestures.set(node, (_target, key) => {
            if (key !== undefined && key !== 'Enter' && key !== ' ') return false;
            setOverflowOpen(open => !open);
            return true;
          });
        }}>+{remaining}</span>
      : <button ref={setMoreTrigger} type="button" className={overflowClass} title={m('more')}
          aria-label={liveEditor ? overflowLabel : undefined}>+{remaining}</button>}
    </PopoverTrigger>
    <PopoverContent ref={moreContent} align="start" aria-label={m('more')} onOpenAutoFocus={event => {
      const content = event.currentTarget;
      overflowFocusReturnOwner.current = content ? new WeakRef(content) : null;
    }} onEscapeKeyDown={event => {
      // Return focus before Radix dismisses the layer and queues its close autofocus.
      const trigger = previewMoreTrigger.current;
      if (trigger && !event.defaultPrevented) focusPreviewTrigger(trigger);
    }} onKeyDownCapture={event => {
      const trigger = previewMoreTrigger.current;
      if (!trigger || event.key !== 'Tab' || event.altKey || event.ctrlKey || event.metaKey) return;
      // Bypass the popover's focus loop and let Tab advance from the trigger in either direction.
      event.stopPropagation();
      focusPreviewTrigger(trigger);
      setOverflowOpen(false);
    }} onCloseAutoFocus={event => {
      const trigger = previewMoreTrigger.current ?? moreTrigger.current;
      // The deferred callback can only return focus for the latest mount that still owns it.
      const ownsFocusReturn = overflowFocusReturnOwner.current?.deref() === event.currentTarget;
      if (ownsFocusReturn) overflowFocusReturnOwner.current = null;
      if (!trigger?.isConnected || !ownsFocusReturn) event.preventDefault();
    }} className="max-h-[var(--radix-popover-content-available-height)] max-w-[var(--radix-popover-content-available-width)] overflow-y-auto">
      <ul className="grid gap-1">
        {chips.slice(fit).map(item => {
          const editor = item.tone === 'query' ? live : pageEditor;
          const label = `${item.label} ${item.value}`;
          const className = cn(chip[item.tone], 'h-auto min-h-8 whitespace-normal [overflow-wrap:anywhere] py-1');
          const text = <><span className="shrink-0 whitespace-nowrap text-text-secondary">{item.label}</span><span className="min-w-0 font-medium text-text-primary">{item.value}</span></>;
          return <li key={chipKey(item)} ref={overflowItem} className={cn(item.onClear && 'flex items-center gap-1')}>
            {!previewGestures && liveEditor && (item.tone === 'query' || hasPageEditor)
              ? <button type="button" title={label} aria-label={label} aria-haspopup={item.tone === 'page' && editor.inline ? false : 'dialog'} aria-expanded={editor.shown} aria-controls={editor.id}
                  className={className} onClick={() => openFromOverflow(editor)}>{text}</button>
              : <span role="group" aria-label={label} className={className}>{text}</span>}
            {item.onClear && <ClearChip item={item} watch={watchListedClear} />}
          </li>;
        })}
      </ul>
    </PopoverContent>
  </Popover>;
  const conditions = <div ref={adoptConditions} className="shrink-0 has-[>:empty]:hidden [&_[data-page-condition-triggers]]:flex-nowrap [&_[data-page-condition-triggers]]:py-0" />;
  const selected = <div ref={adoptSelection} className="contents" />;
  const pageText = <>{pageLabel}{pageState && <span className="max-w-32 truncate text-text-secondary">{pageState}</span>}</>;
  const line = <div ref={setRow} data-workspace-query-row className={cn('flex h-10 min-w-0 items-center gap-2 overflow-x-auto border-b border-border-chrome', compact ? 'px-4' : 'px-3', oneLine && '[scrollbar-width:none]', head?.corner && 'flex-1', head?.hosted && 'pr-1', folded.has('lead') && SQUEEZED_LINE)}>
      {head?.lead(folded.has('title'), folded.has('lead'))}
      {liveEditor ? <LineEditor editor={live} label={liveEditor.label} handle={live.shown ? liveEditor.handle.collapse : liveEditor.handle.expand}
        className={chip.query} content={liveEditor.content} pinnedTarget={pinnedTarget} fallback={moreTrigger} handleRef={liveEditor.handleRef}>
        {liveEditor.icon}
      </LineEditor> : props.queryHandle}
      <div ref={setLane} data-context-chip-lane className="relative flex min-w-min flex-1 items-center overflow-hidden">
        {/* Keep enough inline space to show +n even when every chip folds, and a chip to clear in any case. */}
        {chips[0]?.onClear && !folded.has('clear') && <span aria-hidden className={cn(chipClass(chips[0]), 'invisible mr-1')}><ChipText item={chips[0]} /><span className="size-6 shrink-0" /></span>}
        {overflowDigits > 0 && <span aria-hidden className={cn(overflowClass, 'invisible')}>+{'0'.repeat(overflowDigits)}</span>}
        <div aria-hidden inert className="invisible absolute inset-x-0 top-0 h-0 overflow-hidden">
          <div ref={probe} data-context-chip-measure className={cn(LANE, 'w-max')}>
            {chips.map(item => <span key={chipKey(item)} className={chipClass(item)}><ChipText item={item} />{item.onClear && <span className="size-6 shrink-0" />}</span>)}
            {Array.from({ length: overflowDigits }, (_, index) =>
              <span key={index} className={overflowClass}>+{'0'.repeat(index + 1)}</span>)}
            {chips.map((item, index) => item.shortValue !== undefined &&
              <div key={`short:${chipKey(item)}`} data-context-chip-short={index} className={chipClass(item)}><ChipText item={{ ...item, value: item.shortValue }} />{item.onClear && <span className="size-6 shrink-0" />}</div>)}
          </div>
        </div>
        <div ref={visibleChips} className={cn(LANE, 'absolute inset-0')}>
          {chips.slice(0, fit).map((item, index) => {
            const key = chipKey(item);
            const label = `${item.label} ${item.value}`;
            const shown = shortSet.has(index) && item.shortValue !== undefined ? { ...item, value: item.shortValue } : item;
            const queryChip = item.tone === 'query';
            if (!queryChip && !hasPageEditor) return <span key={key} role="group" aria-label={label} title={label} className={chipClass(item)}><ChipText item={shown} /></span>;
            const open = <button key={key} ref={visibleChip} data-context-chip type="button" className={item.onClear ? cn('min-w-0 truncate rounded-xs', FOCUS) : chipClass(item)} title={item.title ?? label}
              aria-label={!queryChip && pageState ? `${label} · ${pageState}` : label}
              aria-haspopup={!queryChip && pageEditor.inline ? false : 'dialog'} aria-expanded={queryChip ? queryExpanded : pageEditor.shown}
              aria-controls={queryChip ? queryId : pageEditor.id}
              onClick={event => {
                if (!queryChip) pageEditor.toggle(event.currentTarget);
                else if (props.liveEditor) live.toggle(event.currentTarget);
                else props.onQueryChip(event);
              }}><ChipText item={shown} /></button>;
            if (!item.onClear) return open;
            return <span key={key} className={chipClass(item)}>{open}
              <ClearChip item={item} watch={watchClear} />
            </span>;
          })}
          {previewGestures ? <TransientOverlayScope active detached>{overflow}</TransientOverlayScope> : overflow}
        </div>
      </div>
      {page.extension && <LineEditor editor={pageEditor} label={pageLabel} handle={pageName} className={chip.page}
        pinnedTarget={pinnedTarget ?? fallbackPinnedTarget} fallback={folded.has('page') ? pageMenu : moreTrigger} extension={page.extension}
        menu={folded.has('page') ? pageMenu : undefined} watchTrigger={watchPageEditorTrigger} popoverContentRef={pagePopoverContent} inlineRegionRef={pageInlineRegion}
        triggerRef={page.extension.focus.controls.lineTrigger} watchButton={page.extension.focus.watch.lineButton} watchEditor={page.extension.focus.watch.lineEditor}>
        {pageText}
      </LineEditor>}
      {!folded.has('conditions') && conditions}
      {selectionHost && createPortal(selection, selectionHost)}
      {!folded.has('selection') && selected}
      {/* A folded status is still read out when it changes. */}
      {!hasNotes && status && (folded.has('status') ? <span className="sr-only">{status}</span> : status)}
      {!oneLine && <div ref={adoptTools} data-workspace-toolbar-slot className="flex shrink-0 items-center has-[>:empty]:hidden" />}
      {hasNotes && <LineEditor editor={notesEditor} label={noticeLabel} handle={noticeLabel} className={chip.query}
        pinnable={false} align="end" contentClassName="w-auto max-w-md max-h-[var(--radix-popover-content-available-height)] overflow-y-auto"
        content={<>{page.noticeStatus}<ul data-page-notes className="space-y-2">{page.notes.map((note, index) => <li key={index}>{note}</li>)}</ul></>}
        fallback={folded.has('notes') ? pageMenu : moreTrigger} menu={folded.has('notes') ? pageMenu : undefined}
        watchTrigger={watchNoticeTrigger} popoverContentRef={noticeContent} triggerRef={props.focus?.controls.lineNotes} watchButton={props.focus?.watch.lineButton} watchEditor={props.focus?.watch.lineEditor}>
        <Info className="size-4" aria-hidden />{page.notes.length}
      </LineEditor>}
      {(!oneLine || props.actionsNeeded) && !folded.has('actions') && actions}
      {head?.tail(pageMenu, <>
        {folded.has('actions') && actions}
        {folded.has('selection') && selected}
        {folded.has('page') && <FoldedEditorTrigger editor={pageEditor} handle={pageName} className={chip.page} menu={pageMenu} watchButton={props.focus?.watch.lineButton}>{pageText}</FoldedEditorTrigger>}
        {folded.has('conditions') && conditions}
        {folded.has('notes') && <FoldedEditorTrigger editor={notesEditor} handle={noticeLabel} className={chip.query} menu={pageMenu} watchButton={props.focus?.watch.lineButton}><Info className="size-4" aria-hidden />{noticeLabel}</FoldedEditorTrigger>}
        {folded.has('status') && status}
        <div ref={adoptTools} className="contents" />{!props.actionsNeeded && actions}
      </>)}
    </div>;
  return <>
    {/* The wrapper stays without a corner, so the measured line keeps its elements when one comes or goes. */}
    <div className={head?.corner ? 'flex' : 'contents'}>{line}{head?.corner}</div>
    {!pinnedTarget && <div ref={setFallbackPinnedTarget} className="empty:hidden" />}
  </>;
}

function useLineEditor(control?: Pick<PageExtension, 'state' | 'setState'> | null) {
  const id = useId();
  const [localState, setLocalState] = useState<EditorState>('closed');
  const state = control?.state ?? localState;
  const setState = control?.setState ?? setLocalState;
  const opener = useRef<HTMLButtonElement | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const outside = useRef(false);
  const shown = state !== 'closed';
  const toggle = (button: HTMLButtonElement | null) => {
    if (shown) {
      setState('closed');
      return false;
    }
    opener.current = button;
    outside.current = false;
    setState('popover');
    return true;
  };
  return { id, state, setState, opener, trigger, outside, shown, inline: isInlineEditor(state), toggle };
}

/** The trigger of an editor that stays on the line while its button is in the page's `⋯`. */
function FoldedEditorTrigger({ editor, handle, className, menu, watchButton, children }: {
  editor: ReturnType<typeof useLineEditor>; handle: string; className: string; menu: RefObject<HTMLButtonElement | null>; children: ReactNode;
  watchButton?: PageHeadFocus['watch']['lineButton'];
}) {
  const leaveMenu = useContext(LeavePageMenuContext);
  return <button ref={watchButton} type="button" className={cn(className, FOCUS)} title={handle} aria-label={handle} aria-haspopup={editor.inline ? false : 'dialog'}
    aria-expanded={editor.shown} aria-controls={editor.id} onClick={() => {
      // An editor that opens takes focus itself; the press that closes one leaves the menu open.
      if (editor.toggle(menu.current)) leaveMenu();
    }}>{children}</button>;
}

function LineEditor({ editor, label, handle, className, content, extension, children, pinnedTarget, fallback, menu, handleRef, watchTrigger, popoverContentRef, inlineRegionRef, triggerRef, watchButton, watchEditor, pinnable = true, align = 'start', contentClassName }: {
  editor: ReturnType<typeof useLineEditor>;
  label: string;
  handle: string;
  className: string;
  content?: ReactNode;
  extension?: PageExtension;
  children: ReactNode;
  pinnedTarget?: HTMLDivElement | null;
  fallback: React.RefObject<HTMLButtonElement | null>;
  /** The page's `⋯` while it holds this editor's trigger: the popover opens there. */
  menu?: RefObject<HTMLButtonElement | null>;
  handleRef?: React.RefObject<HTMLButtonElement | null>;
  watchTrigger?: (node: HTMLElement | null) => void;
  popoverContentRef?: React.RefObject<HTMLDivElement | null>;
  inlineRegionRef?: React.RefObject<HTMLElement | null>;
  /** The page head's own hold on this trigger and editor. */
  triggerRef?: React.RefObject<HTMLButtonElement | null>;
  watchButton?: PageHeadFocus['watch']['lineButton'];
  watchEditor?: PageHeadFocus['watch']['lineEditor'];
  pinnable?: boolean;
  align?: 'start' | 'end';
  contentClassName?: string;
}) {
  const { id, state, setState, opener, trigger, outside, shown, inline, toggle } = editor;
  const m = useMessages(MESSAGES);
  const { t } = useI18n();
  const pinned = state === 'pinned';
  const pinLabel = m(pinned ? 'unpin' : 'pin');
  const compact = useCompactPageDensity();
  const localPin = useRef<HTMLButtonElement>(null);
  const pin = extension?.focus.controls.linePin ?? localPin;
  const focusPin = useRef(false);
  const { host: localHost, adopt } = useMovableHost({ enabled: pinnable && !extension, restoreFocus: shown });
  const [localEvents] = useState(() => new WeakSet<Event>());
  const ownedEvents = extension?.ownedEvents ?? localEvents;
  const focusOpener = () => {
    const target = opener.current?.isConnected ? opener.current : trigger.current ?? fallback.current;
    target?.focus({ preventScroll: true });
  };
  const closeInline = () => {
    setState('closed');
    focusOpener();
  };
  const body = <div ref={watchEditor} className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-start gap-2">
    <div ref={extension?.adopt ?? adopt} className="min-w-0" />
    <div className="flex items-center gap-1">
      <FocusTooltip label={pinLabel} onEscapeKeyDown={event => {
        // Pressing Escape on the pin itself still closes the editor.
        const surface = pin.current?.closest('[data-context-editor-pinned], [data-context-editor-retained], [role="dialog"]');
        if (event.defaultPrevented || !(event.target instanceof Node) || !surface?.contains(event.target)) return;
        event.preventDefault();
        if (inline) closeInline();
        else setState('closed');
      }}>
        <Button ref={pin} type="button" variant="ghost" size="icon-sm" aria-label={pinLabel}
          onClick={() => {
            focusPin.current = state === 'popover';
            setState(pinned ? 'popover' : 'pinned');
          }}>
          {pinned ? <PinOff className="size-4" aria-hidden /> : <Pin className="size-4" aria-hidden />}
        </Button>
      </FocusTooltip>
      {state === 'retained' && <Button ref={extension?.focus.controls.lineClose} type="button" variant="ghost" size="toolbar" onClick={closeInline}>{t('close')}</Button>}
    </div>
  </div>;
  useLayoutEffect(() => {
    if (state === 'pinned' && focusPin.current) pin.current?.focus({ preventScroll: true });
    focusPin.current = false;
  }, [state, pinnedTarget, pin]);
  // Before the line measures its folds: a trigger that takes focus here and then folds hands it to `⋯`.
  const settleFocus = extension?.focus.settle;
  useLayoutEffect(() => { settleFocus?.(); });
  const setTrigger = useCallback((node: HTMLButtonElement | null) => {
    trigger.current = node;
    if (triggerRef) triggerRef.current = node;
    if (handleRef) handleRef.current = node;
    watchTrigger?.(node);
    const unwatch = watchButton?.(node);
    return () => {
      unwatch?.();
      watchTrigger?.(null);
      trigger.current = null;
      if (triggerRef) triggerRef.current = null;
      if (handleRef) handleRef.current = null;
    };
  }, [trigger, triggerRef, handleRef, watchTrigger, watchButton]);
  // The body carries the watcher of a pinnable editor; this one has only its popover.
  const watchContent = pinnable ? undefined : watchEditor;
  const setContent = useCallback((node: HTMLDivElement | null) => {
    if (popoverContentRef) popoverContentRef.current = node;
    const unwatch = watchContent?.(node);
    return () => {
      unwatch?.();
      if (popoverContentRef) popoverContentRef.current = null;
    };
  }, [popoverContentRef, watchContent]);
  const inlineRegion = inline && <section role="region" id={id} aria-label={label} data-context-editor-pinned={pinned || undefined} data-context-editor-retained={!pinned || undefined}
    className={cn('border-b border-border-chrome bg-surface-band py-2', compact ? 'px-4' : 'px-3')}
    ref={node => {
      if (inlineRegionRef) inlineRegionRef.current = node;
      const unbind = bindInlineEditorEscape(node, closeInline);
      return () => {
        if (inlineRegionRef && inlineRegionRef.current === node) inlineRegionRef.current = null;
        unbind?.();
      };
    }}>{body}</section>;
  const recordLocalEvent = (event: { nativeEvent: Event }) => { localEvents.add(event.nativeEvent); };
  return <>
    <Popover open={state === 'popover'} onOpenChange={open => { if (open) return; if (extension) extension.dismiss(); else setState('closed'); }}>
      {menu ? <PopoverAnchor virtualRef={menu as RefObject<HTMLButtonElement>} /> : <PopoverAnchor asChild><span data-query-conditions-handle={handleRef ? '' : undefined} className="flex shrink-0">
        <button ref={setTrigger} type="button" className={cn(className, FOCUS)} title={handle}
          aria-label={handle} aria-haspopup={extension && inline ? false : 'dialog'} aria-expanded={shown} aria-controls={id}
          onClick={event => toggle(event.currentTarget)}>{children}</button>
      </span></PopoverAnchor>}
      <PopoverContent ref={setContent} align={align} id={id} aria-label={label} className={contentClassName ?? 'w-auto max-w-3xl max-h-[var(--radix-popover-content-available-height)] overflow-auto'}
        onOpenAutoFocus={event => {
          // Start on the pin, as before it moved to the row end: Radix's first tabbable can be an info tip at the start of
          // the content, whose focus-opened tooltip would take the first Escape and leave the editor open.
          if (!pin.current) return;
          event.preventDefault();
          pin.current.focus({ preventScroll: true });
        }}
        onInteractOutside={event => {
          if (event.defaultPrevented) return;
          const target = event.target;
          if (ownedEvents.has(event.detail.originalEvent) || (target instanceof Node && (opener.current?.contains(target) || trigger.current?.contains(target)))) event.preventDefault();
          else outside.current = true;
        }}
        onCloseAutoFocus={event => {
          event.preventDefault();
          if (state === 'closed' && !outside.current) focusOpener();
        }}>
        {state === 'popover' && (pinnable ? body : content)}
      </PopoverContent>
    </Popover>
    {inlineRegion && pinnedTarget && createPortal(inlineRegion, pinnedTarget)}
    {pinnable && state === 'closed' && <div hidden ref={extension?.adopt ?? adopt} />}
    {localHost && createPortal(<TransientOverlayScope active={shown}>
      <div className="contents" onFocusCapture={recordLocalEvent} onPointerDownCapture={recordLocalEvent}>{content}</div>
    </TransientOverlayScope>, localHost)}
  </>;
}

import { createContext, useCallback, useContext, useId, useLayoutEffect, useRef, useState, type MouseEvent, type ReactElement, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Info, Pin, PinOff } from 'lucide-react';
import { useI18n, useMessages } from '@ap/kernel';
import { useReadOnlyPreviewDisclosureDismissal, useReadOnlyPreviewGestures } from '@ap/kernel/host';
import { COMPONENTS_MESSAGES } from '../messages';
import { Button, cn, Popover, PopoverAnchor, PopoverContent, PopoverTrigger, Tooltip, TooltipContent, TooltipProvider, TooltipTrigger, TransientOverlayScope, useMovableHost } from '@ap/ui';
import type { PageFilterSummaryItem } from '../filters/PageFilterBar';
import { bindInlineEditorEscape, isInlineEditor, type EditorState, type PageExtension } from './usePageExtension';
import { useCompactPageDensity } from '../pageDensity';
import { focusPageFallback } from '../state/pageFocus';
import { useDetachFocusFallback } from '../state/useDetachFocusFallback';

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

/** Page-owned controls reach the shell's query-bar region without a reverse package dependency. */
export const WorkspaceQueryBarContext = createContext<{
  status: ReactNode;
  parameterTarget: HTMLDivElement | null;
  setParameterTarget: (target: HTMLDivElement | null) => void;
  toolbarTarget: HTMLDivElement | null;
  setToolbarTarget: (target: HTMLDivElement | null) => void;
  legacyFolded?: boolean;
  live?: { pinnedTarget: HTMLDivElement | null };
  line?: ContextLinePage;
} | null>(null);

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
  query: readonly PageFilterSummaryItem[];
  selection?: ReactNode;
  pinnedTarget?: HTMLDivElement | null;
  actions: ReactNode;
  chip: { query: string; page: string };
};

const EMPTY_LINE: LineProps = {
  query: [], queryOpen: false, queryEditorId: '', onQueryChip: () => {},
  queryHandle: null, actions: null, chip: { query: '', page: '' },
};

type Chip = PageFilterSummaryItem & { tone: 'query' | 'page' };
const chipKey = (item: Chip) => `${item.tone}:${item.key}`;
const LANE = 'flex min-w-0 items-center gap-1';
const FOCUS = 'focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring';

function ChipText({ item }: { item: PageFilterSummaryItem }) {
  return <span className="min-w-0 truncate"><span className="text-text-secondary">{item.label}</span>{' '}<span className="font-medium text-text-primary">{item.value}</span></span>;
}

/** Read the real chip widths and reserve the correct width for the eventual +n count. */
function useChipFit(count: number, keys: string, beforeFit: (expectedFit: number, changed: boolean) => void) {
  const lane = useRef<HTMLDivElement>(null);
  const probe = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState(count);
  const committedFit = useRef(fit);
  useLayoutEffect(() => { committedFit.current = fit; }, [fit]);
  useLayoutEffect(() => {
    const container = lane.current;
    const measure = probe.current;
    if (!container || !measure) return;
    const update = () => {
      const nodes = Array.from(measure.children);
      const width = container.getBoundingClientRect().width;
      const gap = parseFloat(getComputedStyle(measure).columnGap) || 0;
      let used = 0;
      let visible = 0;
      for (const [index, node] of nodes.slice(0, count).entries()) {
        used += node.getBoundingClientRect().width + (index > 0 ? gap : 0);
        const remaining = count - index - 1;
        const more = remaining > 0 ? nodes[count + String(remaining).length - 1]!.getBoundingClientRect().width + gap : 0;
        if (used + more <= width) visible = index + 1;
      }
      beforeFit(visible, visible !== committedFit.current);
      setFit(visible);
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
  return { lane, probe, measuredFit: fit };
}

/** Return to the first usable action in the owning query row or to page content. */
export function focusQueryRowFallback(source: HTMLElement | null) {
  const row = source?.closest('[data-workspace-query-row]') ?? source?.querySelector('[data-workspace-query-row]');
  for (const button of row?.querySelectorAll<HTMLButtonElement>('button:enabled') ?? []) {
    if (button.closest('[hidden], [inert], [aria-hidden="true"]')) continue;
    button.focus({ preventScroll: true });
    if (document.activeElement === button) return;
  }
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
  if (render) return render(workspace?.line?.active === true, { pin: m('pin'), unpin: m('unpin') }, workspace?.live);
  if (!workspace) return null;
  if (!workspace.line?.active) {
    if (line || workspace.legacyFolded === false) return null;
    return <div data-workspace-query-row className={compact ? 'px-4 pb-2' : 'px-3 pb-2'}>
      <div className="flex min-w-0 items-center gap-2 break-keep">
        {workspace.status}
        <div ref={workspace.setParameterTarget} className="min-w-0" />
      </div>
    </div>;
  }
  return <ContextLine {...(line ?? EMPTY_LINE)} page={workspace.line} status={workspace.status}
    setParameterTarget={workspace.setParameterTarget} setToolbarTarget={workspace.setToolbarTarget} />;
}

function ContextLine(props: LineProps & {
  page: ContextLinePage;
  status: ReactNode;
  setParameterTarget: (node: HTMLDivElement | null) => void;
  setToolbarTarget: (node: HTMLDivElement | null) => void;
}) {
  const { query, page, actions, chip, selection, pinnedTarget, liveEditor, status, setParameterTarget, setToolbarTarget } = props;
  const m = useMessages(MESSAGES);
  const { t } = useI18n();
  const previewGestures = useReadOnlyPreviewGestures();
  const compact = useCompactPageDensity();
  const [fallbackPinnedTarget, setFallbackPinnedTarget] = useState<HTMLDivElement | null>(null);
  const pageEditor = useLineEditor(page.extension);
  const live = useLineEditor();
  const { trigger: pageTrigger } = pageEditor;
  const queryExpanded = props.liveEditor ? live.shown : props.queryOpen;
  const queryId = props.liveEditor ? live.id : props.queryEditorId;
  const moreTrigger = useRef<HTMLButtonElement>(null);
  const previewMoreTrigger = useRef<HTMLSpanElement>(null);
  const moreContent = useRef<HTMLDivElement>(null);
  const visibleChips = useRef<HTMLDivElement>(null);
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
  }, []);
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
  }, [noteOverflowDetach]);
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
  const watchNoticeTrigger = useDetachFocusFallback(focusLineFallback, () => [noticeContent.current]);
  const pagePopoverContent = useRef<HTMLDivElement>(null);
  const pageInlineRegion = useRef<HTMLElement | null>(null);
  const watchPageEditorTrigger = useDetachFocusFallback(focusLineFallback, () => [pagePopoverContent.current, pageInlineRegion.current]);
  const hasPageEditor = Boolean(page.extension);
  const hasNotes = page.notes.length > 0;
  const noticeLabel = t('pageNotesCount', { count: page.notes.length });
  const chips: Chip[] = [...query.map(item => ({ ...item, tone: 'query' as const })), ...page.summary.map(item => ({ ...item, tone: 'page' as const }))];
  const beforeFit = useCallback((expectedFit: number, changed: boolean) => {
    pendingFocus.current = null;
    const active = document.activeElement;
    const lost = overflowLoss.current;
    if (lost && !lost.from.isConnected && active === document.body) {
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
  }, []);
  const { lane, probe, measuredFit } = useChipFit(chips.length, JSON.stringify(chips.map(chipKey)), beforeFit);
  const fit = Math.min(chips.length, measuredFit);
  useLayoutEffect(() => {
    overflowLoss.current = null;
    const previous = pendingFocus.current;
    // A key change can schedule the new fit during this commit's layout effects.
    if (!previous || previous.expectedFit !== measuredFit) return;
    pendingFocus.current = null;
    if (previous.from.isConnected || document.activeElement !== document.body) return;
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
  const chipClass = (item: Chip) => cn(chip[item.tone], 'max-w-48 min-w-0 shrink-0', FOCUS);
  const pageLabel = m('page');
  const pageState = [page.pending, page.issues].filter(Boolean).join(' · ');
  const [overflowOpen, setOverflowOpen] = useState(false);
  const overflowFocusReturnOwner = useRef<WeakRef<EventTarget> | null>(null);
  const dismissPreviewDisclosure = useCallback((target: Node) => {
    if (!previewMoreTrigger.current?.contains(target) && !moreContent.current?.contains(target)) setOverflowOpen(false);
  }, []);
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
          const text = <><span className="text-text-secondary">{item.label}</span><span className="min-w-0 font-medium text-text-primary">{item.value}</span></>;
          return <li key={chipKey(item)} ref={overflowItem}>
            {!previewGestures && liveEditor && (item.tone === 'query' || hasPageEditor)
              ? <button type="button" title={label} aria-label={label} aria-haspopup={item.tone === 'page' && editor.inline ? false : 'dialog'} aria-expanded={editor.shown} aria-controls={editor.id}
                  className={className} onClick={() => openFromOverflow(editor)}>{text}</button>
              : <span role="group" aria-label={label} className={className}>{text}</span>}
          </li>;
        })}
      </ul>
    </PopoverContent>
  </Popover>;
  return <>
    <div data-workspace-query-row className={cn('flex h-10 min-w-0 items-center gap-2 overflow-x-auto border-b border-border-chrome', compact ? 'px-4' : 'px-3')}>
      {liveEditor ? <LineEditor editor={live} label={liveEditor.label} handle={live.shown ? liveEditor.handle.collapse : liveEditor.handle.expand}
        className={chip.query} content={liveEditor.content} pinnedTarget={pinnedTarget} fallback={moreTrigger} handleRef={liveEditor.handleRef}>
        {liveEditor.icon}
      </LineEditor> : props.queryHandle}
      <div ref={lane} data-context-chip-lane className="relative flex min-w-min flex-1 items-center overflow-hidden">
        {/* Keep enough inline space to show +n even when every chip folds. */}
        {overflowDigits > 0 && <span aria-hidden className={cn(overflowClass, 'invisible')}>+{'0'.repeat(overflowDigits)}</span>}
        <div aria-hidden inert className="invisible absolute inset-x-0 top-0 h-0 overflow-hidden">
          <div ref={probe} data-context-chip-measure className={cn(LANE, 'w-max')}>
            {chips.map(item => <span key={chipKey(item)} className={chipClass(item)}><ChipText item={item} /></span>)}
            {Array.from({ length: overflowDigits }, (_, index) =>
              <span key={index} className={overflowClass}>+{'0'.repeat(index + 1)}</span>)}
          </div>
        </div>
        <div ref={visibleChips} className={cn(LANE, 'absolute inset-0')}>
          {chips.slice(0, fit).map(item => {
            const key = chipKey(item);
            const label = `${item.label} ${item.value}`;
            const queryChip = item.tone === 'query';
            if (!queryChip && !hasPageEditor) return <span key={key} role="group" aria-label={label} title={label} className={chipClass(item)}><ChipText item={item} /></span>;
            return <button key={key} ref={visibleChip} data-context-chip type="button" className={chipClass(item)} title={label}
              aria-label={!queryChip && pageState ? `${label} · ${pageState}` : label}
              aria-haspopup={!queryChip && pageEditor.inline ? false : 'dialog'} aria-expanded={queryChip ? queryExpanded : pageEditor.shown}
              aria-controls={queryChip ? queryId : pageEditor.id}
              onClick={event => {
                if (!queryChip) pageEditor.toggle(event.currentTarget);
                else if (props.liveEditor) live.toggle(event.currentTarget);
                else props.onQueryChip(event);
              }}><ChipText item={item} /></button>;
          })}
          {previewGestures ? <TransientOverlayScope active detached>{overflow}</TransientOverlayScope> : overflow}
        </div>
      </div>
      {page.extension && <LineEditor editor={pageEditor} label={pageLabel} handle={pageName} className={chip.page}
        pinnedTarget={pinnedTarget ?? fallbackPinnedTarget} fallback={moreTrigger} extension={page.extension}
        watchTrigger={watchPageEditorTrigger} popoverContentRef={pagePopoverContent} inlineRegionRef={pageInlineRegion}>
        {pageLabel}{pageState && <span className="max-w-32 truncate text-text-secondary">{pageState}</span>}
      </LineEditor>}
      <div ref={setParameterTarget} className="shrink-0 empty:hidden [&_[data-page-condition-triggers]]:flex-nowrap [&_[data-page-condition-triggers]]:py-0" />
      {selection}
      {!hasNotes && status}
      <div ref={setToolbarTarget} data-workspace-toolbar-slot className="flex shrink-0 items-center empty:hidden" />
      {hasNotes && <Popover>
        <PopoverTrigger asChild>
          <button ref={watchNoticeTrigger} type="button" className={cn(chip.query, 'shrink-0', FOCUS)} title={noticeLabel} aria-label={noticeLabel}>
            <Info className="size-4" aria-hidden />{page.notes.length}
          </button>
        </PopoverTrigger>
        <PopoverContent ref={noticeContent} align="end" aria-label={noticeLabel} className="w-auto max-w-md max-h-[var(--radix-popover-content-available-height)] overflow-y-auto">
          {page.noticeStatus}
          <ul data-page-notes className="space-y-2">{page.notes.map((note, index) => <li key={index}>{note}</li>)}</ul>
        </PopoverContent>
      </Popover>}
      {actions}
    </div>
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

function PinTooltip({ label, children, onEscapeKeyDown }: {
  label: string;
  children: ReactElement;
  onEscapeKeyDown: (event: KeyboardEvent) => void;
}) {
  const [open, setOpen] = useState(false);
  // Hover uses the native title so it cannot take Escape from another popover.
  return <TooltipProvider delayDuration={0}>
    <Tooltip open={open} disableHoverableContent>
      <TooltipTrigger asChild title={label} aria-describedby={undefined}
        onFocus={event => setOpen(event.currentTarget.matches(':focus-visible'))}
        onBlur={() => setOpen(false)}>{children}</TooltipTrigger>
      <TooltipContent portal onEscapeKeyDown={event => {
        onEscapeKeyDown(event);
        setOpen(false);
      }}>{label}</TooltipContent>
    </Tooltip>
  </TooltipProvider>;
}

function LineEditor({ editor, label, handle, className, content, extension, children, pinnedTarget, fallback, handleRef, watchTrigger, popoverContentRef, inlineRegionRef }: {
  editor: ReturnType<typeof useLineEditor>;
  label: string;
  handle: string;
  className: string;
  content?: ReactNode;
  extension?: PageExtension;
  children: ReactNode;
  pinnedTarget?: HTMLDivElement | null;
  fallback: React.RefObject<HTMLButtonElement | null>;
  handleRef?: React.RefObject<HTMLButtonElement | null>;
  watchTrigger?: (node: HTMLElement | null) => void;
  popoverContentRef?: React.RefObject<HTMLDivElement | null>;
  inlineRegionRef?: React.RefObject<HTMLElement | null>;
}) {
  const { id, state, setState, opener, trigger, outside, shown, inline, toggle } = editor;
  const m = useMessages(MESSAGES);
  const { t } = useI18n();
  const pinned = state === 'pinned';
  const pinLabel = m(pinned ? 'unpin' : 'pin');
  const compact = useCompactPageDensity();
  const pin = useRef<HTMLButtonElement>(null);
  const focusPin = useRef(false);
  const { host: localHost, adopt } = useMovableHost({ enabled: !extension, restoreFocus: shown });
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
  const body = <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-start gap-2">
    <div ref={extension?.adopt ?? adopt} className="min-w-0" />
    <div className="flex items-center gap-1">
      <PinTooltip label={pinLabel} onEscapeKeyDown={event => {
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
      </PinTooltip>
      {state === 'retained' && <Button type="button" variant="ghost" size="toolbar" onClick={closeInline}>{t('close')}</Button>}
    </div>
  </div>;
  useLayoutEffect(() => {
    if (state === 'pinned' && focusPin.current) pin.current?.focus({ preventScroll: true });
    focusPin.current = false;
  }, [state, pinnedTarget]);
  const setTrigger = useCallback((node: HTMLButtonElement | null) => {
    trigger.current = node;
    if (handleRef) handleRef.current = node;
    watchTrigger?.(node);
  }, [trigger, handleRef, watchTrigger]);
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
    <Popover open={state === 'popover'} onOpenChange={open => { if (!open) setState('closed'); }}>
      <PopoverAnchor asChild><span className="flex shrink-0">
        <button ref={setTrigger} type="button" className={cn(className, FOCUS)} title={handle}
          aria-label={handle} aria-haspopup={extension && inline ? false : 'dialog'} aria-expanded={shown} aria-controls={id}
          onClick={event => toggle(event.currentTarget)}>{children}</button>
      </span></PopoverAnchor>
      <PopoverContent ref={popoverContentRef} align="start" id={id} aria-label={label} className="w-auto max-w-3xl max-h-[var(--radix-popover-content-available-height)] overflow-auto"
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
        {state === 'popover' && body}
      </PopoverContent>
    </Popover>
    {inlineRegion && pinnedTarget && createPortal(inlineRegion, pinnedTarget)}
    {state === 'closed' && <div hidden ref={extension?.adopt ?? adopt} />}
    {localHost && createPortal(<TransientOverlayScope active={shown}>
      <div className="contents" onFocusCapture={recordLocalEvent} onPointerDownCapture={recordLocalEvent}>{content}</div>
    </TransientOverlayScope>, localHost)}
  </>;
}

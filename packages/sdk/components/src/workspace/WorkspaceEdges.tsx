import { Component, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type RefObject } from 'react';
import { useMessages } from '@ap/kernel';
import { ChevronLeft, ChevronRight, type LucideIcon } from 'lucide-react';
import { Button, buttonVariants, cn, motionScroll, Tooltip, TooltipContent, TooltipProvider, TooltipTrigger, useHorizontalOverflow, isFocusUnclaimed } from '@ap/ui';
import { isRail, type PanelEdge } from '../dock/schema';
import { focusTabSoon } from '../dock/focusTab';
import { COMPONENTS_MESSAGES } from '../messages';
import { edgeRevealDelta, edgeScrollDelta } from './edgeScroll';

export type WorkspaceEdgeItem = { id: string; title: string; summary: string; icon?: LucideIcon };

type EdgeFocusProps = {
  root: RefObject<HTMLDivElement | null>;
  primaryId: string;
  edgeButtons: RefObject<Map<string, HTMLButtonElement>>;
  hiddenTrigger: RefObject<HTMLButtonElement | null>;
  hiddenMenu: RefObject<HTMLDivElement | null>;
  hiddenIds: readonly string[];
  peekId?: string;
  edgeOf: (id: string) => PanelEdge | null;
};
type EdgeFocusSnapshot =
  | { source: HTMLElement; target: 'trigger' }
  | { source: HTMLElement; target: 'menu'; menu: HTMLDivElement }
  | { source: HTMLElement; target: 'chip'; id: string };

/** Capture ownership before React removes focused controls, including chips and menus rendered in portals. */
export class WorkspaceEdgeFocus extends Component<EdgeFocusProps> {
  private cancel?: () => void;

  override getSnapshotBeforeUpdate(previous: EdgeFocusProps): EdgeFocusSnapshot | null {
    const { root, edgeButtons, hiddenIds, hiddenTrigger, hiddenMenu, edgeOf } = this.props;
    if (previous.hiddenIds.length === hiddenIds.length && previous.hiddenIds.every((id, index) => id === hiddenIds[index])) return null;
    const source = root.current?.ownerDocument.activeElement;
    if (!(source instanceof HTMLElement)) return null;
    const chipId = source.closest<HTMLElement>('[data-workspace-edge-panel]')?.dataset.workspaceEdgePanel;
    const peekId = previous.peekId;
    const inPeek = peekId && source.closest('[data-panel-workspace]') === root.current
      && (source.closest<HTMLElement>('[data-dock-floating]')?.dataset.dockFloating === peekId
        || source.closest<HTMLElement>('[data-dock-panel]')?.dataset.dockPanel === peekId);
    const fromEdge = chipId && edgeButtons.current.get(chipId)?.contains(source) ? chipId : inPeek ? peekId : undefined;
    if (fromEdge && hiddenIds.includes(fromEdge) && previous.edgeOf(fromEdge)) return { source, target: 'trigger' };

    const menu = hiddenMenu.current;
    const inMenu = menu?.contains(source);
    const itemId = inMenu ? source.closest<HTMLElement>('[data-workspace-hidden-panel]')?.dataset.workspaceHiddenPanel : undefined;
    const restoredId = itemId && !hiddenIds.includes(itemId) && edgeOf(itemId) ? itemId : undefined;
    // The focused item left the list without returning to its chip (a step switch withdrew its panel, #4371).
    const withdrawnId = itemId && !hiddenIds.includes(itemId) && previous.hiddenIds.includes(itemId) ? itemId : undefined;
    if (hiddenIds.length === 0 && (inMenu || source === hiddenTrigger.current)) {
      const id = restoredId ?? previous.hiddenIds.find(panelId => edgeOf(panelId));
      if (id) return { source, target: 'chip', id };
    }
    if (menu && restoredId) return { source, target: 'menu', menu };
    if (withdrawnId) return hiddenIds.length > 0 && menu ? { source, target: 'menu', menu } : { source, target: 'trigger' };
    return null;
  }

  override componentDidUpdate(_previous: EdgeFocusProps, _state: unknown, snapshot: EdgeFocusSnapshot | null) {
    if (!snapshot) return;
    this.cancel?.();
    const { root, primaryId, hiddenTrigger, hiddenMenu, edgeButtons } = this.props;
    const { source } = snapshot;
    const lostFocus = () => {
      const active = source.ownerDocument.activeElement;
      return isFocusUnclaimed(source.ownerDocument)
        || (active === source && source.matches(':disabled'));
    };
    // Let the dock, menu and parent effects settle before recovering focus.
    const timer = setTimeout(() => {
      if (!lostFocus()) return;
      if (snapshot.target === 'menu') {
        const { menu } = snapshot;
        if (hiddenMenu.current === menu && hiddenTrigger.current?.getAttribute('aria-expanded') === 'true'
          && menu.isConnected && !menu.closest('[inert], [hidden]')) {
          menu.querySelector<HTMLElement>('[data-workspace-hidden-panel]:not([data-disabled])')?.focus();
        }
        return;
      }
      const target = snapshot.target === 'trigger' ? hiddenTrigger.current : edgeButtons.current.get(snapshot.id);
      if (target?.isConnected && !target.matches(':disabled') && !target.closest('[inert], [hidden]')) {
        target.focus();
      } else {
        this.cancel = focusTabSoon(() => lostFocus() ? root.current : null, primaryId);
      }
    }, 0);
    this.cancel = () => clearTimeout(timer);
  }

  override componentWillUnmount() { this.cancel?.(); }
  override render() { return null; }
}

const ROW_SPACING = 'gap-1 px-1.5';
const ROW_CHIP = 'max-w-80 min-w-0 shrink-0';
const ROW_LABEL = 't-card-title truncate break-keep';
// What a scroll button takes at its end of the chip row, in Tailwind spacing units: the button (`w-6`) and a gap of 1. The
// chip stops, the fade (`w-7`) and the place of a chip reached with the keyboard all keep to it.
const SCROLL_BAND_UNITS = 6 + 1;
// Clearance from the top chips or the top of a rail to the dock header.
const EDGE_TOOLTIP_OFFSET = 48;
// The bottom chips stand under the panels: the tooltip goes just above them.
const BOTTOM_TOOLTIP_OFFSET = 4;
const MIN_RAIL_TOOLTIP_OFFSET = 4;
// The rail's `py-1` and `gap-1` around `icon-sm` (`h-8`) buttons, in Tailwind spacing units (0.25rem), so they scale
// with the root font size while the dock header they must clear is a fixed 36px (`--spacing-36`).
const RAIL_PADDING_UNITS = 1;
const RAIL_PITCH_UNITS = 8 + 1;
function rootFontSize() {
  const px = typeof document === 'undefined' ? Number.NaN : Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
  return Number.isFinite(px) && px > 0 ? px : 16;
}
/** Only the rail items beside the dock header need to clear it; the rest sit just below their trigger. */
function railTooltipOffset(index: number, rootPx: number) {
  const top = (RAIL_PADDING_UNITS + index * RAIL_PITCH_UNITS) * rootPx / 4;
  return Math.max(MIN_RAIL_TOOLTIP_OFFSET, EDGE_TOOLTIP_OFFSET - top);
}

function edgeButton(rail: HTMLDivElement, id: string) {
  return Array.from(rail.querySelectorAll<HTMLButtonElement>('[data-workspace-edge-panel]')).find(button => button.dataset.workspaceEdgePanel === id);
}

function stripGeometry(strip: HTMLDivElement) {
  const origin = strip.getBoundingClientRect().left;
  const spanOf = (chip: Element) => {
    const rect = chip.getBoundingClientRect();
    return { left: rect.left - origin, right: rect.right - origin };
  };
  return { spanOf, width: strip.clientWidth, band: SCROLL_BAND_UNITS * rootFontSize() / 4 };
}

/**
 * Scrolls the overflowing chip row for a mouse, with the look of the previous and next buttons of `ListTabs`. The chips'
 * arrow keys already reach every chip, so it takes no Tab stop, and it takes no focus because it goes away at the end of
 * the row. It lies over the end of the strip, outside the scrolled content, so it stays there and adds nothing to the
 * length of the row.
 */
function EdgeScrollButton({ side, tooltipSide, toolbar, onTooltipEscape }: {
  side: 'left' | 'right'; tooltipSide: 'top' | 'bottom'; toolbar: RefObject<HTMLDivElement | null>; onTooltipEscape: (event: globalThis.KeyboardEvent) => void;
}) {
  const m = useMessages(COMPONENTS_MESSAGES);
  const left = side === 'left';
  const label = m(left ? 'workspaceEdgePrevious' : 'workspaceEdgeNext');
  const Icon = left ? ChevronLeft : ChevronRight;
  const scroll = () => {
    const strip = toolbar.current;
    if (!strip) return;
    const { spanOf, width, band } = stripGeometry(strip);
    const chips = Array.from(strip.querySelectorAll('[data-workspace-edge-panel]'), spanOf);
    motionScroll(strip, 'scrollBy', { left: edgeScrollDelta(side, chips, width, band) });
  };
  return <div className={cn('pointer-events-none absolute inset-y-0 z-10 w-7', left ? 'left-0' : 'right-0')}>
    <span aria-hidden className={cn('absolute inset-0 from-surface-canvas from-85% to-transparent', left ? 'bg-linear-to-r/srgb' : 'bg-linear-to-l/srgb')} />
    <Tooltip delayDuration={400}>
      <TooltipTrigger asChild>
        <button type="button" data-workspace-edge-scroll={side} aria-label={label} tabIndex={-1}
          className={cn('pointer-events-auto absolute top-1/2 inline-flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-full border border-border-subtle bg-surface-card text-text-secondary shadow-sm hover:text-text-primary focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-focus-ring', left ? 'left-0' : 'right-0')}
          onMouseDown={event => { event.preventDefault(); }} onClick={scroll}>
          <Icon className="h-3.5 w-3.5" aria-hidden />
        </button>
      </TooltipTrigger>
      <TooltipContent side={tooltipSide} size="sm" portal onEscapeKeyDown={onTooltipEscape}>{label}</TooltipContent>
    </Tooltip>
  </div>;
}

/** One tab stop per toolbar; arrow keys change focus, Enter/Space open a non-modal peek. */
export function WorkspaceEdges({ edge, items, label, peekId, onPeek, onTooltipEscape, setButton, alignEnd, sticky = false, style }: {
  style?: CSSProperties;
  edge: PanelEdge; items: WorkspaceEdgeItem[]; label: string; peekId: string | null; onPeek: (id: string, trigger: HTMLElement) => void;
  onTooltipEscape: (event: globalThis.KeyboardEvent) => void;
  setButton?: (id: string, node: HTMLButtonElement | null) => void;
  alignEnd?: boolean;
  /** Keeps a chip row at the bottom of the visible area. */
  sticky?: boolean;
}) {
  const [focused, setFocused] = useState<string | null>(null);
  const [compact, setCompact] = useState(false);
  const [tip, setTip] = useState<string | null>(null);
  const toolbar = useRef<HTMLDivElement>(null);
  const probe = useRef<HTMLDivElement>(null);
  const vertical = isRail(edge);
  const hasRow = !vertical && items.length > 0;
  useLayoutEffect(() => {
    const available = toolbar.current;
    const labelled = probe.current;
    if (!hasRow || !available || !labelled) return;
    const measure = () => {
      const { width } = available.getBoundingClientRect();
      setCompact(width > 0 && labelled.getBoundingClientRect().width > width);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(available);
    observer.observe(labelled);
    return () => { observer.disconnect(); };
  }, [hasRow]);
  const overflow = useHorizontalOverflow(toolbar, { contentKey: hasRow ? items.map(item => item.id).join('\n') : '' });
  const before = hasRow && overflow.canScrollLeft;
  const after = hasRow && overflow.canScrollRight;

  const [first] = items;
  if (!first) return null;
  const selected = items.some(item => item.id === focused) ? focused : first.id;
  const bottom = edge === 'bottom';
  const iconOnly = vertical || compact;
  const entries = items.map(item => ({ ...item, text: item.summary ? `${item.title} · ${item.summary}` : item.title }));
  const rootPx = vertical ? rootFontSize() : 16;
  // Keyboard use of a chip, by focus or by any key on it, brings it clear of the buttons: the browser leaves a chip that is
  // inside the strip where it is, and focusing the focused chip again says nothing. It scrolls even by 0, which ends a
  // smooth scroll still under way.
  const reveal = (chip: Element) => {
    const strip = toolbar.current;
    if (!strip || !(before || after)) return;
    const { spanOf, width, band } = stripGeometry(strip);
    const left = edgeRevealDelta(spanOf(chip), width, band);
    motionScroll(strip, () => { strip.scrollBy({ left, behavior: 'instant' }); });
  };
  const rove = (event: KeyboardEvent<HTMLDivElement>) => {
    const previous = vertical ? 'ArrowUp' : 'ArrowLeft';
    const next = vertical ? 'ArrowDown' : 'ArrowRight';
    if (![previous, next, 'Home', 'End'].includes(event.key)) return;
    const at = items.findIndex(item => item.id === focused);
    let index = (Math.max(0, at) + (event.key === previous ? -1 : 1) + items.length) % items.length;
    if (event.key === 'Home') index = 0;
    if (event.key === 'End') index = items.length - 1;
    const item = items[index];
    if (!item) return;
    const { id } = item;
    setFocused(id);
    edgeButton(event.currentTarget, id)?.focus();
    event.preventDefault(); event.stopPropagation();
  };
  const keydown = (event: KeyboardEvent<HTMLDivElement>) => {
    rove(event);
    const chip = event.currentTarget.ownerDocument.activeElement?.closest('[data-workspace-edge-panel]');
    if (chip && event.currentTarget.contains(chip)) reveal(chip);
  };
  const strip = <div ref={toolbar} role="toolbar" aria-label={label} aria-orientation={vertical ? 'vertical' : 'horizontal'} data-workspace-edge={edge} style={style}
    className={vertical ? cn('relative', edge === 'left' ? 'col-start-1' : 'col-start-3', 'flex w-(--workspace-rail-width) shrink-0 flex-col items-center gap-1', edge === 'left' ? 'border-r' : 'border-l', 'border-border-subtle py-1')
      // Measure the full allocation. Auto margins align fitting chips to the right and leave overflow scrollable from the first chip.
      : cn('relative flex w-full min-w-0 shrink-0 items-center overflow-x-auto', ROW_SPACING)} onKeyDown={keydown}>
    {hasRow && <div aria-hidden="true" className="pointer-events-none invisible absolute inset-0 overflow-hidden">
      {/* Keep a full-width sample laid out even when the visible buttons are already icon-only. */}
      <div ref={probe} data-workspace-edge-measure className={cn('flex w-max', ROW_SPACING)}>
        {entries.map(item => <span key={item.id} className={cn(buttonVariants({ variant: 'toggle', size: 'toolbar' }), ROW_CHIP)}>
          <span className="size-4 shrink-0" /><span className={ROW_LABEL}>{item.text}</span>
        </span>)}
      </div>
    </div>}
    {entries.map((item, index) => {
      const Icon = item.icon;
      const open = peekId === item.id;
      const symbolClass = vertical ? 'size-4' : 'flex size-4 shrink-0 items-center justify-center';
      const symbol = Icon ? <Icon className={symbolClass} aria-hidden /> : <span className={vertical ? undefined : symbolClass} aria-hidden>{Array.from(item.title)[0]}</span>;
      const showTip = iconOnly && !open;
      // Controlled, so an open peek's chip never holds the tooltip's state open without its content (a dangling `aria-describedby`).
      return <Tooltip key={item.id} open={showTip && tip === item.id}
        onOpenChange={next => { setTip(current => next ? item.id : current === item.id ? null : current); }}>
        <TooltipTrigger asChild>
          <Button ref={node => { setButton?.(item.id, node); }} type="button" variant={vertical && !open ? 'ghost' : 'toggle'} size={iconOnly ? 'icon-sm' : 'toolbar'}
            className={vertical ? 'shrink-0' : cn(ROW_CHIP, alignEnd && index === 0 && 'ms-auto')}
            data-workspace-edge-panel={item.id} aria-label={item.text} title={iconOnly ? undefined : item.text} aria-expanded={open} aria-pressed={open}
            tabIndex={selected === item.id ? 0 : -1} onFocus={event => {
              setFocused(item.id);
              // A pressed chip stays under the pointer.
              if (event.currentTarget.matches(':focus-visible')) reveal(event.currentTarget);
            }} onClick={event => { onPeek(item.id, event.currentTarget); }}>
            {symbol}
            {!iconOnly && <span className={ROW_LABEL}>{item.text}</span>}
          </Button>
        </TooltipTrigger>
        {showTip && <TooltipContent side={bottom ? 'top' : 'bottom'} align={edge === 'right' ? 'end' : 'start'}
          sideOffset={vertical ? railTooltipOffset(index, rootPx) : bottom ? BOTTOM_TOOLTIP_OFFSET : EDGE_TOOLTIP_OFFSET} portal={!vertical} onEscapeKeyDown={onTooltipEscape}>
          {vertical ? item.title : item.text}
        </TooltipContent>}
      </Tooltip>;
    })}
  </div>;
  // In Stack the bottom row stays at the bottom of what shows of the workspace, over the rows that scroll under it. In Fit it scrolls with the dock.
  // A chip row always has the wrapper, so an overflow that comes and goes remounts no chip.
  return <TooltipProvider delayDuration={200}>{vertical ? strip : <div data-workspace-edge-row={bottom ? edge : true} data-workspace-sticky-row={sticky ? '' : undefined} className={cn(sticky ? 'sticky bottom-0 z-20' : 'relative', bottom && 'bg-surface-canvas', 'w-full min-w-0 shrink-0')}>
    {strip}
    {before && <EdgeScrollButton side="left" tooltipSide={bottom ? 'top' : 'bottom'} toolbar={toolbar} onTooltipEscape={onTooltipEscape} />}
    {after && <EdgeScrollButton side="right" tooltipSide={bottom ? 'top' : 'bottom'} toolbar={toolbar} onTooltipEscape={onTooltipEscape} />}
  </div>}</TooltipProvider>;
}

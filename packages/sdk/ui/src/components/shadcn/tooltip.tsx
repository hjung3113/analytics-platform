import { useOverlayVisible, useTooltipDroppedClose, withScopedOverlay } from '../TransientOverlayScope';
import * as React from 'react';
import { createPortal } from 'react-dom';
import * as PopperPrimitive from '@radix-ui/react-popper';
import { Slot, Slottable } from '@radix-ui/react-slot';
import * as TooltipPrimitive from '@radix-ui/react-tooltip';
import { cn } from '../../utils/cn.js';
import { TOOLTIP_CONTENT_MOTION } from '../../utils/motion.js';

/**
 * Radix closes every open tooltip on this document event and sends it when an open is requested, even with no content to show.
 * Here only a notice marked `SHOWN`, sent when content appears, gets through. A string, so two copies of this module accept each other's.
 */
const OPEN_EVENT = 'tooltip.open';
const SHOWN = 'shown';
let openEventGuardInstalled = false;
function installOpenEventGuard() {
  if (openEventGuardInstalled || typeof window === 'undefined') return;
  openEventGuardInstalled = true;
  window.addEventListener(OPEN_EVENT, event => { if ((event as CustomEvent).detail !== SHOWN) event.stopPropagation(); }, true);
}

export const TooltipProvider = TooltipPrimitive.Provider;
const ScopedTooltip: React.FC<TooltipPrimitive.TooltipProps> = withScopedOverlay(TooltipPrimitive.Root, 'tooltip');
/** True from a request whose notice was stopped until the content sends it, the tooltip closes or the pointer leaves. */
const NoticeOwed = React.createContext<{ current: boolean }>({ current: false });
export const Tooltip: React.FC<TooltipPrimitive.TooltipProps> = ({ onOpenChange, ...props }) => {
  const owed = React.useRef(false);
  React.useLayoutEffect(installOpenEventGuard, []);
  return (
    <NoticeOwed.Provider value={owed}>
      <ScopedTooltip {...props} onOpenChange={open => { owed.current = open; onOpenChange?.(open); }} />
    </NoticeOwed.Provider>
  );
};
export const TooltipTrigger = React.forwardRef<
  React.ElementRef<typeof TooltipPrimitive.Trigger>,
  React.ComponentPropsWithoutRef<typeof TooltipPrimitive.Trigger>
>(({ onBlur, onFocus, onPointerLeave, onPointerMove, ...props }, ref) => {
  const flushDroppedClose = useTooltipDroppedClose();
  const owed = React.useContext(NoticeOwed);
  const withFlush = <E extends React.SyntheticEvent>(handler?: (event: E) => void) =>
    flushDroppedClose
      ? (event: E) => {
          handler?.(event);
          if (!event.defaultPrevented) flushDroppedClose();
        }
      : handler;
  return (
    <TooltipPrimitive.Trigger
      ref={ref}
      {...props}
      onFocus={event => { installOpenEventGuard(); onFocus?.(event); }}
      onPointerMove={event => { installOpenEventGuard(); onPointerMove?.(event); }}
      onBlur={withFlush(onBlur)}
      onPointerLeave={withFlush(event => { owed.current = false; onPointerLeave?.(event); })}
    />
  );
});
TooltipTrigger.displayName = TooltipPrimitive.Trigger.displayName;

const TOOLTIP_SURFACE = 'z-50 overflow-hidden rounded-md border border-border-subtle bg-surface-popover px-3 py-1.5 text-sm text-text-primary shadow-md';

type ShownContentProps = React.ComponentPropsWithoutRef<'div'> & { asChild: boolean; 'data-state'?: string };
/** The content element itself. Radix hands it `data-state`, and its own listener is added after this layout effect. */
const ShownContent = React.forwardRef<HTMLDivElement, ShownContentProps>(({ asChild, ...props }, ref) => {
  const owed = React.useContext(NoticeOwed);
  const shown = props['data-state'] !== 'closed';
  React.useLayoutEffect(() => {
    if (!shown || !owed.current) return;
    owed.current = false;
    document.dispatchEvent(new CustomEvent(OPEN_EVENT, { detail: SHOWN }));
  }, [shown, owed]);
  const Comp = asChild ? Slot : 'div';
  return <Comp ref={ref} {...props} />;
});
ShownContent.displayName = 'ShownContent';

interface TooltipContentProps
  extends React.ComponentPropsWithoutRef<typeof TooltipPrimitive.Content> {
  size?: 'default' | 'sm';
  /** Render in a portal on `document.body` so an `overflow-hidden` ancestor (a narrow panel) cannot clip it. Off by default: existing tooltips keep their place in the DOM. */
  portal?: boolean;
}

export const TooltipContent = React.forwardRef<
  React.ElementRef<typeof TooltipPrimitive.Content>,
  TooltipContentProps
>(({ className, size = 'default', sideOffset = 4, portal = false, collisionPadding = 8, asChild = false, children, ...props }, ref) => {
  const visible = useOverlayVisible('tooltip');
  if (!visible) return null;
  const content = (
  <TooltipPrimitive.Content
    ref={ref}
    sideOffset={sideOffset}
    collisionPadding={collisionPadding}
    className={cn(
      TOOLTIP_SURFACE,
      TOOLTIP_CONTENT_MOTION,
      size === 'sm' && 'text-xs',
      className,
    )}
    {...props}
    asChild
  >
    <ShownContent asChild={asChild}><Slottable>{children}</Slottable></ShownContent>
  </TooltipPrimitive.Content>
  );
  return portal ? <TooltipPrimitive.Portal>{content}</TooltipPrimitive.Portal> : content;
});
TooltipContent.displayName = TooltipPrimitive.Content.displayName;

export interface FocusTooltipProps {
  /** The name of the control: shown as the tooltip and, unless `title` is given, kept as the native `title`. */
  label: string;
  /** The native `title` when it must differ from the tooltip, e.g. a short `label` over the full value. Default: `label`. */
  title?: string;
  children: React.ReactElement;
  /** Receives Escape before the tooltip closes, so a popover that owns the next Escape can close first. */
  onEscapeKeyDown?: (event: KeyboardEvent) => void;
  /**
   * Id of an element that describes the trigger (the tooltip shows the same text), kept while the tooltip is closed and open,
   * so assistive technology reads it once. Default: no description, as before.
   */
  describedBy?: string;
  /**
   * How the name shows on pointer hover. `title` (default): the native `title`, after the browser's delay. `instant`: the tooltip look at
   * once, for a mouse or pen; the control then has no native `title`, and `label` is its accessible name unless it declares its own.
   */
  hover?: 'title' | 'instant';
  /** Keys or gesture shown after the name, in the reader's OS notation (`shortcutLabel`). Declare `aria-keyshortcuts` on the control itself. */
  shortcut?: string;
  /**
   * Why the control cannot act now, shown under the name and read as its description. The control stays focusable with `aria-disabled` and
   * neither a click nor Enter or Space acts, a menu trigger included. Like a `disabled` button it still reports `pointerdown`, prevented. Do not also set `disabled`: a disabled button gets neither focus nor hover.
   */
  disabledReason?: string;
}

const hold = (event: React.SyntheticEvent) => { event.preventDefault(); event.stopPropagation(); };
/** Enter and Space press a control; the arrows also open one that has a popup. */
const activates = ({ key, currentTarget }: React.KeyboardEvent) => key === 'Enter' || key === ' '
  || ((key === 'ArrowDown' || key === 'ArrowUp') && currentTarget.hasAttribute('aria-haspopup'));

type ControlProps = React.HTMLAttributes<HTMLElement>;
type Control = React.ReactElement<ControlProps & { asChild?: boolean }>;
/** Holds every way to press a control, and passes the other events to its own handlers. */
const held = (own: ControlProps): ControlProps => ({
  onClickCapture: hold,
  onKeyDownCapture: event => { if (activates(event)) hold(event); else own.onKeyDownCapture?.(event); },
  onKeyUpCapture: event => { if (activates(event)) hold(event); else own.onKeyUpCapture?.(event); },
  // Menu and select triggers open on press and skip a prevented one. It still reaches the document, so an open popover closes.
  onPointerDownCapture: event => { event.preventDefault(); own.onPointerDownCapture?.(event); },
});
/** What every layer declares: the ids of a description and the name it passes, `undefined` when it passes none. */
type Declared = { descriptions: string[]; names: (string | undefined)[] };
/**
 * Changes the elements that end up as one control: `asChild` merges an outer element into an inner one. Both elements' handlers run, so
 * `every` applies to each; of the other values the innermost wins, so `last` applies to it, with the descriptions and names declared at every level.
 */
function changeControl(element: Control, every: (own: ControlProps) => ControlProps, last: (own: ControlProps, declared: Declared) => ControlProps, outer: Declared = { descriptions: [], names: [] }): Control {
  const { asChild, children } = element.props;
  const declared = { descriptions: [...outer.descriptions, element.props['aria-describedby'] ?? ''], names: [...outer.names, element.props['aria-label']] };
  return asChild && React.isValidElement(children)
    ? React.cloneElement(element, every(element.props), changeControl(children as Control, every, last, declared))
    : React.cloneElement(element, { ...every(element.props), ...last(element.props, declared) });
}

/**
 * A tooltip for an icon-only control that opens on keyboard focus (`:focus-visible`), and closes on blur.
 * Hover uses the native `title` or, with `hover="instant"`, a plain floating name. Neither is a Radix tooltip: one open by pointer
 * would hold the document Escape layer and take the first Escape from the popover that has keyboard focus (#3753, #3800).
 */
export function FocusTooltip({ label, title = label, children, onEscapeKeyDown, describedBy, hover = 'title', shortcut, disabledReason }: FocusTooltipProps) {
  const [open, setOpen] = React.useState<'focus' | 'pointer' | null>(null);
  const visible = useOverlayVisible('tooltip');
  const reasonId = React.useId();
  const instant = hover === 'instant';
  React.useLayoutEffect(() => {
    if (!visible) setOpen(null);
  }, [visible]);
  const pointerOpen = open === 'pointer';
  React.useEffect(() => {
    if (!pointerOpen) return;
    // Closes with Escape but never claims it: the popover underneath handles the same key.
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(null); };
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, [pointerOpen]);
  const closePointer = () => setOpen(current => (current === 'pointer' ? null : current));
  const content = shortcut || disabledReason
    ? <>
      <span className="flex items-center gap-2">{label}{shortcut && <kbd className="rounded-xs border border-border-strong px-1 text-xs">{shortcut}</kbd>}</span>
      {disabledReason && <span className="block text-xs text-text-secondary">{disabledReason}</span>}
    </>
    : label;
  const control = changeControl(children as Control, own => (disabledReason ? held(own) : {}), (own, { descriptions, names }) => {
    const described = [...new Set([...descriptions, describedBy ?? '', disabledReason ? reasonId : ''].flatMap(ids => ids.split(' ')).filter(Boolean))].join(' ');
    // The innermost defined name wins; `label` stands in only when no layer defines one and the native `title` is gone. A layer's `undefined` says nothing,
    // and on the innermost element no layer can replace the result, as Radix Slot lets a passed `undefined` replace an outer layer's name.
    let name = instant ? label : undefined;
    for (const declared of names) if (declared !== undefined) name = declared;
    return {
      ...(name !== undefined && { 'aria-label': name }),
      ...(described && { 'aria-describedby': described }),
      ...(instant && { title: undefined }),
      // The look of a `disabled` button, which this one cannot be.
      ...(disabledReason && { 'aria-disabled': true, className: cn(own.className, 'cursor-default opacity-50') }),
    };
  });
  const tooltip = (trigger: React.ReactElement) => <TooltipProvider delayDuration={0}>
    <Tooltip open={open === 'focus'} disableHoverableContent>
      <TooltipTrigger asChild title={instant ? undefined : title}
        aria-describedby={undefined}
        onFocus={event => setOpen(event.currentTarget.matches(':focus-visible') ? 'focus' : null)}
        onBlur={() => setOpen(current => (current === 'focus' ? null : current))}
        {...(instant && {
          onPointerEnter: (event: React.PointerEvent) => { if (event.pointerType !== 'touch') setOpen(current => current ?? 'pointer'); },
          onPointerLeave: closePointer,
          onPointerDown: closePointer,
        })}>{trigger}</TooltipTrigger>
      <TooltipContent portal className="max-w-(--radix-tooltip-content-available-width) wrap-anywhere" onEscapeKeyDown={event => {
        onEscapeKeyDown?.(event);
        setOpen(null);
      }}>{content}</TooltipContent>
    </Tooltip>
    {disabledReason && <span id={reasonId} className="sr-only">{disabledReason}</span>}
  </TooltipProvider>;
  if (!instant) return tooltip(control);
  return <PopperPrimitive.Root>
    {tooltip(<PopperPrimitive.Anchor asChild>{control}</PopperPrimitive.Anchor>)}
    {pointerOpen && visible && createPortal(
      // The control already has this name and reason, so assistive technology does not read them twice.
      <PopperPrimitive.Content aria-hidden data-pointer-tooltip="" side="top" sideOffset={4} collisionPadding={8} className={cn(TOOLTIP_SURFACE, 'max-w-(--radix-popper-available-width) wrap-anywhere pointer-events-none')}>{content}</PopperPrimitive.Content>,
      document.body,
    )}
  </PopperPrimitive.Root>;
}

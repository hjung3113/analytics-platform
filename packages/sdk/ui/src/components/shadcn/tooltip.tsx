import { useOverlayVisible, useTooltipDroppedClose, withScopedOverlay } from '../TransientOverlayScope';
import * as React from 'react';
import { createPortal } from 'react-dom';
import * as PopperPrimitive from '@radix-ui/react-popper';
import * as TooltipPrimitive from '@radix-ui/react-tooltip';
import { cn } from '../../utils/cn.js';
import { TOOLTIP_CONTENT_MOTION } from '../../utils/motion.js';

export const TooltipProvider = TooltipPrimitive.Provider;
export const Tooltip: React.FC<TooltipPrimitive.TooltipProps> = withScopedOverlay(TooltipPrimitive.Root, 'tooltip');
export const TooltipTrigger = React.forwardRef<
  React.ElementRef<typeof TooltipPrimitive.Trigger>,
  React.ComponentPropsWithoutRef<typeof TooltipPrimitive.Trigger>
>(({ onBlur, onPointerLeave, ...props }, ref) => {
  const flushDroppedClose = useTooltipDroppedClose();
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
      onBlur={withFlush(onBlur)}
      onPointerLeave={withFlush(onPointerLeave)}
    />
  );
});
TooltipTrigger.displayName = TooltipPrimitive.Trigger.displayName;

const TOOLTIP_SURFACE = 'z-50 overflow-hidden rounded-md border border-border-subtle bg-surface-popover px-3 py-1.5 text-sm text-text-primary shadow-md';

interface TooltipContentProps
  extends React.ComponentPropsWithoutRef<typeof TooltipPrimitive.Content> {
  size?: 'default' | 'sm';
  /** Render in a portal on `document.body` so an `overflow-hidden` ancestor (a narrow panel) cannot clip it. Off by default: existing tooltips keep their place in the DOM. */
  portal?: boolean;
}

export const TooltipContent = React.forwardRef<
  React.ElementRef<typeof TooltipPrimitive.Content>,
  TooltipContentProps
>(({ className, size = 'default', sideOffset = 4, portal = false, collisionPadding = 8, ...props }, ref) => {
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
  />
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
/**
 * Changes the elements that end up as one control: `asChild` merges an outer element into an inner one. Both elements' handlers run, so
 * `every` applies to each; of the other values the innermost wins, so `last` applies to it, with the descriptions declared at every level.
 */
function changeControl(element: Control, every: (own: ControlProps) => ControlProps, last: (own: ControlProps, descriptions: string[]) => ControlProps, outer: string[] = []): Control {
  const { asChild, children } = element.props, descriptions = [...outer, element.props['aria-describedby'] ?? ''];
  return asChild && React.isValidElement(children)
    ? React.cloneElement(element, every(element.props), changeControl(children as Control, every, last, descriptions))
    : React.cloneElement(element, { ...every(element.props), ...last(element.props, descriptions) });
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
  const control = changeControl(children as Control, own => (disabledReason ? held(own) : {}), (own, descriptions) => {
    const described = [...new Set([...descriptions, describedBy ?? '', disabledReason ? reasonId : ''].flatMap(ids => ids.split(' ')).filter(Boolean))].join(' ');
    return {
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
          'aria-label': label,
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

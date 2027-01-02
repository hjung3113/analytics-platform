import { shouldOpenNameTagOnFocus, trackNameTagFocus } from '../nameTagFocus';
import { useOverlayVisible, useTooltipDroppedClose, withScopedOverlay } from '../TransientOverlayScope';
import { TOOLTIP_SURFACE } from '../tooltipSurface';
import * as React from 'react';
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
/** True only between an `onClickOpen` trigger's pointerdown handler and the close that Radix asks for right after it, in the same call. */
const OwnPressClose = React.createContext<{ current: boolean }>({ current: false });
export const Tooltip: React.FC<TooltipPrimitive.TooltipProps> = ({ onOpenChange, ...props }) => {
  const owed = React.useRef(false);
  const ownPressClose = React.useRef(false);
  React.useLayoutEffect(installOpenEventGuard, []);
  return (
    <NoticeOwed.Provider value={owed}>
      <OwnPressClose.Provider value={ownPressClose}>
        <ScopedTooltip {...props} onOpenChange={open => {
          if (ownPressClose.current) { ownPressClose.current = false; return; }
          owed.current = open;
          onOpenChange?.(open);
        }} />
      </OwnPressClose.Provider>
    </NoticeOwed.Provider>
  );
};
export const TooltipTrigger = React.forwardRef<
  React.ElementRef<typeof TooltipPrimitive.Trigger>,
  React.ComponentPropsWithoutRef<typeof TooltipPrimitive.Trigger> & {
    /** Open on a click, Enter or Space; a press does not close the open tooltip. The opened tooltip takes the place of another one, as with hover. */
    onClickOpen?: () => void;
  }
>(({ onBlur, onClick, onClickOpen, onFocus, onPointerDown, onPointerLeave, onPointerMove, ...props }, ref) => {
  const flushDroppedClose = useTooltipDroppedClose();
  const owed = React.useContext(NoticeOwed);
  const ownPressClose = React.useContext(OwnPressClose);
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
      onClick={event => {
        onClick?.(event);
        if (!onClickOpen || event.defaultPrevented) return;
        event.preventDefault();
        owed.current = true;
        onClickOpen();
      }}
      onPointerDown={event => {
        onPointerDown?.(event);
        // The same two conditions under which Radix closes: the press is not cancelled and its trigger is drawn open.
        ownPressClose.current = onClickOpen !== undefined && !event.defaultPrevented && event.currentTarget.dataset.state !== 'closed';
      }}
      onPointerLeave={withFlush(event => { owed.current = false; onPointerLeave?.(event); })}
    />
  );
});
TooltipTrigger.displayName = TooltipPrimitive.Trigger.displayName;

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
}

function trackNameTagTrigger(node: HTMLElement | null) {
  if (node) trackNameTagFocus(node.ownerDocument);
}

/**
 * A tooltip that opens when a navigation key moves keyboard focus to the control, and closes on blur.
 * Hover uses the native `title`, not a Radix tooltip: a tooltip open by pointer would hold the document
 * Escape layer and take the first Escape from the popover that has keyboard focus (#3753, #3800).
 */
export function FocusTooltip({ label, title = label, children, onEscapeKeyDown, describedBy }: FocusTooltipProps) {
  const [open, setOpen] = React.useState(false);
  const visible = useOverlayVisible('tooltip');
  React.useLayoutEffect(() => {
    if (!visible) setOpen(false);
  }, [visible]);
  return <TooltipProvider delayDuration={0}>
    <Tooltip open={open} disableHoverableContent>
      <TooltipTrigger asChild ref={trackNameTagTrigger} title={title} aria-describedby={describedBy}
        onFocus={event => setOpen(shouldOpenNameTagOnFocus(event.currentTarget))}
        onBlur={() => setOpen(false)}>{children}</TooltipTrigger>
      <TooltipContent portal className="max-w-(--radix-tooltip-content-available-width) wrap-anywhere" onEscapeKeyDown={event => {
        onEscapeKeyDown?.(event);
        setOpen(false);
      }}>{label}</TooltipContent>
    </Tooltip>
  </TooltipProvider>;
}

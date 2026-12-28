import { useOverlayVisible, useTooltipDroppedClose, withScopedOverlay } from '../TransientOverlayScope';
import * as React from 'react';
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
      'z-50 overflow-hidden rounded-md border border-border-subtle bg-surface-popover px-3 py-1.5 text-sm text-text-primary shadow-md',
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
}

/**
 * A tooltip for an icon-only control that opens on keyboard focus (`:focus-visible`) only, and closes on blur.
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
      <TooltipTrigger asChild title={title} aria-describedby={describedBy}
        onFocus={event => setOpen(event.currentTarget.matches(':focus-visible'))}
        onBlur={() => setOpen(false)}>{children}</TooltipTrigger>
      <TooltipContent portal className="max-w-(--radix-tooltip-content-available-width) wrap-anywhere" onEscapeKeyDown={event => {
        onEscapeKeyDown?.(event);
        setOpen(false);
      }}>{label}</TooltipContent>
    </Tooltip>
  </TooltipProvider>;
}

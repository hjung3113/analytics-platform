import { useOverlayVisible, useTooltipDroppedClose, withScopedOverlay } from '../TransientOverlayScope';
import * as React from 'react';
import { Slot } from '@radix-ui/react-slot';
import * as TooltipPrimitive from '@radix-ui/react-tooltip';
import { cn } from '../../utils/cn.js';
import { TOOLTIP_CONTENT_MOTION } from '../../utils/motion.js';

export const TooltipProvider = TooltipPrimitive.Provider;

/** Stands in for the event when the gate itself calls a Radix handler. */
const EVENT = { pointerType: 'mouse', defaultPrevented: false } as React.PointerEvent<HTMLButtonElement> & React.FocusEvent<HTMLButtonElement>;
type TriggerProps = React.ComponentPropsWithoutRef<typeof TooltipPrimitive.Trigger>;
/** `hover` and `focus` hold the element a real interaction began on, until it ends, is dismissed or its scope changes. */
type Gate = { contents: number; hover: Element | null; focus: Element | null; arrive: () => void };
type GateContext = { gate: Gate; emptied: number; onEmpty: () => void };

const TooltipGateContext = React.createContext<GateContext | null>(null);
const ScopedTooltip: React.FC<TooltipPrimitive.TooltipProps> = withScopedOverlay(TooltipPrimitive.Root, 'tooltip');

const release = (gate: Gate) => { gate.hover = null; gate.focus = null; };

/** Radix hears a hover or focus only while content is mounted; content that arrives resumes the interaction still held. */
export const Tooltip: React.FC<TooltipPrimitive.TooltipProps> = props => {
  const visible = useOverlayVisible('tooltip');
  const [gate] = React.useState<Gate>(() => ({ contents: 0, hover: null, focus: null, arrive: () => {} }));
  const [emptied, setEmptied] = React.useState(0);
  // Before the content's layout effect, so a revealed scope starts with nothing held.
  React.useInsertionEffect(() => release(gate), [gate, visible]);
  const value = React.useMemo(() => ({ gate, emptied, onEmpty: () => setEmptied(n => n + 1) }), [gate, emptied]);
  return (
    <TooltipGateContext.Provider value={value}>
      <ScopedTooltip
        {...props}
        onOpenChange={open => {
          if (!open && gate.contents > 0) release(gate);
          props.onOpenChange?.(open);
        }}
      />
    </TooltipGateContext.Provider>
  );
};

type OwnHandlers = Pick<TriggerProps, 'onPointerMove' | 'onPointerLeave' | 'onFocus' | 'onBlur'>;
/** Sits under the Radix trigger, so the `on*` props here are Radix's own handlers and `own` holds the caller's. */
const TriggerGate = React.forwardRef<HTMLButtonElement, TriggerProps & { own: OwnHandlers; context: GateContext }>((
  { own, context: { gate, emptied }, asChild, onPointerEnter, onPointerMove, onPointerLeave, onFocus, onBlur, onClick, ...props }, ref,
) => {
  const flush = useTooltipDroppedClose();
  React.useLayoutEffect(() => {
    gate.arrive = () => {
      if (gate.focus && gate.focus === gate.focus.ownerDocument.activeElement) onFocus?.(EVENT);
      else if (gate.hover?.isConnected) {
        onPointerLeave?.(EVENT); // Radix opens once per hover: end the last one first.
        onPointerMove?.(EVENT);
      }
    };
  });
  React.useLayoutEffect(() => {
    if (emptied === 0 || gate.contents > 0) return;
    onBlur?.(EVENT);
    flush?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per removal, with the handlers of that commit
  }, [emptied]);
  const Comp = asChild ? Slot : 'button';
  return (
    <Comp
      ref={ref}
      {...props}
      onPointerEnter={(event: React.PointerEvent<HTMLButtonElement>) => {
        onPointerEnter?.(event);
        if (!event.defaultPrevented && event.pointerType !== 'touch') gate.hover = event.currentTarget;
      }}
      onPointerMove={(event: React.PointerEvent<HTMLButtonElement>) => {
        own.onPointerMove?.(event);
        if (event.defaultPrevented) gate.hover = null;
        else if (gate.contents > 0) onPointerMove?.(event);
      }}
      onPointerLeave={(event: React.PointerEvent<HTMLButtonElement>) => {
        gate.hover = null;
        own.onPointerLeave?.(event);
        if (event.defaultPrevented) return;
        onPointerLeave?.(event);
        flush?.();
      }}
      onFocus={(event: React.FocusEvent<HTMLButtonElement>) => {
        own.onFocus?.(event);
        if (event.defaultPrevented) return;
        gate.focus = event.target.matches(':focus-visible') ? event.target : null;
        if (gate.contents > 0) onFocus?.(event);
      }}
      onBlur={(event: React.FocusEvent<HTMLButtonElement>) => {
        gate.focus = null;
        own.onBlur?.(event);
        if (event.defaultPrevented) return;
        onBlur?.(event);
        flush?.();
      }}
      onClick={(event: React.MouseEvent<HTMLButtonElement>) => {
        release(gate);
        onClick?.(event);
      }}
    />
  );
});
TriggerGate.displayName = 'TriggerGate';

export const TooltipTrigger = React.forwardRef<React.ElementRef<typeof TooltipPrimitive.Trigger>, TriggerProps>((
  { onPointerMove, onPointerLeave, onFocus, onBlur, asChild = false, children, ...props }, ref,
) => {
  const context = React.useContext(TooltipGateContext);
  const own = { onPointerMove, onPointerLeave, onFocus, onBlur };
  if (!context) return <TooltipPrimitive.Trigger ref={ref} {...props} {...own} asChild={asChild}>{children}</TooltipPrimitive.Trigger>;
  return (
    <TooltipPrimitive.Trigger ref={ref} {...props} asChild>
      <TriggerGate own={own} context={context} asChild={asChild}>{children}</TriggerGate>
    </TooltipPrimitive.Trigger>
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
  const context = React.useContext(TooltipGateContext);
  const gate = context?.gate;
  const onEmpty = context?.onEmpty;
  React.useLayoutEffect(() => {
    if (!visible || !gate) return;
    if (gate.contents++ === 0) gate.arrive();
    return () => { if (--gate.contents === 0) onEmpty?.(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `onEmpty` only bumps a counter
  }, [gate, visible]);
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
        onPointerMove={event => event.preventDefault()}
        onFocus={event => {
          if (event.currentTarget.matches(':focus-visible')) setOpen(true);
          else {
            setOpen(false);
            event.preventDefault();
          }
        }}
        onBlur={() => setOpen(false)}>{children}</TooltipTrigger>
      <TooltipContent portal className="max-w-(--radix-tooltip-content-available-width) wrap-anywhere" onEscapeKeyDown={event => {
        onEscapeKeyDown?.(event);
        setOpen(false);
      }}>{label}</TooltipContent>
    </Tooltip>
  </TooltipProvider>;
}

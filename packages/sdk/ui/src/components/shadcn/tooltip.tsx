import { useOverlayVisible, useTooltipDroppedClose, withScopedOverlay } from '../TransientOverlayScope';
import * as React from 'react';
import { Slot } from '@radix-ui/react-slot';
import * as TooltipPrimitive from '@radix-ui/react-tooltip';
import { cn } from '../../utils/cn.js';
import { TOOLTIP_CONTENT_MOTION } from '../../utils/motion.js';

export const TooltipProvider = TooltipPrimitive.Provider;

const SYNTHETIC_POINTER_MOVE = { pointerType: 'mouse', defaultPrevented: false } as React.PointerEvent<HTMLButtonElement>;
const SYNTHETIC_POINTER_LEAVE = { defaultPrevented: false } as React.PointerEvent<HTMLButtonElement>;
const SYNTHETIC_FOCUS = { defaultPrevented: false } as React.FocusEvent<HTMLButtonElement>;
const SYNTHETIC_BLUR = { defaultPrevented: false } as React.FocusEvent<HTMLButtonElement>;

function hasVisibleFocus(trigger: HTMLElement | null): boolean {
  if (!trigger?.isConnected) return false;
  const active = trigger.ownerDocument.activeElement;
  return active instanceof Element && trigger.contains(active) && active.matches(':focus-visible');
}

function assignRef<T>(ref: React.ForwardedRef<T>, value: T | null) {
  if (typeof ref === 'function') ref(value);
  else if (ref) ref.current = value;
}

type GateHandlers = {
  onPointerMove: React.PointerEventHandler<HTMLButtonElement> | undefined;
  onPointerLeave: React.PointerEventHandler<HTMLButtonElement> | undefined;
  onFocus: React.FocusEventHandler<HTMLButtonElement> | undefined;
  onBlur: React.FocusEventHandler<HTMLButtonElement> | undefined;
  flush: (() => void) | null;
};

type TooltipChannel = {
  count: number;
  visible: boolean;
  trigger: HTMLElement | null;
  hovered: HTMLElement | null;
  hoverSpent: boolean;
  focusSpent: boolean;
  closing: boolean;
  closeSent: boolean;
  handlers: GateHandlers | null;
  register: () => () => void;
};

type TooltipPresenceValue = {
  channel: TooltipChannel;
  leaveTick: number;
};

const spend = (ch: TooltipChannel) => {
  if (ch.hovered) ch.hoverSpent = true;
  ch.focusSpent = true;
};

const TooltipPresence = React.createContext<TooltipPresenceValue | null>(null);
const ScopedTooltip: React.FC<TooltipPrimitive.TooltipProps> = withScopedOverlay(TooltipPrimitive.Root, 'tooltip');

export const Tooltip: React.FC<TooltipPrimitive.TooltipProps> = props => {
  const visible = useOverlayVisible('tooltip');
  const [leaveTick, setLeaveTick] = React.useState(0);
  const [channel] = React.useState<TooltipChannel>(() => {
    const ch: TooltipChannel = {
      count: 0,
      visible,
      trigger: null,
      hovered: null,
      hoverSpent: false,
      focusSpent: false,
      closing: false,
      closeSent: false,
      handlers: null,
      register: () => {
        const wasAbsent = ch.count === 0;
        ch.count += 1;
        if (wasAbsent && ch.visible && ch.handlers && ch.trigger?.isConnected) {
          if (!ch.focusSpent && hasVisibleFocus(ch.trigger)) {
            ch.handlers.onFocus?.(SYNTHETIC_FOCUS);
          } else if (!ch.hoverSpent && ch.hovered === ch.trigger) {
            ch.handlers.onPointerMove?.(SYNTHETIC_POINTER_MOVE);
          }
        }
        return () => {
          ch.count -= 1;
          if (ch.count === 0) setLeaveTick(tick => tick + 1);
        };
      },
    };
    return ch;
  });
  React.useInsertionEffect(() => {
    channel.visible = visible;
    if (!visible) {
      channel.hovered = null;
      channel.hoverSpent = false;
      channel.focusSpent = false;
    }
  }, [channel, visible]);
  const value = React.useMemo(() => ({ channel, leaveTick }), [channel, leaveTick]);

  return (
    <TooltipPresence.Provider value={value}>
      <ScopedTooltip
        {...props}
        onOpenChange={next => {
          if (!next && channel.closing) {
            if (channel.closeSent) return;
            channel.closeSent = true;
          }
          if (!next && channel.count > 0) spend(channel);
          props.onOpenChange?.(next);
        }}
      />
    </TooltipPresence.Provider>
  );
};

type TriggerProps = React.ComponentPropsWithoutRef<typeof TooltipPrimitive.Trigger>;
type OwnTriggerHandlers = Pick<TriggerProps, 'onPointerMove' | 'onPointerLeave' | 'onFocus' | 'onBlur'>;

const TooltipGate = React.forwardRef<
  HTMLButtonElement,
  TriggerProps & { own: OwnTriggerHandlers; channel: TooltipChannel; leaveTick: number; flush: (() => void) | null }
>(({ own, channel, leaveTick, flush, asChild, onPointerMove, onPointerLeave, onFocus, onBlur, onClick, ...props }, ref) => {
  const localTriggerRef = React.useRef<HTMLElement | null>(null);
  const handlersRef = React.useRef<GateHandlers | null>(null);
  const mergedRef = React.useCallback((node: HTMLButtonElement | null) => {
    if (node) {
      localTriggerRef.current = node;
      channel.trigger = node;
    } else {
      const prev = localTriggerRef.current;
      localTriggerRef.current = null;
      if (channel.trigger === prev) channel.trigger = null;
    }
    assignRef(ref, node);
  }, [channel, ref]);

  React.useLayoutEffect(() => {
    const current: GateHandlers = { onPointerMove, onPointerLeave, onFocus, onBlur, flush };
    handlersRef.current = current;
    channel.handlers = current;
  });
  React.useLayoutEffect(() => () => {
    if (channel.handlers === handlersRef.current) channel.handlers = null;
    const prev = localTriggerRef.current;
    if (prev && channel.trigger === prev) channel.trigger = null;
    if (channel.hovered && (channel.hovered === prev || !channel.hovered.isConnected)) {
      channel.hovered = null;
      channel.hoverSpent = false;
    }
    channel.focusSpent = false;
  }, [channel]);
  React.useLayoutEffect(() => {
    if (leaveTick === 0 || channel.count > 0) return;
    channel.closeSent = false;
    channel.closing = true;
    try {
      onPointerLeave?.(SYNTHETIC_POINTER_LEAVE);
      onBlur?.(SYNTHETIC_BLUR);
      flush?.();
    } finally {
      channel.closing = false;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- fire once per content-removal commit using its fresh Radix handlers
  }, [leaveTick]);

  const Comp = asChild ? Slot : 'button';
  return (
    <Comp
      ref={mergedRef}
      {...props}
      onPointerMove={(event: React.PointerEvent<HTMLButtonElement>) => {
        own.onPointerMove?.(event);
        if (event.defaultPrevented) return;
        if (event.pointerType !== 'touch' && channel.visible) {
          channel.hovered = event.currentTarget;
        }
        if (channel.count > 0) onPointerMove?.(event);
      }}
      onPointerLeave={(event: React.PointerEvent<HTMLButtonElement>) => {
        channel.hovered = null;
        channel.hoverSpent = false;
        own.onPointerLeave?.(event);
        onPointerLeave?.(event);
        if (!event.defaultPrevented) flush?.();
      }}
      onFocus={(event: React.FocusEvent<HTMLButtonElement>) => {
        own.onFocus?.(event);
        if (event.defaultPrevented) {
          channel.focusSpent = true;
          return;
        }
        channel.focusSpent = false;
        if (channel.count > 0) onFocus?.(event);
      }}
      onBlur={(event: React.FocusEvent<HTMLButtonElement>) => {
        channel.focusSpent = false;
        own.onBlur?.(event);
        onBlur?.(event);
        if (!event.defaultPrevented) flush?.();
      }}
      onClick={(event: React.MouseEvent<HTMLButtonElement>) => {
        spend(channel);
        onClick?.(event);
      }}
    />
  );
});
TooltipGate.displayName = 'TooltipGate';

export const TooltipTrigger = React.forwardRef<
  React.ElementRef<typeof TooltipPrimitive.Trigger>,
  TriggerProps
>(({ onPointerMove, onPointerLeave, onFocus, onBlur, asChild = false, children, ...props }, ref) => {
  const flush = useTooltipDroppedClose();
  const presence = React.useContext(TooltipPresence);
  if (!presence) {
    return (
      <TooltipPrimitive.Trigger
        ref={ref}
        {...props}
        asChild={asChild}
        onPointerMove={onPointerMove}
        onPointerLeave={onPointerLeave}
        onFocus={onFocus}
        onBlur={onBlur}
      >
        {children}
      </TooltipPrimitive.Trigger>
    );
  }
  return (
    <TooltipPrimitive.Trigger ref={ref} {...props} asChild>
      <TooltipGate
        own={{ onPointerMove, onPointerLeave, onFocus, onBlur }}
        channel={presence.channel}
        leaveTick={presence.leaveTick}
        flush={flush}
        asChild={asChild}
      >
        {children}
      </TooltipGate>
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
  const register = React.useContext(TooltipPresence)?.channel.register;
  React.useLayoutEffect(() => (visible ? register?.() : undefined), [register, visible]);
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

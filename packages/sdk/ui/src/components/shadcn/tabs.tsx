import * as TabsPrimitive from '@radix-ui/react-tabs';
import * as React from 'react';
import { cn } from '../../utils/cn.js';

interface Activation {
  automatic: boolean;
  choose: (next: string) => void;
  /** The tab a mouse press has just chosen; the focus that follows the press is not a second choice. */
  pressed: React.RefObject<Element | null>;
}
const ActivationContext = React.createContext<Activation | null>(null);

/**
 * Radix chooses an unselected tab on any focus. A closing dialog gives focus back to the tab that was tried, which would then ask again
 * without end (#4801). So Radix runs in its manual mode and `TabsTrigger` makes the automatic choice, only for focus that moves within the
 * list. Preventing the focus event instead would also stop Radix from making that tab the list's Tab stop.
 */
export const Tabs = React.forwardRef<
  React.ElementRef<typeof TabsPrimitive.Root>,
  React.ComponentPropsWithoutRef<typeof TabsPrimitive.Root>
>(({ value, defaultValue = '', onValueChange, activationMode = 'automatic', ...props }, ref) => {
  const [ownValue, setOwnValue] = React.useState(defaultValue);
  const current = value ?? ownValue;
  const pressed = React.useRef<Element | null>(null);
  const choose = (next: string) => {
    if (next === current) return;
    if (value === undefined) setOwnValue(next);
    onValueChange?.(next);
  };
  return (
    <ActivationContext.Provider value={{ automatic: activationMode === 'automatic', choose, pressed }}>
      <TabsPrimitive.Root ref={ref} {...props} activationMode="manual" value={current} onValueChange={choose} />
    </ActivationContext.Provider>
  );
});
Tabs.displayName = TabsPrimitive.Root.displayName;

export const TabsList = React.forwardRef<
  React.ElementRef<typeof TabsPrimitive.List>,
  React.ComponentPropsWithoutRef<typeof TabsPrimitive.List>
>(({ className, ...props }, ref) => (
  <TabsPrimitive.List
    ref={ref}
    className={cn(
      'inline-flex h-10 items-center justify-center rounded-md bg-surface-raised p-1 text-text-muted',
      className,
    )}
    {...props}
  />
));
TabsList.displayName = TabsPrimitive.List.displayName;

/**
 * Whether focus moved here from another tab of the same list (arrow keys, Home, End). The «더보기» button that stands in for the hidden
 * tabs of a list (`data-tabs-more`, beside that list) counts as one of its tabs.
 */
function movedWithinList(tab: Element, from: EventTarget | null): boolean {
  const list = tab.closest('[role="tablist"]');
  if (list === null || !(from instanceof Element)) return false;
  if (from.hasAttribute('data-tabs-more')) return from.parentElement === list.parentElement;
  return from.getAttribute('role') === 'tab' && from.closest('[role="tablist"]') === list;
}

export const TabsTrigger = React.forwardRef<
  React.ElementRef<typeof TabsPrimitive.Trigger>,
  React.ComponentPropsWithoutRef<typeof TabsPrimitive.Trigger>
>(({ className, onFocus, onKeyDown, onMouseDown, ...props }, ref) => {
  const activation = React.useContext(ActivationContext);
  return (
    <TabsPrimitive.Trigger
      ref={ref}
      className={cn(
        'inline-flex items-center justify-center whitespace-nowrap rounded-sm px-3 py-1.5 text-sm font-medium ring-offset-surface-canvas',
        'focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-focus-ring focus-visible:ring-offset-2',
        'disabled:pointer-events-none disabled:opacity-50',
        'data-[state=active]:bg-surface-card data-[state=active]:text-text-primary data-[state=active]:shadow-sm',
        className,
      )}
      {...props}
      onMouseDown={event => {
        onMouseDown?.(event);
        if (!activation) return;
        // The same presses Radix chooses on, and only when focus will follow: any other press leaves nothing to clear the mark, so the next
        // arrow key would be skipped.
        const chooses = event.button === 0 && !event.ctrlKey && !event.defaultPrevented;
        const focused = event.currentTarget.ownerDocument.activeElement === event.currentTarget;
        activation.pressed.current = chooses && !focused ? event.currentTarget : null;
      }}
      onFocus={event => {
        onFocus?.(event);
        if (!activation) return;
        const pressed = activation.pressed.current === event.currentTarget;
        activation.pressed.current = null;
        if (pressed || event.defaultPrevented || props.disabled || !activation.automatic) return;
        if (movedWithinList(event.currentTarget, event.relatedTarget)) activation.choose(props.value);
      }}
      onKeyDown={event => {
        onKeyDown?.(event);
        if (activation) activation.pressed.current = null;
        if (event.defaultPrevented || event.target !== event.currentTarget || (event.key !== 'Enter' && event.key !== ' ')) return;
        // Radix chooses on this key. If the owner answers with a dialog, the rest of the same press would press the button the dialog has
        // just focused. Only the browser's default is stopped: Radix reads the React event, which stays unprevented, and still chooses.
        event.nativeEvent.preventDefault();
      }}
    />
  );
});
TabsTrigger.displayName = TabsPrimitive.Trigger.displayName;

export const TabsContent = React.forwardRef<
  React.ElementRef<typeof TabsPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof TabsPrimitive.Content>
>(({ className, ...props }, ref) => (
  <TabsPrimitive.Content
    ref={ref}
    className={cn(
      'mt-2 ring-offset-surface-canvas',
      'focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-focus-ring focus-visible:ring-offset-2',
      className,
    )}
    {...props}
  />
));
TabsContent.displayName = TabsPrimitive.Content.displayName;

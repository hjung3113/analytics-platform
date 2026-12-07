import type * as React from 'react';
import { createElement } from 'react';
import { createContext, useCallback, useContext, useInsertionEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

type OverlayKind = 'modal' | 'popup';
type OverlayObserver = (element: HTMLElement, kind: OverlayKind, mounted: boolean) => void;

const OverlayVisibility = createContext<{ active: boolean; status: { current: boolean }; observe?: OverlayObserver | undefined } | null>(null);

/** Hiding retained content dismisses its transient portals without unmounting ordinary state or docked content. */
export function TransientOverlayScope({ active, detached = false, onOverlayChange, children }: {
  active: boolean;
  detached?: boolean;
  onOverlayChange?: (element: HTMLElement, kind: 'modal' | 'popup', mounted: boolean) => void;
  children: React.ReactNode;
}): React.ReactElement {
  const parent = useContext(OverlayVisibility);
  // Docked content owns visibility independently of the pane that created its portal.
  const visible = active && (detached || (parent?.active ?? true));
  // Each visibility lifetime has its own cancellation token; a rapid hide/show cannot revive an old autofocus callback.
  const status = useMemo(() => ({ current: visible }), [visible]);
  useInsertionEffect(() => () => { status.current = false; }, [status]);
  const latestObserve = useRef(onOverlayChange);
  useInsertionEffect(() => { latestObserve.current = onOverlayChange; });
  const hasOwnObserver = onOverlayChange !== undefined;
  const parentObserve = detached ? undefined : parent?.observe;
  const observe = useMemo<OverlayObserver | undefined>(() => {
    if (!hasOwnObserver && !parentObserve) return undefined;
    return (element, kind, mounted) => {
      latestObserve.current?.(element, kind, mounted);
      parentObserve?.(element, kind, mounted);
    };
  }, [hasOwnObserver, parentObserve]);
  const value = useMemo(() => ({ active: visible, status, observe }), [visible, status, observe]);
  return <OverlayVisibility.Provider value={value}>{children}</OverlayVisibility.Provider>;
}

type OpenProps = { open?: boolean | undefined; defaultOpen?: boolean | undefined; onOpenChange?: ((open: boolean) => void) | undefined };
/** The unscoped branch delegates state and notification timing entirely to Radix. */
export function withScopedOverlay<P extends OpenProps>(Root: React.ComponentType<P>): React.FC<P> {
  return function OverlayRoot(props: P) {
    const scope = useContext(OverlayVisibility);
    return scope === null ? createElement(Root, props) : createElement(ScopedOverlayRoot<P>, { Root, props });
  };
}
function ScopedOverlayRoot<P extends OpenProps>({ Root, props }: { Root: React.ComponentType<P>; props: P }) {
  const scoped = useScopedOverlay(props);
  return createElement(Root, { ...props, ...scoped });
}
function useScopedOverlay(props: OpenProps): OpenProps {
  const scope = useContext(OverlayVisibility);
  const [local, setLocal] = useState(props.defaultOpen ?? false);
  const active = scope?.active ?? true;
  const open = props.open ?? local;
  const onOpenChange = props.onOpenChange;
  // One close request per hide: a new callback identity (an inline handler) must not repeat it while the caller keeps `open`.
  // A ref, not useEffectEvent (React 19.2+), keeps the `react ^19.0.0` peer range.
  const latestOnOpenChange = useRef(onOpenChange);
  useInsertionEffect(() => { latestOnOpenChange.current = onOpenChange; });
  useLayoutEffect(() => {
    if (!active && open) { setLocal(false); latestOnOpenChange.current?.(false); }
  }, [active, open]);
  return { open: active && open, onOpenChange: next => { setLocal(next); onOpenChange?.(next); } };
}

/** Read the live flag: Radix dispatches close autofocus after unmount, possibly after an identity change. */
export function useScopedAutofocus<T extends { preventDefault: () => void }>(callback?: (event: T) => void) {
  const scope = useContext(OverlayVisibility);
  return (event: T) => { if (scope && !scope.status.current) event.preventDefault(); else callback?.(event); };
}
export function useOverlayVisible() { return useContext(OverlayVisibility)?.active ?? true; }

/** Report a mounted overlay element to enclosing scopes while preserving forwarded ref cleanup semantics. */
export function useOverlayContentRef<T extends HTMLElement>(kind: OverlayKind, forwarded?: React.ForwardedRef<T>): React.RefCallback<T> {
  const observe = useContext(OverlayVisibility)?.observe;
  return useCallback((node: T) => {
    observe?.(node, kind, true);
    let forwardedCleanup: unknown;
    if (typeof forwarded === 'function') forwardedCleanup = (forwarded as (instance: T | null) => unknown)(node);
    else if (forwarded) forwarded.current = node;
    return () => {
      observe?.(node, kind, false);
      if (typeof forwarded === 'function') {
        if (typeof forwardedCleanup === 'function') forwardedCleanup();
        else forwarded(null);
      } else if (forwarded) forwarded.current = null;
    };
  }, [forwarded, kind, observe]);
}

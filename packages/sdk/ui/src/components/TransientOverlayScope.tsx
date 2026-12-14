import type * as React from 'react';
import { createElement } from 'react';
import { createContext, useContext, useInsertionEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

type OverlayKind = 'transient' | 'modal' | 'tooltip';
type ScopeEntry = {
  active: boolean;
  modalActive: boolean;
  tooltipActive: boolean | undefined;
  status: { current: boolean };
  modalStatus: { current: boolean };
};

const OverlayVisibility = createContext<ScopeEntry | null>(null);

/** Hiding retained content dismisses its transient portals without unmounting ordinary state or docked content. */
export function TransientOverlayScope({
  active,
  detached = false,
  keepModals = false,
  children,
}: {
  active: boolean;
  detached?: boolean;
  /** Keep modal overlays (Dialog, AlertDialog, Sheet) open and mounted while still dismissing popovers, menus, selects and tooltips. */
  keepModals?: boolean;
  children: React.ReactNode;
}): React.ReactElement {
  const parent = useContext(OverlayVisibility);
  // Docked content owns visibility independently of the pane that created its portal.
  const visible = active && (detached || (parent?.active ?? true));
  const modalVisible = (keepModals ? true : active) && (detached || (parent?.modalActive ?? true));
  // Legacy inactive scopes do not manage tooltips. The policy travels with the opted-in owner.
  const parentTooltipActive = parent?.tooltipActive;
  const tooltipActive = keepModals || parentTooltipActive !== undefined
    ? (active || !keepModals) && (detached || (parentTooltipActive ?? true))
    : undefined;
  // Each visibility lifetime has its own cancellation token; a rapid hide/show cannot revive an old autofocus callback.
  const status = useMemo(() => ({ current: visible }), [visible]);
  const modalStatus = useMemo(() => ({ current: modalVisible }), [modalVisible]);
  useInsertionEffect(() => () => { status.current = false; }, [status]);
  useInsertionEffect(() => () => { modalStatus.current = false; }, [modalStatus]);
  return <OverlayVisibility.Provider value={{ active: visible, modalActive: modalVisible, tooltipActive, status, modalStatus }}>
    {children}
  </OverlayVisibility.Provider>;
}

type OpenProps = { open?: boolean | undefined; defaultOpen?: boolean | undefined; onOpenChange?: ((open: boolean) => void) | undefined };
/** The unscoped branch delegates state and notification timing entirely to Radix. */
export function withScopedOverlay<P extends OpenProps>(Root: React.ComponentType<P>, kind: OverlayKind = 'transient'): React.FC<P> {
  return function OverlayRoot(props: P) {
    const scope = useContext(OverlayVisibility);
    const scoped = kind === 'tooltip' ? scope?.tooltipActive !== undefined : scope !== null;
    return scoped ? createElement(ScopedOverlayRoot<P>, { Root, props, kind }) : createElement(Root, props);
  };
}
function ScopedOverlayRoot<P extends OpenProps>({ Root, props, kind }: { Root: React.ComponentType<P>; props: P; kind: OverlayKind }) {
  const scoped = useScopedOverlay(props, kind);
  return createElement(Root, { ...props, ...scoped });
}
function useScopedOverlay(props: OpenProps, kind: OverlayKind): OpenProps {
  const active = useOverlayVisible(kind);
  const [local, setLocal] = useState(props.defaultOpen ?? false);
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
export function useScopedAutofocus<T extends { preventDefault: () => void }>(callback?: (event: T) => void, kind: Exclude<OverlayKind, 'tooltip'> = 'transient') {
  const scope = useContext(OverlayVisibility);
  return (event: T) => {
    const token = kind === 'modal' ? scope?.modalStatus : scope?.status;
    if (token && !token.current) event.preventDefault();
    else callback?.(event);
  };
}
export function useOverlayVisible(kind: OverlayKind = 'transient') {
  const scope = useContext(OverlayVisibility);
  if (kind === 'tooltip') return scope?.tooltipActive ?? true;
  return (kind === 'modal' ? scope?.modalActive : scope?.active) ?? true;
}

import type * as React from 'react';
import { createElement } from 'react';
import { createContext, useCallback, useContext, useInsertionEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { markCloseAutofocus, withOverlayFocusReturn } from './overlayFocusReturn';

type OverlayKind = 'transient' | 'modal' | 'tooltip';
type ScopeEntry = {
  active: boolean;
  modalActive: boolean;
  holdPolicy: boolean;
  status: { current: boolean };
  modalStatus: { current: boolean };
};

const OverlayVisibility = createContext<ScopeEntry | null>(null);
const TooltipDroppedClose = createContext<(() => void) | null>(null);

/** Hiding retained content dismisses its transient portals without unmounting ordinary state or docked content. */
export function TransientOverlayScope({
  active,
  detached = false,
  keepModals = false,
  children,
}: {
  active: boolean;
  detached?: boolean;
  /** Retain open modal overlays while concealed and dismiss popovers, menus, selects and tooltips. */
  keepModals?: boolean;
  children: React.ReactNode;
}): React.ReactElement {
  const parent = useContext(OverlayVisibility);
  // Docked content owns visibility independently of the pane that created its portal.
  const visible = active && (detached || (parent?.active ?? true));
  const modalVisible = (keepModals ? true : active) && (detached || (parent?.modalActive ?? true));
  // The opt-in travels with the owner, including when a paused drawer detaches from its parent.
  const holdPolicy = keepModals || (parent?.holdPolicy ?? false);
  // Each visibility lifetime has its own cancellation token; a rapid hide/show cannot revive an old autofocus callback.
  const status = useMemo(() => ({ current: visible }), [visible]);
  const modalStatus = useMemo(() => ({ current: modalVisible }), [modalVisible]);
  useInsertionEffect(() => () => { status.current = false; }, [status]);
  useInsertionEffect(() => () => { modalStatus.current = false; }, [modalStatus]);
  return <OverlayVisibility.Provider value={{ active: visible, modalActive: modalVisible, holdPolicy, status, modalStatus }}>
    {children}
  </OverlayVisibility.Provider>;
}

type OpenProps = { open?: boolean | undefined; defaultOpen?: boolean | undefined; onOpenChange?: ((open: boolean) => void) | undefined };
/** The unscoped branch delegates state and notification timing entirely to Radix. */
export function withScopedOverlay<P extends OpenProps>(Root: React.ComponentType<P>, kind: OverlayKind = 'transient'): React.FC<P> {
  return function OverlayRoot(props: P) {
    const scope = useContext(OverlayVisibility);
    const scoped = kind === 'tooltip' ? scope?.holdPolicy : scope !== null;
    return scoped ? createElement(ScopedOverlayRoot<P>, { Root, props, kind }) : createElement(Root, props);
  };
}
function ScopedOverlayRoot<P extends OpenProps>({ Root, props, kind }: { Root: React.ComponentType<P>; props: P; kind: OverlayKind }) {
  const { scoped, flushDroppedClose } = useScopedOverlay(props, kind);
  const root = createElement(Root, { ...props, ...scoped });
  return kind === 'tooltip' ? createElement(TooltipDroppedClose.Provider, { value: flushDroppedClose }, root) : root;
}
function useScopedOverlay(props: OpenProps, kind: OverlayKind): { scoped: OpenProps; flushDroppedClose: () => void } {
  const active = useOverlayVisible(kind);
  const [local, setLocal] = useState(props.defaultOpen ?? false);
  const open = props.open ?? local;
  const effectiveOpen = active && open;
  const onOpenChange = props.onOpenChange;
  // One close request per hide: a new callback identity (an inline handler) must not repeat it while the caller keeps `open`.
  // A ref, not useEffectEvent (React 19.2+), keeps the `react ^19.0.0` peer range.
  const latestOnOpenChange = useRef(onOpenChange);
  const renderedOpen = useRef(effectiveOpen);
  const lastRequest = useRef(effectiveOpen);
  useInsertionEffect(() => {
    latestOnOpenChange.current = onOpenChange;
    renderedOpen.current = effectiveOpen;
    lastRequest.current = effectiveOpen;
  });
  useLayoutEffect(() => {
    if (!active && open) { setLocal(false); latestOnOpenChange.current?.(false); }
  }, [active, open]);
  // Controlled Radix drops a close requested before the matching open commits (`false === renderedOpen`); take that close on blur or pointer leave.
  // Radix's provider does not hear a recovered close, so one following hover may open without its delay.
  const flushDroppedClose = useCallback(() => {
    if (!renderedOpen.current && lastRequest.current) {
      lastRequest.current = false;
      setLocal(false);
      latestOnOpenChange.current?.(false);
    }
  }, []);
  return {
    scoped: {
      open: effectiveOpen,
      onOpenChange: next => {
        lastRequest.current = next;
        setLocal(next);
        onOpenChange?.(next);
      },
    },
    flushDroppedClose,
  };
}
export function useTooltipDroppedClose() {
  return useContext(TooltipDroppedClose);
}

/** Read the live flag: Radix dispatches close autofocus after unmount, possibly after an identity change. */
export function useScopedAutofocus(callback?: (event: Event) => void, kind: Exclude<OverlayKind, 'tooltip'> = 'transient') {
  const scope = useContext(OverlayVisibility);
  return (event: Event) => {
    const token = kind === 'modal' ? scope?.modalStatus : scope?.status;
    if (token && !token.current) event.preventDefault();
    else if (event.target instanceof HTMLElement) {
      const doc = event.target.ownerDocument;
      withOverlayFocusReturn(doc, () => callback?.(event));
      if (!event.defaultPrevented) markCloseAutofocus(doc);
    } else callback?.(event);
  };
}
export function useOverlayVisible(kind: OverlayKind = 'transient') {
  return overlayVisible(useContext(OverlayVisibility), kind);
}

function overlayVisible(scope: ScopeEntry | null, kind: OverlayKind): boolean {
  if (kind === 'tooltip') return scope?.holdPolicy ? scope.active : true;
  return (kind === 'modal' ? scope?.modalActive : scope?.active) ?? true;
}

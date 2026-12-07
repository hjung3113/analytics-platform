import { createContext, useCallback, useContext, useEffect, useInsertionEffect, useLayoutEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { DetailPanelFullscreenContext, focusDetailPanelToggle, popupOwnsEscape, rememberPopupEscape } from './panel/DetailPanelFullscreenContext';
import { useSurfacePaused } from './SurfacePauseScope';

interface DetailPanelSlot {
  host: HTMLElement | null;
  activeKey: string | undefined;
  /** True when the active registrant is neither a closed (`null`) content registrant nor paused (`SurfacePauseScope`). */
  open: boolean;
  /** Increments when a detail becomes visible (a new visible registrant, or a listed one going from closed to a node); never on re-render, close, clear or pause; resuming the still-active registrant counts as becoming visible. */
  activation: number;
  expanded: boolean;
  toggle: () => void;
  setHost: (host: HTMLElement | null) => void;
  /** The shell reports another visible right-hand surface (the VOC drawer) so in-memory expansion can serve it too. */
  setSurfaceVisible: (visible: boolean) => void;
  register: (key: string, onSuperseded: (winner: string, sameScope: boolean) => void, paused: boolean, localExpansion: boolean, scope: () => string | undefined) => (removed: boolean) => void;
  /** Brings a listed registrant in front as a new takeover; nothing when it is already in front, paused or not listed (#3662). */
  reveal: (key: string) => void;
}

/** Stable callbacks for content registrants; never changes, so `useDetailPanelContent` callers do not re-render with the slot state. */
interface DetailPanelSlotActions {
  setContent: (key: string, node: ReactNode, paused?: boolean) => void;
  clearContent: (key: string) => void;
  /** The registrant's owning surface was paused or resumed (`SurfacePauseScope`); the registrant keeps its place either way. */
  setPaused: (key: string, paused: boolean) => void;
}

const DetailPanelSlotContext = createContext<DetailPanelSlot | null>(null);
/** Internal: consumed by `layout/useDetailPanelContent`; not part of the public API. */
export const DetailPanelSlotActionsContext = createContext<DetailPanelSlotActions | null>(null);

function warnOnOverlap(registrants: number) {
  if (registrants && process.env.NODE_ENV !== 'production') {
    console.warn('[DetailPanelSlot] Multiple registrants; the last registrant wins.');
  }
}

/**
 * Shell-scoped DOM slot. Portal registrants (`useDetailPanelSlot`) preserve the registering page's React context;
 * content registrants (`useDetailPanelContent`) are rendered here, so they see the provider's context (ADR-0047).
 * A `null` content registrant is closed: it wins the slot but nothing renders. Provider-rendered content and portal
 * registrants through the children tree get `DetailPanelFullscreenContext`. An open replacement inherits expansion; closing, pausing or clearing ends it (ADR-0126).
 * A paused registrant (its owning surface is covered, `SurfacePauseScope`) keeps its place in the list but the slot reports `open` false, so the
 * shell hides the host; it gets no `onSuperseded` and no `activation`. Provider-rendered content is not rendered while paused; a portal registrant
 * stays mounted in the hidden host and scopes its own transient UI. A newer registrant still supersedes it, and a resume shows it again only if
 * it is still the winner (ADR-0088).
 */
export function DetailPanelSlotProvider({ children, expanded: controlledExpanded, onExpandedChange }: { children: ReactNode; expanded?: boolean; onExpandedChange?: (expanded: boolean) => void }) {
  const [localKeys, setLocalKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [host, setHost] = useState<HTMLElement | null>(null);
  const [activeKey, setActiveKey] = useState<string>();
  const [contents, setContents] = useState<ReadonlyMap<string, ReactNode>>(() => new Map());
  // One registrant list for portal (`register`) and content (`setContent`) registrants: the last one wins.
  const keys = useRef<string[]>([]);
  // Mirror of `contents` for the activation rule: setContent needs the previous node synchronously.
  const shown = useRef(new Map<string, boolean>());
  // Counts detail panels that became visible; the shell hides a docked drawer on each increment (06 §13).
  const [activation, setActivation] = useState(0);
  // Each portal registrant's takeover callback and a reader of its current scope (a board pane): a winner from the same scope hands off rather than ends it.
  const portals = useRef(new Map<string, { notify: (winner: string, sameScope: boolean) => void; scope: () => string | undefined }>());
  // Registrants displaced by a same-scope handoff and not yet back in front: the chain behind the winner, ended together by a takeover from elsewhere.
  const handedOff = useRef<string[]>([]);
  // Registrants whose owning surface is paused; the ref is read synchronously by the handlers, the state drives rendering.
  const pausedRef = useRef(new Set<string>());
  const [pausedKeys, setPausedKeys] = useState<ReadonlySet<string>>(() => new Set());
  const syncPaused = useCallback(() => setPausedKeys(new Set(pausedRef.current)), []);
  // A closed registrant is a content registrant whose node is `null`: it wins the slot but renders nothing.
  const open = activeKey !== undefined && contents.get(activeKey) !== null && !pausedKeys.has(activeKey);
  const committedPortals = useRef(new Set<string>());
  // The dock host is the private event boundary between the slot and portaled drawer bodies.
  // Only the exposed registrant can claim the outgoing body's focus return, once.
  const focusHandover = useRef<{
    recipient: string;
    destination: { close: HTMLButtonElement | null } | null;
  } | null>(null);
  useLayoutEffect(() => {
    if (!host) return;
    function offer(event: Event) {
      const handover = focusHandover.current;
      if (handover && !handover.destination) handover.destination = (event as CustomEvent<{ close: HTMLButtonElement | null }>).detail;
    }
    function claim(event: Event) {
      const handover = focusHandover.current;
      if (!handover?.destination || handover.recipient !== keys.current.at(-1)) return;
      handover.destination.close = (event as CustomEvent<HTMLButtonElement>).detail;
      focusHandover.current = null;
      event.preventDefault();
    }
    host.addEventListener('platform:detail-offer-focus-return', offer);
    host.addEventListener('platform:detail-claim-focus-return', claim);
    return () => {
      host.removeEventListener('platform:detail-offer-focus-return', offer);
      host.removeEventListener('platform:detail-claim-focus-return', claim);
    };
  }, [host]);
  useLayoutEffect(() => {
    // Registration can batch multiple takeovers before any of their bodies commit.
    if (host && open && activeKey !== undefined && portals.current.has(activeKey)) {
      committedPortals.current.add(activeKey);
    }
    // A returning body claims during its layout setup below this provider. Expire unused offers
    // after that commit so a body that appears later cannot inherit an old close.
    if (focusHandover.current?.recipient === activeKey) focusHandover.current = null;
  }, [activeKey, host, open]);
  const unregister = useCallback((key: string, removed = false) => {
    const wasInFront = keys.current.at(-1) === key && !pausedRef.current.has(key);
    portals.current.delete(key);
    if (removed) committedPortals.current.delete(key);
    setLocalKeys(previous => { if (!previous.has(key)) return previous; const next = new Set(previous); next.delete(key); return next; });
    if (pausedRef.current.delete(key)) syncPaused();
    keys.current = keys.current.filter(existing => existing !== key);
    const next = keys.current.at(-1);
    if (wasInFront || focusHandover.current?.recipient === key) {
      focusHandover.current = removed && wasInFront && next !== undefined
        && committedPortals.current.has(next) && !pausedRef.current.has(next)
        ? { recipient: next, destination: null }
        : null;
    }
    // The registrant back in front resumes; it is no longer part of a handoff chain.
    handedOff.current = handedOff.current.filter(existing => existing !== key && existing !== keys.current.at(-1));
    setActiveKey(next);
  }, [syncPaused]);
  // Puts a registrant (new, or listed and revealed) in front and tells the one it displaces.
  const bringToFront = useCallback((key: string, visible: boolean, scope?: string) => {
    focusHandover.current = null;
    if (visible) setActivation(count => count + 1);
    const outgoing = keys.current.at(-1);
    warnOnOverlap(keys.current.length);
    keys.current = [...keys.current, key];
    setActiveKey(key);
    // Synchronous, after list mutation and before React can remove the outgoing portal content.
    // No deferred delivery: neither source nor winner can disappear between takeover and notification.
    const loser = outgoing === undefined ? undefined : portals.current.get(outgoing);
    if (outgoing === undefined || !loser) return;
    const sameScope = scope !== undefined && loser.scope() === scope;
    if (sameScope) {
      handedOff.current = [...handedOff.current, outgoing];
      loser.notify(key, true);
      return;
    }
    // A takeover from another scope ends the outgoing winner and every registrant it was holding the slot for, newest first.
    const chain = [...handedOff.current].reverse();
    handedOff.current = [];
    loser.notify(key, false);
    for (const held of chain) portals.current.get(held)?.notify(key, false);
  }, []);
  const takeSlot = useCallback((key: string, visible: boolean, paused: boolean, scope?: string) => {
    if (keys.current.includes(key)) return;
    if (paused) {
      // A registrant born under a paused surface must not push out a detail the user can see: it waits at the back of the list.
      pausedRef.current.add(key);
      syncPaused();
      warnOnOverlap(keys.current.length);
      keys.current = [key, ...keys.current];
      setActiveKey(keys.current.at(-1));
      return;
    }
    bringToFront(key, visible, scope);
  }, [syncPaused, bringToFront]);
  const register = useCallback<DetailPanelSlot['register']>((key, onSuperseded, paused, localExpansion, scope) => {
    if (localExpansion) setLocalKeys(previous => new Set(previous).add(key));
    portals.current.set(key, { notify: onSuperseded, scope });
    takeSlot(key, true, paused, scope());
    return removed => unregister(key, removed);
  }, [takeSlot, unregister]);
  // Decided against the list at request time: a registrant already in front (or back in front in this same commit) stays as it is.
  const reveal = useCallback((key: string) => {
    if (!keys.current.includes(key) || keys.current.at(-1) === key || pausedRef.current.has(key)) return;
    keys.current = keys.current.filter(existing => existing !== key);
    handedOff.current = handedOff.current.filter(existing => existing !== key);
    bringToFront(key, true, portals.current.get(key)?.scope());
  }, [bringToFront]);
  const actions = useMemo<DetailPanelSlotActions>(() => ({
    setContent: (key, node, paused = false) => {
      // A registrant that is already listed keeps its place: a new node must not reclaim the slot.
      const wasShown = shown.current.get(key) === true;
      shown.current.set(key, node != null);
      if (keys.current.includes(key)) {
        // Only a winner that is not paused becomes visible here; a paused one counts when it resumes (`setPaused`), once.
        // The pause state arriving in this same render counts too, whichever of `setPaused` and `setContent` runs first.
        if (node != null && !wasShown && keys.current.at(-1) === key && !paused && !pausedRef.current.has(key)) setActivation(count => count + 1);
      } else takeSlot(key, node != null, paused);
      setContents(prev => {
        if (prev.get(key) === node) return prev;
        return new Map(prev).set(key, node);
      });
    },
    clearContent: key => {
      shown.current.delete(key);
      setContents(prev => {
        if (!prev.has(key)) return prev;
        const next = new Map(prev);
        next.delete(key);
        return next;
      });
      if (keys.current.includes(key)) unregister(key);
      else if (pausedRef.current.delete(key)) syncPaused();
    },
    setPaused: (key, paused) => {
      if (pausedRef.current.has(key) === paused) return;
      // A key without a registration keeps no pause entry; a registrant that comes later brings its own pause state.
      if (paused && !keys.current.includes(key)) return;
      if (paused) pausedRef.current.add(key); else pausedRef.current.delete(key);
      syncPaused();
      // Resuming shows a detail again, so it takes the VOC drawer's place like any newly visible detail, but only if nothing newer holds the slot.
      if (!paused && keys.current.at(-1) === key && (portals.current.has(key) || shown.current.get(key) === true)) setActivation(count => count + 1);
    },
  }), [takeSlot, unregister, syncPaused]);
  const [localExpanded, setLocalExpanded] = useState(false);
  // In-memory expansion serves any visible surface the shell reports (the VOC drawer registers no detail), not only an open detail.
  const [surfaceVisible, setSurfaceVisible] = useState(false);
  const visible = open || surfaceVisible;
  const controlled = controlledExpanded !== undefined && !localKeys.has(activeKey ?? '');
  const expanded = controlled ? controlledExpanded : visible && localExpanded;
  const changeExpanded = useCallback((next: boolean) => {
    if (controlled) onExpandedChange?.(next);
    else setLocalExpanded(next);
  }, [controlled, onExpandedChange]);
  // An open replacement inherits the presentation. Close/clear/pause ends it; an empty initial slot never clears a restored URL.
  const previous = useRef({ open: false, visible: false, local: false });
  useLayoutEffect(() => {
    if (previous.current.local) {
      if (previous.current.visible && !visible) setLocalExpanded(false);
    // Use the CURRENT screen's controller; navigation may already have removed the key.
    } else if (previous.current.open && !open && controlledExpanded) onExpandedChange?.(false);
    previous.current = { open, visible, local: !controlled };
  }, [open, visible, controlled, controlledExpanded, onExpandedChange]);
  const toggle = useCallback(() => changeExpanded(!expanded), [changeExpanded, expanded]);
  useEffect(() => {
    // Capture the popup's claim before Radix dismisses/unmounts it. Its Escape must not also collapse the panel at window bubble.
    document.addEventListener('keydown', rememberPopupEscape, true);
    const onKeyDown = (event: KeyboardEvent) => {
      if (open && expanded && event.key === 'Escape' && !event.defaultPrevented && !popupOwnsEscape(event)) {
        event.preventDefault();
        changeExpanded(false);
        focusDetailPanelToggle(host);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => { document.removeEventListener('keydown', rememberPopupEscape, true); window.removeEventListener('keydown', onKeyDown); };
  }, [open, expanded, changeExpanded, host]);
  const fullscreen = useMemo(() => ({ expanded, toggle }), [expanded, toggle]);
  const value = useMemo(() => ({ host, activeKey, open, activation, expanded, toggle, setHost, setSurfaceVisible, register, reveal }), [host, activeKey, open, activation, expanded, toggle, register, reveal]);
  const activeContent = activeKey !== undefined && host && !pausedKeys.has(activeKey) ? contents.get(activeKey) : undefined;
  return <DetailPanelSlotActionsContext.Provider value={actions}>
    <DetailPanelSlotContext.Provider value={value}>
      <DetailPanelFullscreenContext.Provider value={fullscreen}>{children}</DetailPanelFullscreenContext.Provider>
      {activeContent != null && host ? createPortal(
        <DetailPanelFullscreenContext.Provider value={fullscreen}>{activeContent}</DetailPanelFullscreenContext.Provider>,
        host,
      ) : null}
    </DetailPanelSlotContext.Provider>
  </DetailPanelSlotActionsContext.Provider>;
}

/**
 * Register once per mounted consumer. Without onSuperseded, the previous registrant resumes when the winner unmounts.
 * With a `scope` (a board pane id), a winner registered under the same scope hands off: `onSuperseded` gets `{ sameScope: true }`,
 * and the registrant stays listed and resumes when that winner unmounts, as on a page. A winner from another scope or none gives `sameScope: false`.
 */
export function useDetailPanelSlot(options?: {
  onSuperseded?: (takeover: { sameScope: boolean }) => void;
  /** A host surface whose presentation must stay in memory (e.g. a board pane). */ localExpansion?: boolean;
  /** The surface the registrant belongs to (a board pane id); a takeover from the same scope is a handoff, not an end. */ scope?: string;
  /** A changed value asks to come in front again: a new takeover while another registrant is in front, nothing while this one is (#3662). */ reveal?: unknown;
}): HTMLElement | null {
  const slot = useContext(DetailPanelSlotContext);
  const actions = useContext(DetailPanelSlotActionsContext);
  const paused = useSurfacePaused();
  const key = useId();
  const register = slot?.register;
  // Registration reads the pause state of the moment but must not re-run (and so re-order the list) when it changes.
  const localExpansion = options?.localExpansion === true;
  const pausedAtRegister = useRef(paused);
  useInsertionEffect(() => { pausedAtRegister.current = paused; });
  const latest = useRef(options?.onSuperseded);
  // Mutation phase completes across the entire tree before any layout registration runs (React 19.3).
  useInsertionEffect(() => { latest.current = options?.onSuperseded; });
  // StrictMode replay preserves the winner's key; a different registrant is a new takeover. Being in front again starts over:
  // the same winner taking the slot later is a new takeover (#3662).
  const lastWinner = useRef<string | null>(null);
  const inFront = slot?.activeKey === key;
  useLayoutEffect(() => { if (inFront) lastWinner.current = null; }, [inFront]);
  const supersede = useCallback((winner: string, sameScope: boolean) => {
    if (winner === lastWinner.current) return;
    lastWinner.current = winner;
    latest.current?.({ sameScope });
  }, []);
  // Scope is metadata read at takeover time; a change must not re-register (and so reclaim the slot).
  const scope = useRef(options?.scope);
  useInsertionEffect(() => { scope.current = options?.scope; });
  const readScope = useCallback(() => scope.current, []);
  // Register before paint so a deep link does not briefly show a full-width main without its detail.
  const removed = useRef(false);
  // Insertion effects are not replayed by StrictMode. Only a real removal can offer focus return.
  useInsertionEffect(() => () => { removed.current = true; }, []);
  useLayoutEffect(() => {
    const unregister = register?.(key, supersede, pausedAtRegister.current, localExpansion, readScope);
    return () => { unregister?.(removed.current); };
  }, [register, key, supersede, localExpansion, readScope]);
  // `reveal`: the slot decides at request time whether this registrant is already in front.
  const slotReveal = slot?.reveal;
  const reveal = options?.reveal;
  const revealed = useRef(reveal);
  useLayoutEffect(() => {
    if (Object.is(revealed.current, reveal)) return;
    revealed.current = reveal;
    slotReveal?.(key);
  }, [reveal, slotReveal, key]);
  const setPaused = actions?.setPaused;
  useLayoutEffect(() => { setPaused?.(key, paused); }, [setPaused, key, paused]);
  if (!slot) throw new Error('Detail panel requires DetailPanelSlotProvider (provided by AppShell).');
  return inFront ? slot.host : null;
}

/** Shell host only: attach the returned ref to its aside. */
export function useDetailPanelSlotHost() {
  const slot = useContext(DetailPanelSlotContext);
  if (!slot) throw new Error('Detail panel host requires DetailPanelSlotProvider.');
  return { ref: slot.setHost, open: slot.open, activation: slot.activation, expanded: slot.expanded, toggle: slot.toggle, setSurfaceVisible: slot.setSurfaceVisible };
}

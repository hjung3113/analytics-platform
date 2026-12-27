import { useCallback, useInsertionEffect, useLayoutEffect, useRef, type FocusEvent as ReactFocusEvent, type FocusEventHandler, type RefCallback } from 'react';

/** Whether an element can hold focus now: attached, not the body, and not hidden, inert or disabled. */
export function canHoldFocus(element: HTMLElement | null | undefined): element is HTMLElement {
  return !!element?.isConnected
    && element !== element.ownerDocument.body
    && !element.closest('[hidden], [inert], [aria-hidden="true"], :disabled');
}

export type FocusFrameRole = 'region' | 'group' | 'tabpanel' | 'dialog';

export interface FocusFrameOptions {
  /** Required: the frame can receive focus. */
  name: string | { labelledBy: string };
  /** Default 'region'. */
  role?: FocusFrameRole;
  /** Read when the control has gone. Default: the frame itself. */
  target?: () => HTMLElement | null | undefined;
  /** The frame's content is concealed for now. A loss waits until this ends. */
  suspended?: boolean;
}

export interface FocusFrameProps<T extends HTMLElement> {
  ref: RefCallback<T>;
  role: FocusFrameRole;
  tabIndex: -1;
  'aria-label': string | undefined;
  'aria-labelledby': string | undefined;
  onFocusCapture: FocusEventHandler<T>;
  onBlurCapture: FocusEventHandler<T>;
}

interface FrameEntry {
  element: HTMLElement;
  target: () => HTMLElement | null | undefined;
  suspended: boolean;
}

type ClaimMode = 'held' | 'held-off' | 'overlay' | 'leaving' | 'returning';

interface Claim {
  id: number;
  mode: ClaimMode;
  control: HTMLElement;
  /** Registered frames containing the control (or owning its portal), inner to outer. */
  chain: FrameEntry[];
  opener: HTMLElement | null;
  destination: HTMLElement | null;
  pointerOutside: boolean;
}

class DocumentFocusTracker {
  private readonly frames = new Map<HTMLElement, FrameEntry>();
  private claim: Claim | null = null;
  private watching = false;
  private observer: MutationObserver | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private lastFocusNativeEvent: Event | null = null;
  private lastBlurNativeEvent: Event | null = null;
  private claimId = 0;

  constructor(private readonly doc: Document) {}

  register(entry: FrameEntry) {
    this.frames.set(entry.element, entry);
  }

  unregister(entry: FrameEntry) {
    this.frames.delete(entry.element);
    if (!this.claim) return;
    if (!this.claim.chain.some(frame => this.frames.has(frame.element))) {
      this.stop();
    }
  }

  onReactFocusCapture(entry: FrameEntry, event: ReactFocusEvent) {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;

    if (event.nativeEvent === this.lastFocusNativeEvent && this.claim && this.claim.control === target) {
      if (!this.claim.chain.includes(entry)) this.claim.chain.unshift(entry);
      const innermost = this.claim.chain[0];
      const inOverlay = innermost ? !innermost.element.contains(target) : true;
      this.claim.mode = inOverlay ? 'overlay' : 'held';
      if (!inOverlay) this.claim.opener = null;
      this.syncObserver();
      return;
    }

    this.lastFocusNativeEvent = event.nativeEvent;
    this.clearTimer();

    const inOverlay = !entry.element.contains(target);
    let opener: HTMLElement | null = null;
    if (inOverlay) {
      if (this.claim?.mode === 'overlay') opener = this.claim.opener;
      else if (this.claim && this.claim.control !== target) opener = this.claim.control;
    }

    this.claimId += 1;
    this.claim = {
      id: this.claimId,
      mode: inOverlay ? 'overlay' : 'held',
      control: target,
      chain: [entry],
      opener,
      destination: null,
      pointerOutside: false,
    };
    this.startWatching();
    this.syncObserver();
  }

  onReactBlurCapture(event: ReactFocusEvent) {
    if (event.nativeEvent === this.lastBlurNativeEvent) return;
    this.lastBlurNativeEvent = event.nativeEvent;
    const claim = this.claim;
    if (!claim || event.target !== claim.control) return;

    const rel = event.relatedTarget instanceof HTMLElement ? event.relatedTarget : null;
    if (canHoldFocus(rel)) {
      this.enterLeaving(rel);
      return;
    }
    // React disables its own dispatch during DOM mutations. A React-reported blur with no
    // destination while the control can still hold focus means blur() or user exit (C14a).
    if (canHoldFocus(claim.control)) {
      this.stop();
    } else {
      this.enterHeldOff(claim);
    }
  }

  onFrameResumed(entry: FrameEntry) {
    const claim = this.claim;
    if (!claim || !claim.chain.includes(entry)) return;
    if (this.isAnySuspended(claim.chain)) return;
    if (!this.isBodyFocus()) return;
    if (claim.pointerOutside) {
      this.stop();
      return;
    }
    if (canHoldFocus(claim.control)) {
      claim.control.focus({ preventScroll: true });
      if (this.doc.activeElement === claim.control) {
        claim.mode = 'held';
        return;
      }
    }
    this.recover();
  }

  private startWatching() {
    if (this.watching) return;
    this.watching = true;
    this.observer = new MutationObserver(this.onMutation);
    this.doc.addEventListener('blur', this.onNativeBlur, true);
    this.doc.addEventListener('focusin', this.onFocusIn, false);
    this.doc.addEventListener('pointerdown', this.onPointerDown, true);
    this.doc.addEventListener('pointerup', this.onPointerUp, true);
    this.doc.addEventListener('pointercancel', this.onPointerUp, true);
  }

  /** Single teardown path: removes all listeners, the observer and any pending timer. */
  private stop() {
    this.claim = null;
    this.claimId += 1;
    this.clearTimer();
    if (!this.watching) return;
    this.watching = false;
    this.observer?.disconnect();
    this.observer = null;
    this.doc.removeEventListener('blur', this.onNativeBlur, true);
    this.doc.removeEventListener('focusin', this.onFocusIn, false);
    this.doc.removeEventListener('pointerdown', this.onPointerDown, true);
    this.doc.removeEventListener('pointerup', this.onPointerUp, true);
    this.doc.removeEventListener('pointercancel', this.onPointerUp, true);
  }

  private clearTimer() {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  private scheduleTimer(callback: () => void) {
    this.clearTimer();
    this.timer = setTimeout(() => {
      this.timer = null;
      callback();
    }, 0);
  }

  private syncObserver() {
    if (!this.observer || !this.claim) return;
    this.observer.disconnect();
    const parents = new Set<Node>();
    const collect = (node: HTMLElement | null) => {
      for (let parent = node?.parentNode ?? null; parent && parent !== this.doc; parent = parent.parentNode) {
        parents.add(parent);
      }
    };
    collect(this.claim.control);
    collect(this.claim.opener);
    collect(this.claim.destination);
    for (const parent of parents) {
      this.observer.observe(parent, { childList: true });
    }
  }

  private isBodyFocus(): boolean {
    return this.doc.activeElement === this.doc.body || this.doc.activeElement === null;
  }

  private isAnySuspended(chain: FrameEntry[]): boolean {
    return chain.some(frame => this.frames.has(frame.element) && frame.suspended);
  }

  private hasUsableFrame(chain: FrameEntry[]): boolean {
    return chain.some(frame => this.frames.has(frame.element) && canHoldFocus(frame.element));
  }

  private enterHeldOff(claim: Claim) {
    if (claim.pointerOutside) {
      this.stop();
      return;
    }
    const alreadyHeldOff = claim.mode === 'held-off';
    claim.mode = 'held-off';
    if (alreadyHeldOff || !claim.control.closest('[hidden]')) return;
    const id = claim.id;
    queueMicrotask(() => {
      const current = this.claim;
      if (!current || current.id !== id || current.mode !== 'held-off') return;
      if (!current.control.isConnected || !current.control.closest('[hidden]')) return;
      if (!this.isBodyFocus() || current.pointerOutside) {
        this.stop();
        return;
      }
      if (this.isAnySuspended(current.chain) || !this.hasUsableFrame(current.chain)) return;
      this.recover();
    });
  }

  private enterLeaving(destination: HTMLElement) {
    const claim = this.claim;
    if (!claim) return;
    claim.mode = 'leaving';
    claim.destination = destination;
    this.syncObserver();
    this.scheduleTimer(() => {
      if (this.claim?.mode === 'leaving' && this.isBodyFocus()) {
        this.stop();
      }
    });
  }

  private enterReturning() {
    const claim = this.claim;
    if (!claim) return;
    claim.mode = 'returning';
    this.scheduleTimer(() => {
      const current = this.claim;
      if (!current || current.mode !== 'returning') return;
      if (!this.isBodyFocus() || current.pointerOutside) {
        this.stop();
        return;
      }
      // If the opener survived, the overlay owns returning focus to it.
      if (canHoldFocus(current.opener)) {
        this.stop();
        return;
      }
      if (this.isAnySuspended(current.chain)) return;
      this.recover();
    });
  }

  private recover() {
    const claim = this.claim;
    if (!claim) return;
    if (!this.isBodyFocus() || claim.pointerOutside) {
      this.stop();
      return;
    }
    const lost = claim.control;
    for (const frame of claim.chain) {
      if (!this.frames.has(frame.element) || !canHoldFocus(frame.element)) continue;
      const named = frame.target();
      if (canHoldFocus(named) && named !== lost) {
        named.focus({ preventScroll: true });
        if (this.doc.activeElement === named) return;
      }
      frame.element.focus({ preventScroll: true });
      if (this.doc.activeElement === frame.element) return;
    }
    this.stop();
  }

  private readonly onNativeBlur = (event: FocusEvent) => {
    const claim = this.claim;
    if (!claim || event.target !== claim.control) return;
    const rel = event.relatedTarget instanceof HTMLElement ? event.relatedTarget : null;
    if (canHoldFocus(rel)) {
      this.enterLeaving(rel);
      return;
    }
    if (!canHoldFocus(claim.control)) {
      this.enterHeldOff(claim);
      return;
    }
    const id = claim.id;
    queueMicrotask(() => {
      const current = this.claim;
      if (!current || current.id !== id || (current.mode !== 'held' && current.mode !== 'overlay')) return;
      if (current.control.isConnected && canHoldFocus(current.control) && this.doc.activeElement !== current.control) {
        this.stop();
      }
    });
  };

  private readonly onFocusIn = (event: FocusEvent) => {
    if (!this.claim) return;
    if (event.target === this.claim.control) return;
    // Focus landed outside every frame (including foreign portals): release in the same event (C10).
    this.stop();
  };

  private readonly onPointerDown = (event: PointerEvent) => {
    const claim = this.claim;
    if (!claim) return;
    if (claim.mode === 'held-off' || claim.mode === 'returning') {
      this.stop();
      return;
    }
    if (event.target instanceof Node && !claim.control.contains(event.target)) {
      claim.pointerOutside = true;
    }
  };

  private readonly onPointerUp = () => {
    if (this.claim) this.claim.pointerOutside = false;
  };

  private readonly onMutation = () => {
    const claim = this.claim;
    if (!claim) return;

    if (claim.mode === 'leaving') {
      if (canHoldFocus(claim.destination)) return;
      this.clearTimer();
      claim.destination = null;
      claim.mode = claim.opener !== null ? 'overlay' : 'held';
      if (!this.isBodyFocus()) return;
      if (claim.pointerOutside) {
        this.stop();
        return;
      }
      if (claim.opener !== null && !claim.control.isConnected) {
        this.enterReturning();
        return;
      }
      if (this.isAnySuspended(claim.chain)) return;
      this.recover();
      return;
    }

    if (claim.mode === 'overlay') {
      if (claim.control.isConnected) {
        this.syncObserver();
        return;
      }
      if (!this.isBodyFocus() || claim.pointerOutside) {
        this.stop();
        return;
      }
      this.enterReturning();
      return;
    }

    if (claim.mode === 'held' || claim.mode === 'held-off') {
      if (claim.control.isConnected) {
        this.syncObserver();
        return;
      }
      if (!this.isBodyFocus() || claim.pointerOutside) {
        this.stop();
        return;
      }
      if (this.isAnySuspended(claim.chain)) return;
      this.recover();
    }
  };
}

const trackers = new WeakMap<Document, DocumentFocusTracker>();

function getTracker(doc: Document): DocumentFocusTracker {
  let tracker = trackers.get(doc);
  if (!tracker) {
    tracker = new DocumentFocusTracker(doc);
    trackers.set(doc, tracker);
  }
  return tracker;
}

/**
 * Declares an element that stays on screen as the owner of focus that would otherwise fall to `BODY`
 * when a focused descendant leaves the document or is hidden (06 §26).
 */
export function useFocusFrame<T extends HTMLElement>(options: FocusFrameOptions): FocusFrameProps<T> {
  const optionsRef = useRef(options);
  const entryRef = useRef<FrameEntry | null>(null);
  const prevSuspended = useRef(options.suspended === true);

  useInsertionEffect(() => {
    optionsRef.current = options;
    if (entryRef.current) {
      entryRef.current.suspended = options.suspended === true;
    }
  });

  useLayoutEffect(() => {
    const now = options.suspended === true;
    const was = prevSuspended.current;
    prevSuspended.current = now;
    if (was && !now && entryRef.current) {
      getTracker(entryRef.current.element.ownerDocument).onFrameResumed(entryRef.current);
    }
  }, [options.suspended]);

  const ref = useCallback<RefCallback<T>>(node => {
    if (!node) return;
    const tracker = getTracker(node.ownerDocument);
    const entry: FrameEntry = {
      element: node,
      target: () => optionsRef.current.target?.(),
      suspended: optionsRef.current.suspended === true,
    };
    entryRef.current = entry;
    tracker.register(entry);
    return () => {
      entryRef.current = null;
      tracker.unregister(entry);
    };
  }, []);

  const onFocusCapture = useCallback<FocusEventHandler<T>>(event => {
    const entry = entryRef.current;
    if (!entry) return;
    getTracker(entry.element.ownerDocument).onReactFocusCapture(entry, event);
  }, []);

  const onBlurCapture = useCallback<FocusEventHandler<T>>(event => {
    const entry = entryRef.current;
    if (!entry) return;
    getTracker(entry.element.ownerDocument).onReactBlurCapture(event);
  }, []);

  const { name, role = 'region' } = options;
  return {
    ref,
    role,
    tabIndex: -1,
    'aria-label': typeof name === 'string' ? name : undefined,
    'aria-labelledby': typeof name === 'string' ? undefined : name.labelledBy,
    onFocusCapture,
    onBlurCapture,
  };
}

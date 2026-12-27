import { useCallback, useInsertionEffect, useLayoutEffect, useRef, type FocusEvent as ReactFocusEvent, type RefCallback } from 'react';

/** Whether an element is eligible for focus: attached, not the body, and not under `hidden`, `inert`, `aria-hidden` or `:disabled`. CSS and a missing `tabindex` are not checked. */
export function canHoldFocus(element: HTMLElement | null | undefined): element is HTMLElement {
  return !!element?.isConnected
    && element !== element.ownerDocument.body
    && !element.closest('[hidden], [inert], [aria-hidden="true"], :disabled');
}

export interface FocusFrameOptions {
  /** Required: the frame can receive focus. Fixed text, or an element that stays: never the content the frame may lose. */
  name: string | { labelledBy: string };
  /** Default 'region'. */
  role?: 'region' | 'group' | 'tabpanel' | 'dialog';
  /** Read when the control has gone, is hidden or still inert at the check, or a focus move failed. Default: the frame itself. */
  target?: () => HTMLElement | null | undefined;
  /** The frame's content is concealed for now. A loss waits until this ends. */
  suspended?: boolean;
}

interface Frame {
  element: HTMLElement | null;
  options: FocusFrameOptions;
}

/** The control that had focus last, inside at least one frame. */
interface Claim {
  control: HTMLElement;
  /** Frames around the control, inner to outer; the owners of its portal come after those around it in the document. */
  chain: Frame[];
  /** Its blur named a destination. Focus on `BODY` after that means the destination went away. */
  moving?: boolean;
  /** A press landed outside every frame of the chain. Focus on `BODY` after that is where the person put it. */
  left?: boolean;
  /** An inert hold or suspension was seen. The control can regain focus if the hold ends before handoff. */
  held?: boolean;
}

/**
 * One rule per document. Any sign of a loss only schedules `check`, and `check` reads the page: nothing is decided inside an event.
 */
class FocusTracker {
  private readonly frames = new Map<Element, Frame>();
  private claim: Claim | null = null;
  private watched: Node[] = [];
  private waiting = false;
  private watchedFrames: Element[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly observer = new MutationObserver(() => {
    const { claim } = this;
    if (!claim) return;
    const { control } = claim;
    this.isHeld(claim);
    // The previous path reached the document. Only a new removal can restart a pending check.
    const removed = this.watched.at(-1) === this.doc && !control.isConnected;
    this.watch();
    if (removed || (this.timer === undefined && this.doc.activeElement !== control)) this.schedule();
  });
  private readonly waitObserver = new MutationObserver(() => {
    const { claim } = this;
    if (!claim) { this.stopWaiting(); return; }
    const active = this.doc.activeElement;
    if (active && active !== this.doc.body) { this.land(active as HTMLElement); return; }
    if (this.timer === undefined) this.schedule();
  });

  constructor(private readonly doc: Document) {}

  register(element: HTMLElement, frame: Frame) {
    if (this.frames.size === 0) this.listen('addEventListener');
    this.frames.set(element, frame);
    // `autoFocus`, or a ref attached again: focus came before the frame.
    const active = this.doc.activeElement;
    if (active && active !== this.doc.body && element.contains(active)) this.land(active as HTMLElement);
    else if (this.claim?.chain.includes(frame)) {
      this.watch();
      if (this.waiting) this.watchFrames();
      this.schedule();
    }
  }

  unregister(element: HTMLElement) {
    this.frames.delete(element);
    if (this.frames.size > 0) {
      if (this.waiting) this.watchFrames();
      return;
    }
    this.listen('removeEventListener');
    clearTimeout(this.timer);
    this.timer = undefined;
    this.observer.disconnect();
    this.watched = [];
    this.stopWaiting();
    // A new ref callback detaches and attaches in one commit, which may also be the one that takes the control.
    queueMicrotask(() => { if (this.frames.size === 0) this.claim = null; });
  }

  /** React's path shows the frames that own a portal, which the document does not. Capture runs outer to inner. */
  adopt(frame: Frame, control: HTMLElement) {
    if (this.doc.activeElement !== control) return;
    this.stopWaiting();
    if (this.claim?.control !== control) this.claim = { control, chain: [] };
    const { chain } = this.claim;
    if (!chain.includes(frame)) chain.splice(chain.filter(({ element }) => element?.contains(control)).length, 0, frame);
    this.watch();
  }

  resume(frame: Frame) {
    if (!this.claim?.chain.includes(frame)) return;
    this.claim.held = true;
    this.schedule();
  }

  /** Record short holds at the sign or mutation delivery. Wait only for suspension or when every mounted frame is inert. */
  private isHeld(claim: Claim) {
    const suspended = claim.chain.some(({ element, options }) => element !== null && options.suspended === true);
    const inert = claim.control.isConnected && claim.control.closest('[inert]') !== null;
    const allFramesInert = claim.chain.every(({ element }) => !element || element.closest('[inert]') !== null)
      && claim.chain.some(({ element }) => element !== null);
    if (suspended || inert || allFramesInert) claim.held = true;
    return suspended || allFramesInert;
  }

  owns(element: HTMLElement) {
    const active = this.doc.activeElement;
    const { claim } = this;
    if (!active) return false;
    if (active === this.doc.body && claim?.left) return false;
    if (active !== this.doc.body && element.contains(active)) return true;
    return !!claim && (active === this.doc.body || active === claim.control)
      && claim.chain.some(frame => frame.element === element);
  }

  /** Focus is on `control`: start or keep its claim, or end the former one when no frame holds it. */
  private land(control: HTMLElement) {
    this.stopWaiting();
    const around: Frame[] = [];
    for (let node: Element | null = control; node; node = node.parentElement) {
      const frame = this.frames.get(node);
      if (frame) around.push(frame);
    }
    const owners = this.claim?.control === control ? this.claim.chain.filter(frame => !around.includes(frame)) : [];
    const chain = [...around, ...owners];
    this.claim = chain.length > 0 ? { control, chain } : null;
    this.watch();
  }

  /**
   * Each new sign restarts the wait: Chrome dispatches `blur` during commit before a closing overlay schedules its return timer,
   * so waiting from the last sign lets the overlay go first.
   * Waiting two timer tasks instead of one also lets a passive `useEffect` that focuses only from `BODY` finish first in a busy commit.
   */
  private schedule() {
    if (this.claim) this.isHeld(this.claim);
    clearTimeout(this.timer);
    this.timer = setTimeout(() => { this.timer = setTimeout(this.check, 0); }, 0);
  }

  private readonly check = () => {
    this.timer = undefined;
    const { claim, doc } = this;
    if (!claim) { this.stopWaiting(); return; }
    const active = doc.activeElement;
    // An iframe takes focus without a `focusin` here.
    if (active && active !== doc.body) { this.land(active as HTMLElement); return; }
    const { control, chain, moving, left, held } = claim;
    if (left) { this.end(); return; }
    if (this.isHeld(claim)) { this.watchFrames(); return; }
    const shown = control.isConnected && !control.closest('[hidden], [inert]') && (typeof control.checkVisibility !== 'function' || control.checkVisibility());
    if (shown && !moving) {
      // Disabled: wait until it goes. Usable: somebody put focus on `BODY`, unless the frame was holding it.
      if (!canHoldFocus(control)) { this.watchFrames(); return; }
      if (!held) { this.end(); return; }
      if (this.take(control)) { this.stopWaiting(); return; }
    }
    for (const { element, options } of chain) {
      if (canHoldFocus(element) && (this.take(options.target?.()) || this.take(element))) {
        this.stopWaiting();
        return;
      }
    }
    claim.held = true;
    this.watchFrames();
  };

  /** Whether focus is off `BODY` after the attempt, on `element` or wherever its focus handler sent it. */
  private take(element: HTMLElement | null | undefined) {
    if (canHoldFocus(element) && element.ownerDocument === this.doc) element.focus({ preventScroll: true });
    return this.doc.activeElement !== null && this.doc.activeElement !== this.doc.body;
  }

  private end() {
    this.claim = null;
    this.watch();
    this.stopWaiting();
  }

  /** Watch removal from the parent path and visibility attributes on the control and its ancestors. */
  private watch() {
    const control = this.claim?.control;
    // Include the control in the comparison: siblings share their ancestor path.
    const path: Node[] = [];
    for (let node: Node | null | undefined = control; node; node = node.parentNode) path.push(node);
    if (path.length === this.watched.length && path.every((node, index) => node === this.watched[index])) return;
    this.watched = path;
    this.observer.disconnect();
    for (const node of path) {
      this.observer.observe(node, { childList: node !== control, attributeFilter: ['inert', 'hidden'] });
    }
  }

  /** While waiting on `BODY`, also watch mounted frames' content and `inert`/`hidden` on them and their ancestors. */
  private watchFrames() {
    const frames: Element[] = [];
    for (const { element } of this.claim?.chain ?? []) {
      if (element?.isConnected && !frames.includes(element)) frames.push(element);
    }
    if (frames.length === 0) { this.stopWaiting(); return; }
    const nodes: Element[] = [...frames];
    for (const frame of frames) {
      for (let node = frame.parentElement; node; node = node.parentElement) {
        if (!nodes.includes(node)) nodes.push(node);
      }
    }
    if (this.waiting && nodes.length === this.watchedFrames.length && nodes.every((node, index) => node === this.watchedFrames[index])) return;
    this.waiting = true;
    this.watchedFrames = nodes;
    this.waitObserver.disconnect();
    for (const [index, node] of nodes.entries()) {
      this.waitObserver.observe(node, index < frames.length
        ? { childList: true, subtree: true, attributeFilter: ['inert', 'hidden'] }
        : { attributeFilter: ['inert', 'hidden'] });
    }
  }

  private stopWaiting() {
    if (!this.waiting) return;
    this.waiting = false;
    this.watchedFrames = [];
    this.waitObserver.disconnect();
  }

  private listen(method: 'addEventListener' | 'removeEventListener') {
    // Capture on the document: nobody below can stop these, and they run before React's own listeners.
    this.doc[method]('focusin', this.onFocusIn, true);
    this.doc[method]('blur', this.onBlur, true);
    this.doc[method]('pointerdown', this.onPointerDown, true);
    this.doc.defaultView?.[method]('blur', this.onWindowBlur);
  }

  private readonly onFocusIn = (event: Event) => { this.land(event.target as HTMLElement); };

  private readonly onWindowBlur = () => {
    if (!this.waiting) return;
    const active = this.doc.activeElement;
    if (active && active !== this.doc.body) this.land(active as HTMLElement);
  };

  private readonly onBlur = (event: Event) => {
    if (!this.claim || event.target !== this.claim.control) return;
    this.claim.moving = (event as FocusEvent).relatedTarget !== null;
    this.schedule();
  };

  private readonly onPointerDown = (event: Event) => {
    if (!this.claim) return;
    const target = event.target as Node;
    this.claim.left = !this.claim.control.contains(target)
      && !this.claim.chain.some(({ element }) => element?.contains(target));
    if (this.claim.left) this.stopWaiting();
    this.schedule();
  };
}

const trackers = new WeakMap<Document, FocusTracker>();

function trackerOf(doc: Document): FocusTracker {
  let tracker = trackers.get(doc);
  if (!tracker) trackers.set(doc, tracker = new FocusTracker(doc));
  return tracker;
}

/** Whether focus is, or was until it was lost, inside this frame or a portal it owns. For a frame that returns focus when it closes. */
export function focusFrameOwnsFocus(frame: HTMLElement | null): boolean {
  return !!frame && trackerOf(frame.ownerDocument).owns(frame);
}

/**
 * Declares an element that stays on screen as the owner of focus that would otherwise fall to `BODY`
 * when a focused descendant leaves the document or is no longer shown (06 §26). Spread the result on that element.
 *
 * The frame acts two tasks after the last sign of a loss, and only if focus is still on `BODY`: a layout effect, a focus handler or a closing overlay goes first.
 * The frame leaves focus on `BODY` when it ends there after an outside press or an empty-area press that closes an owned nonmodal overlay without returning focus.
 * If the control is still inert at the check, focus goes to the first eligible target or frame, from inner to outer, and stays there after the hold.
 * If the hold has already ended, focus returns to the usable control. A suspended frame or an entirely inert frame chain waits for the hold to end before recovering focus.
 * While waiting on `BODY`, the tracker also watches mounted frames and their ancestors for `inert` and `hidden` changes and watches those frames' content, stopping as soon as focus recovers, the user moves focus elsewhere, the claim ends, or no frame stays mounted.
 * A disabled control that stays in place is not lost until it leaves. One document per frame: a portal into another document is not followed.
 * When a frame closes, focus inside an iframe in an owned portal does not count as the frame's focus.
 */
export function useFocusFrame<T extends HTMLElement>(options: FocusFrameOptions) {
  const frame = useRef<Frame>({ element: null, options });
  useInsertionEffect(() => { frame.current.options = options; });

  const suspended = options.suspended === true;
  useLayoutEffect(() => {
    if (!suspended) return undefined;
    const held = frame.current;
    return () => { if (held.element) trackerOf(held.element.ownerDocument).resume(held); };
  }, [suspended]);

  const ref = useCallback<RefCallback<T>>(element => {
    if (!element) return undefined;
    const own = frame.current;
    own.element = element;
    const tracker = trackerOf(element.ownerDocument);
    tracker.register(element, own);
    return () => {
      own.element = null;
      tracker.unregister(element);
    };
  }, []);

  const onFocusCapture = useCallback((event: ReactFocusEvent<T>) => {
    const control = event.target as HTMLElement;
    if (event.currentTarget.contains(control) || event.currentTarget.ownerDocument !== control.ownerDocument) return;
    trackerOf(control.ownerDocument).adopt(frame.current, control);
  }, []);

  const { name, role = 'region' } = options;
  return {
    ref,
    role,
    tabIndex: -1 as const,
    'aria-label': typeof name === 'string' ? name : undefined,
    'aria-labelledby': typeof name === 'string' ? undefined : name.labelledBy,
    onFocusCapture,
  };
}

import { blockRepeatsExceptTyping, isKeyPress } from './keyPress';

const COVERING_ATTRIBUTES = ['hidden', 'inert', 'aria-hidden'];

type Home = { element: HTMLElement; returns: boolean };
type Watch = {
  target: Element;
  homes: Home[];
  event?: Event;
  departure?: { destination: Element | null };
  fallback: LastHolder | null;
};
type Loss = {
  homes: Home[];
  restore: HTMLElement | null;
  fallback: LastHolder | null;
  candidate?: HTMLElement | null;
};
type LastHolder = { choose: () => HTMLElement | null };

/** `held` is true when a press or key claimed the focus that a home or holder kept; false when focus arrived or is vacant. */
type ClaimListener = (target: Element, held: boolean) => void;

const docs = new WeakMap<Document, ReturnType<typeof createFocusHome>>();

/** Whether the element is available for focus. Callers still check whether their focus attempt succeeded.
 * Eligibility checks cover the light DOM.
 */
export function canTakeFocus<T extends Element>(element: T | null | undefined): element is T {
  const node: Element | null | undefined = element;
  if (!node?.isConnected || node === node.ownerDocument.body
    || node.matches(':disabled') || node.closest('[hidden], [inert], [aria-hidden="true"]')) return false;
  if (node.checkVisibility) return node.checkVisibility({ visibilityProperty: true });
  const view = node.ownerDocument.defaultView;
  if (!view) return false;
  const visibility = view.getComputedStyle(node).visibility;
  if (visibility === 'hidden' || visibility === 'collapse') return false;
  for (let ancestor: Element | null = node; ancestor; ancestor = ancestor.parentElement) {
    if (view.getComputedStyle(ancestor).display === 'none') return false;
  }
  return view.getComputedStyle(node).display !== 'contents';
}

function createFocusHome(doc: Document) {
  const claims = new Set<ClaimListener>();
  let watch: Watch | null = null;
  let loss: Loss | null = null;
  let lastHolder: LastHolder | null = null;
  let focusing: Watch | null = null;
  let task: ReturnType<typeof setTimeout> | undefined;
  let resources: 'off' | 'arrivals' | 'watch' | 'loss' = 'off';

  const active = () => doc.activeElement === doc.body ? null : doc.activeElement;
  const hasTaker = ({ target, homes, fallback }: Watch) =>
    homes.some(({ element }) => element !== target && element.isConnected) || (fallback !== null && fallback === lastHolder);
  // A press, a key or a blur matters only to a loss or to a focus somebody would take over; claims alone need arrivals.
  const watchListeners = { blur: onBlur, pointerdown: onPress, mousedown: onPress, keydown: onKey } as const;
  function sync() {
    const next = loss ? 'loss' : watch && hasTaker(watch) ? 'watch'
      : lastHolder || claims.size ? 'arrivals' : 'off';
    if (next === resources) return;
    if (resources === 'off') doc.addEventListener('focusin', onFocusIn, true);
    else if (next === 'off') doc.removeEventListener('focusin', onFocusIn, true);
    const watching = next === 'watch' || next === 'loss';
    if (watching !== (resources === 'watch' || resources === 'loss')) {
      for (const [type, handler] of Object.entries(watchListeners)) {
        if (watching) doc.addEventListener(type, handler as EventListener, true);
        else doc.removeEventListener(type, handler as EventListener, true);
      }
    }
    if (next === 'loss') doc.addEventListener('click', onClick, true);
    else if (resources === 'loss') doc.removeEventListener('click', onClick, true);
    if (resources === 'watch' || resources === 'loss') observer.disconnect();
    resources = next;
    if (watching) observer.observe(doc, {
      childList: true, subtree: true,
      ...(next === 'loss' && {
        attributes: true, attributeOldValue: true,
        attributeFilter: [...COVERING_ATTRIBUTES, 'disabled'],
      }),
    });
  }

  function end() {
    watch = loss = null;
    clearTimeout(task);
    task = undefined;
    sync();
  }
  function syncWatch() {
    const current = watch;
    if (current && !hasTaker(current)) {
      if (loss) {
        if (!current.target.isConnected) { end(); return; }
      } else {
        // The outer homes of the same focus event can still register.
        queueMicrotask(() => {
          if (watch === current && !loss && !hasTaker(current)) end();
        });
      }
    }
    sync();
  }
  function claim(target: Element, held: boolean) {
    for (const listener of [...claims]) {
      if ((active() ?? doc.body) !== target) break;
      if (claims.has(listener)) listener(target, held);
    }
  }
  function onFocusIn(event: FocusEvent) {
    const target = active();
    if (!target || event.target !== target) return;
    if (focusing === watch && focusing?.target === target) {
      focusing = null;
      return;
    }
    // Returning to the window can report the focus that the document retained.
    if (loss && watch?.target === target && !watch.departure) return;
    end();
    watch = { target, event, homes: [], fallback: lastHolder };
    syncWatch();
    claim(target, false);
  }
  function onPress() {
    const current = watch;
    const target = active();
    if (loss) {
      end();
      if (target && current?.target === target) {
        watch = { target, homes: current.homes, fallback: lastHolder };
        syncWatch();
      }
      claim(target ?? doc.body, !!target && current?.target === target);
    } else if (current && (current.departure || !current.target.isConnected) && target !== current.target) {
      end();
    }
  }
  function onKey(event: KeyboardEvent) {
    if (isKeyPress(event)) onPress();
  }
  /**
   * A person can click without a press, as with an assistive technology. They are at what they clicked, so nothing is given back to the
   * control that began the loss; the hold stands for whoever hands the focus on. Code clicks too, as to start a download.
   */
  function onClick(event: MouseEvent) {
    if (loss && event.isTrusted) loss.restore = null;
  }
  function onBlur(event: FocusEvent) {
    const target = event.target as Element | null;
    if (target?.nodeType === 1) blur(target, event.relatedTarget);
  }
  function blur(target: Element, relatedTarget: EventTarget | null) {
    const current = watch;
    if (!current || current.target !== target) return;
    if (focusing === current) focusing = null;
    const departure = { destination: relatedTarget && 'nodeType' in relatedTarget && relatedTarget.nodeType === 1 ? relatedTarget as Element : null };
    current.departure = departure;
    queueMicrotask(() => {
      if (watch === current && current.departure === departure) settle();
    });
  }
  function nextTask() {
    task ??= setTimeout(() => {
      task = undefined;
      settle(true);
    }, 0);
  }
  function moveFocus(element: HTMLElement, held?: Watch) {
    focusing = held ?? null;
    try { element.focus({ preventScroll: true }); }
    finally { focusing = null; }
  }
  function settle(afterTask = false, retry = false) {
    const target = active();
    const leaving = watch;
    if (leaving && (leaving.departure || !leaving.target.isConnected)) {
      if (target === leaving.target) {
        // A window can blur while the document keeps its active element.
        delete leaving.departure;
      } else {
        const origin = leaving.target;
        if (target || canTakeFocus(leaving.target)) { end(); return; }
        // A passive cleanup can enqueue Radix's autofocus timer after our own timer would run.
        if (leaving.homes.some(({ element, returns }) => returns && !element.isConnected)) {
          if (!hasTaker(leaving)) end();
          return;
        }
        if (!afterTask && leaving.departure?.destination?.isConnected) {
          nextTask();
          return;
        }
        clearTimeout(task);
        task = undefined;
        const previous = loss;
        loss = {
          homes: leaving.homes,
          fallback: leaving.fallback,
          // Only the control that began the loss is given back to, never a home or holder in between.
          restore: previous ? previous.restore
            : origin.isConnected && origin.matches(':disabled') && 'focus' in origin ? origin as HTMLElement : null,
        };
        watch = null;
        sync();
      }
    }

    const newLoss = !!leaving && !watch;
    const current = loss;
    if (!current || (target && target !== watch?.target)) return;
    if (current.restore && !current.restore.isConnected) current.restore = null;
    if (canTakeFocus(current.restore)) {
      const original = current.restore;
      current.restore = null;
      // The key that pressed it can still be held, and would press it again.
      moveFocus(original);
      if (active() === original) {
        // A listener of its own: a row list can have the same rule on this element, and the DOM keeps one of two equal listeners.
        const block = (event: KeyboardEvent) => { blockRepeatsExceptTyping(event); };
        original.addEventListener('keydown', block, true);
        original.addEventListener('blur', () => { original.removeEventListener('keydown', block, true); }, { once: true });
      }
      if (loss !== current || active()) return;
    }
    if (watch) return;

    const hold = (element: HTMLElement | null, home?: Home) => {
      if (!canTakeFocus(element) || element.ownerDocument !== doc) return false;
      // Keep the holding home registered in case it leaves before focus moves again.
      const homes = home ? [home, ...current.homes] : current.homes;
      watch = { target: element, homes, fallback: lastHolder };
      moveFocus(element, watch);
      if (active() === element || loss !== current) return true;
      watch = null;
      return false;
    };
    for (let home = current.homes.shift(); home; home = current.homes.shift()) {
      if (hold(home.element, home)) return;
    }
    if (!current.fallback || current.fallback !== lastHolder) { end(); return; }
    if (!afterTask && newLoss) { nextTask(); return; }
    if (task !== undefined || (!afterTask && !retry)) return;
    const element = current.fallback.choose();
    if (loss !== current || current.fallback !== lastHolder || active()) return;
    current.candidate = element;
    hold(element);
  }
  const observer = new MutationObserver(records => {
    const candidate = loss?.candidate;
    const uncovered = records.some(({ attributeName, oldValue, target }) => {
      if (!attributeName || attributeName === 'disabled' || oldValue === null) return false;
      if (candidate?.isConnected && !target.contains(candidate)) return false;
      const value = (target as Element).getAttribute(attributeName);
      return attributeName === 'aria-hidden' ? oldValue === 'true' && value !== 'true' : value === null;
    });
    settle(false, uncovered);
  });

  return {
    get held() { return loss ? watch?.target ?? null : null; },
    watch(home: Home, target: Element, event: Event) {
      if (loss && watch?.target === target) return;
      if (active() !== target && (watch?.event !== event || (target.isConnected && !watch.departure))) return;
      if (watch?.event !== event) {
        end();
        watch = { target, event, homes: [], fallback: lastHolder };
      }
      if (!watch.homes.some(entry => entry.element === home.element)) watch.homes.push(home);
      syncWatch();
      const arrival = watch;
      if (!target.isConnected) queueMicrotask(() => { if (watch === arrival) settle(); });
    },
    finishReturn(element: Element) {
      const leaving = watch;
      if (!leaving || element.isConnected) return;
      queueMicrotask(() => {
        if (watch !== leaving || element.isConnected) return;
        const index = leaving.homes.findIndex(home => home.element === element);
        if (index === -1) return;
        leaving.homes.splice(index, 1);
        settle(true);
        syncWatch();
      });
    },
    blur,
    setLastHolder(choose: () => HTMLElement | null) {
      const registration = { choose };
      const target = active();
      if ((loss && (!watch || watch.target === loss.candidate))
        || (target && watch && (watch.target !== target || watch.departure))) end();
      lastHolder = registration;
      if (target) {
        watch ??= { target, homes: [], fallback: registration };
        watch.fallback = registration;
      }
      syncWatch();
      return () => {
        if (lastHolder !== registration) return;
        lastHolder = null;
        if (loss && (!watch || watch.target === loss.candidate)) end();
        else syncWatch();
      };
    },
    layoutSettled() { queueMicrotask(() => settle(false, true)); },
    listen(listener: ClaimListener) {
      const subscription: ClaimListener = (target, held) => listener(target, held);
      claims.add(subscription);
      sync();
      return () => { claims.delete(subscription); sync(); };
    },
  };
}

function getState(doc: Document) {
  const existing = docs.get(doc);
  if (existing) return existing;
  const state = createFocusHome(doc);
  docs.set(doc, state);
  return state;
}

/** Registers a focus home during one React focus event, in inner-to-outer order. */
export function registerFocusHome(home: HTMLElement, target: Element, nativeEvent: Event, returns = false): void {
  const doc = home.ownerDocument;
  if (target.ownerDocument !== doc || !doc.body) return;
  getState(doc).watch({ element: home, returns }, target, nativeEvent);
}

/** Lets the remaining homes act once the detached popup's autofocus callback and default have run. */
export function finishPopupFocusReturn(target: EventTarget | null): void {
  if (!target || !('nodeType' in target) || target.nodeType !== 1) return;
  const element = target as Element;
  docs.get(element.ownerDocument)?.finishReturn(element);
}

/** Reports a React blur to the same document watch. */
export function blurFocusHome(target: Element, relatedTarget: EventTarget | null): void {
  docs.get(target.ownerDocument)?.blur(target, relatedTarget);
}

/** Registers the fallback for losses that no focus home can take. The returned cleanup removes this registration. */
export function setLastFocusHolder(choose: () => HTMLElement | null, doc: Document = document): () => void {
  return getState(doc).setLastHolder(choose);
}

/** Reconsiders a pending loss after the fallback caller's layout settles. */
export function notifyFocusLayoutSettled(doc: Document = document): void {
  docs.get(doc)?.layoutSettled();
}

/** Whether focus is vacant or temporarily held, so an owner that gives it back may claim it. */
export function isFocusUnclaimed(doc: Document = document): boolean {
  const active = doc.activeElement;
  return active === null || active === doc.body || active === docs.get(doc)?.held;
}

/**
 * Reports the active element when focus is claimed, including a press or non-modifier key during a hold.
 * Its second argument tells that claim of a held focus from a new arrival. Uses the document body when focus is vacant. Returns the unsubscribe function.
 */
export function listenForFocusClaim(doc: Document, listener: (target: Element, held: boolean) => void): () => void {
  return getState(doc).listen(listener);
}

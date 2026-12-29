/** Keys that do nothing alone: the modifier keys of UI Events, the locks among them. */
const MODIFIERS = new Set(['Shift', 'Control', 'Alt', 'AltGraph', 'Meta', 'Hyper', 'Super', 'Symbol', 'Fn', 'CapsLock', 'NumLock', 'ScrollLock', 'FnLock', 'SymbolLock']);
const COVERING_ATTRIBUTES = ['hidden', 'inert', 'aria-hidden'];

type Watch = { target: Element; homes: HTMLElement[]; event: Event | null };
type Loss = {
  homes: HTMLElement[];
  held: { element: HTMLElement; owner: LastHolder | null } | null;
  restore: HTMLElement | null;
  candidate: HTMLElement | null;
};
type LastHolder = { choose: () => HTMLElement | null };

const docs = new WeakMap<Document, ReturnType<typeof createFocusHome>>();

/** Whether the element is available for focus. Callers still check whether their focus attempt succeeded. */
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
  let watch: Watch | null = null;
  let loss: Loss | null = null;
  let lastHolder: LastHolder | null = null;
  let lastFocusIn: WeakRef<Event> | null = null;
  let pendingBlur: { watch: Watch | null; loss: Loss | null; target: Element; destination: boolean } | null = null;
  let task: ReturnType<typeof setTimeout> | undefined;
  let listening = false;
  let observingTree = false;
  let observingLoss = false;

  const vacant = () => !doc.activeElement || doc.activeElement === doc.body;
  const sync = () => {
    const listen = !!(watch || loss || lastHolder);
    if (listen !== listening) {
      listening = listen;
      if (listen) {
        doc.addEventListener('focusin', onFocusIn, true);
        doc.addEventListener('blur', onBlur, true);
        doc.addEventListener('pointerdown', endOnInteraction, true);
        doc.addEventListener('mousedown', endOnInteraction, true);
        doc.addEventListener('keydown', onKey, true);
      } else {
        doc.removeEventListener('focusin', onFocusIn, true);
        doc.removeEventListener('blur', onBlur, true);
        doc.removeEventListener('pointerdown', endOnInteraction, true);
        doc.removeEventListener('mousedown', endOnInteraction, true);
        doc.removeEventListener('keydown', onKey, true);
      }
    }
    const tree = !!(watch?.homes.length || loss);
    if (tree !== observingTree) {
      observingTree = tree;
      if (tree) treeObserver.observe(doc, { childList: true, subtree: true });
      else treeObserver.disconnect();
    }
    const attributes = !!loss;
    if (attributes !== observingLoss) {
      observingLoss = attributes;
      if (attributes) lossObserver.observe(doc, {
        attributes: true, attributeOldValue: true, subtree: true,
        attributeFilter: [...COVERING_ATTRIBUTES, 'disabled'],
      });
      else lossObserver.disconnect();
    }
  };
  const clear = () => {
    watch = null;
    loss = null;
    pendingBlur = null;
    clearTimeout(task);
    task = undefined;
  };
  const end = () => { clear(); sync(); };
  const endOnInteraction = () => {
    if (loss) {
      const { held, homes } = loss;
      clear();
      if (held && doc.activeElement === held.element && (lastHolder || homes.length)) {
        watch = { target: held.element, homes, event: null };
      }
      sync();
    } else if (watch && (pendingBlur || !watch.target.isConnected) && doc.activeElement !== watch.target) end();
  };
  const onKey = (event: KeyboardEvent) => { if (!MODIFIERS.has(event.key)) endOnInteraction(); };
  const onFocusIn = (event: FocusEvent) => {
    lastFocusIn = new WeakRef(event);
    if (event.target === loss?.held?.element) return;
    clear();
    const target = event.target as Element | null;
    if (lastHolder && target?.nodeType === 1 && target !== doc.body) {
      watch = { target, event, homes: [] };
    }
    sync();
  };
  const hold = (current: Loss, element: HTMLElement, owner: LastHolder | null = null) => {
    if (!canTakeFocus(element) || element.ownerDocument !== doc) return false;
    current.held = { element, owner };
    element.focus({ preventScroll: true });
    if (doc.activeElement === element || loss !== current) return true;
    current.held = null;
    return false;
  };
  const askLastHolder = (current: Loss) => {
    if (loss !== current || current.held || !vacant() || !lastHolder) return;
    const holder = lastHolder;
    const element = holder.choose();
    if (loss !== current || lastHolder !== holder || !vacant()) return;
    current.candidate = element;
    if (element) hold(current, element, holder);
  };
  const place = (current: Loss, afterTask = false) => {
    if (loss !== current || current.held || !vacant()) return;
    while (current.homes.length) {
      const home = current.homes.shift();
      if (home && hold(current, home)) return;
    }
    if (lastHolder) {
      if (afterTask) askLastHolder(current);
      else schedule(() => askLastHolder(current));
    } else end();
  };
  const schedule = (callback: () => void) => {
    clearTimeout(task);
    task = setTimeout(() => { task = undefined; callback(); }, 0);
  };
  const lose = (target: Element, afterTask = false) => {
    if (watch?.target !== target && loss?.held?.element !== target) return;
    const current = loss ?? {
      homes: watch?.homes ?? [], held: null, candidate: null,
      restore: target.isConnected && target.matches(':disabled') && 'focus' in target ? target as HTMLElement : null,
    };
    watch = null;
    current.held = null;
    loss = current;
    sync();
    place(current, afterTask);
  };
  function blur(target: Element, relatedTarget: EventTarget | null) {
    if (watch?.target !== target && loss?.held?.element !== target) return;
    const check = { watch, loss, target, destination: !!relatedTarget };
    pendingBlur = check;
    queueMicrotask(() => {
      if (pendingBlur !== check) return;
      if (doc.activeElement === target) { pendingBlur = null; return; }
      const finish = () => {
        if (pendingBlur !== check || watch !== check.watch || loss !== check.loss) return;
        pendingBlur = null;
        if (vacant() && !canTakeFocus(target)) lose(target, check.destination);
        else end();
      };
      if (check.destination) schedule(finish);
      else finish();
    });
  }
  function onBlur(event: FocusEvent) {
    const target = event.target as Element | null;
    if (target?.nodeType === 1) blur(target, event.relatedTarget);
  }
  const treeObserver = new MutationObserver(() => {
    // Keep the existing removal path where the engine does not send blur.
    const target = loss?.held?.element ?? watch?.target;
    if (target && !target.isConnected && !pendingBlur && vacant()) lose(target);
    else restore();
  });
  function restore() {
    const current = loss;
    const target = current?.restore;
    if (!current || !target) return;
    if (!target.isConnected) { current.restore = null; return; }
    if ((!vacant() && doc.activeElement !== current.held?.element) || !canTakeFocus(target)) return;
    current.restore = null;
    target.focus({ preventScroll: true });
  }
  const lossObserver = new MutationObserver(records => {
    restore();
    const current = loss;
    if (!current || task !== undefined) return;
    if (records.some(({ attributeName, oldValue, target }) => {
      if (!attributeName || attributeName === 'disabled' || oldValue === null) return false;
      if (current.candidate?.isConnected && !target.contains(current.candidate)) return false;
      const value = (target as Element).getAttribute(attributeName);
      return attributeName === 'aria-hidden' ? oldValue === 'true' && value !== 'true' : value === null;
    })) {
      askLastHolder(current);
    }
  });

  return {
    get held() { return loss?.held?.element ?? null; },
    watch(home: HTMLElement, target: Element, event: Event) {
      if (target === loss?.held?.element || (doc.activeElement !== target && event !== lastFocusIn?.deref())) return;
      if (watch?.event !== event) {
        clear();
        watch = { target, event, homes: [] };
      }
      if (!watch.homes.includes(home)) watch.homes.push(home);
      sync();
      if (!target.isConnected) queueMicrotask(() => {
        if (watch?.event === event && vacant() && !pendingBlur) lose(target);
      });
    },
    blur,
    setLastHolder(choose: () => HTMLElement | null) {
      const registration = { choose };
      const active = doc.activeElement;
      if ((loss && (!loss.held || loss.held.owner))
        || (watch && !watch.homes.length && active !== watch.target)) clear();
      lastHolder = registration;
      if (!watch && !loss && active && active !== doc.body) {
        watch = { target: active, homes: [], event: null };
      }
      sync();
      return () => {
        if (lastHolder !== registration) return;
        lastHolder = null;
        if ((loss && (!loss.held || loss.held.owner === registration)) || (watch && !watch.homes.length)) clear();
        sync();
      };
    },
    layoutSettled() {
      if (loss && task === undefined) askLastHolder(loss);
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
export function registerFocusHome(home: HTMLElement, target: Element, nativeEvent: Event): void {
  const doc = home.ownerDocument;
  if (target === home || target.ownerDocument !== doc || !doc.body) return;
  getState(doc).watch(home, target, nativeEvent);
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

/** Listens for a focus arrival that claims focus. A temporary hold still dispatches the original event. */
export function listenForFocusClaim(
  doc: Document, listener: (event: FocusEvent) => void, options?: boolean | AddEventListenerOptions,
): () => void {
  const onFocus = (event: FocusEvent) => { if (!isFocusUnclaimed(doc)) listener(event); };
  doc.addEventListener('focusin', onFocus, options);
  return () => doc.removeEventListener('focusin', onFocus, options);
}

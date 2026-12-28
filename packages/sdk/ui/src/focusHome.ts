/** Keys that do nothing alone: the modifier keys of UI Events, the locks among them. */
const MODIFIERS = new Set(['Shift', 'Control', 'Alt', 'AltGraph', 'Meta', 'Hyper', 'Super', 'Symbol', 'Fn', 'CapsLock', 'NumLock', 'ScrollLock', 'FnLock', 'SymbolLock']);

type DocFocusHome = {
  /** The native event building `homes` from inner to outer in React order. */
  event: Event | null;
  /** The focused control currently watched inside one or more homes. */
  control: Element | null;
  /** Homes that saw `control` receive focus, inner to outer. */
  homes: HTMLElement[];
  /** Another control a blur is moving focus to; while it stays connected the homes wait. */
  movingTo: Node | null;
  /** The home currently holding lost focus: counts as unclaimed until a person acts or focus moves. */
  held: HTMLElement | null;
  watch: (home: HTMLElement, target: Element, nativeEvent: Event) => void;
  stopWatch: () => void;
  endHold: () => void;
};

const docs = new WeakMap<Document, DocFocusHome>();
const canTakeFocus = (home: HTMLElement) => home.isConnected && !home.closest('[inert], [aria-hidden="true"]');

function getState(doc: Document): DocFocusHome {
  const existing = docs.get(doc);
  if (existing) return existing;
  let active = false;
  let holding = false;
  const sync = () => {
    const needed = (state.control !== null || state.held !== null) && doc.body !== null;
    if (needed === active) return;
    active = needed;
    if (needed) {
      observer.observe(doc.body, { childList: true, subtree: true });
      doc.addEventListener('focusin', onFocusIn, true);
    } else {
      observer.disconnect();
      doc.removeEventListener('focusin', onFocusIn, true);
    }
  };
  const stopWatch = () => {
    state.control = null;
    state.homes = [];
    state.event = null;
    state.movingTo = null;
    sync();
  };
  const endHold = () => {
    state.held = null;
    if (holding) {
      holding = false;
      doc.removeEventListener('pointerdown', onPointer, true);
      doc.removeEventListener('keydown', onKey, true);
    }
    sync();
  };
  const startHold = (home: HTMLElement) => {
    state.held = home;
    if (!holding) {
      holding = true;
      doc.addEventListener('pointerdown', onPointer, true);
      doc.addEventListener('keydown', onKey, true);
    }
    sync();
  };
  const onPointer = () => { endHold(); };
  const onKey = (event: KeyboardEvent) => { if (!MODIFIERS.has(event.key)) endHold(); };
  const onFocusIn = (event: FocusEvent) => {
    if (state.control && event.target !== state.control) stopWatch();
    if (state.held && event.target !== state.held) endHold();
  };
  const observer = new MutationObserver(() => {
    if (state.held && !state.held.isConnected) endHold();
    const { control, homes, movingTo } = state;
    if (!control || control.isConnected || movingTo?.isConnected) return;
    stopWatch();
    if (!isFocusUnclaimed(doc)) return;
    for (const home of homes) {
      if (!canTakeFocus(home)) continue;
      startHold(home);
      home.focus({ preventScroll: true });
      if (doc.activeElement === home) return;
      if (state.held === home) endHold();
      if (!isFocusUnclaimed(doc)) return;
    }
  });
  const state: DocFocusHome = {
    event: null, control: null, homes: [], movingTo: null, held: null,
    watch: (home, target, nativeEvent) => {
      if (state.held && state.held !== target) endHold();
      if (state.event === nativeEvent && state.control === target) {
        if (!state.homes.includes(home)) state.homes.push(home);
        return;
      }
      stopWatch();
      state.event = nativeEvent;
      state.control = target;
      state.homes = [home];
      sync();
    },
    stopWatch,
    endHold,
  };
  docs.set(doc, state);
  return state;
}

/** Registers `home` as a focus home for `target` during one React focus event (innermost first). */
export function registerFocusHome(home: HTMLElement, target: Element, nativeEvent: Event): void {
  const doc = home.ownerDocument;
  if (target === home || target.ownerDocument !== doc || !doc.body) return;
  getState(doc).watch(home, target, nativeEvent);
}

/** Stops watching `target` when focus moves elsewhere, without ending the watch on window blur or DOM removal. */
export function blurFocusHome(target: Element, relatedTarget: EventTarget | null): void {
  const doc = target.ownerDocument;
  const state = docs.get(doc);
  if (!state || state.control !== target) return;
  // A blur with a destination is a move under way, not an arrival: keep watching until it arrives or both leave.
  if (relatedTarget) {
    if ('isConnected' in relatedTarget) state.movingTo = relatedTarget as Node;
    else state.stopWatch();
    return;
  }
  // Blur also comes when the window loses focus and, in some browsers, when the control is removed. Neither ends the watch.
  queueMicrotask(() => {
    if (state.control === target && target.isConnected && doc.activeElement !== target) state.stopWatch();
  });
}

/**
 * Whether nobody holds the keyboard focus, so code that gives focus back may take it. Ask this in place of comparing
 * `document.activeElement` with the body: it is the one definition, and lint refuses the direct comparison.
 * True also while a focus home holds lost focus and the person has not acted yet.
 */
export function isFocusUnclaimed(doc: Document = document): boolean {
  const active = doc.activeElement;
  if (active === null || active === doc.body) return true;
  const state = docs.get(doc);
  if (!state?.held) return false;
  if (!state.held.isConnected) { state.endHold(); return false; }
  return active === state.held;
}

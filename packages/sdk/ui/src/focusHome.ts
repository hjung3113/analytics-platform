/** Keys that do nothing alone: the modifier keys of UI Events, the locks among them. */
const MODIFIERS = new Set(['Shift', 'Control', 'Alt', 'AltGraph', 'Meta', 'Hyper', 'Super', 'Symbol', 'Fn', 'CapsLock', 'NumLock', 'ScrollLock', 'FnLock', 'SymbolLock']);

type DocFocusHome = {
  /** The native event building `homes` from inner to outer in React order. */
  event: Event | null;
  /** The focused control currently watched inside one or more homes. */
  control: Element | null;
  /** Homes that saw `control` receive focus, inner to outer. */
  homes: HTMLElement[];
  /** The home currently holding lost focus: counts as unclaimed until a person acts or focus moves. */
  held: HTMLElement | null;
  observer: MutationObserver;
  watching: boolean;
  listening: boolean;
  onWatchFocus: (event: FocusEvent) => void;
  onPointer: () => void;
  onKey: (event: KeyboardEvent) => void;
  onFocusIn: (event: FocusEvent) => void;
};

const docs = new WeakMap<Document, DocFocusHome>();

const canTakeFocus = (home: HTMLElement) => home.isConnected && !home.closest('[inert], [aria-hidden="true"]');

function stopWatch(doc: Document, state: DocFocusHome) {
  state.observer.disconnect();
  if (state.watching) {
    state.watching = false;
    doc.removeEventListener('focusin', state.onWatchFocus, true);
  }
  state.control = null;
  state.homes = [];
  state.event = null;
}

function endHold(doc: Document, state: DocFocusHome) {
  state.held = null;
  if (!state.listening) return;
  state.listening = false;
  doc.removeEventListener('pointerdown', state.onPointer, true);
  doc.removeEventListener('keydown', state.onKey, true);
  doc.removeEventListener('focusin', state.onFocusIn, true);
}

function startHold(doc: Document, state: DocFocusHome, home: HTMLElement) {
  state.held = home;
  if (state.listening) return;
  state.listening = true;
  doc.addEventListener('pointerdown', state.onPointer, true);
  doc.addEventListener('keydown', state.onKey, true);
  doc.addEventListener('focusin', state.onFocusIn, true);
}

function getState(doc: Document): DocFocusHome {
  const existing = docs.get(doc);
  if (existing) return existing;
  const state: DocFocusHome = {
    event: null,
    control: null,
    homes: [],
    held: null,
    watching: false,
    listening: false,
    onWatchFocus: (event: FocusEvent) => { if (state.control && event.target !== state.control) stopWatch(doc, state); },
    onPointer: () => { endHold(doc, state); },
    onKey: (event: KeyboardEvent) => { if (!MODIFIERS.has(event.key)) endHold(doc, state); },
    onFocusIn: (event: FocusEvent) => { if (state.held && event.target !== state.held) endHold(doc, state); },
    observer: new MutationObserver(() => {
      const { control, homes } = state;
      if (!control || control.isConnected) return;
      stopWatch(doc, state);
      if (state.held && !state.held.isConnected) endHold(doc, state);
      if (!isFocusUnclaimed(doc)) return;
      for (const home of homes) {
        if (!canTakeFocus(home)) continue;
        startHold(doc, state, home);
        home.focus({ preventScroll: true });
        if (doc.activeElement === home) return;
        endHold(doc, state);
      }
    }),
  };
  docs.set(doc, state);
  return state;
}

/** Registers `home` as a focus home for `target` during one React focus event (innermost first). */
export function registerFocusHome(home: HTMLElement, target: Element, nativeEvent: Event): void {
  if (target === home) return;
  const doc = home.ownerDocument;
  const state = getState(doc);
  if (state.held && state.held !== target) endHold(doc, state);
  if (state.event === nativeEvent && state.control === target) {
    if (!state.homes.includes(home)) state.homes.push(home);
    return;
  }
  stopWatch(doc, state);
  state.event = nativeEvent;
  state.control = target;
  state.homes = [home];
  if (doc.body) {
    state.observer.observe(doc.body, { childList: true, subtree: true });
    state.watching = true;
    doc.addEventListener('focusin', state.onWatchFocus, true);
  }
}

/** Stops watching `target` when focus moves elsewhere, without ending the watch on window blur or DOM removal. */
export function blurFocusHome(target: Element, relatedTarget: EventTarget | null): void {
  const doc = target.ownerDocument;
  const state = docs.get(doc);
  if (!state || state.control !== target) return;
  // The browser is on its way to another control: taking focus now would cancel that.
  if (relatedTarget) { stopWatch(doc, state); return; }
  // Blur also comes when the window loses focus and, in some browsers, when the control is removed. Neither ends the watch.
  queueMicrotask(() => {
    if (state.control === target && target.isConnected && doc.activeElement !== target) stopWatch(doc, state);
  });
}

/** Cleans up `home` when its hook unmounts. */
export function leaveFocusHome(home: HTMLElement | null): void {
  if (!home) return;
  const doc = home.ownerDocument;
  const state = docs.get(doc);
  if (!state) return;
  if (state.held === home) endHold(doc, state);
  const at = state.homes.indexOf(home);
  if (at !== -1) {
    state.homes.splice(at, 1);
    if (state.homes.length === 0) stopWatch(doc, state);
  }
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
  if (!state.held.isConnected) { endHold(doc, state); return false; }
  return active === state.held;
}

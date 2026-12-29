import { isHeldLetterCode } from './chartBinding';

const EMPTY = { held: null, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false };
type HeldState = Omit<typeof EMPTY, 'held'> & { held: string | null };

export function isEditable(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (target.closest('input, textarea, select')) return true;
  const editable = target.closest('[contenteditable]');
  return editable !== null && editable.getAttribute('contenteditable') !== 'false';
}

/** Physical letter and modifiers, shared by gestures and the wheel hint. */
export function createHeldKeys() {
  let state: HeldState = EMPTY;
  const listeners = new Set<() => void>();

  function publish(next: HeldState) {
    if (next.held === state.held && next.ctrlKey === state.ctrlKey && next.metaKey === state.metaKey &&
      next.shiftKey === state.shiftKey && next.altKey === state.altKey) return;
    state = next;
    for (const listener of listeners) listener();
  }

  const clear = () => publish(EMPTY);
  function update(event: KeyboardEvent) {
    const { code, altKey, ctrlKey, metaKey, shiftKey } = event;
    const editable = isEditable(event.target);
    let { held } = state;
    if (ctrlKey || metaKey || code.startsWith('Meta') || editable || (event.type === 'keyup' && code === held)) held = null;
    else if (event.type === 'keydown' && !event.repeat && isHeldLetterCode(code)) held = code;
    publish(editable ? EMPTY : { held, ctrlKey, metaKey, shiftKey, altKey });
  }
  const visibility = () => { if (document.visibilityState === 'hidden') clear(); };
  return {
    get: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    listen() {
      window.addEventListener('keydown', update, true);
      window.addEventListener('keyup', update, true);
      window.addEventListener('blur', clear);
      document.addEventListener('visibilitychange', visibility);
      return () => {
        window.removeEventListener('keydown', update, true);
        window.removeEventListener('keyup', update, true);
        window.removeEventListener('blur', clear);
        document.removeEventListener('visibilitychange', visibility);
        clear();
      };
    },
  };
}

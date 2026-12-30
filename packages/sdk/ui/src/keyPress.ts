/** Keys that do nothing alone: the modifier keys of UI Events, the locks among them. */
const MODIFIERS = new Set(['Shift', 'Control', 'Alt', 'AltGraph', 'Meta', 'Hyper', 'Super', 'Symbol', 'Fn', 'CapsLock', 'NumLock', 'ScrollLock', 'FnLock', 'SymbolLock']);
/** Whether the key is pressed anew: the repeats of a held key belong to the press that began it. */
export const isKeyPress = (event: KeyboardEvent) => !event.repeat && !MODIFIERS.has(event.key);
export const activates = (key: string) => key === 'Enter' || key === ' ';

export const textInput = 'input:is(:not([type]), [type="text"], [type="search"], [type="email"], [type="url"], [type="tel"], [type="password"], [type="number"])';

/** A held Enter or Space presses nothing. */
export function blockRepeat(event: KeyboardEvent) {
  if (!event.repeat || !activates(event.key)) return;
  event.preventDefault();
  event.stopImmediatePropagation();
}

/** As `blockRepeat`, but a held key goes on typing in a text field. A repeated Enter in a one-line field would submit its form. */
export function blockRepeatsExceptTyping(event: KeyboardEvent) {
  const target = event.target as HTMLElement;
  if (target.isContentEditable || target.matches('textarea')) return;
  if (event.key === ' ' && target.matches(textInput)) return;
  blockRepeat(event);
}

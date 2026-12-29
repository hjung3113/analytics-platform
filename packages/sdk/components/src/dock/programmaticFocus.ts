/**
 * Focus moves the dock makes itself are marked so `PanelHost`'s `onFocus` does not dispatch a second activation.
 * Two kinds exist:
 * - `'recovery'`: the dock restores a focus its own rebuild, header swap, or close bounce took; pending command hand-offs stay alive.
 * - `'interaction'`: the dock moves focus because the person pressed a key or pointer (arrows, Home/End, preview tabs, tab menu, claimed press);
 *   pending command hand-offs end so the person's move wins.
 * Module-level so a nested layout's programmatic focus is also ignored by every layout around it.
 */
export type ProgrammaticFocusKind = 'recovery' | 'interaction';

const stack: ProgrammaticFocusKind[] = [];

export function programmaticFocus(run: () => void, kind: ProgrammaticFocusKind = 'recovery'): void {
  stack.push(kind);
  try { run(); } finally { stack.pop(); }
}

export const isProgrammaticFocus = () => stack.length > 0;
export const isRecoveryFocus = () => stack.length > 0 && stack[stack.length - 1] === 'recovery';

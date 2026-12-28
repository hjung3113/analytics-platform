import { isRecoveryFocus } from '@ap/components';

/**
 * A screen that is to have the focus can still wait for its place. As with the dock's own waits (`focusWhenDrawn`), the person's next press or move of the
 * focus ends that: `end` runs once. A focus that a part puts back itself (`programmaticFocus`) is no move. The function given back stops listening.
 */
export function untilFocusMoves(end: () => void): () => void {
  const stop = () => {
    document.removeEventListener('focusin', onFocus, true);
    document.removeEventListener('pointerdown', moved, true);
  };
  const moved = () => { stop(); end(); };
  const onFocus = () => { if (!isRecoveryFocus()) moved(); };
  document.addEventListener('focusin', onFocus, true);
  document.addEventListener('pointerdown', moved, true);
  return stop;
}

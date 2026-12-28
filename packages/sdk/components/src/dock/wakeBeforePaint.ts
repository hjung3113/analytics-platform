import { flushSync } from 'react-dom';

let waking = false;

/** Commits `update`, and all that follows from it, before the browser paints or prints: a resting panel comes into view. Call it outside a React commit. */
export function wakeBeforePaint(update: () => void) {
  const outer = waking;
  waking = true;
  try {
    flushSync(update);
  } finally {
    waking = outer;
  }
}

/** Whether what is drawn now must stand complete in this frame, without waiting for the next one and without moving there from its older place. */
export const wakesBeforePaint = () => waking;

import autoAnimate from '@formkit/auto-animate';
import { type RefCallback, useCallback, useRef } from 'react';
import { readMotionTiming } from './motion.js';
import { subscribeMotion } from './motionPreference.js';

/** Attach only to bounded lists; remount this boundary when its resource/context changes. */
export function useListMotion(): RefCallback<HTMLElement> {
  const detach = useRef<(() => void) | null>(null);
  return useCallback((element) => {
    detach.current?.();
    detach.current = null;
    if (!element) return;
    let controller: ReturnType<typeof autoAnimate> | null = null;
    function sync() {
      const { durationMs, easing } = readMotionTiming('base', 'standard');
      if (durationMs === 0) {
        controller?.destroy?.();
        controller = null;
      } else if (!controller && element) {
        // The shared preference already resolved the OS value and any explicit override.
        controller = autoAnimate(element, { duration: durationMs, easing, disrespectUserMotionPreference: true });
      }
    }
    sync();
    const unsubscribe = subscribeMotion(sync);
    detach.current = () => {
      unsubscribe();
      controller?.destroy?.();
    };
  }, []);
}

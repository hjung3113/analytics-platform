import { useEffect } from 'react';

/** Track an open menu's geometry while refresh asks for another frame. */
export function useChartPositionTracking(refresh: (() => boolean) | null) {
  useEffect(() => {
    if (!refresh) return;
    const tick = () => {
      if (refresh()) frame = requestAnimationFrame(tick);
    };
    let frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [refresh]);
}

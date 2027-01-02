import { useLayoutEffect, useRef, useState } from 'react';

/** An action owns the callbacks captured at the press. Each callback returns its pending work. */
export function useActionBatch(actions: readonly (() => unknown)[]) {
  const active = useRef<object | null | undefined>(undefined);
  const [running, setRunning] = useState(false);

  useLayoutEffect(() => {
    active.current = null;
    setRunning(false);
    return () => { active.current = undefined; };
  }, []);

  const onClick = () => {
    if (active.current !== null || actions.length === 0) return;
    const batch = {};
    active.current = batch;
    setRunning(true);
    // Start every action synchronously. A throw in one action must not skip its siblings.
    void Promise.allSettled(actions.map(async action => action())).then(() => {
      if (active.current !== batch) return;
      active.current = null;
      setRunning(false);
    });
  };

  return {
    running,
    buttonProps: {
      'aria-busy': running || undefined,
      'aria-disabled': running || undefined,
      onClick,
    },
  };
}

import { useCallback, useLayoutEffect, useRef } from 'react';
import type { Action, LifecycleApi } from './contracts';

/** A generation's Kernel write. Its host can move the action out of a tab or drawer and retire it independently. */
export function WriteActionSlot({ api, name, onAction }: { api: LifecycleApi; name: string; onAction(action: Action): void }) {
  const { run, pending } = api.useAction(name);
  const latestRun = useRef(run);
  useLayoutEffect(() => { latestRun.current = run; }, [run]);
  const send = useCallback<Action['run']>((...args) => latestRun.current(...args), []);
  useLayoutEffect(() => { onAction({ run: send, pending }); }, [onAction, pending, send]);
  return null;
}

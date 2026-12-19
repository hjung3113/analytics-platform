import { useContext, useEffect, useLayoutEffect, useMemo, useState, type ReactNode } from 'react';
import { AppContext, IsolatedReadContext } from '../platform/contexts';
import { commitQueryEngine, createQueryClient, createQueryEngine, startQueryEngine } from './query-engine';

function createReadScope(client: ReturnType<typeof createQueryClient>, generation: string) {
  let controller: AbortController | undefined;
  return {
    engine: createQueryEngine(client, generation),
    readSignal(callerSignal?: AbortSignal) {
      // Each effect activation starts with a fresh signal, including React's development replay.
      const { signal } = controller ??= new AbortController();
      return callerSignal ? AbortSignal.any([signal, callerSignal]) : signal;
    },
    cancel() {
      controller?.abort();
      controller = undefined;
    },
  };
}

/** Gives short-lived preview reads their own answers and cancellation, using the enclosing screen's request gates. */
export function IsolatedMenuReadProvider({ children }: { children: ReactNode }) {
  const app = useContext(AppContext);
  const generation = app?.internal.screenSessionGeneration ?? '';
  const [client] = useState(() => createQueryClient(0));
  const scope = useMemo(() => createReadScope(client, generation), [client, generation]);
  useLayoutEffect(() => {
    commitQueryEngine(scope.engine);
    return () => scope.cancel();
  }, [scope]);
  useEffect(() => {
    const stop = startQueryEngine(client);
    return () => {
      stop();
      void client.cancelQueries();
    };
  }, [client]);
  return <IsolatedReadContext.Provider value={scope}>{children}</IsolatedReadContext.Provider>;
}

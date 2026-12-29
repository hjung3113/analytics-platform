import { useContext, useEffect, useInsertionEffect, useLayoutEffect, useMemo, useState, type ReactNode } from 'react';
import { AppContext, IsolatedReadContext } from '../platform/contexts';
import { useScopeValidationId } from '../platform/hooks';
import { commitQueryEngine, createQueryClient, createQueryEngine, startQueryEngine, type QueryEngine } from './query-engine';

function createReadScope(engine: QueryEngine, isCurrent: () => boolean) {
  let retired = false;
  let controller: AbortController | undefined;
  return {
    engine,
    readSignal(callerSignal?: AbortSignal) {
      if (retired || !isCurrent()) return null;
      // Each effect activation starts with a fresh signal, including React's development replay.
      const { signal } = controller ??= new AbortController();
      return callerSignal ? AbortSignal.any([signal, callerSignal]) : signal;
    },
    retire() { retired = true; },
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
  const validationId = useScopeValidationId();
  const adapter = app?.pub.adapter;
  const session = app?.pub.session;
  const revision = app?.pub.revision;
  const currentRevision = app?.internal.currentRevision;
  const register = app?.internal.registerIsolatedReadClient;
  const [client] = useState(() => createQueryClient(0));
  const engine = useMemo(() => createQueryEngine(client, generation), [client, generation]);
  const bind = () => ({
    validationId,
    scope: createReadScope(engine, () => adapter?.session() === session && currentRevision?.() === revision),
  });
  const [held, setHeld] = useState(bind);
  const binding = held.scope.engine === engine && held.validationId === validationId ? held : bind();
  if (binding !== held) setHeld(binding);
  const { scope } = binding;
  // Revoke the old callback before layout setup. Effect replay cancels its requests without ending this lifetime.
  useInsertionEffect(() => () => scope.retire(), [scope]);
  // A descendant can trigger an endpoint bump during its first layout or passive effect.
  useInsertionEffect(() => register?.(client), [register, client]);
  useLayoutEffect(() => {
    commitQueryEngine(engine);
  }, [engine]);
  useLayoutEffect(() => () => scope.cancel(), [scope]);
  useEffect(() => {
    const stop = startQueryEngine(client);
    return () => {
      stop();
      void client.cancelQueries();
    };
  }, [client]);
  return <IsolatedReadContext.Provider value={scope}>{children}</IsolatedReadContext.Provider>;
}

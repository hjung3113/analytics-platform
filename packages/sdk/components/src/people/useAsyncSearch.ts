import { useEffect, useMemo, useState } from 'react';

export type AsyncSearchState<T> = { status: 'idle' | 'loading' | 'error' | 'ready'; results: readonly T[]; retry: () => void };

/** Only exposes the current request's results, including on the first render after its inputs change. */
export function useAsyncSearch<T>(search: (query: string, signal: AbortSignal) => Promise<readonly T[]>, query: string, { debounceMs = 0 } = {}): AsyncSearchState<T> {
  const [attempt, setAttempt] = useState(0);
  const trimmed = query.trim();
  const request = useMemo(() => ({ search, query: trimmed, debounceMs, attempt }), [search, trimmed, debounceMs, attempt]);
  const [reply, setReply] = useState<{ request: typeof request } & (
    | { status: 'ready'; results: readonly T[] }
    | { status: 'error' }
  )>();
  useEffect(() => {
    if (request.query === '') return;
    const controller = new AbortController();
    const run = async () => {
      try {
        const results = await request.search(request.query, controller.signal);
        if (!controller.signal.aborted) setReply({ request, status: 'ready', results });
      } catch {
        if (!controller.signal.aborted) setReply({ request, status: 'error' });
      }
    };
    const timer = request.debounceMs > 0 ? setTimeout(() => { void run(); }, request.debounceMs) : undefined;
    if (timer === undefined) void run();
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [request]);
  const current = reply?.request === request ? reply : undefined;
  let status: AsyncSearchState<T>['status'] = 'idle';
  if (trimmed !== '') status = current?.status ?? 'loading';
  return { status, results: current?.status === 'ready' ? current.results : [], retry: () => setAttempt(n => n + 1) };
}

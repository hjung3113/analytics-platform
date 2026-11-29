import { createContext, useContext, useEffect, useState } from 'react';
import { SHARE_SNAPSHOT_ID_PATTERN, type ShareSnapshotOpened, type ShareSnapshotStore } from '@ap/contracts';
import { SHARE_PATH } from '../registry/registry';
import { ScreenContext } from './contexts';

export type ShareArrivalState =
  | { kind: 'loading' }
  | { kind: 'unavailable' }
  | { kind: 'error'; retry: () => void }
  | { kind: 'done' };

type ShareArrivalSource = {
  pathname: string;
  store?: ShareSnapshotStore;
  accept: (opened: ShareSnapshotOpened) => boolean;
};
export const ShareArrivalContext = createContext<ShareArrivalSource | null>(null);

type Phase = ShareArrivalState['kind'];
type Attempt = { source: ShareArrivalSource; phase: Phase; number: number };
type Transition = { kind: 'settled'; phase: Exclude<Phase, 'loading'> } | { kind: 'retry' };

function transition(attempt: Attempt, event: Transition): Attempt {
  switch (event.kind) {
    case 'settled':
      return attempt.phase === 'loading' ? { ...attempt, phase: event.phase } : attempt;
    case 'retry':
      return attempt.phase === 'error' ? { ...attempt, phase: 'loading', number: attempt.number + 1 } : attempt;
  }
}

/** Resolves a short share link on the main platform screen. A stale or unmounted screen cannot accept the response. */
export function useShareArrival(): ShareArrivalState {
  const main = useContext(ScreenContext)?.screenMode === 'main';
  const entry = useContext(ShareArrivalContext);
  const source = main ? entry : null;
  const id = source?.pathname.slice(SHARE_PATH.length + 1) ?? '';
  const [attempt, setAttempt] = useState<Attempt | null>(null);
  const active = attempt?.source === source ? attempt : null;
  const number = active?.number ?? 0;
  const available = Boolean(source?.store && SHARE_SNAPSHOT_ID_PATTERN.test(id));

  useEffect(() => {
    const store = source?.store;
    if (!source || !store || !available) return;
    const controller = new AbortController();
    const settle = (phase: Exclude<Phase, 'loading'>) => {
      if (controller.signal.aborted) return;
      setAttempt(previous => {
        const current = previous?.source === source ? previous : { source, number, phase: 'loading' as const };
        return current.number === number ? transition(current, { kind: 'settled', phase }) : current;
      });
    };
    // Enter through a promise so a synchronous transport throw follows the same retry path.
    void Promise.resolve().then(async () => {
      if (controller.signal.aborted) return;
      const result = await store.open(id, controller.signal);
      if (controller.signal.aborted) return;
      settle(result.ok && source.accept(result.value) ? 'done' : 'unavailable');
    }).catch(() => settle('error'));
    return () => controller.abort();
  }, [source, id, available, number]);

  if (!source) return { kind: 'done' };
  if (!available) return { kind: 'unavailable' };
  const phase = active?.phase ?? 'loading';
  if (phase !== 'error') return { kind: phase };
  return {
    kind: 'error',
    retry: () => setAttempt(previous =>
      previous === active && previous !== null ? transition(previous, { kind: 'retry' }) : previous),
  };
}

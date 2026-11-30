import { createContext, useContext, useEffect, useState } from 'react';
import { SHARE_SNAPSHOT_ID_PATTERN } from '@ap/contracts';
import { ScreenContext } from './contexts';

export type ShareArrivalState =
  | { kind: 'loading' }
  | { kind: 'unavailable'; fallbackHref?: string }
  | { kind: 'error'; retry: () => void }
  | { kind: 'done' };

type ShareArrivalSource = {
  id: string;
  fallbackHref?: string;
  open?: (signal: AbortSignal) => Promise<boolean>;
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
  const [attempt, setAttempt] = useState<Attempt | null>(null);
  const active = attempt?.source === source ? attempt : null;
  const number = active?.number ?? 0;
  const available = Boolean(source?.open && SHARE_SNAPSHOT_ID_PATTERN.test(source.id));

  useEffect(() => {
    const open = source?.open;
    if (!source || !open || !available) return;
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
      settle(await open(controller.signal) ? 'done' : 'unavailable');
    }).catch(() => settle('error'));
    return () => controller.abort();
  }, [source, available, number]);

  if (!source) return { kind: 'done' };
  const phase = available ? active?.phase ?? 'loading' : 'unavailable';
  if (phase === 'unavailable' && source.fallbackHref) return { kind: phase, fallbackHref: source.fallbackHref };
  if (phase !== 'error') return { kind: phase };
  return {
    kind: 'error',
    retry: () => setAttempt(previous =>
      previous === active && previous !== null ? transition(previous, { kind: 'retry' }) : previous),
  };
}

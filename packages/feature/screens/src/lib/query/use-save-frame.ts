import { matchQuery, type QueryClient, type QueryKey } from '@tanstack/react-query';
import { useState } from 'react';

import { captureApiSession } from '../api/client';
import { nextReadOrder } from './read-retention';
import { useReadStarts } from './use-read';

export type SaveAttempt = { saved: (acknowledged?: number) => boolean; failed: () => void };

type Intent<T> = {
  id: string;
  target: T;
  token: symbol;
  ownsSession: () => boolean;
  acknowledged: number | undefined;
};

type Answer = object | undefined;

export function useSaveFrame<T>() {
  const [intents, setIntents] = useState<readonly Intent<T>[]>([]);
  const readStarted = useReadStarts(intents.length > 0);

  function begin(id: string, target: T): SaveAttempt {
    const token = Symbol(id);
    const ownsSession = captureApiSession();
    setIntents((previous) => [...previous.filter((intent) => intent.ownsSession()),
      { id, target, token, ownsSession, acknowledged: undefined }]);

    return {
      saved(acknowledged = nextReadOrder()) {
        if (!ownsSession()) return false;
        setIntents((previous) => previous.map((intent) =>
          intent.token === token ? { ...intent, acknowledged } : intent));
        return true;
      },
      failed() {
        setIntents((previous) => previous.filter((intent) => intent.token !== token));
      },
    };
  }

  /** Later submissions win where both intents apply. Each answer is judged by its own full read. */
  function on(...answers: [Answer, ...Answer[]]): { id: string; target: T }[] {
    const drawn = answers.flatMap((answer) => answer === undefined ? [] : [readStarted(answer)]);
    const applicable = new Map<string, { id: string; target: T }>();
    for (const { id, target, ownsSession, acknowledged } of intents) {
      if (ownsSession() && drawn.some((start) => acknowledged === undefined || start < acknowledged)) {
        applicable.set(id, { id, target });
      }
    }
    return [...applicable.values()];
  }

  return { begin, on };
}

/** A refresh must start its full reads after the write acknowledgement, even on a pending first read. */
export function refreshSaveRead(client: QueryClient, ...keys: QueryKey[]): void {
  const ownsSession = captureApiSession();
  const filters = { predicate: (query: Parameters<typeof matchQuery>[1]) =>
    keys.some((queryKey) => matchQuery({ queryKey }, query)) };
  void client.cancelQueries(filters).then(() => {
    if (ownsSession()) void client.invalidateQueries(filters, { cancelRefetch: false });
  });
}

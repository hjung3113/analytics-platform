import { hashKey, type QueryClient, type QueryKey, useQueryClient } from '@tanstack/react-query';
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { captureApiSession } from '../api/client';
import { withdrawsRecord } from './refused-read';

type Confirmation = QueryKey | ((key: QueryKey) => boolean);

type Command<T> = {
  id: string;
  token: symbol;
  target: T;
  scope: string;
  owner: () => boolean;
  reads: readonly Confirmation[];
  answeredAt: number | null;
  unconfirmed: boolean;
};

function matches(confirmation: Confirmation, key: QueryKey, hash: string) {
  return typeof confirmation === 'function' ? confirmation(key) : hashKey(confirmation) === hash;
}

export function useSaveFrame<T>(scope = '') {
  const client = useQueryClient();
  const [commands, setCommands] = useState<readonly Command<T>[]>([]);
  const sequence = useRef(0);

  useLayoutEffect(() => {
    const reads = new WeakMap<object, number>();
    return client.getQueryCache().subscribe((event) => {
      if (event.type !== 'updated') return;
      const { action, query } = event;
      if (action.type === 'fetch') {
        reads.set(query, ++sequence.current);
        return;
      }
      if (action.type !== 'error' && (action.type !== 'success' || action.manual)) return;
      const startedAt = reads.get(query);
      const refused = action.type === 'error' && withdrawsRecord(action.error);
      const answers = (read: Confirmation) => matches(read, query.queryKey, query.queryHash);
      setCommands((previous) => {
        if (!previous.some((command) => command.reads.some(answers))) return previous;
        return previous.flatMap((command) => {
          if (!command.owner()) return [];
          if (!command.reads.some(answers)) return [command];
          if (refused) return [];
          if (command.answeredAt === null || startedAt === undefined || startedAt <= command.answeredAt) {
            return [command];
          }
          if (action.type === 'error') return [{ ...command, unconfirmed: true }];
          const remaining = command.reads.filter((read) => !answers(read));
          return remaining.length === 0 ? [] : [{ ...command, reads: remaining }];
        });
      });
    });
  }, [client]);

  const begin = useCallback((id: string, target: T, reads: readonly Confirmation[], replace = true) => {
    const token = Symbol(id);
    const command: Command<T> = {
      id,
      token,
      target,
      scope,
      owner: captureApiSession(),
      reads,
      answeredAt: null,
      unconfirmed: false,
    };
    setCommands((previous) => [...previous.filter((entry) => entry.owner() && (!replace || entry.id !== id || entry.scope !== scope)), command]);
    return {
      saved(confirmations?: readonly Confirmation[]) {
        const answeredAt = ++sequence.current;
        setCommands((previous) => previous.map((entry) =>
          entry.token === token
            ? { ...entry, answeredAt, reads: confirmations ?? entry.reads }
            : entry,
        ));
      },
      change(target: T) {
        setCommands((previous) => previous.map((entry) => entry.token === token ? { ...entry, target } : entry));
      },
      failed() {
        setCommands((previous) => previous.filter((entry) => entry.token !== token));
      },
    };
  }, [scope]);

  const drop = useCallback((id?: string, keep?: (command: Command<T>) => boolean) => {
    setCommands((previous) => id === undefined ? [] : previous.filter((entry) => entry.id !== id || keep?.(entry)));
  }, []);

  const scoped = useMemo(() => commands.filter((command) => command.scope === scope), [commands, scope]);
  const owned = commands.every((command) => command.owner()) ? commands : commands.filter((command) => command.owner());
  const visible = owned === commands ? scoped : owned.filter((command) => command.scope === scope);
  return { begin, drop, commands: visible, owned, unconfirmed: visible.some((command) => command.unconfirmed) };
}

/** Start a new confirmation read even when the active query was reading before the answer. */
export function refreshSaveRead(client: QueryClient, queryKey: QueryKey): void {
  const owner = captureApiSession();
  const filters = { queryKey, exact: true };
  void client.cancelQueries(filters).then(() => {
    if (owner()) void client.invalidateQueries(filters);
  });
}

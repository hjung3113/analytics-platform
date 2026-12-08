import { useEffect, useState } from 'react';
import type { PlatformAdapter } from '@ap/contracts';
import { usePlatform } from '../platform/hooks';
import { lookupPeopleNames } from './lookupPeopleNames';

const NO_NAMES: ReadonlyMap<string, string> = new Map();

type Answer = { adapter: PlatformAdapter; revision: number; userId: string; names: ReadonlyMap<string, string> };

/**
 * Display names of the given user ids, read through `adapter.lookupPeople`. The map is empty until the answer arrives and
 * holds only the names the directory returned; callers fall back to their own label for any other id. The same id set, in
 * any order or with repeats, is asked for once; a change of ids, session (adapter, revision or user) or unmount aborts the request in flight, and a
 * late answer is ignored. While a changed id set loads, the previous answer of the same session stays.
 */
export function usePeopleNames(ids: readonly string[]): ReadonlyMap<string, string> {
  const { adapter, revision, user } = usePlatform();
  const userId = user.id;
  const key = JSON.stringify([...new Set(ids)].sort());
  const [answer, setAnswer] = useState<Answer>();
  useEffect(() => {
    const wanted = JSON.parse(key) as string[];
    if (wanted.length === 0) return;
    const controller = new AbortController();
    void lookupPeopleNames(adapter, wanted, controller.signal).then(names => {
      if (!controller.signal.aborted) setAnswer({ adapter, revision, userId, names });
    });
    return () => controller.abort();
  }, [adapter, revision, userId, key]);
  return answer?.adapter === adapter && answer.revision === revision && answer.userId === userId ? answer.names : NO_NAMES;
}

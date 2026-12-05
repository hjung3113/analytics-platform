import { decideEntry, emptyEntryDecision, entrySettled, type EntryEvent, type EntryKey, type SelectionWrite } from './entry-decision';
import type { NavigationGuard } from '../platform/navigationGuard';

const AUTO_APPLY_DEFAULT_WAIT_MS = 3000;

export type EntryIO = {
  toast: () => void;
  readDefault: (source: 'shared' | 'standalone', answer: (id: string | null) => void) => void;
  readView: (key: EntryKey, id: string) => void;
};
type SelectionNavigation = {
  guard: NavigationGuard | undefined;
  navigate: (run: () => boolean) => boolean;
  isCurrent: () => boolean;
  work: SelectionWrite;
};
type SelectionNavigationOutcome = 'moved' | 'held' | 'refused';

type EntryWrite = { materialize: (href: string) => boolean; deliver?: () => void };

export function createEntryRunner(currentRevision: () => number) {
  let state = emptyEntryDecision;
  let readRevision = currentRevision;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const listeners = new Set<() => void>();

  function send(event: EntryEvent, io?: EntryIO, write?: EntryWrite, guard?: NavigationGuard): boolean {
    const next = decideEntry(state, event);
    const changed = next.state !== state;
    state = next.state;
    let written = false;
    for (const command of next.commands) {
      if (command.type === 'drop-guard') {
        if (guard?.getRequest() === command.request) guard.dropRequest();
        continue;
      }
      if ('work' in command) {
        if (command.type === 'write-held') command.work.write();
        else command.work.select();
        written = true;
        continue;
      }
      const { key } = command;
      switch (command.type) {
        case 'start-deadline':
          timer = setTimeout(() => send({ type: 'deadline', key }, io), AUTO_APPLY_DEFAULT_WAIT_MS);
          break;
        case 'clear-deadline':
          clearTimeout(timer);
          timer = undefined;
          break;
        case 'read-default':
          io?.readDefault(command.source, id => send({ type: 'default-id', key, id, read: command.read }, io));
          break;
        case 'read-view': io?.readView(key, command.id); break;
        case 'replace-address':
          written = write?.materialize(command.href) === true;
          if (written) send({ type: 'write', key, intent: command.intent, outcome: 'view', delivery: 'slots' }, io, write);
          break;
        case 'deliver-slots': write?.deliver?.(); break;
        case 'toast': io?.toast(); break;
      }
    }
    if (changed) listeners.forEach(listener => listener());
    return written;
  }

  function owns(key: EntryKey, intent: number): boolean {
    if (state.key !== key || readRevision() !== key.revision || state.phase.kind !== 'waiting') return false;
    const { work } = state.phase;
    return work.kind === 'view' && work.intent === intent;
  }

  function navigateSelection({ guard, navigate, isCurrent, work }: SelectionNavigation): SelectionNavigationOutcome {
    const before = guard?.getRequest();
    let starting = true;
    const moved = navigate(() => {
      if (!isCurrent()) return false;
      // Guard replay must own the held work. The initial navigation has no hold yet.
      if (!starting) return send({ type: 'guard-confirmed', work });
      work.write();
      return true;
    });
    starting = false;
    if (moved) return 'moved';
    const request = guard?.getRequest();
    if (!request) return 'refused';
    send({ type: 'guard-held', request, owned: request !== before, work });
    return 'held';
  }

  return {
    get: () => state,
    selection: () => state.selection,
    startSelection: (guard: NavigationGuard | undefined) => send({ type: 'selection-started' }, undefined, undefined, guard),
    navigateSelection,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    settled: () => entrySettled(state),
    send,
    setRevisionReader: (read: () => number) => { readRevision = read; },
    claim: (key: EntryKey, generation: object, intent: number) => {
      send({ type: 'activate', key, generation });
      send({ type: 'restore-started', key, intent });
      return owns(key, intent);
    },
    owns,
  };
}
export type EntryRunner = ReturnType<typeof createEntryRunner>;

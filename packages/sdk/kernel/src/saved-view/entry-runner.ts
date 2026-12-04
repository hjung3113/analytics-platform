import { decideEntry, emptyEntryDecision, entrySettled, type EntryEvent, type EntryKey } from './entry-decision';

const AUTO_APPLY_DEFAULT_WAIT_MS = 3000;

export type EntryIO = {
  toast: () => void;
  readDefault: (source: 'shared' | 'standalone', answer: (id: string | null) => void) => void;
  readView: (key: EntryKey, id: string) => void;
};
type EntryWrite = { materialize: (href: string) => boolean; deliver?: () => void };

export function createEntryRunner(currentRevision: () => number) {
  let state = emptyEntryDecision;
  let readRevision = currentRevision;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const listeners = new Set<() => void>();

  function send(event: EntryEvent, io?: EntryIO, write?: EntryWrite): boolean {
    const next = decideEntry(state, event);
    const changed = next.state !== state;
    state = next.state;
    let written = false;
    for (const command of next.commands) {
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
    return (work.kind === 'view' || work.kind === 'guard') && work.intent === intent;
  }

  return {
    get: () => state,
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

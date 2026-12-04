import { originPosition, type OriginRecord } from './return-origin';

export type EntryMemo = { index: number; record?: OriginRecord; url?: string; selectionUrl?: string };
export type Invalidation = 'boundary' | 'scope' | 'session' | 'selection';

export function createEntryMemos() {
  const entries = new Map<string, EntryMemo>();
  function update(key: string, memo: EntryMemo) {
    if (memo.record === undefined && memo.selectionUrl === undefined) entries.delete(key);
    else entries.set(key, memo);
  }
  return {
    entries,
    read: (seg: string | null, idx: number) => entries.get(originPosition(seg, idx)),
    patch(seg: string | null, idx: number, fields: Partial<Omit<EntryMemo, 'index'>>) {
      const key = originPosition(seg, idx);
      update(key, { index: idx, ...entries.get(key), ...fields });
    },
    invalidate(reason: Invalidation, after?: number) {
      switch (reason) {
        case 'boundary':
        case 'session':
          entries.clear();
          break;
        case 'scope':
          for (const [key, memo] of entries) update(key, { ...memo, record: undefined, url: undefined });
          break;
        case 'selection':
          for (const [key, memo] of entries) {
            if (after === undefined || memo.index > after) update(key, { ...memo, selectionUrl: undefined });
          }
          break;
      }
    },
    pruneForward(writtenIndex: number) {
      // A rejected push leaves the browser's forward entries and their origin proof reachable.
      for (const [key, memo] of entries) {
        if (memo.index >= writtenIndex) update(key, { ...memo, record: undefined, url: undefined });
      }
    },
  };
}

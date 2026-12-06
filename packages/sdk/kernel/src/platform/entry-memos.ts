import { originPosition, type OriginRecord } from './return-origin';

export type OriginMemo = { record: OriginRecord; url: string; owner: object };
export type EntryMemo = { index: number; record?: OriginRecord; url?: string; owner?: object; selectionUrl?: string };
export type Invalidation = 'boundary' | 'scope' | 'selection';

export function createEntryMemos() {
  const entries = new Map<string, EntryMemo>();
  function update(key: string, memo: EntryMemo) {
    if (memo.record === undefined && memo.selectionUrl === undefined) entries.delete(key);
    else entries.set(key, memo);
  }
  return {
    entries,
    origin(seg: string | null, idx: number, at: { url: string; owner: object }): OriginRecord | undefined {
      const memo = entries.get(originPosition(seg, idx));
      return memo?.url === at.url && memo.owner === at.owner ? memo.record : undefined;
    },
    setOrigin(seg: string | null, idx: number, origin: OriginMemo | undefined) {
      const key = originPosition(seg, idx);
      update(key, { index: idx, ...entries.get(key), ...(origin ?? { record: undefined, url: undefined, owner: undefined }) });
    },
    selection: (seg: string | null, idx: number) => entries.get(originPosition(seg, idx))?.selectionUrl,
    setSelection(seg: string | null, idx: number, url: string) {
      const key = originPosition(seg, idx);
      update(key, { index: idx, ...entries.get(key), selectionUrl: url });
    },
    invalidate(reason: Invalidation | { owner: object }, after?: number) {
      if (reason === 'scope' || typeof reason === 'object') {
        for (const [key, memo] of entries) {
          if (reason === 'scope' || memo.owner === reason.owner) {
            update(key, { ...memo, record: undefined, url: undefined, owner: undefined });
          }
        }
        return;
      }
      switch (reason) {
        case 'boundary':
          entries.clear();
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
        if (memo.index >= writtenIndex) update(key, { ...memo, record: undefined, url: undefined, owner: undefined });
      }
    },
  };
}

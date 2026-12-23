import type { Pair } from '@ap/contracts';
import type { PaneScreen } from './PaneProviders';
import { originPosition, type OriginRecord } from './return-origin';

export type OriginMemo = { record: OriginRecord; url: string; owner: object };
/** A selection the undo shortcut can take back: the address it made and, in a host with tabs, where the first screen was before it. */
export type SelectionStep = { url: string; before?: SelectionOrigin };
/** `idx` and `side` tell whether one Back step gives just this; if not, undo writes it. `earlier`: the selection that was shown there. */
export type SelectionOrigin = { idx: number; url: string; hidden: Pair[]; side: readonly PaneScreen[]; earlier?: SelectionStep };
/** `sideStep`: the entry was pushed by a change of only the screens beside the first one. */
export type EntryMemo = {
  index: number; record?: OriginRecord; url?: string; owner?: object; selectionUrl?: string; selectionBefore?: SelectionOrigin; sideStep?: true;
};
export type Invalidation = 'boundary' | 'scope' | 'selection';

export function createEntryMemos() {
  const entries = new Map<string, EntryMemo>();
  function update(key: string, memo: EntryMemo) {
    if (memo.record === undefined && memo.selectionUrl === undefined && memo.sideStep === undefined) entries.delete(key);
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
    selectionStep(seg: string | null, idx: number): SelectionStep | undefined {
      const memo = entries.get(originPosition(seg, idx));
      return memo?.selectionUrl === undefined ? undefined : { url: memo.selectionUrl, before: memo.selectionBefore };
    },
    setSelection(seg: string | null, idx: number, url: string, before?: SelectionOrigin) {
      const key = originPosition(seg, idx);
      update(key, { index: idx, ...entries.get(key), selectionUrl: url, selectionBefore: before });
    },
    setSideStep(seg: string | null, idx: number, on: boolean) {
      const key = originPosition(seg, idx);
      update(key, { index: idx, ...entries.get(key), sideStep: on ? true : undefined });
    },
    /** Every step between the two positions changed only the side screens. */
    onlySideSteps(seg: string | null, a: number, b: number): boolean {
      for (let at = Math.min(a, b) + 1; at <= Math.max(a, b); at++) if (!entries.get(originPosition(seg, at))?.sideStep) return false;
      return a !== b;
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
            if (after === undefined || memo.index > after) update(key, { ...memo, selectionUrl: undefined, selectionBefore: undefined });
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

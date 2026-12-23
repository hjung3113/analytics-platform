import type { Pair } from '@ap/contracts';
import { originPosition, type OriginRecord } from './return-origin';
import type { TabStamp } from './tab-stamp';
import type { ScreenOver } from './window-stamp';

export type OriginMemo = { record: OriginRecord; url: string; owner: object };
/** A selection the undo shortcut can take back: the address it made and the step of the first screen before it. */
export type SelectionStep = { url: string; before?: SelectionOrigin };
export type SelectionOrigin = { step: string; url: string; hidden: Pair[] };
export type EntryMemo = {
  /** Where the step was made; the entries that share it come after. */
  index: number; record?: OriginRecord; url?: string; owner?: object; selectionUrl?: string; selectionBefore?: SelectionOrigin;
};
export type Invalidation = 'boundary' | 'scope' | 'selection';

/** What the Kernel remembers of the first screen's steps (`stepOf`), in memory only. */
export function createEntryMemos() {
  const entries = new Map<string, EntryMemo>();
  const stamps = new Map<string, { stamp?: TabStamp; over?: ScreenOver }>();
  function update(step: string, memo: EntryMemo) {
    if (memo.record === undefined && memo.selectionUrl === undefined) entries.delete(step);
    else entries.set(step, memo);
  }
  return {
    entries,
    /** What the entry at a position said when it was last shown, whoever its owner is; undefined for one not shown in this document. */
    stampAt: (seg: string | null, idx: number) => stamps.get(originPosition(seg, idx)),
    holdStamp(seg: string | null, idx: number, stamp: TabStamp | undefined, over?: ScreenOver) { stamps.set(originPosition(seg, idx), { stamp, over }); },
    /** The same step under the name it gets for a second entry, also where a later selection goes back to it. */
    rename(from: string, to: string) {
      const renamed = [...entries].map(([step, memo]) => [step === from ? to : step,
        memo.selectionBefore?.step === from ? { ...memo, selectionBefore: { ...memo.selectionBefore, step: to } } : memo] as const);
      entries.clear();
      for (const [step, memo] of renamed) entries.set(step, memo);
    },
    origin(step: string, at: { url: string; owner: object }): OriginRecord | undefined {
      const memo = entries.get(step);
      return memo?.url === at.url && memo.owner === at.owner ? memo.record : undefined;
    },
    setOrigin(step: string, index: number, origin: OriginMemo | undefined) {
      update(step, { index, ...entries.get(step), ...(origin ?? { record: undefined, url: undefined, owner: undefined }) });
    },
    selection(step: string): SelectionStep | undefined {
      const memo = entries.get(step);
      return memo?.selectionUrl === undefined ? undefined : { url: memo.selectionUrl, before: memo.selectionBefore };
    },
    setSelection(step: string, index: number, url: string, before?: SelectionOrigin) {
      update(step, { index, ...entries.get(step), selectionUrl: url, selectionBefore: before });
    },
    invalidate(reason: Invalidation | { owner: object }, after?: number) {
      if (reason === 'scope' || typeof reason === 'object') {
        for (const [step, memo] of entries) {
          if (reason === 'scope' || memo.owner === reason.owner) {
            update(step, { ...memo, record: undefined, url: undefined, owner: undefined });
          }
        }
        return;
      }
      switch (reason) {
        case 'boundary':
          entries.clear();
          break;
        case 'selection':
          for (const [step, memo] of entries) {
            if (after === undefined || memo.index > after) update(step, { ...memo, selectionUrl: undefined, selectionBefore: undefined });
          }
          break;
      }
    },
    pruneForward(writtenIndex: number) {
      // A rejected push leaves the browser's forward entries and their origin proof reachable.
      for (const [step, memo] of entries) {
        if (memo.index >= writtenIndex) update(step, { ...memo, record: undefined, url: undefined, owner: undefined });
      }
    },
  };
}

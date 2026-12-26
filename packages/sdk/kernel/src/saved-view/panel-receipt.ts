import type { MenuViewPanels } from '@ap/contracts';
import type { ViewSlots } from './table-slots';

export type PanelCapture = {
  readonly value: MenuViewPanels | null | undefined;
  readonly lifetime: object | undefined;
  readonly isCurrent: () => boolean;
};

/** What one overwrite or Save As sends, decided once. `source` is the only statement of whether the screen's graph is written. */
export type OutgoingPanels =
  | { readonly source: 'none' }
  | { readonly source: 'stored'; readonly graph: MenuViewPanels | null }
  | { readonly source: 'screen'; readonly graph: MenuViewPanels | null; readonly read: PanelCapture };

/** Made at the send, never changed. It exists only for `source: 'screen'`. */
export type PanelReceipt = {
  /** The very object the screen gave, not the copy that was sent. */
  readonly stored: MenuViewPanels | null;
  readonly lifetime: object | undefined;
  /** For a host without `lifetime`. */
  readonly isCurrent: () => boolean;
  readonly seq: number;
};

export type PanelAnswer = {
  readonly lifetime: object | undefined;
  readonly viewId: string;
  readonly stored: MenuViewPanels | null;
  /** The new view is opened with these panels. */
  readonly opens: boolean;
  /** Shown screen: the selected menu view, `null` for none or a condition set. Left out where nothing is shown. */
  readonly selected?: string | null;
};

// Two rules stay separate on purpose: `isNewest` orders versions of one view, while this send number orders saves of one arrangement (`lifetime`).
let sendSeq = 0;
const takenSeq = new WeakMap<object, number>();

export function receiptOf(outgoing: OutgoingPanels): PanelReceipt | null {
  if (outgoing.source !== 'screen') return null;
  sendSeq += 1;
  return {
    stored: outgoing.read.value ?? null,
    lifetime: outgoing.read.lifetime,
    isCurrent: outgoing.read.isCurrent,
    seq: sendSeq,
  };
}

export function deliverPanels(
  receipt: PanelReceipt,
  answer: Omit<PanelAnswer, 'stored' | 'lifetime'>,
  to: {
    slots: ViewSlots | undefined;
    work: ((answer: PanelAnswer) => boolean) | null;
    /** For a host without `lifetime`: main's condition, `unmoved()` or the holder is this view. */
    unmovedHost: () => boolean;
  },
): boolean {
  if (receipt.lifetime !== undefined && receipt.seq < (takenSeq.get(receipt.lifetime) ?? 0)) return false;
  const full: PanelAnswer = { ...answer, stored: receipt.stored, lifetime: receipt.lifetime };
  let taken = false;
  let threw = false;
  try {
    if (receipt.lifetime !== undefined) {
      const slotResult = to.slots ? to.slots.takeSave('panels', 'panels', full) : null;
      if (slotResult !== null) taken = slotResult;
      else if (to.work) taken = to.work(full);
    } else if (receipt.isCurrent() && to.unmovedHost()) {
      const slotResult = to.slots ? to.slots.takeSave('panels', 'panels', full) : null;
      taken = slotResult === true;
    }
  } catch (error) {
    threw = true;
    throw error;
  } finally {
    if ((taken || threw) && receipt.lifetime !== undefined) {
      takenSeq.set(receipt.lifetime, Math.max(takenSeq.get(receipt.lifetime) ?? 0, receipt.seq));
    }
  }
  return taken;
}

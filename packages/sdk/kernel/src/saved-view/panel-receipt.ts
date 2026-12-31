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
  readonly lifetime?: object | undefined;
  readonly viewId: string | null;
  readonly stored?: MenuViewPanels | null;
  /** The new view is opened with these panels. */
  readonly opens?: boolean;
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
    work: ((answer: PanelAnswer, deliver: (receive: () => boolean) => boolean) => boolean) | null;
    /** For a host without `lifetime`: main's condition, `unmoved()` or the holder is this view. */
    unmovedHost: () => boolean;
  },
): boolean {
  const { lifetime, seq } = receipt;
  const full: PanelAnswer = { ...answer, stored: receipt.stored, lifetime };
  const takeSlot = () => to.slots?.takeSave('panels', 'panels', full) ?? null;
  if (lifetime === undefined) return receipt.isCurrent() && to.unmovedHost() && takeSlot() === true;

  // A moved record may receive the answer when its pane mounts. Order it when the receiver takes it.
  const take = (receive: () => boolean | null) => {
    if (seq < (takenSeq.get(lifetime) ?? 0)) return false;
    let taken: boolean | null = true;
    try {
      taken = receive();
      return taken;
    } finally {
      if (taken) takenSeq.set(lifetime, Math.max(takenSeq.get(lifetime) ?? 0, seq));
    }
  };
  return take(takeSlot) ?? to.work?.(full, receive => take(receive) === true) ?? false;
}

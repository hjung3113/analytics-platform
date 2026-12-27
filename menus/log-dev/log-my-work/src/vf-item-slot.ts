import type { ReactNode, RefObject } from 'react';

/**
 * The VF 검토 항목 detail that the queue opens in place (#3809, ADR-0128). The app injects it at startup (`apps/platform-web/src/main.tsx`);
 * the body lives in menu-log-models, and the menus never import each other. The props are structural and identical in
 * menu-log-cross and menu-log-my-work, so one injected component fits both slots without a type from either package.
 * The queue mounts the view for the page's whole lifetime and passes `selection: null` while no drawer is open, so the
 * write owner inside the view survives close and reopen. Unset (a host that wires nothing) → the queue keeps its Round links.
 */
export type VfItemSelection = { projectId: string; roundId: string; requestId: string; attemptId: string; itemId: string };
export type VfItemViewProps = {
  /** null = no drawer; the view stays mounted. */
  selection: VfItemSelection | null;
  /** The user closed the drawer. */
  onClose: () => void;
  /** A decision was saved; the queue re-reads its list. */
  onDecided: () => void;
  returnFocusRef: RefObject<HTMLElement | null>;
  /** The view fills it while it is mounted: a typed reason asks before `next` replaces the held item, else `proceed` runs at once. */
  leaveRef?: RefObject<((next: VfItemSelection, proceed: () => void) => void) | null>;
};
export type VfItemViewComponent = (props: VfItemViewProps) => ReactNode;

let injected: VfItemViewComponent | null = null;
export function setVfItemView(view: VfItemViewComponent | null): void { injected = view; }
export function vfItemView(): VfItemViewComponent | null { return injected; }

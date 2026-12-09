import { lazy, Suspense, useState, type RefObject } from 'react';

export type VfItemSelection = { projectId: string; roundId: string; requestId: string; attemptId: string; itemId: string };
export type VfItemViewProps = {
  selection: VfItemSelection | null;
  onClose: () => void;
  onDecided: () => void;
  returnFocusRef: RefObject<HTMLElement | null>;
};

const VfItemViewBody = lazy(() => import('./VfItemViewBody'));

/** ADR-0128: load on the first open, then keep the write owner mounted when the drawer closes. */
export function VfItemView(props: VfItemViewProps) {
  const [opened, setOpened] = useState(false);
  if (props.selection && !opened) setOpened(true);
  if (!opened) return null;
  return <Suspense fallback={null}><VfItemViewBody {...props} /></Suspense>;
}

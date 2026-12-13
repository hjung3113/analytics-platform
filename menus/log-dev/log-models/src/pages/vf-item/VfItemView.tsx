import { lazy, Suspense, useState, type ReactNode, type RefObject } from 'react';
import type { VfBlock } from '@ap/feature-screens/operator-screens/log-lifecycle';

export type VfItemSelection = { projectId: string; roundId: string; requestId: string; attemptId: string; itemId: string };
export type VfItemViewProps = {
  selection: VfItemSelection | null;
  onClose: () => void;
  returnFocusRef: RefObject<HTMLElement | null>;
  onDecisionRefused?: () => void;
  onPreviewWithdraw?: (target: VfItemSelection, reason: VfBlock) => void;
};
export type VfItemViewComponent = (props: VfItemViewProps) => ReactNode;

const VfItemViewBody = lazy(() => import('./VfItemViewBody'));

/** ADR-0128: load on the first open, then keep the write owner mounted when the drawer closes. */
export function VfItemView(props: VfItemViewProps) {
  const [opened, setOpened] = useState(false);
  if (props.selection && !opened) setOpened(true);
  if (!opened) return null;
  return <Suspense fallback={null}><VfItemViewBody {...props} /></Suspense>;
}

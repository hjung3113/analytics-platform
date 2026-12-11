import type { ReactNode, RefObject } from 'react';
import type { Presentation } from './contracts';

export function EvidenceExcerptDrawer({ ui, title, subtitle, returnFocusRef, onClose, children }: {
  ui: Presentation; title: ReactNode; subtitle?: ReactNode; returnFocusRef?: RefObject<HTMLElement | null>;
  onClose(): void; children: ReactNode;
}) {
  return ui.drawer({ title, subtitle, ...(returnFocusRef ? { returnFocusRef } : {}), requestClose: onClose, body: children });
}

export function EvidenceExcerptText({ children }: { children: ReactNode }) {
  return <pre className="whitespace-pre-wrap break-all text-xs">{children}</pre>;
}

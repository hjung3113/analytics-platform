import type { ReactNode, RefObject } from 'react';
import type { Presentation } from './contracts';
import type { SubjectHandle } from './readAdmission';

export function EvidenceExcerptDrawer({ ui, subject, title, subtitle, returnFocusRef, onClose, children }: {
  ui: Presentation; subject: SubjectHandle<unknown>; title: ReactNode; subtitle?: ReactNode; returnFocusRef?: RefObject<HTMLElement | null>;
  onClose(): void; children: ReactNode;
}) {
  return ui.drawer({ subject, fallbackTitle: title, title, subtitle, ...(returnFocusRef ? { returnFocusRef } : {}), requestClose: onClose, body: children });
}

export function EvidenceExcerptText({ children }: { children: ReactNode }) {
  return <pre className="whitespace-pre-wrap break-all text-xs">{children}</pre>;
}

import type { ReactNode } from 'react';

/** Keeps the frame `index.html` painted first behind the waiting screen, so a slow start changes only the text. */
export function StartupFrame({ children }: { children: ReactNode }) {
  return <>
    <div aria-hidden className="fixed inset-0 -z-10 flex bg-surface-canvas">
      <div className="w-(--rail-width) border-r border-border-chrome bg-surface-sidebar" />
      <div className="h-(--topbar-height) flex-1 border-b border-border-chrome" />
    </div>
    {children}
  </>;
}

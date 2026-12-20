import type { ReactNode, RefObject } from 'react';

/** The lazy renderer's commit boundary can be observed by the SDK test entry. */
export function DockSurface({ children }: {
  children: ReactNode;
  root: RefObject<HTMLElement | null>;
  surface: RefObject<HTMLElement | null>;
}) {
  return children;
}

import * as React from 'react';
import { useFocusHandOver } from '../../../../components/useFocusHandOver';

/** Draws no box of its own. Hands the focus to the panel frame when its content goes away with it. */
export function PanelContent({ children }: { children: React.ReactNode }): React.ReactElement {
  const ref = React.useRef<HTMLDivElement>(null);
  useFocusHandOver(ref);
  return <div ref={ref} className="contents">{children}</div>;
}

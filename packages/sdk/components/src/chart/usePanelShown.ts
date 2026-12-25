import { useContext, useState } from 'react';
import { WorkspacePanelVisibleContext } from '../workspace/panelContext';

/** Whether the pane of this chart is shown, or has been: until then its engine draws nothing, and its option would measure text for no one. */
export function usePanelShown(): boolean {
  const visible = useContext(WorkspacePanelVisibleContext);
  const [shown, setShown] = useState(visible);
  if (visible && !shown) setShown(true);
  return visible || shown;
}

const sameFields = <T extends object>(a: T, b: T) => (Object.keys(b) as (keyof T)[]).every(key => Object.is(a[key], b[key]));
/**
 * What a text is fitted to, while the panel is on screen: a hidden one keeps what it had, so nothing is measured for no one, and it is fitted again
 * only where it comes back with another size, font or text. Undefined before the panel was ever shown.
 */
export function useShownInputs<T extends object>(inputs: T): T | undefined {
  const visible = useContext(WorkspacePanelVisibleContext);
  const [held, setHeld] = useState(visible ? inputs : undefined);
  if (visible && !(held && sameFields(held, inputs))) setHeld(inputs);
  return held;
}

import { useContext, useState } from 'react';
import { WorkspacePanelVisibleContext } from '../workspace/panelContext';

/** Whether the pane of this chart is shown, or has been: until then its engine draws nothing, and its option would measure text for no one. */
export function usePanelShown(): boolean {
  const visible = useContext(WorkspacePanelVisibleContext);
  const [shown, setShown] = useState(visible);
  if (visible && !shown) setShown(true);
  return visible || shown;
}

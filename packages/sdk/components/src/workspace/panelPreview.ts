import { createContext, useContext } from 'react';

export const PanelPreviewContext = createContext(false);

/** True inside a live panel preview. Read the active conditions and omit writes and interactive chrome. */
export function usePanelPreview(): boolean {
  return useContext(PanelPreviewContext);
}

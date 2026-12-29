/** The SDK test entry substitutes a driver at the renderer boundary. */
export function attachSashProbe(
  _root: HTMLElement,
  _setWidth: (panelId: string, width: number) => void,
): (() => void) | undefined {
  return undefined;
}

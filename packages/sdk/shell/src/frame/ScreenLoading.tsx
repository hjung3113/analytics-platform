import { LoadingBlock, Panel } from '@ap/components';

/**
 * The shell's whole-screen loading placeholder: a lazy screen, the maximized board's chunk and a share link being opened (#3297).
 * The skeleton sits on a card surface, never on the bare canvas: the canvas and the skeleton use the same colour (`surface-canvas` =
 * `surface-blocked`), so a skeleton drawn straight on the canvas is invisible and the screen looks blank (06 §19 keeps loading distinct).
 */
export function ScreenLoading() {
  return <div className="p-5"><Panel><LoadingBlock rows={6} height={320} /></Panel></div>;
}

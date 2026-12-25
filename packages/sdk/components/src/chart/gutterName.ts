/**
 * The tooltip of a shortened name in the gutter of a canvas chart. The canvas under the names takes every pointer event, for the wheel and the drag, so it
 * carries the name of the row the pointer is on. `drawn` is what stands there.
 */
export function showGutterName(canvas: HTMLCanvasElement, name: string | undefined, drawn: string | undefined): void {
  const title = name !== undefined && drawn !== name ? name : '';
  if (canvas.title !== title) canvas.title = title;
}

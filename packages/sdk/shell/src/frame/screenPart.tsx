import { lazy, Suspense, type ComponentType } from 'react';
import { ShellBoundary } from './ShellBoundary';
import { ScreenLoading } from './ScreenLoading';

/**
 * A shell part only some screens draw, in its own chunk (#4380). While it loads the screen's placeholder keeps its place; a failed download
 * shows the shell's retry line there. The wrapper is one component identity, so what the mounted part holds survives every re-render.
 *
 * `eager` starts the download with the start file, so a part the opened screen draws arrives beside that screen's own chunk and the open
 * gains no round trip. A part a person's action brings (a review) downloads when first drawn.
 */
export function screenPart<P extends object>(load: () => Promise<{ default: ComponentType<P> }>, { eager = false }: { eager?: boolean } = {}): ComponentType<P> {
  const Part = lazy(load);
  // A download made ahead of need reports nothing: the part that needs the chunk loads it again and reports its own failure.
  if (eager) void load().catch(() => {});
  return function ScreenPart(props: P) {
    return <ShellBoundary><Suspense fallback={<ScreenLoading />}><Part {...props} /></Suspense></ShellBoundary>;
  };
}

import { lazy, Suspense, type ComponentType } from 'react';
import { ShellBoundary } from './ShellBoundary';
import { ScreenLoading } from './ScreenLoading';

/**
 * A shell part only some screens draw, in its own chunk (#4380). While it loads the screen's placeholder keeps its place; a failed download
 * shows the shell's retry line there. The wrapper is one component identity, so what the mounted part holds survives every re-render.
 */
export function screenPart<P extends object>(load: () => Promise<{ default: ComponentType<P> }>): ComponentType<P> {
  const Part = lazy(load);
  return function ScreenPart(props: P) {
    return <ShellBoundary><Suspense fallback={<ScreenLoading />}><Part {...props} /></Suspense></ShellBoundary>;
  };
}

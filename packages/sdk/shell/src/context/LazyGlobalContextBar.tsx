import { lazy, type ComponentProps } from 'react';
import type { GlobalContextBar as ContextBar } from './GlobalContextBar';
import { ShellBoundary } from '../frame/ShellBoundary';

// The condition bar, saved views, share and the target picker load in their own chunk (#4380). The download starts with the start file, so
// the bar arrives beside the first screen. A failed download raises nothing here: a screen that needs the bar loads it again and reports it.
const load = (): Promise<{ default: typeof ContextBar }> => import('./GlobalContextBar').then(module => ({ default: module.GlobalContextBar }));
void load().catch(() => {});
const Bar = lazy(load);

/**
 * One component identity for the page's lifetime: once loaded it never remounts, so a held condition draft survives. It has no placeholder of
 * its own: until the bar is here the screen that draws it waits under the screen's placeholder, so the bar never pushes a drawn page down.
 */
export function GlobalContextBar(props: ComponentProps<typeof ContextBar>) {
  return <ShellBoundary><Bar {...props} /></ShellBoundary>;
}

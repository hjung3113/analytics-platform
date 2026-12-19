import { lazy, type ReactNode } from 'react';
import { useHostPlatform } from '@ap/kernel/host';
import { contextBarVisible } from './contextBarVisible';
import { ShellBoundary } from '../frame/ShellBoundary';

/** The condition bar, saved views, share and the target picker load in their own chunk (#4380), which the Host starts beside the first screen (`../frame/startDownloads`). */
export const loadContextBar = () => import('./GlobalContextBar');
const Bar = lazy(() => loadContextBar().then(module => ({ default: module.GlobalContextBar })));

/**
 * One component identity for the page's lifetime: once loaded it never remounts on a re-render, so a held condition draft survives. It has no
 * placeholder of its own: until the bar is here the screen that draws it waits under the screen's placeholder, so the bar never pushes a drawn
 * page down. A screen whose bar would be empty never asks for the chunk, so it neither waits for it nor shows its failure.
 */
export function GlobalContextBar({ label, whenEmpty = null }: {
  /** Board only: names the bar after its pane (visible text and region name). */
  label?: { visible: string; region: string };
  /** Board only: drawn where the bar would collapse to nothing, so the row keeps its height. */
  whenEmpty?: ReactNode;
} = {}) {
  const { route } = useHostPlatform();
  if (!route || (route.menu.query?.mode !== 'apply' && !contextBarVisible(route.menu.context))) return <>{whenEmpty}</>;
  return <ShellBoundary><Bar label={label} whenEmpty={whenEmpty} /></ShellBoundary>;
}

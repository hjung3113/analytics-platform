import { lazy, useState, type ComponentProps, type ReactNode } from 'react';
import { createScreenModule, useHostPlatformSelector } from '@ap/kernel/host';
import type { MenuEntry } from '@ap/kernel';
import { contextBarVisible } from './contextBarVisible';
import { ShellBoundary } from '../frame/ShellBoundary';

export const contextBarModule = createScreenModule(() => import('./GlobalContextBar'));
export const loadContextBar = () => contextBarModule.load(true);

// A legacy outlet or a host drawing the bar independently may still use a Suspense boundary for its whole screen.
const LegacyBar = lazy(async () => {
  const snapshot = contextBarModule.status();
  if (snapshot.status === 'ready') return { default: snapshot.value.GlobalContextBar };
  if (snapshot.status === 'failed') throw snapshot.error;
  try {
    return { default: (await contextBarModule.load()).GlobalContextBar };
  } catch (error) {
    if (contextBarModule.status().status === 'idle') return { default: (await contextBarModule.load()).GlobalContextBar };
    throw error;
  }
});

export function menuUsesContextBar(menu: MenuEntry): boolean {
  return menu.query?.mode === 'apply' || contextBarVisible(menu.context);
}

/** The managed outlet waits for this slot before mounting the page, so the bar and body arrive together. */
export function GlobalContextBar({ label, whenEmpty = null }: {
  /** Board only: names the bar after its pane (visible text and region name). */
  label?: { visible: string; region: string };
  /** Board only: drawn where the bar would collapse to nothing, so the row keeps its height. */
  whenEmpty?: ReactNode;
} = {}) {
  const route = useHostPlatformSelector(platform => platform.route);
  if (!route || !menuUsesContextBar(route.menu)) return <>{whenEmpty}</>;
  return <ShellBoundary><VisibleBar label={label} whenEmpty={whenEmpty} /></ShellBoundary>;
}

function VisibleBar(props: ComponentProps<typeof GlobalContextBar>) {
  // A mounted legacy bar keeps the same component type even after its import resolves.
  const [Bar] = useState(() => {
    const snapshot = contextBarModule.status();
    if (snapshot.status === 'failed') throw snapshot.error;
    return snapshot.status === 'ready' ? snapshot.value.GlobalContextBar : LegacyBar;
  });
  return <Bar {...props} />;
}

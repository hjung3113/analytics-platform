import { lazy, useLayoutEffect, useSyncExternalStore, type ComponentType, type LazyExoticComponent } from 'react';
import type { MenuEntry, PageProps } from '../registry/registry';

type Snapshot<T> =
  | { status: 'idle' | 'loading' }
  | { status: 'ready'; value: T }
  | { status: 'failed'; error: unknown };

const idle = { status: 'idle' } as const;
const loading = { status: 'loading' } as const;
const idleSnapshot = () => idle;
const noSubscription = () => () => {};

/** The import and its current result belong to the declaration, never to an address or a mounted outlet. */
export function createScreenModule<T>(importModule: () => Promise<T>) {
  let snapshot: Snapshot<T> = idle;
  let pending: Promise<T> | undefined;
  const listeners = new Set<() => void>();
  const publish = (next: Snapshot<T>) => {
    snapshot = next;
    listeners.forEach(listener => listener());
  };
  const load = (ahead = false): Promise<T> => {
    if (pending !== undefined) return pending;
    // Give sync throws the same settlement path as import rejection. Publish before invoking the loader.
    const attempt = Promise.resolve().then(importModule);
    pending = attempt;
    publish(loading);
    void attempt.then(
      value => { publish({ status: 'ready', value }); },
      (error: unknown) => {
        if (ahead) pending = undefined;
        publish(ahead ? idle : { status: 'failed', error });
      },
    );
    return attempt;
  };
  return {
    status: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    load,
    clearFailure() {
      if (snapshot.status !== 'failed') return;
      pending = undefined;
      publish(idle);
    },
  };
}

export type ScreenModule<T> = ReturnType<typeof createScreenModule<T>>;

export function useScreenModule<T>(module: ScreenModule<T> | undefined) {
  const snapshot = useSyncExternalStore(module?.subscribe ?? noSubscription, module?.status ?? idleSnapshot, idleSnapshot);
  const needsLoad = snapshot.status === 'idle';
  useLayoutEffect(() => { if (needsLoad) module?.load(); }, [module, needsLoad]);
  return snapshot;
}

type Page = { default: ComponentType<PageProps> };
const screens = new WeakMap<NonNullable<MenuEntry['component']>, { module: ScreenModule<Page>; url?: string }>();

/**
 * Declares a dynamic menu component whose code the Host and the outlet can share.
 * The optional build-emitted URL lets Host startup fetch it before the permission check, without evaluating it.
 */
export function screenModule(importModule: () => Promise<Page>, preloadUrl?: string): LazyExoticComponent<ComponentType<PageProps>> {
  const module = createScreenModule(importModule);
  const component = lazy(() => module.load());
  screens.set(component, { module, ...(preloadUrl === undefined ? {} : { url: preloadUrl }) });
  return component;
}

export function screenModuleFor(menu: MenuEntry | null | undefined) {
  return menu?.component === undefined ? undefined : screens.get(menu.component)?.module;
}

/** modulepreload warms the browser's module map without running the screen. */
export function preloadScreenFile(menu: MenuEntry | null | undefined, document: Document): void {
  const url = menu?.component === undefined ? undefined : screens.get(menu.component)?.url;
  if (url === undefined) return;
  const link = document.createElement('link');
  link.rel = 'modulepreload';
  link.crossOrigin = '';
  link.href = url;
  document.head.append(link);
}

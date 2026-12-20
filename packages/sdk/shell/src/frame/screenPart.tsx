import type { ComponentType, ReactNode } from 'react';
import { createScreenModule, useScreenModule } from '@ap/kernel/host';

import { ScreenPartImportError, ShellBoundary } from './ShellBoundary';
import { ScreenLoading } from './ScreenLoading';

type ScreenModule<T> = ReturnType<typeof createScreenModule<T>>;

export function ScreenPartBody<T>({ module, pending, children }: {
  module: ScreenModule<T>;
  pending: ReactNode;
  children: (value: T) => ReactNode;
}) {
  const snapshot = useScreenModule(module);
  if (snapshot.status === 'failed') throw new ScreenPartImportError(snapshot.error);
  return snapshot.status === 'ready' ? children(snapshot.value) : pending;
}

export function screenPartFromModule<T, P extends object>(module: ScreenModule<T>, select: (value: T) => ComponentType<P>): ComponentType<P> {
  return function ScreenPart(props: P) {
    return <ShellBoundary><ScreenPartBody module={module} pending={<ScreenLoading />}>{value => {
      const Part = select(value);
      return <Part {...props} />;
    }}</ScreenPartBody></ShellBoundary>;
  };
}

/** A part in its own chunk. Its component identity stays fixed across updates. */
export function screenPart<P extends object>(load: () => Promise<{ default: ComponentType<P> }>): ComponentType<P> {
  return screenPartFromModule(createScreenModule(load), value => value.default);
}

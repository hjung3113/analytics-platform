import { lazy, Suspense, useLayoutEffect, useMemo, useState, type ComponentProps } from 'react';
import type { HomeTodoSlot, HomeTodoSource } from '@ap/kernel';
import { HomeTodoLoadingCard } from '@ap/feature-screens/global-screens/core';
import { useFeatureSession } from './feature/session';

// The page (and with it the feature panel and its data hooks) loads only once the feature session is ready, so none of it is in the main chunk.
const HomeTodo = lazy(() => import('./pages/HomeTodo'));
const LOADING: readonly HomeTodoSource[] = [{ id: 'feature-session', rows: [], reads: [{ id: 'feature-session', state: 'reading' }] }];
const RETIRED: readonly HomeTodoSource[] = [{ id: 'feature-session', rows: [], reads: [{ id: 'feature-session', state: 'refused' }] }];

function PublishSources({
  sources,
  onSources,
}: {
  sources: readonly HomeTodoSource[];
  onSources: (sources: readonly HomeTodoSource[]) => void;
}) {
  useLayoutEffect(() => {
    onSources(sources);
  }, [onSources, sources]);
  return null;
}

/** Keeps the composed panel at the same tree position across pending, Suspense and ready transitions. */
function ComposedTodo({ render }: { render: NonNullable<ComponentProps<HomeTodoSlot['Todo']>['render']> }) {
  const session = useFeatureSession();
  const [featureSources, setFeatureSources] = useState<readonly HomeTodoSource[] | null>(null);
  const bridge = useMemo(
    () => (
      <Suspense fallback={null}>
        <HomeTodo render={sources => <PublishSources sources={sources} onSources={setFeatureSources} />} />
      </Suspense>
    ),
    [],
  );
  const currentSources: readonly HomeTodoSource[] =
    session.status === 'no-api'
      ? []
      : session.status === 'retired'
        ? RETIRED
        : session.status === 'ready' && featureSources !== null
          ? featureSources
          : LOADING;
  return <>
    {render(currentSources)}
    {session.status === 'ready' && bridge}
  </>;
}

/**
 * Only a ready feature session mounts the page (ADR-0070 decisions 5 and 8).
 * In a composed list, an unresolved or retired session still accounts for the missing feature results.
 */
function Todo({ render }: ComponentProps<HomeTodoSlot['Todo']>) {
  const session = useFeatureSession();
  if (render) return <ComposedTodo render={render} />;
  if (session.status !== 'ready') return null;
  return <Suspense fallback={<HomeTodoLoadingCard />}>
    <HomeTodo />
  </Suspense>;
}

/** The home `내 할 일` section (ADR-0070 decision 8, #657). Only `apps/platform-web/src/main.tsx` imports this. */
export const homeTodoSlot: HomeTodoSlot = { Todo };

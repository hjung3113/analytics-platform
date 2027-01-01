import { lazy, Suspense, type ComponentProps } from 'react';
import type { HomeTodoSlot } from '@ap/kernel';
import { HomeTodoLoadingCard } from '@ap/feature-screens/global-screens/core';
import { useFeatureSession } from './feature/session';

// The page (and with it the feature panel and its data hooks) loads only once the feature session is ready, so none of it is in the main chunk.
const HomeTodo = lazy(() => import('./pages/HomeTodo'));

/**
 * Only a ready feature session mounts the page (ADR-0070 decisions 5 and 8).
 * In a composed list, an unresolved or retired session still accounts for the missing feature results.
 */
function Todo({ render }: ComponentProps<HomeTodoSlot['Todo']>) {
  const session = useFeatureSession();
  const loading = [{ id: 'feature-session', rows: [], state: 'loading' as const }];
  if (session.status === 'no-api') return render?.([]) ?? null;
  if (session.status === 'pending') return render?.(loading) ?? null;
  if (session.status === 'retired') return render?.([{ id: 'feature-session', rows: [], state: 'refused' as const }]) ?? null;
  return <Suspense fallback={render ? render(loading) : <HomeTodoLoadingCard />}>
    <HomeTodo {...(render ? { render } : {})} />
  </Suspense>;
}

/** The home `내 할 일` section (ADR-0070 decision 8, #657). Only `apps/platform-web/src/main.tsx` imports this. */
export const homeTodoSlot: HomeTodoSlot = { Todo };

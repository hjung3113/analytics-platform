import { lazy, Suspense } from 'react';
import { useI18n, type HomeTodoSlot } from '@ap/kernel';
import { SkeletonRows } from '@ap/ui';
import { useFeatureSession } from './feature/session';

// The page (and with it the feature panel and its data hooks) loads only once the feature session is ready, so none of it is in the main chunk.
const HomeTodo = lazy(() => import('./pages/HomeTodo'));

function HomeTodoLoading() {
  const { lang } = useI18n();
  const title = lang === 'ko' ? '내 할 일' : 'My work';
  const loading = lang === 'ko' ? '내 할 일 불러오는 중' : 'Loading my work';
  return (
    <section
      aria-label={loading}
      aria-busy="true"
      className="rounded-lg border border-border-subtle bg-surface-card elevation-panel p-4"
      data-testid="home-todo"
    >
      <h2 className="mb-3 text-base font-semibold text-text-primary">{title}</h2>
      <div className="space-y-2" data-testid="home-todo-loading">
        <SkeletonRows count={2} size="compact" />
      </div>
    </section>
  );
}

/**
 * Renders nothing unless the feature session is `ready`: on mock, while pending and after the session is lost the home shows no `내 할 일` and no `실서버 필요`,
 * and the page chunk is never requested (ADR-0070 decision 5, 8). The gate unmounts the page in the same commit the session leaves `ready`.
 */
function Todo() {
  const session = useFeatureSession();
  if (session.status !== 'ready') return null;
  return <Suspense fallback={<HomeTodoLoading />}><HomeTodo /></Suspense>;
}

/** The home `내 할 일` section (ADR-0070 decision 8, #657). Only `apps/platform-web/src/main.tsx` imports this. */
export const homeTodoSlot: HomeTodoSlot = { Todo };

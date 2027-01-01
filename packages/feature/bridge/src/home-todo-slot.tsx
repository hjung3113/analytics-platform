import { lazy, Suspense, useLayoutEffect } from 'react';
import { useI18n, type HomeTodoSlot, type HomeTodoState } from '@ap/kernel';
import { useFeatureSession } from './feature/session';

// The page (and with it the feature panel and its data hooks) loads only once the feature session is ready, so none of it is in the main chunk.
const HomeTodo = lazy(() => import('./pages/HomeTodo'));

function Todo({ onState }: { onState: (state: HomeTodoState) => void }) {
  const { lang } = useI18n();
  const session = useFeatureSession();
  const sessionEpoch = session.status === 'ready' ? session.epoch : null;
  const reported: HomeTodoState =
    session.status === 'no-api'
      ? 'none'
      : session.status === 'retired'
        ? 'shown'
        : 'reading';

  useLayoutEffect(() => {
    onState(reported);
  }, [onState, reported, sessionEpoch]);

  if (session.status === 'retired') {
    return (
      <p className="px-4 py-3 text-sm text-text-secondary">
        {lang === 'en' ? 'You don’t have access to some task lists.' : '일부 할 일 목록을 볼 권한이 없습니다.'}
      </p>
    );
  }
  if (session.status !== 'ready') return null;
  return (
    <Suspense fallback={null}>
      <HomeTodo key={session.epoch} onState={onState} />
    </Suspense>
  );
}

/** The home `내 할 일` section (ADR-0070 decision 8, #657). Only `apps/platform-web/src/main.tsx` imports this. */
export const homeTodoSlot: HomeTodoSlot = {
  sources: [{ id: 'features', Todo }],
};

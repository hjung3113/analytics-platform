import { lazy, Suspense, useLayoutEffect } from 'react';
import { useI18n, type HomeTodoSlot, type HomeTodoState } from '@ap/kernel';
import { useFeatureSession } from './feature/session';

// The page (and with it the feature panel and its data hooks) loads only once the feature session is ready, so none of it is in the main chunk.
const HomeTodo = lazy(() => import('./pages/HomeTodo'));

type OnState = (state: HomeTodoState) => void;

/** Says the word for what this branch draws. The page says its own, so no outer word can land after it. */
function Say({ state, onState }: { state: HomeTodoState; onState: OnState }) {
  useLayoutEffect(() => { onState(state); }, [onState, state]);
  return null;
}

function Todo({ onState }: { onState: OnState }) {
  const { lang } = useI18n();
  const session = useFeatureSession();
  const reading = <Say state="reading" onState={onState} />;
  if (session.status === 'no-api') return <Say state="none" onState={onState} />;
  if (session.status === 'retired') {
    return <>
      <Say state="shown" onState={onState} />
      <p className="px-4 py-3 text-sm text-text-secondary">
        {lang === 'en' ? 'You don’t have access to some task lists.' : '일부 할 일 목록을 볼 권한이 없습니다.'}
      </p>
    </>;
  }
  if (session.status !== 'ready') return reading;
  return <Suspense fallback={reading}><HomeTodo key={session.epoch} onState={onState} /></Suspense>;
}

/** The home `내 할 일` section (ADR-0070 decision 8, #657). Only `apps/platform-web/src/main.tsx` imports this. */
export const homeTodoSlot: HomeTodoSlot = {
  sources: [{ id: 'features', Todo }],
};

import { formatText, PlatformLink, useI18n, useMessages, usePlatform } from '@ap/kernel';
import { findLesson } from '../content/curriculum';
import { MENU_IDS } from '../menu-ids';
import { MESSAGES } from '../messages';
import { ScreenSkeleton } from './ScreenSkeleton';

/** 강의 상세 skeleton (ROO-146): resolves `:lessonId` and shows the title. Body, exercises and progress come with ROO-147. */
export default function LessonDetailScreen() {
  const { lang } = useI18n();
  const m = useMessages(MESSAGES);
  const { route, linkTo } = usePlatform();
  const lesson = findLesson(route?.params.lessonId);
  return <ScreenSkeleton screen="lesson">
    {lesson === undefined
      ? <p className="text-sm text-text-secondary">{m('lessonMissing')}</p>
      : <h2 className="text-sm font-medium">{lesson.number}. {formatText(lesson.title, lang)}{lesson.status === 'outline' && <span className="t-caption text-text-muted"> · {m('lessonOutline')}</span>}</h2>}
    <PlatformLink className="text-sm text-accent-primary hover:underline" href={linkTo(MENU_IDS.lessons)}>{m('backToList')}</PlatformLink>
  </ScreenSkeleton>;
}

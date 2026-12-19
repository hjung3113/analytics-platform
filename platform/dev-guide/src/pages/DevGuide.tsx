import { formatText, PlatformLink, useI18n, useMessages, usePlatform } from '@ap/kernel';
import { LESSONS, PARTS } from '../content/curriculum';
import { MENU_IDS } from '../menu-ids';
import { MESSAGES } from '../messages';
import { ScreenSkeleton } from './ScreenSkeleton';

// The Screen suffix keeps the component name clear of the imports above (review F5).
/** 강의 목록 skeleton (ROO-146): the 16 lesson titles by part, each linking to its detail. Progress and layout come with ROO-147. */
export default function DevGuideScreen() {
  const { lang } = useI18n();
  const m = useMessages(MESSAGES);
  const { linkTo } = usePlatform();
  return <ScreenSkeleton screen="lessons">
    <p className="t-caption text-text-muted">{m('lessonCount', { count: LESSONS.length })}</p>
    {PARTS.map(part => <section key={part.id} data-part={part.id} className="space-y-2">
      <h2 className="t-caption font-medium text-text-secondary">{formatText(part.title, lang)}</h2>
      <ol className="space-y-1">
        {LESSONS.filter(lesson => lesson.part === part.id).map(lesson => <li key={lesson.id}>
          <PlatformLink className="text-sm text-accent-primary hover:underline" href={linkTo(MENU_IDS.lesson, { params: { lessonId: lesson.id } })}>
            {lesson.number}. {formatText(lesson.title, lang)}
          </PlatformLink>
        </li>)}
      </ol>
    </section>)}
  </ScreenSkeleton>;
}

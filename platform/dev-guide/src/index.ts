/**
 * @ap/menu-dev-guide — 개발자 교육 group (ROO-146). Seven screens: the lesson list and detail (ROO-147), setup checklist (ROO-148),
 * repository map (ROO-149), pattern cards (ROO-150), find by symptom (ROO-151) and glossary (ROO-152). Content is static data in
 * `src/content/`, so no screen declares an endpoint. Every signed-in user sees the group (`platform:view`, ROO-146 default).
 * Ids and paths stay string literals: gen:menu reads them from this file. `src/menu-ids.ts` repeats the ids for the pages' links
 * and the manifest test keeps the two equal. Labels are literals too, so the message table in `src/messages.ts` loads only with a
 * screen (start-chunk rule #4380); the manifest test keeps them equal to `SCREENS`.
 */
import { lazy } from 'react';
import { BookOpenCheck, FolderTree, GraduationCap, ListChecks, Puzzle, Search, Stethoscope } from 'lucide-react';
import { NO_FEATURES, contextCapabilities, groupId } from '@ap/contracts';
import type { PlatformMenuEntry } from '@ap/kernel';

const GROUP = groupId('devGuide');

export const manifests: PlatformMenuEntry[] = [
  {
    id: 'dev-guide', primary: true, group: GROUP, label: { ko: '강의 목록', en: 'Lessons' }, description: { ko: '4부 16강 · 진도', en: '4 parts, 16 lessons · Progress' },
    path: '/dev-guide', icon: GraduationCap, permission: 'platform:view',
    requiresScope: false, context: contextCapabilities(), pageType: 'catalog', features: NO_FEATURES, pageKeys: [],
    component: lazy(() => import('./pages/DevGuide')),
  },
  {
    id: 'dev-guide-lesson', parent: 'dev-guide', navHidden: true, group: GROUP, label: { ko: '강의 상세', en: 'Lesson' }, description: { ko: '학습 목표 · 읽을 것 · 실습 · 확인 질문', en: 'Goals · Reading · Exercises · Check questions' },
    path: '/dev-guide/lessons/:lessonId', icon: BookOpenCheck, permission: 'platform:view',
    requiresScope: false, context: contextCapabilities(), pageType: 'catalog', features: NO_FEATURES, pageKeys: [],
    component: lazy(() => import('./pages/LessonDetail')),
  },
  {
    id: 'dev-guide-setup', group: GROUP, label: { ko: '세팅 체크리스트', en: 'Setup checklist' }, description: { ko: '저장소 안 개발 · 시작 키트', en: 'In-repo development · Start kit' },
    path: '/dev-guide/setup', icon: ListChecks, permission: 'platform:view',
    requiresScope: false, context: contextCapabilities(), pageType: 'catalog', features: NO_FEATURES, pageKeys: [],
    component: lazy(() => import('./pages/SetupChecklist')),
  },
  {
    id: 'dev-guide-repo-map', group: GROUP, label: { ko: '저장소 지도', en: 'Repository map' }, description: { ko: '최상위 폴더 · 패키지 · 폴더 지침', en: 'Top-level folders · Packages · Folder guides' },
    path: '/dev-guide/repo-map', icon: FolderTree, permission: 'platform:view',
    requiresScope: false, context: contextCapabilities(), pageType: 'catalog', features: NO_FEATURES, pageKeys: [],
    component: lazy(() => import('./pages/RepoMap')),
  },
  {
    id: 'dev-guide-patterns', group: GROUP, label: { ko: '패턴 카드', en: 'Pattern cards' }, description: { ko: '자주 쓰는 코드 모양 · 실제 예', en: 'Recurring code shapes · Real examples' },
    path: '/dev-guide/patterns', icon: Puzzle, permission: 'platform:view',
    requiresScope: false, context: contextCapabilities(), pageType: 'catalog', features: NO_FEATURES, pageKeys: [],
    component: lazy(() => import('./pages/PatternCards')),
  },
  {
    id: 'dev-guide-symptoms', group: GROUP, label: { ko: '증상별 찾기', en: 'Find by symptom' }, description: { ko: '증상 → 볼 파일 · 확인 명령', en: 'Symptom → Files to read · Commands to run' },
    path: '/dev-guide/symptoms', icon: Stethoscope, permission: 'platform:view',
    requiresScope: false, context: contextCapabilities(), pageType: 'catalog', features: NO_FEATURES, pageKeys: [],
    component: lazy(() => import('./pages/SymptomFinder')),
  },
  {
    id: 'dev-guide-glossary', group: GROUP, label: { ko: '용어 찾기', en: 'Glossary' }, description: { ko: 'GLOSSARY.md 바로 찾기', en: 'Quick search into GLOSSARY.md' },
    path: '/dev-guide/glossary', icon: Search, permission: 'platform:view',
    requiresScope: false, context: contextCapabilities(), pageType: 'catalog', features: NO_FEATURES, pageKeys: [],
    component: lazy(() => import('./pages/Glossary')),
  },
];

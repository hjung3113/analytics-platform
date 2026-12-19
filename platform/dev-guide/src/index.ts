/**
 * @ap/menu-dev-guide — 개발자 교육 group (ROO-146). Seven screens: the lesson list and detail (ROO-147), setup checklist (ROO-148),
 * repository map (ROO-149), pattern cards (ROO-150), find by symptom (ROO-151) and glossary (ROO-152). Content is static data in
 * `src/content/`, so no screen declares an endpoint. Every signed-in user sees the group (`platform:view`, ROO-146 default).
 * Ids and paths stay string literals: gen:menu reads them from this file. `src/menu-ids.ts` repeats the ids for the pages' links
 * and the manifest test keeps the two equal.
 */
import { lazy } from 'react';
import { BookOpenCheck, FolderTree, GraduationCap, ListChecks, Puzzle, Search, Stethoscope } from 'lucide-react';
import { NO_FEATURES, contextCapabilities, groupId } from '@ap/contracts';
import type { PlatformMenuEntry } from '@ap/kernel';
import { SCREENS } from './messages';

const GROUP = groupId('devGuide');

export const manifests: PlatformMenuEntry[] = [
  {
    id: 'dev-guide', primary: true, group: GROUP, label: SCREENS.lessons.label, description: SCREENS.lessons.description,
    path: '/dev-guide', icon: GraduationCap, permission: 'platform:view',
    requiresScope: false, context: contextCapabilities(), pageType: 'catalog', features: NO_FEATURES, pageKeys: [],
    component: lazy(() => import('./pages/DevGuide')),
  },
  {
    id: 'dev-guide-lesson', parent: 'dev-guide', navHidden: true, group: GROUP, label: SCREENS.lesson.label, description: SCREENS.lesson.description,
    path: '/dev-guide/lessons/:lessonId', icon: BookOpenCheck, permission: 'platform:view',
    requiresScope: false, context: contextCapabilities(), pageType: 'catalog', features: NO_FEATURES, pageKeys: [],
    component: lazy(() => import('./pages/LessonDetail')),
  },
  {
    id: 'dev-guide-setup', group: GROUP, label: SCREENS.setup.label, description: SCREENS.setup.description,
    path: '/dev-guide/setup', icon: ListChecks, permission: 'platform:view',
    requiresScope: false, context: contextCapabilities(), pageType: 'catalog', features: NO_FEATURES, pageKeys: [],
    component: lazy(() => import('./pages/SetupChecklist')),
  },
  {
    id: 'dev-guide-repo-map', group: GROUP, label: SCREENS['repo-map'].label, description: SCREENS['repo-map'].description,
    path: '/dev-guide/repo-map', icon: FolderTree, permission: 'platform:view',
    requiresScope: false, context: contextCapabilities(), pageType: 'catalog', features: NO_FEATURES, pageKeys: [],
    component: lazy(() => import('./pages/RepoMap')),
  },
  {
    id: 'dev-guide-patterns', group: GROUP, label: SCREENS.patterns.label, description: SCREENS.patterns.description,
    path: '/dev-guide/patterns', icon: Puzzle, permission: 'platform:view',
    requiresScope: false, context: contextCapabilities(), pageType: 'catalog', features: NO_FEATURES, pageKeys: [],
    component: lazy(() => import('./pages/PatternCards')),
  },
  {
    id: 'dev-guide-symptoms', group: GROUP, label: SCREENS.symptoms.label, description: SCREENS.symptoms.description,
    path: '/dev-guide/symptoms', icon: Stethoscope, permission: 'platform:view',
    requiresScope: false, context: contextCapabilities(), pageType: 'catalog', features: NO_FEATURES, pageKeys: [],
    component: lazy(() => import('./pages/SymptomFinder')),
  },
  {
    id: 'dev-guide-glossary', group: GROUP, label: SCREENS.glossary.label, description: SCREENS.glossary.description,
    path: '/dev-guide/glossary', icon: Search, permission: 'platform:view',
    requiresScope: false, context: contextCapabilities(), pageType: 'catalog', features: NO_FEATURES, pageKeys: [],
    component: lazy(() => import('./pages/Glossary')),
  },
];

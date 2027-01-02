/** Menu ids of the 개발자 교육 group. The manifests and the pages' links both read them here. */
import type { ScreenId } from './messages';

export const MENU_IDS = {
  lessons: 'dev-guide',
  lesson: 'dev-guide-lesson',
  setup: 'dev-guide-setup',
  'repo-map': 'dev-guide-repo-map',
  patterns: 'dev-guide-patterns',
  symptoms: 'dev-guide-symptoms',
  glossary: 'dev-guide-glossary',
} as const satisfies Record<ScreenId, string>;

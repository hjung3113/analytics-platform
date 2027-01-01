/** Global, direct improvement menu; node d uses the menu-query transport rather than the feature REST bridge. */
import { ListChecks } from 'lucide-react';
import { NO_FEATURES, contextCapabilities, groupId } from '@ap/contracts';
import { screenModule, type PlatformMenuEntry } from '@ap/kernel';
import { IMPROVEMENT_ITEMS_MENU_ID } from './endpoints';

export const manifests: PlatformMenuEntry[] = [
  {
    id: 'improvement-items', primary: true, group: groupId('improvementItems'),
    label: { ko: '개선 아이템', en: 'Improvement items' },
    description: { ko: '분석에서 찾은 문제 · 조치 · 효과 확인', en: 'Problems found in analysis · Actions · Effect checks' },
    path: '/improvement-items', icon: ListChecks, permission: 'platform:view',
    requiresScope: false, context: contextCapabilities(), pageType: 'management', features: NO_FEATURES,
    pageKeys: ['view', 'q', 'filter', 'page', 'sort', 'focus', 'origin', 'originPage'], repeatedPageKeys: ['filter'], hiddenPageKeys: ['filter', 'originPage'], contextResetKeys: ['page'],
    pageKeyLabels: {
      view: {
        label: { ko: '보기', en: 'View' },
        values: {
          mine: { ko: '내 담당', en: 'Assigned to me' },
          all: { ko: '전체', en: 'All' },
          unlinked: { ko: '과제(Quest) 미연결', en: 'No Quest linked' },
        },
      },
      q: { label: { ko: '검색', en: 'Search' } },
    },
    component: screenModule(() => import('./pages/ImprovementItems')),
  },
  {
    id: 'improvement-item', parent: IMPROVEMENT_ITEMS_MENU_ID, navHidden: true, group: groupId('improvementItems'),
    label: { ko: '개선 아이템 상세', en: 'Improvement item detail' },
    description: { ko: '조치 · 효과 확인 · 상태 변경', en: 'Actions · Effect checks · Status changes' },
    path: '/improvement-items/:itemId', icon: ListChecks, permission: 'platform:view',
    requiresScope: false, context: contextCapabilities(), pageType: 'management', features: NO_FEATURES,
    pageKeys: ['returnTo'],
    component: screenModule(() => import('./pages/ImprovementDetail')),
  },
];

/**
 * @ap/menu-log-my-work — Personal review and recent-model destinations for Log Dev (ADR-0065).
 * My log validation queue (`log-my-queue`, ADR-0181 decision 7); the planned recent-models menu stays declared and routable but leaves the navigation (#3689).
 */
import { lazy } from 'react';
import { History, Inbox } from 'lucide-react';
import { NO_FEATURES, contextCapabilities, groupId } from '@ap/contracts';
import type { MenuEntry } from '@ap/kernel';
import { MY_QUEUE_PERMISSION } from './endpoints';
import { MY_QUEUE_LABELS as messages } from './manifestLabels';

const GROUP = groupId('logMyWork');

export const manifests: MenuEntry[] = [
  {
    id: 'log-my-queue', primary: true, sidebarHidden: true, group: GROUP, label: messages.title, keywords: { ko: ['내 검증 대기', '내 로그 검증 대기', '내가 검수할 것'], en: ['My VF review queue', 'My log validation queue', 'My review work'] },
    description: { ko: '내가 결정할 수 있는 로그 검증 항목', en: 'Log validation items I can decide' },
    path: '/log/my-queue', icon: Inbox, permission: MY_QUEUE_PERMISSION, requiresScope: false, pageType: 'overview',
    // A direct denied address can request the existing decide capability (L-03, #3764).
    requiredCapability: {
      id: 'lifecycle.item.decide',
      requestOnMenuDenial: {
        label: { ko: '로그 검증 항목 결정', en: 'Decide log validation items' },
        roleRequired: { ko: 'User 이상', en: 'User or higher' },
      },
    },
    context: contextCapabilities(), features: NO_FEATURES, pageKeys: [],
    linkTargets: { optional: ['log-model-project'] },
    component: lazy(() => import('./pages/MyQueuePage')),
  },
  {
    id: 'log-recent-models', group: GROUP, navHidden: true, label: { ko: '최근 모델', en: 'Recent models' },
    description: { ko: '최근에 연 설비 모델 (예정)', en: 'Equipment models opened recently (planned)' },
    path: '/log/recent-models', icon: History, permission: 'platform:view', requiresScope: false, pageType: 'catalog',
    context: contextCapabilities(), features: NO_FEATURES, pageKeys: [],
  },
];

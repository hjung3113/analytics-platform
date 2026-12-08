/**
 * @ap/menu-log-my-work — logMyWork group manifests (표준 로그 개발 — 내 작업, #252, ADR-0065).
 * My log validation queue (`log-my-queue`, ADR-0181 decision 7); the planned recent-models menu stays declared and routable but leaves the navigation (#3689).
 */
import { lazy } from 'react';
import { History, Inbox } from 'lucide-react';
import { NO_FEATURES, contextCapabilities, groupId } from '@ap/contracts';
import type { MenuEntry } from '@ap/kernel';
import { messages } from './messages';

const GROUP = groupId('logMyWork');

export const manifests: MenuEntry[] = [
  {
    id: 'log-my-queue', primary: true, group: GROUP, label: messages.title, keywords: { ko: ['내 검증 대기'], en: ['My VF review queue'] },
    description: { ko: '내가 결정할 수 있는 로그 검증 항목', en: 'Log validation items I can decide' },
    path: '/log/my-queue', icon: Inbox, permission: 'platform:view', requiresScope: false, pageType: 'overview',
    context: contextCapabilities(), features: NO_FEATURES, pageKeys: [],
    linkTargets: { optional: ['log-model-round'] },
    component: lazy(() => import('./pages/MyQueuePage')),
  },
  {
    id: 'log-recent-models', group: GROUP, navHidden: true, label: { ko: '최근 모델', en: 'Recent models' },
    description: { ko: '최근에 연 설비 모델 (예정)', en: 'Equipment models opened recently (planned)' },
    path: '/log/recent-models', icon: History, permission: 'platform:view', requiresScope: false, pageType: 'catalog',
    context: contextCapabilities(), features: NO_FEATURES, pageKeys: [],
  },
];

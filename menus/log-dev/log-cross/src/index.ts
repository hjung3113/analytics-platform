/**
 * @ap/menu-log-cross — logCross group manifests (표준 로그 개발 — 전체 모아 보기, #252, ADR-0065).
 * Confirmed log-validation defects (`log-defects`, ADR-0181 decision 7); the planned partner-reviews menu stays declared and routable but leaves the navigation (#3689).
 */
import { lazy } from 'react';
import { AlertTriangle, FileSpreadsheet } from 'lucide-react';
import { NO_FEATURES, contextCapabilities, groupId } from '@ap/contracts';
import type { MenuEntry } from '@ap/kernel';
import { DEFECTS_LABELS as messages } from './manifestLabels';

const GROUP = groupId('logCross');

export const manifests: MenuEntry[] = [
  {
    id: 'log-defects', primary: true, group: GROUP, label: messages.title, keywords: { ko: ['결함 큐', '로그 검증 결함 큐'], en: ['Defect queue', 'Log validation defects'] },
    description: { ko: '로그 검증에서 사람이 확인한 결함', en: 'Defects people confirmed in log validation' },
    path: '/log/defects', icon: AlertTriangle, permission: 'platform:view', requiresScope: false, pageType: 'management',
    context: contextCapabilities(), features: NO_FEATURES, pageKeys: [],
    linkTargets: { optional: ['log-model-project'] },
    component: lazy(() => import('./pages/DefectsPage')),
  },
  {
    id: 'log-partner-reviews', group: GROUP, navHidden: true, label: { ko: '협력사 검토 현황', en: 'Partner reviews' },
    description: { ko: '모델별 협력사 검토 진행 (예정)', en: 'Partner review progress per model (planned)' },
    path: '/log/partner-reviews', icon: FileSpreadsheet, permission: 'platform:view', requiresScope: false, pageType: 'management',
    context: contextCapabilities(), features: NO_FEATURES, pageKeys: [],
  },
];

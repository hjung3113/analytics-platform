import { CircleGauge } from 'lucide-react';
import { NO_FEATURES, contextCapabilities, groupId } from '@ap/contracts';
import { screenModule, type MenuEntry } from '@ap/kernel';
import { MCC_CONTEXT, MCC_PERMISSION, MCC_REQUIRED_CONTEXT } from './permission';
import { MCC_BASIS_KEY } from './basis';
import { MCC_RANGE_KEY } from './range';

export const manifests: MenuEntry[] = [
  {
    id: 'mcc', primary: true, group: groupId('mcc'), label: { ko: 'MCC', en: 'MCC' },
    description: { ko: '설비 사이클 분석', en: 'Equipment cycle analysis' },
    path: '/mcc', icon: CircleGauge, permission: MCC_PERMISSION, requiresScope: true, pageType: 'analysis',
    context: contextCapabilities(MCC_CONTEXT),
    query: { mode: 'apply', autoApplyDefault: true, applyPeriodOnLegacyEntry: true, required: { context: MCC_REQUIRED_CONTEXT } },
    features: { ...NO_FEATURES, savedView: false },
    chartKeys: true,
    pageKeys: [MCC_BASIS_KEY, MCC_RANGE_KEY],
    contextResetKeys: [MCC_RANGE_KEY],
    component: screenModule(() => import('./MccPage')),
  },
];

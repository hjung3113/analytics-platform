/** @ap/menu-wafer-runs — waferRuns group: one read-only analysis menu that drills equipment → Module (docs/wafer-run-count.md). */
import { lazy } from 'react';
import { BarChart3 } from 'lucide-react';
import { NO_FEATURES, contextCapabilities, groupId } from '@ap/contracts';
import type { PlatformMenuEntry } from '@ap/kernel';
import { DRILL_EQUIPMENT_KEY, PERMISSION, WAFER_RUNS_CONTEXT } from './endpoints';

export const manifests: PlatformMenuEntry[] = [
  {
    id: 'wafer-run-count', primary: true, group: groupId('waferRuns'),
    label: { ko: 'Wafer 실행 건수 (견본)', en: 'Wafer run count (sample)' },
    description: { ko: '견본 메뉴: 기간 동안 Wafer 실행이 많은 설비와 그 Module을 찾습니다.', en: 'Sample menu: find the equipment, then the Module, with the most Wafer runs in a period.' },
    path: '/mars/wafer-run-count', icon: BarChart3, permission: PERMISSION,
    requiresScope: true, context: contextCapabilities(WAFER_RUNS_CONTEXT), pageType: 'analysis',
    // D5: apply mode; a bare first entry gets the default period, and nothing is queried without a period.
    query: { mode: 'apply', autoApplyDefault: true, required: { context: ['time'] } },
    // S9: no saved views; the drill URL is the shareable state.
    features: { ...NO_FEATURES, savedView: false },
    // P8: one drill step (two depths); a Context change clears it.
    pageKeys: [DRILL_EQUIPMENT_KEY],
    contextResetKeys: [DRILL_EQUIPMENT_KEY],
    subjectPageKeys: { equipment: DRILL_EQUIPMENT_KEY },
    drill: { levels: [{ key: DRILL_EQUIPMENT_KEY, label: { ko: '설비', en: 'Equipment' } }] },
    component: lazy(() => import('./pages/WaferRunCount')),
  },
];

/** @ap/menu-hw-time — hwTime group manifests. One linked-panel HW Time screen; the four menus it replaced are retired in the app assembly (`retiredMenus`, #2330). */
import { LayoutDashboard } from 'lucide-react';
import { contextCapabilities, groupId, menuPermission, NO_FEATURES, type SavedViewSupport } from '@ap/contracts';
import { preloadWorkspaceEngines } from '@ap/components';
import { screenModule, type MenuEntry } from '@ap/kernel';
import { HW_TIME_CHART_FIELDS } from './chartFields';
import { answerDeclarations, panelDeclarations, TREND_RANGE_OUTPUT } from './panels';
import { HW_TIME_CONTEXT, HW_TIME_TARGET_KEYS, MOTION_EQUIPMENT_KEY } from './endpoints';
import { HW_TIME_DRILL, MOTION_BASIS_KEY } from './shared/historySummary';
import { CHART_MARK_PAGE_KEYS } from './shared/chartMarkKeys';
import { HW_TIME_FILTER_HIDDEN_KEYS, HW_TIME_FILTER_KEYS, HW_TIME_FILTER_REPEATED_KEYS } from './shared/useHwTimeFilter';
import { COMPARE_SOURCE_KEY, TABLE_VIEW_KEY, WORKBENCH_PAGE_KEYS } from './shared/workbenchAddress';

// S0: data only; panel implementations retain their lazy route boundary.
export { panelDeclarations } from './panels';

const OPTION_KEYS = ['barsSort', 'barsGroup', 'barsMinMax', 'align', 'trend', 'pins'];
const PAGE_KEYS = ['drillModule', 'drillMotion', MOTION_BASIS_KEY, 'row', 'sort', 'page', 'focus', 'verdict', 'date', ...OPTION_KEYS, ...Object.values(HW_TIME_FILTER_KEYS), ...WORKBENCH_PAGE_KEYS];
const SAVED_VIEW_SUPPORT: SavedViewSupport = {
  menuId: 'hw-time', menuSchemaVersion: 1, contextKeys: ['time', 'roomNames', 'line', 'prcGroup', 'condition', 'selection'],
  pageKeys: [...PAGE_KEYS.filter(key => key !== 'page' && key !== 'focus'), MOTION_EQUIPMENT_KEY],
};

const GROUP = groupId('hwTime');
const PERMISSION = menuPermission('analytics:view');


export const manifests: MenuEntry[] = [
  {
    id: 'hw-time', primary: true, group: GROUP,
    keywords: { ko: ['가동', '동작시간'], en: ['operation time', 'runtime'] },
    label: { ko: 'HW Time', en: 'HW Time' },
    paletteDescription: { ko: '연결된 패널에서 Module과 Motion의 동작시간을 분석합니다.', en: 'Analyze Module and Motion operation time with linked panels.' },
    description: { ko: '연결된 패널에서 Module과 Motion의 동작시간을 분석합니다.', en: 'Analyze Module and Motion operation time with linked panels.' },
    path: '/hw-time', icon: LayoutDashboard, permission: PERMISSION,
    requiresScope: true, context: contextCapabilities(HW_TIME_CONTEXT), pageType: 'analysis',
    query: { mode: 'apply', autoApplyDefault: true, applyPeriodOnLegacyEntry: true, required: { anyContext: HW_TIME_TARGET_KEYS } },
    savedViewSupport: SAVED_VIEW_SUPPORT,
    savedViewResetKeys: CHART_MARK_PAGE_KEYS,
    features: { ...NO_FEATURES, board: true, export: true },
    pageKeys: [...PAGE_KEYS, 'returnTo', MOTION_EQUIPMENT_KEY, TREND_RANGE_OUTPUT.key, ...CHART_MARK_PAGE_KEYS, TABLE_VIEW_KEY],
    repeatedPageKeys: [...HW_TIME_FILTER_REPEATED_KEYS, 'pins', MOTION_EQUIPMENT_KEY, ...CHART_MARK_PAGE_KEYS, COMPARE_SOURCE_KEY],
    hiddenPageKeys: [...HW_TIME_FILTER_HIDDEN_KEYS, ...OPTION_KEYS],
    contextResetKeys: ['date', 'moduleType', 'drillMotion', MOTION_BASIS_KEY, 'drillModule', 'row', 'sort', 'page', 'focus', 'trend', MOTION_EQUIPMENT_KEY, TREND_RANGE_OUTPUT.key, ...CHART_MARK_PAGE_KEYS, ...WORKBENCH_PAGE_KEYS, TABLE_VIEW_KEY],
    drill: HW_TIME_DRILL,
    panels: [...Object.values(panelDeclarations), ...Object.values(answerDeclarations)],
    chartFields: HW_TIME_CHART_FIELDS,
    component: screenModule(() => import('./HwTimePage')),
    preload: preloadWorkspaceEngines,
  },
];

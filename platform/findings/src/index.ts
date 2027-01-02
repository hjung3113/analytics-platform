/**
 * @ap/menu-findings — findings group manifest (업무 흐름 space Finding: 전체 Finding, 근거; ADR-0081, #762).
 * The feature operator Findings screen through the bridge; the page keys equal the route table in `@ap/feature-bridge` (`findingsRoute`, `evidenceRoute`; pinned by the page tests),
 * and the app-declared carry set carries `managedSystem` (#1099b, replacing ADR-0081 decision 4). `focus` is the selected Finding or Evidence (06 §13); the pages draw their detail drawer.
 */
import { FileBarChart, ListChecks } from 'lucide-react';
import { NO_FEATURES, contextCapabilities, carrySetId, groupId } from '@ap/contracts';
import { screenModule, type MenuEntry } from '@ap/kernel';

/** The app's `features` carry set (`managedSystem` list scope + `returnTo`); declared in the app's registry call, joined here per menu. */
const FEATURES_CARRY_SET = carrySetId('features');

const GROUP = groupId('findings');
const FINDING_CAPABILITY = {
  id: 'finding.read',
  requestOnMenuDenial: {
    label: { ko: 'Finding 조회', en: 'Read Findings' },
    roleRequired: { ko: 'Developer 이상', en: 'Developer or higher' },
  },
};

export const manifests: MenuEntry[] = [
  {
    id: 'findings', primary: true, group: GROUP, label: { ko: '전체 Finding', en: 'All Findings' },
    description: { ko: 'Finding 목록 · 상세 · 근거·Task 연결', en: 'Finding list · Details · Evidence and Task links' },
    path: '/flow/findings', icon: ListChecks, permission: 'features:access', requiresScope: false, pageType: 'management',
    requiredCapability: FINDING_CAPABILITY,
    context: contextCapabilities(), features: NO_FEATURES,
    pageKeys: ['focus', 'q', 'area', 'status', 'execution', 'assignment', 'managedSystem', 'returnTo'], carrySet: FEATURES_CARRY_SET,
    component: screenModule(() => import('./pages/FeatureFindings')),
  },
  {
    id: 'evidence', group: GROUP, label: { ko: '근거', en: 'Evidence' },
    description: { ko: '출처별 Finding 연결 근거', en: 'Evidence linked to Findings by source' },
    path: '/flow/evidence', icon: FileBarChart, permission: 'features:access', requiresScope: false, pageType: 'management',
    requiredCapability: FINDING_CAPABILITY,
    context: contextCapabilities(), features: NO_FEATURES,
    pageKeys: ['focus', 'source', 'q', 'cursor', 'pagePosition', 'managedSystem', 'returnTo'], hiddenPageKeys: ['pagePosition'], carrySet: FEATURES_CARRY_SET,
    component: screenModule(() => import('./pages/FeatureEvidence')),
  },
];

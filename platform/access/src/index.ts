/**
 * @ap/menu-access — access group manifests (운영 콘솔 space 권한: 권한 요청 검토, 부여 목록, 권한 그룹, 부서 규칙, 서비스 토큰; ADR-0081, #764 p2, ADR-0110).
 * The feature admin screens through the bridge; the page keys equal the route tables in `@ap/feature-bridge` (pinned by the manifests test)
 * plus the two carry-set keys (`managedSystem`, `returnTo`; #1099b). The group `access` is not list-scoped, so the screens ignore the carried `managedSystem`. `focus` is the selected row (06 §13).
 * `console:access` (the `workspace-admin` rule) AND `features:access` (declared redundantly while the feature space still gates it; it stays when the space goes) keep the section out of reach for non-admins; the screens' own `PermissionGate` stays a display hint (the backend decides).
 * 권한 요청 검토 is the group's one primary menu. The paths stay under `/operations/` (the 운영 콘솔 space) and never alias `/admin/*`.
 */
import { KeyRound, FileCheck2, KeySquare, Layers, ListTree } from 'lucide-react';
import { NO_FEATURES, contextCapabilities, carrySetId, groupId } from '@ap/contracts';
import { screenModule, type MenuEntry } from '@ap/kernel';

/** The app's `features` carry set (`managedSystem` list scope + `returnTo`); declared in the app's registry call, joined here per menu. */
const FEATURES_CARRY_SET = carrySetId('features');

const GROUP = groupId('access');

export const manifests: MenuEntry[] = [
  {
    id: 'permission-request-review', primary: true, group: GROUP, label: { ko: '권한 요청 검토', en: 'Permission request review' },
    description: { ko: '권한 요청 검토 · 결정', en: 'Workspace permission requests · Review · Decisions' },
    path: '/operations/permission-request-review', icon: FileCheck2, permission: 'console:access', additionalPermissions: ['features:access'], requiresScope: false, pageType: 'management',
    context: contextCapabilities(), features: NO_FEATURES,
    pageKeys: ['tab', 'focus', 'managedSystem', 'returnTo'], carrySet: FEATURES_CARRY_SET,
    component: screenModule(() => import('./pages/FeaturePermissionRequests')),
  },
  {
    id: 'permission-grants', group: GROUP, label: { ko: '부여 목록', en: 'Grants' },
    description: { ko: '활성 권한·명시적 거부 조회 · 권한 회수·거부 해제', en: 'Active grants and explicit denies · Review · Grant revocation and deny removal' },
    path: '/operations/permission-grants', icon: KeyRound, permission: 'console:access', additionalPermissions: ['features:access'], requiresScope: false, pageType: 'management',
    context: contextCapabilities(), features: NO_FEATURES,
    pageKeys: ['tab', 'focus', 'grantCapability', 'grantSystem', 'grantSite', 'grantRoom', 'managedSystem', 'returnTo'], carrySet: FEATURES_CARRY_SET,
    component: screenModule(() => import('./pages/FeaturePermissionGrants')),
  },
  {
    id: 'permission-groups', group: GROUP, label: { ko: '권한 그룹', en: 'Permission groups' },
    description: { ko: '운영자·개인 권한 그룹 조회와 관리', en: 'Review and manage permission groups' },
    path: '/operations/permission-groups', icon: Layers, permission: 'console:access', additionalPermissions: ['features:access'], requiresScope: false, pageType: 'management',
    context: contextCapabilities(), features: NO_FEATURES,
    pageKeys: ['tab', 'focus', 'managedSystem', 'returnTo'], carrySet: FEATURES_CARRY_SET,
    component: screenModule(() => import('./pages/FeaturePermissionGroups')),
  },
  {
    id: 'department-rules', group: GROUP, label: { ko: '부서 규칙', en: 'Department rules' },
    description: { ko: '부서별 자동 권한 부여 규칙 관리', en: 'Manage automatic permission grants by department' },
    path: '/operations/department-rules', icon: ListTree, permission: 'console:access', additionalPermissions: ['features:access'], requiresScope: false, pageType: 'management',
    context: contextCapabilities(), features: NO_FEATURES,
    pageKeys: ['focus', 'managedSystem', 'returnTo'], carrySet: FEATURES_CARRY_SET,
    component: screenModule(() => import('./pages/FeatureDepartmentRules')),
  },
  {
    id: 'service-tokens', group: GROUP, label: { ko: '서비스 토큰', en: 'Service tokens' },
    description: { ko: '플랫폼 토큰 조회·폐기와 system Actor 토큰 발급', en: 'Review workspace tokens and issue system Actor tokens' },
    path: '/operations/service-tokens', icon: KeySquare, permission: 'console:access', additionalPermissions: ['features:access'], requiresScope: false, pageType: 'management',
    context: contextCapabilities(), features: NO_FEATURES, pageKeys: ['noExpiry', 'kind'],
    pageKeyLabels: {
      noExpiry: { label: { ko: '만료', en: 'Expiration' }, values: { true: { ko: '무기한 토큰', en: 'No expiration' } } },
      kind: { label: { ko: '종류', en: 'Kind' }, values: { service: { ko: '서비스 토큰', en: 'Service tokens' }, all: { ko: '개인 토큰 포함', en: 'Include personal tokens' } } },
    },
    component: screenModule(() => import('./pages/ServiceTokens')),
  },
];

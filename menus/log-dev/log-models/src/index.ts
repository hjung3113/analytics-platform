/**
 * @ap/menu-log-models — Log Dev menus for the start board, model development and validation requests (ADR-0065).
 * Result-first Round workbench (#1809), lifecycle tables and validation requests (#1447).
 */
import { lazy } from 'react';
import { Cpu, LayoutDashboard, ListChecks } from 'lucide-react';
import { NO_FEATURES, contextCapabilities, groupId } from '@ap/contracts';
import { screenModule, type MenuEntry } from '@ap/kernel';
import { ModelHierarchySource, modelHierarchyCurrentNode, modelHierarchyIcon } from './hierarchy';
import { endpointNamed } from './endpoints';
import { LIFECYCLE_LABELS as lifecycleMessages } from './manifestLabels';

const EmptySearchAction = lazy(() => import('./pages/MissingModelRegistration').then(module => ({ default: module.MissingModelRegistration })));

const roundPageKeys = ['node', 'tab', 'page', 'requestsPage', 'rulesPage', 'request', 'attempt', 'result', 'required', 'sort', 'rule', 'issue', 'view', 'sourceTab', 'sourceFocus', 'sourceDrawer', 'sourceLogType', 'sourceModule', 'sourceEvent', 'sourceContextKey', 'sourceContextValue', 'sourceText', 'diagnostic', 'diagnosticRule', 'vfItem'] as const;

export const manifests: MenuEntry[] = [
  {
    id: 'log-start-board', primary: true, group: groupId('logModels'), label: lifecycleMessages.startBoard,
    description: lifecycleMessages.startBoardDescription,
    keywords: { ko: ['작업 시작판', '받은 로그 올리기', '새 모델 등록·검증 시작'], en: ['Start board', 'Upload received logs'] },
    path: '/log/start-board', icon: LayoutDashboard, permission: 'platform:view', requiresScope: false, pageType: 'overview',
    context: contextCapabilities(), features: NO_FEATURES, pageKeys: [],
    linkTargets: { optional: ['log-my-queue', 'log-models', 'log-knowledge-catalog', 'log-model-project'] },
    component: screenModule(() => import('./pages/StartBoardPage')),
  },
  {
    id: 'log-models', group: groupId('logModels'), label: lifecycleMessages.models, keywords: { en: ['Model stages'] },
    description: { ko: '설비 모델별 개발 단계·검증 차수·Gate 결정', en: 'Development stages, validation rounds and human Gate decisions' },
    path: '/log/models', icon: Cpu, permission: 'platform:view', requiresScope: false, pageType: 'management',
    context: contextCapabilities(), features: NO_FEATURES, pageKeys: ['register', 'q', 'stage', 'validation', 'vendorId', 'processId', 'modelId', 'active', 'page', 'sort'],
    linkTargets: { optional: ['log-knowledge-catalog'] },
    navTree: { label: { ko: '모델 계층', en: 'Model hierarchy' }, mode: 'tree', Source: ModelHierarchySource, refreshOn: [endpointNamed('hierarchy').id], EmptySearchAction, levelIcon: modelHierarchyIcon, currentNodeId: modelHierarchyCurrentNode },
    component: screenModule(() => import('./pages/LifecyclePage')),
  },
  {
    id: 'log-model-project', parent: 'log-models', navHidden: true, group: groupId('logModels'), label: { ko: '개발 건 상세', en: 'Development project detail' },
    description: { ko: '모델 개발 단계·차수·변경 이력', en: 'Model development stages, rounds and change history' }, path: '/log/models/:projectId', icon: Cpu, permission: 'platform:view', requiresScope: false, pageType: 'management',
    context: contextCapabilities(), features: NO_FEATURES, pageKeys: [...roundPageKeys, 'stage', 'round', 'returnTo'],
    component: screenModule(() => import('./pages/LifecyclePage')),
  },
  {
    id: 'log-model-round', parent: 'log-models', navHidden: true, group: groupId('logModels'), label: { ko: '차수 상세', en: 'Round detail' },
    description: { ko: '샘플·검증 결과와 사람의 Gate 결정', en: 'Samples, validation results and human Gate decisions' }, path: '/log/models/:projectId/rounds/:roundId', icon: Cpu, permission: 'platform:view', requiresScope: false, pageType: 'management',
    context: contextCapabilities(), features: NO_FEATURES, pageKeys: [...roundPageKeys, 'returnTo'],
    component: screenModule(() => import('./pages/LegacyRoundEntry')),
  },
  {
    id: 'log-validation-requests', group: groupId('logModels'), label: lifecycleMessages.requests, keywords: { ko: ['검증 실행 요청'] },
    description: { ko: '차수별 검증 실행 요청·시도·결과와 취소 이력', en: 'Round validation requests, attempts and results' },
    path: '/log/validation-requests', icon: ListChecks, permission: 'platform:view', requiresScope: false, pageType: 'management',
    context: contextCapabilities(), features: NO_FEATURES, pageKeys: ['request', 'state', 'page', 'priority', 'modelId', 'requestedFrom', 'requestedTo'],
    linkTargets: { optional: ['log-models'] },
    component: screenModule(() => import('./pages/LifecyclePage')),
  },
];

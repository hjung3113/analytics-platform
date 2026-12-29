/**
 * @ap/menu-log-knowledge — logKnowledge group manifests (표준 로그 개발 — 로그 지식 허브, #1193, ADR-0107).
 * The catalog screen is #1194 (variant A: tabs + right drawer); the server reads are `logKnowledge.*` (apps/platform-api).
 */
import { BookOpen, Cpu, FileText, ListChecks, Search } from 'lucide-react';
import { NO_FEATURES, contextCapabilities, groupId } from '@ap/contracts';
import { CATALOG_MANAGE_PERMISSION } from './endpoints';
import { ITEM_LABELS as itemMessages, SEARCH_LABELS as searchMessages, SPEC_LABELS as specMessages } from './manifestLabels';
import { screenModule, type MenuEntry } from '@ap/kernel';

export const manifests: MenuEntry[] = [
  {
    id: 'log-knowledge-search', primary: true, group: groupId('logKnowledge'), label: { ko: '통합 검색', en: 'Knowledge search' },
    description: searchMessages.description,
    path: '/log/knowledge/search', icon: Search, permission: 'platform:view', requiresScope: false, pageType: 'management',
    context: contextCapabilities(), features: NO_FEATURES, pageKeys: ['q', 'relation', 'kind', 'opposite'],
    component: screenModule(() => import('./pages/search/KnowledgeSearch')),
  },
  {
    id: 'log-knowledge-models', group: groupId('logKnowledge'), label: { ko: '모델 탐색', en: 'Model browser' },
    description: { ko: '설비 모델을 설비사·공정으로 좁혀 찾고 모델 공통 프로파일을 엽니다', en: 'Find equipment models by maker and process and open the model profile' },
    path: '/log/knowledge/models', icon: Cpu, permission: 'platform:view', requiresScope: false, pageType: 'management',
    context: contextCapabilities(), features: NO_FEATURES, pageKeys: ['q', 'filter', 'sort', 'page'], linkTargets: { optional: ['log-models'] }, repeatedPageKeys: ['filter'], hiddenPageKeys: ['filter'], contextResetKeys: ['page'],
    component: screenModule(() => import('./pages/models/ModelExplore')),
  },
  {
    id: 'log-knowledge-model', parent: 'log-knowledge-models', navHidden: true, group: groupId('logKnowledge'), label: { ko: '모델 프로파일', en: 'Model profile' },
    description: { ko: '모델의 요약, SW 버전, 모델 공통 Item을 한 화면에서 봅니다', en: 'Summary, software versions and common items of one model' },
    path: '/log/knowledge/models/:modelId', icon: Cpu, permission: 'platform:view', requiresScope: false, pageType: 'management',
    context: contextCapabilities(), features: NO_FEATURES, pageKeys: ['returnTo'],
    // The Top View section's «Studio에서 열기»: an assembly without the studio draws none (06 §22).
    linkTargets: { optional: ['eqv-studio'] },
    component: screenModule(() => import('./pages/models/ModelProfile')),
  },
  {
    id: 'log-knowledge-spec', parent: 'log-knowledge-models', navHidden: true, group: groupId('logKnowledge'), label: specMessages.title,
    description: specMessages.description,
    path: '/log/knowledge/models/:modelId/spec', icon: FileText, permission: 'platform:view', requiresScope: false, pageType: 'management',
    context: contextCapabilities(), features: NO_FEATURES, pageKeys: ['software', 'tab', 'drawer', 'change', 'module', 'event', 'review', 'revision', 'returnTo'],
    component: screenModule(() => import('./pages/spec/SpecScreen')),
  },
  {
    id: 'log-knowledge-items', group: groupId('logKnowledge'), label: itemMessages.allTechnicalItems,
    description: itemMessages.listManifestDescription,
    path: '/log/knowledge/items', icon: ListChecks, permission: 'platform:view', requiresScope: false, pageType: 'management',
    context: contextCapabilities(), features: NO_FEATURES, pageKeys: ['q', 'filter', 'sort', 'page', 'focus', 'owner'], linkTargets: { optional: ['log-models'] }, repeatedPageKeys: ['filter'], hiddenPageKeys: ['filter'], contextResetKeys: ['page'],
    component: screenModule(() => import('./pages/items/ItemList')),
  },
  {
    id: 'log-knowledge-item', group: groupId('logKnowledge'), parent: 'log-knowledge-items', navHidden: true, label: itemMessages.detailManifestLabel,
    description: itemMessages.detailManifestDescription,
    path: '/log/knowledge/items/:itemId', icon: FileText, permission: 'platform:view', requiresScope: false, pageType: 'management',
    context: contextCapabilities(), features: NO_FEATURES, pageKeys: ['rev', 'returnTo', 'drawer'],
    component: screenModule(() => import('./pages/items/ItemDetail')),
  },
  {
    id: 'log-knowledge-catalog', group: groupId('logKnowledge'), label: { ko: '카탈로그 관리', en: 'Catalog' },
    description: { ko: '설비사·공정·모델·SW 버전 기준 목록을 조회하고 관리합니다', en: 'Reference lists of makers, processes, equipment models and software versions' },
    path: '/log/knowledge/catalog', icon: BookOpen, permission: CATALOG_MANAGE_PERMISSION, requiresScope: false, pageType: 'management',
    requiredCapability: {
      id: 'knowledge.catalog.manage',
      requestOnMenuDenial: {
        label: { ko: '카탈로그 관리', en: 'Manage the catalog' },
        roleRequired: { ko: 'Developer 이상', en: 'Developer or higher' },
      },
    },
    context: contextCapabilities(), features: { ...NO_FEATURES, export: true }, pageKeys: ['tab', 'q', 'filter', 'sort', 'page', 'focus'], linkTargets: { optional: ['log-models'] }, repeatedPageKeys: ['filter'], hiddenPageKeys: ['filter'], contextResetKeys: ['page'],
    component: screenModule(() => import('./pages/CatalogManagement')),
  },
];

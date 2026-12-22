import { WP8_GRANTS_MOCK_PATH } from './wp8-grants-mock-path';
import { EQUIPMENT_AXES } from '../equipmentAxes';
// <gen:menu-mock-imports>
import { analyticsMock } from '@ap/menu-analytics/mock';
import { equipmentMock } from '@ap/menu-equipment/mock';
import { homeMock } from '@ap/menu-home/mock';
import { metricsMock } from '@ap/menu-metrics/mock';
import { clasMock } from '@ap/menu-clas/mock';
import { hwTimeMock } from '@ap/menu-hw-time/mock';
import { logKnowledgeMock } from '@ap/menu-log-knowledge/mock';
import { systemsMock } from '@ap/menu-systems/mock';
import { improvementItemsMock } from '@ap/menu-improvement-items/mock';
import { logAnalysisMock } from '@ap/menu-log-analysis/mock';
import { logRulesMock } from '@ap/menu-log-rules/mock';
import { logModelsMock } from '@ap/menu-log-models/mock';
import { logCrossMock } from '@ap/menu-log-cross/mock';
import { logMyWorkMock } from '@ap/menu-log-my-work/mock';
import { topviewMock } from '@ap/menu-topview/mock';
import { topviewStudioMock } from '@ap/menu-topview-studio/mock';
import { configurationMock } from '@ap/menu-configuration/mock';
import { waferRunsMock } from '@ap/menu-wafer-runs/mock';
// </gen:menu-mock-imports>
// Mock actions and write samples of generated menus (ADR-0054) — written by `pnpm gen:menu`.
// <gen:menu-mock-action-imports>
import { logAnalysisActionsMock, logAnalysisWriteSamples } from '@ap/menu-log-analysis/mock';
import { logKnowledgeActionsMock, logKnowledgeWriteSamples } from '@ap/menu-log-knowledge/mock';
import { improvementItemsActionsMock, improvementItemsWriteSamples } from '@ap/menu-improvement-items/mock';
import { logModelsActionsMock, logModelsWriteSamples } from '@ap/menu-log-models/mock';
import { logRulesActionsMock, logRulesWriteSamples } from '@ap/menu-log-rules/mock';
import { topviewStudioActionsMock, topviewStudioWriteSamples } from '@ap/menu-topview-studio/mock';
import { waferRunsActionsMock, waferRunsWriteSamples } from '@ap/menu-wafer-runs/mock';
// </gen:menu-mock-action-imports>
// Audit seeds of menu-owned destinations (ADR-0048) — hand-wired, outside the generator's import region.
import { metricsAuditEvents } from '@ap/menu-metrics/mock';
// Fixture people of menu mocks for the one mock people list (MNU-01) — hand-wired, outside the generator's import regions.
import { setVfDefectsMockSoftwareLookup } from '@ap/menu-log-cross/mock';
import { setVfMyQueueMockSoftwareLookup, setVfMyQueueMockWaitingRows } from '@ap/menu-log-my-work/mock';
import { setExplorerMockRoundHandoff } from '@ap/menu-log-analysis/mock';
import { logKnowledgePeople, mockCatalogModels, mockSoftwareLabel, mockSoftwareVersions, registerLifecycleMockCatalog } from '@ap/menu-log-knowledge/mock';
import { logModelsPeople, mockVfWaitingRows, recordMockRoundEvidenceRefs, setLifecycleMockModelCatalog, setProjectMockSoftwareCatalog } from '@ap/menu-log-models/mock';
export { setConformanceDataFiles, setConformanceItemFilesToDelete, stagedImport, specFixture } from '@ap/menu-log-knowledge/mock';
export { setConformanceIssueFilesToDelete, setConformanceIssueUploads, setConformanceProjectFilesToDelete, setConformanceProjectUploads, setConformanceRoundArchives } from '@ap/menu-log-models/mock';
export { setConformanceUpload } from '@ap/menu-topview-studio/mock';
import { setTopviewMockSource } from '@ap/menu-topview/mock';
import { setSampleWindowImport } from '@ap/menu-topview-studio/mock';
import { buildInventory, checkSampleWindowImport, eqvMockContext, eqvMockEquipmentOptions, eqvMockEvents } from '@ap/menu-topview/mock-data';
import type { CreateAssembly } from '#platform-assembly';
import { menuPermissions, type AuditEvent } from '@ap/contracts';
import { createMockAdapter, createLocalSavedViewStore, createLocalShareSnapshotStore, defaultSavedViewSeed, MOCK_PEOPLE, seedUsageNext, storedUsage, type AnyMockAction, type AnyMockEndpoint, type DirectoryPerson } from '@ap/mock-server';
import { DevTools } from './DevTools';
import { MockNotice } from './MockNotice';
import { MOCK_SPACE_SYSTEMS } from './mock-space-systems';
import { mockAddressStates } from './mock-address-state-transport';
import { e2eHooks, exposeMock } from './e2e-seams';
import { platformAddressMode } from '../address-mode';

/**
 * Every menu mock endpoint the app registers — the one list (#153): the mock adapter below and the server
 * conformance test both read it. `pnpm gen:menu` writes the marker region.
 */
export const MOCK_ENDPOINTS: readonly AnyMockEndpoint[] = [
  // <gen:menu-mock-spreads>
  ...analyticsMock,
  ...equipmentMock,
  ...homeMock,
  ...metricsMock,
  ...clasMock,
  ...hwTimeMock,
  ...logKnowledgeMock,
  ...systemsMock,
  ...improvementItemsMock,
  ...logAnalysisMock,
  ...logRulesMock,
  ...logModelsMock,
  ...logCrossMock,
  ...logMyWorkMock,
  ...topviewMock,
  ...topviewStudioMock,
  ...configurationMock,
  ...waferRunsMock,
  // </gen:menu-mock-spreads>
];

// 설비 온보딩 Sample Window import (#1658): the mock judges an uploaded batch with the dev tool's own `@eqv/core` code.
setSampleWindowImport({ check: checkSampleWindowImport, inventory: buildInventory });
// Top View viewer (#801, #1659): the mock answers its three reads from the synthetic fixture.
setTopviewMockSource({ equipmentOptions: eqvMockEquipmentOptions, context: eqvMockContext, events: eqvMockEvents });
// Lifecycle model identity and software come from the catalog that serves the pickers.
registerLifecycleMockCatalog();
setLifecycleMockModelCatalog(mockCatalogModels);
setProjectMockSoftwareCatalog(mockSoftwareVersions);
setVfDefectsMockSoftwareLookup(mockSoftwareLabel);
setVfMyQueueMockSoftwareLookup(mockSoftwareLabel);
setVfMyQueueMockWaitingRows(mockVfWaitingRows);
setExplorerMockRoundHandoff(recordMockRoundEvidenceRefs);

/**
 * Every menu mock action the app registers (ADR-0054); `pnpm gen:menu` writes the marker region. The mock adapter below and the conformance test read it.
 */
export const MOCK_ACTIONS: readonly AnyMockAction[] = [
  // <gen:menu-mock-action-spreads>
  ...logAnalysisActionsMock,
  ...logKnowledgeActionsMock,
  ...improvementItemsActionsMock,
  ...logModelsActionsMock,
  ...logRulesActionsMock,
  ...topviewStudioActionsMock,
  ...waferRunsActionsMock,
  // </gen:menu-mock-action-spreads>
];

/**
 * Conformance write samples of generated menus, keyed by the full action id (`<group>.<action>`) — each menu's `./mock`
 * exports them next to its actions. The conformance test fails by action id when a registered action has no sample (#1904).
 */
export const MOCK_WRITE_SAMPLES: readonly Readonly<Record<string, () => Record<string, unknown>>>[] = [
  // <gen:menu-mock-sample-entries>
  logAnalysisWriteSamples,
  logKnowledgeWriteSamples,
  improvementItemsWriteSamples,
  logModelsWriteSamples,
  logRulesWriteSamples,
  topviewStudioWriteSamples,
  waferRunsWriteSamples,
  // </gen:menu-mock-sample-entries>
];

/**
 * Audit events of menu-owned destinations (ADR-0048). The mock server joins them with its own equipment events,
 * so the console audit log and each destination's history tab read one store. The conformance test reads this list too.
 */
export const MOCK_AUDIT_EVENTS: readonly AuditEvent[] = [
  {
    id: 'audit:managed-system:settings',
    at: '2026-12-13T02:40:00.000Z',
    actor: 'mock-audit-admin',
    actorLabel: '김민서',
    action: 'update',
    source: 'user',
    target: { type: 'managed_system', id: '11110000-0000-4000-8000-000000000011', scopeId: null, label: '생산성 관리 시스템' },
    changes: {
      default_owner_actor_id: ['김도윤 · doyun.kim', '김도윤 · dykim'],
      default_reviewer_team_id: [null, '품질분석팀'],
      voc_create_mode: ['open', 'restricted'],
    },
  },
  ...metricsAuditEvents,
  {
    id: 'access-review:request:1',
    at: '2026-11-19T02:42:00.000Z',
    actor: 'mock-review-requester',
    actorLabel: '김민서',
    action: 'create',
    source: 'user',
    target: { type: 'permission_request', id: 'request-1', scopeId: null, label: 'Finding 조회' },
    changes: { capability: [null, 'finding.read'] },
  },
  {
    id: 'finding:evidence:1',
    at: '2026-11-19T01:36:00.000Z',
    actor: 'mock-finding-developer',
    actorLabel: '박지호',
    action: 'create',
    source: 'user',
    target: { type: 'finding', id: 'finding-1', scopeId: null, label: 'FIN-001' },
  },
];

/**
 * The one people list of the mock app (3763i): `lookupPeople` (adapter) and `searchPeople` (saved-view store) both answer
 * from it, so a person found by search reads back with the same name. Menu mocks add the people their fixtures act as.
 */
export const MOCK_DIRECTORY: readonly DirectoryPerson[] = [...MOCK_PEOPLE, ...logModelsPeople, ...logKnowledgePeople];

/** Match the console release policy while keeping the mock values for destination histories. */
function consoleAuditEvent(event: AuditEvent): AuditEvent {
  if (!event.changes) return event;
  const { action, target: { type } } = event;
  const releasesSettings = action === 'update' && (type === 'workspace' || type === 'managed_system' || type === 'analytics_area');
  const releasesScopes = type === 'api_token' && (action === 'create' || action === 'retire');
  if (releasesSettings || releasesScopes) return event;
  const { changes: _changes, ...summary } = event;
  return summary;
}

/**
 * Mock assembly (#153, ADR-0009): what `#platform-assembly` resolves to in `vite` dev and `--mode mock` builds.
 * Menu mocks are registered in MOCK_ENDPOINTS by `pnpm gen:menu`; a production build never reaches this file.
 */
export const createAssembly: CreateAssembly = ({ registry }) => {
  // #605: map the opt-in synthetic navigation cases onto real registry rows, only once per empty store.
  const usageMenus = {
    'seed-solo': 'admin-roles', 'seed-tail': 'admin-audit', 'seed-back': 'admin-usage',
    'seed-loop': 'admin-registry', 'seed-dominant': 'metric-catalog',
    'seed-d1': 'equipment-detail', 'seed-d2': 'equipment-master', 'seed-d3': 'cycle-time',
    'seed-d4': 'productivity-overview', 'seed-d5': 'execution-detail', 'seed-d6': 'metric-detail',
  };
  if (storedUsage().length === 0 && Object.values(usageMenus).every(id => registry.menus.some(menu => menu.id === id))) seedUsageNext(Date.now(), usageMenus);
  const hooks = e2eHooks();
  hooks.endpoints?.(MOCK_ENDPOINTS, MOCK_ACTIONS);
  exposeMock(registry);
  const directory = hooks.directory ?? MOCK_DIRECTORY;
  const adapter = createMockAdapter({ equipmentAxes: EQUIPMENT_AXES, endpoints: MOCK_ENDPOINTS, registry, permissions: registry.permissions, auditEvents: MOCK_AUDIT_EVENTS, actions: MOCK_ACTIONS, people: directory });
  const savedViews = createLocalSavedViewStore({
    seed: { ...defaultSavedViewSeed, directory },
    menuPermissionsOf: menuId => { try { return menuPermissions(registry.menuById(menuId)); } catch { return undefined; } },
    spaceOf: menuId => registry.has(menuId) ? registry.spaceOf(registry.menuById(menuId))?.id : undefined,
    sessionPermissions: () => adapter.session().user.permissions,
  });
  // Development assembly only: the black-box E2E reads the raw usage rows (not exposed by any adapter port) to check the entry's
  // `via`/`fromMenuId` (#605). `NODE_ENV` is `development` only on the dev server and the E2E build (vitest and `--mode mock` builds differ), so never in a `--mode mock` demo build and never in a production graph.
  if (process.env.NODE_ENV === 'development') (window as unknown as { __apUsageEvents?: () => unknown }).__apUsageEvents = () => storedUsage().map(row => ({ ...row }));
  const appAdapter: typeof adapter = { ...adapter, async auditTrail(query, signal) {
      const response = await adapter.auditTrail(query, signal);
      if (!response.data) return response;
      return { ...response, data: { ...response.data, items: response.data.items.map(consoleAuditEvent) } };
    }, menuQuery(request, signal) {
      // Mock analysis is in-process, so browser Network cannot count it. Endpoint-only marks give
      // the committed harness an observable request seam without copying any Context/filter values.
      performance.mark('platform:mock-menu-query', { detail: { endpoint: request.endpoint } });
      return adapter.menuQuery(request, signal);
    } };
  return {
    adapter: hooks.adapter?.(appAdapter) ?? appAdapter,
    ...(import.meta.env.DEV && (hooks.featureApiPath === window.location.pathname
      || (import.meta.env.VITE_AP_WP8_MOCK === '1' && window.location.pathname.endsWith('/operations/permission-grants')))
      ? { featureApi: { basePath: WP8_GRANTS_MOCK_PATH, onSessionLost: () => {} } }
      : {}),
    topBarTools: <DevTools />,
    sidebarNotice: <MockNotice />,
    savedViews: hooks.savedViews?.(savedViews) ?? savedViews,
    addressMode: platformAddressMode(),
    addressStates: mockAddressStates(() => adapter.session().user.id),
    shareSnapshots: createLocalShareSnapshotStore({
      getActor: () => {
        const { id: userId, permissions } = adapter.session().user;
        return { userId, permissions, workspaceId: 'mock' };
      },
    }),
    spaceSystems: async () => MOCK_SPACE_SYSTEMS,
  };
};

// The two real sample manifests currently share analytics:view. This dev-only fixture gives HW Time
// an independent gate so the Configuration denial can be exercised through the assembled application.
function configurationLendingDenialEnabled() {
  if (process.env.NODE_ENV !== 'development') return false;
  try { return localStorage.getItem('platform:test:configuration-lending-denial') === '1'; }
  catch { return false; /* The optional fixture is unavailable if browser storage is blocked. */ }
}

/** The Host starts this assembly with the mock-only sample menus (`startupDeclarations`), which only this assembly serves. */
createAssembly.includesMockOnlyMenus = true;

createAssembly.configureDeclarations = input => {
  if (!configurationLendingDenialEnabled()) return input;
  return {
    ...input,
    menus: input.menus.map(menu => menu.id === 'hw-time'
      ? { ...menu, additionalPermissions: [...(menu.additionalPermissions ?? []), 'console:access'] }
      : menu),
  };
};

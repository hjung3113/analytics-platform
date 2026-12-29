// Permissions module barrel. External consumers (composition/core-server.ts wiring, future
// modules that need to assert capability gates) import from here.

export {
  createCheckService,
  memoizeCapabilityChecks,
  type CheckService,
  type CheckServiceDeps,
  type Decision,
  type CapabilityScope,
  type DenyReason,
  type RequestableScope,
  type ActorContext,
  type CheckScope,
  isRequestableDenial,
  resolveGrantedRooms,
  capabilitiesOf,
  createCapabilityRegistry,
  declaredCapabilityProblems,
  relaxesDefaults,
  PLATFORM_CAPABILITY_REGISTRY,
  UnknownCapabilityError,
  type CapabilityRegistry,
  type DeclaredCapability,
  type DeclaredCapabilityInput,
} from './check-service.js';
export {
  toFrontendState,
  type FrontendState,
  type OpenRequestSummary,
  type OpenRequestStatus,
} from './state-mapper.js';
export { permissionsRoutes, type PermissionsRoutesOptions } from './routes.js';
export {
  createRequestService,
  type RequestService,
  type CreatePermissionRequestBody,
  type CreatePermissionRequestResult,
} from './request-service.js';
export {
  createDecisionService,
  type DecisionService,
  type DecisionServiceDeps,
  type DecisionOptions,
} from './decision-service.js';
export {
  createGrantAdminService,
  type GrantAdminService,
  type GrantAdminServiceDeps,
  type GrantAdminServiceOptions,
} from './grant-admin-service.js';

export {
  createPermissionAdminTargetLabelReader,
  createSelectedReadService,
  type SelectedReadService,
} from './selected-read-service.js';
export { permissionRecoveryProjection, countRecoveryPermissionRequests } from './recovery-read.js';

export { parseScopeCatalog, type ScopeCatalog } from './scope-catalog.js';
export {
  createGrantTableScopeResolver,
  grantedRoomsBySite,
  readActiveSiteScopeGrants,
} from './grant-table-scope-resolver.js';

export { createPermissionServices } from './services.js';
export {
  countUndeclaredPermissionRows,
  syncDeclaredCapabilities,
  type UndeclaredPermissionRows,
} from './declared-capabilities-sync.js';

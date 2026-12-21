import { createDepartmentRuleService } from './department-rule-service.js';
import { createDecisionService, type DecisionServiceDeps } from './decision-service.js';
import { createGrantAdminService } from './grant-admin-service.js';
import { createGroupService } from './group-service.js';
import { createRequestService } from './request-service.js';
import { createSelectedReadService } from './selected-read-service.js';
import type { PermissionSourceSummaryRegistry } from './source-summary-provider.js';

/** Module assembly seam: boot wiring chooses the sole Scope source and supplies its catalog. */
export function createPermissionServices(
  deps: DecisionServiceDeps & {
    sourceSummaryProviders?: PermissionSourceSummaryRegistry | undefined;
  },
) {
  return {
    requestService: createRequestService(deps),
    decisionService: createDecisionService(deps),
    grantAdminService: createGrantAdminService(deps),
    groupService: createGroupService(deps),
    departmentRuleService: createDepartmentRuleService(deps),
    selectedReadService: createSelectedReadService(deps),
  };
}

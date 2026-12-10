import type { MenuEndpointDeclaration } from '../menu-dispatch/types.js';
import { applyAdminModuleBypass } from '../permissions/check-service.js';
import type { LogLifecycleContributionDeps } from './deps.js';
import { roundLogAttachmentIds } from './domain/lifecycle-input.js';
import { LOG_MODELS_MENU_ID } from './menu.js';
import { LIFECYCLE_ROUND_MENU_PERMISSION, LIFECYCLE_ROUND_PERMISSION } from './round-actions.js';

const invalidIds = 'attachmentIds must contain 1–1000 distinct UUIDs';

export function roundLogInspectEndpoint(deps: LogLifecycleContributionDeps): MenuEndpointDeclaration {
  return {
    spec: {
      id: 'logLifecycle.roundLogInspect', menuId: LOG_MODELS_MENU_ID, permission: LIFECYCLE_ROUND_MENU_PERMISSION,
      paramKeys: ['attachmentIds'], requiresScope: false, context: {}, mergeTimeDomain: false,
    },
    async authorize(actor, tx) {
      const grant = await deps.checkService.checkCapability(actor, LIFECYCLE_ROUND_PERMISSION,
        { workspace_id: actor.workspace_id }, tx ? { tx } : {});
      return applyAdminModuleBypass(actor.role_level, LIFECYCLE_ROUND_PERMISSION, grant).allow;
    },
    validate: (params) => roundLogAttachmentIds.safeParse(params.attachmentIds).success ? { ok: true } : { ok: false, message: invalidIds },
    async handle({ actor, params, signal }) {
      const ids = roundLogAttachmentIds.safeParse(params.attachmentIds);
      if (!ids.success) return { outcome: 'error', data: null, message: invalidIds };
      const inspected = await deps.roundLogUploads.inspectRoundLogUploads(actor, ids.data, signal);
      if (inspected.status === 'timeout') return { outcome: 'timeout', data: null, message: 'inspection_timeout' };
      if (inspected.status === 'busy') return { outcome: 'error', data: null, message: 'inspection_busy' };
      return { outcome: 'ok', data: { rows: inspected.rows } };
    },
  };
}

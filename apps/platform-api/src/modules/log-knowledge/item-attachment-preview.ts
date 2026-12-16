import { attachmentPreviewRequestSchema, attachmentPreviewSchema, type AttachmentPreviewErrorCode } from '@ap/contract-schemas';
import { ROLE_LEVEL_VALUES } from '@ap/feature-shared';
import { z } from 'zod/v4';

import { currentAuthContext } from '../../lib/auth-context.js';
import { HttpError } from '../../lib/errors.js';
import { markTypedHandler, type EndpointResult, type MenuEndpointDeclaration } from '../menu-dispatch/types.js';
import { holdsPlatformPermission } from '../platform-port/permissions.js';
import type { LogKnowledgeDeps } from './deps.js';
import { LOG_KNOWLEDGE_ITEMS_MENU_ID } from './catalog-menu.js';

export const ITEM_ATTACHMENT_PREVIEW_ENDPOINT_ID = 'logKnowledge.itemAttachmentPreview';

/** Pass the shared preview request (including resume) through with the Item's database key. */
const paramsSchema = attachmentPreviewRequestSchema.extend({ itemId: z.guid(), attachmentId: z.guid() });
const PARAM_KEYS = Object.keys(paramsSchema.shape);

const REFUSAL = {
  'preview.not_found': { outcome: 'ok', data: null, message: 'preview.not_found' },
  'preview.unsupported': { outcome: 'error', data: null, message: 'preview.unsupported' },
  'preview.too_large': { outcome: 'too_large', data: null, message: 'preview.too_large' },
  'preview.timeout': { outcome: 'timeout', data: null, message: 'preview.timeout' },
} as const satisfies Record<AttachmentPreviewErrorCode, EndpointResult>;
const FORBIDDEN = { outcome: 'forbidden', data: null } as const;
const INVALID_MESSAGE = 'invalid attachment preview params';

export function itemAttachmentPreviewEndpoint(deps: Pick<LogKnowledgeDeps, 'checkService' | 'attachmentPreview'>) {
  return markTypedHandler({
    spec: { id: ITEM_ATTACHMENT_PREVIEW_ENDPOINT_ID, menuId: LOG_KNOWLEDGE_ITEMS_MENU_ID, paramKeys: PARAM_KEYS, permission: 'platform:view', requiresScope: false, context: {}, mergeTimeDomain: false } as const,
    authorize: async (actor, tx) => currentAuthContext().kind === 'session' && holdsPlatformPermission(deps.checkService, actor, 'platform:view', tx ? { tx } : {}),
    validate: params => paramsSchema.safeParse(params).success ? { ok: true } : { ok: false, message: INVALID_MESSAGE },
    async handle({ actor, params, signal }) {
      if (currentAuthContext().kind !== 'session') return FORBIDDEN;
      const parsed = paramsSchema.safeParse(params);
      if (!parsed.success) return { outcome: 'error', data: null, message: INVALID_MESSAGE } as const;
      // The session's role level is one of the closed set; anything else is not an actor the read gate can judge.
      const roleLevel = ROLE_LEVEL_VALUES.find(level => level === actor.role_level);
      if (!roleLevel) return FORBIDDEN;
      const { itemId, ...request } = parsed.data;
      if (!deps.attachmentPreview) throw new Error('The attachment preview port is unavailable');
      try {
        const result = await deps.attachmentPreview.previewAttachment({
          actor: { actor_id: actor.actor_id, workspace_id: actor.workspace_id, role_level: roleLevel },
          request,
          parent: { kind: 'knowledge_item', id: itemId },
          ...(signal ? { signal } : {}),
        });
        if (!result.ok) return REFUSAL[result.code];
        return { outcome: 'ok', data: attachmentPreviewSchema.parse(result.preview) };
      } catch (err) {
        // A hidden Item answers like a missing one, before audit and storage reads.
        // The gate refused before its audit and before any byte.
        if (err instanceof HttpError && err.code === 'permission.denied') return REFUSAL['preview.not_found'];
        throw err;
      }
    },
  } satisfies MenuEndpointDeclaration);
}

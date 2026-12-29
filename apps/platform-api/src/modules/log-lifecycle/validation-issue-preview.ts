// `issueAttachmentPreview` (#3807 c1): one window of a file attached to a validation issue, read on the server by the
// Attachments preview (`previewAttachment`), never through an HTTP route of its own. Same gate as the other issue reads
// (human session, `platform:view`); the file is previewed only as a file of the named issue, and the issue's read right
// judges it as on download (`issueAttachmentParent`, which also writes the body-free read audit with the window).
//
// Answers in the menu-query envelope: a file that is not an active file of this issue (unknown, unlinked, linked
// elsewhere, deleted, another workspace's) and a file of an issue the reader may not see both answer `ok` with
// `data: null`, as every lifecycle read answers a missing or hidden target (LLC-14: a hidden id is indistinguishable
// from a missing one), carrying the contract's `preview.not_found` as its message so the preview names the state;
// `preview.unsupported` is an `error`, `preview.too_large` and `preview.timeout` their own outcomes, each with the code
// as message. A success is parsed by the contract's `attachmentPreviewSchema` before it leaves.

import { attachmentPreviewRequestSchema, attachmentPreviewSchema, type AttachmentPreviewErrorCode } from '@ap/contract-schemas';
import { ROLE_LEVEL_VALUES } from '@ap/feature-shared';
import { z } from 'zod/v4';

import { currentAuthContext } from '../../lib/auth-context.js';
import { HttpError } from '../../lib/errors.js';
import { markTypedHandler, type EndpointResult, type MenuEndpointDeclaration } from '../menu-dispatch/types.js';
import { holdsPlatformPermission } from '../platform-port/permissions.js';
import type { LogLifecycleContributionDeps } from './deps.js';
import { LOG_MODELS_MENU_ID } from './menu.js';

export const ISSUE_ATTACHMENT_PREVIEW_ENDPOINT_ID = 'logLifecycle.issueAttachmentPreview';

/** Pass the shared preview request (including resume) through with the issue's database key. */
const paramsSchema = attachmentPreviewRequestSchema.extend({ issueId: z.guid(), attachmentId: z.guid() });
const PARAM_KEYS = Object.keys(paramsSchema.shape);

const REFUSAL = {
  'preview.not_found': { outcome: 'ok', data: null, message: 'preview.not_found' },
  'preview.unsupported': { outcome: 'error', data: null, message: 'preview.unsupported' },
  'preview.too_large': { outcome: 'too_large', data: null, message: 'preview.too_large' },
  'preview.timeout': { outcome: 'timeout', data: null, message: 'preview.timeout' },
} as const satisfies Record<AttachmentPreviewErrorCode, EndpointResult>;
const FORBIDDEN = { outcome: 'forbidden', data: null } as const;
const INVALID_MESSAGE = 'invalid attachment preview params';

export function issueAttachmentPreviewEndpoint(deps: Pick<LogLifecycleContributionDeps, 'checkService' | 'attachmentPreview'>) {
  return markTypedHandler({
    spec: { id: ISSUE_ATTACHMENT_PREVIEW_ENDPOINT_ID, menuId: LOG_MODELS_MENU_ID, paramKeys: PARAM_KEYS, permission: 'platform:view', requiresScope: false, context: {}, mergeTimeDomain: false },
    authorize: async (actor, tx) => currentAuthContext().kind === 'session' && holdsPlatformPermission(deps.checkService, actor, 'platform:view', tx ? { tx } : {}),
    validate: params => paramsSchema.safeParse(params).success ? { ok: true } : { ok: false, message: INVALID_MESSAGE },
    async handle({ actor, params, signal }) {
      if (currentAuthContext().kind !== 'session') return FORBIDDEN;
      const parsed = paramsSchema.safeParse(params);
      if (!parsed.success) return { outcome: 'error', data: null, message: INVALID_MESSAGE };
      // The session's role level is one of the closed set; anything else is not an actor the read gate can judge.
      const roleLevel = ROLE_LEVEL_VALUES.find(level => level === actor.role_level);
      if (!roleLevel) return FORBIDDEN;
      const { issueId, ...request } = parsed.data;
      try {
        const result = await deps.attachmentPreview.previewAttachment({
          actor: { actor_id: actor.actor_id, workspace_id: actor.workspace_id, role_level: roleLevel },
          request,
          parent: { kind: 'validation_issue', id: issueId },
          ...(signal ? { signal } : {}),
        });
        if (!result.ok) return REFUSAL[result.code];
        return { outcome: 'ok', data: attachmentPreviewSchema.parse(result.preview) };
      } catch (err) {
        // The issue's read rule refused the reader: the issue is hidden from them, so its file is missing too (LLC-14).
        // The gate refused before its audit and before any byte.
        if (err instanceof HttpError && err.code === 'permission.denied') return REFUSAL['preview.not_found'];
        throw err;
      }
    },
  } satisfies MenuEndpointDeclaration);
}

import {
  ROUND_LOG_ENTRY_PREVIEW_ID, ROUND_LOG_ENTRY_PREVIEW_INVALID, ROUND_LOG_ENTRY_PREVIEW_PARAMS,
  ROUND_LOG_PREVIEW_REFUSALS, roundLogEntryPreviewRequestSchema,
  roundLogEntryPreviewSchema, type RoundLogPreviewRefusal,
} from '@ap/contract-schemas';
import { parseRoundLogFileRef } from '@ap/contract-schemas/log-archive-inspector';
import { ROLE_LEVEL_VALUES } from '@ap/feature-shared';
import { and, eq, sql } from 'drizzle-orm';

import { roundLogFiles } from '../../db/schema/log-lifecycle.js';
import { currentAuthContext } from '../../lib/auth-context.js';
import { HttpError } from '../../lib/errors.js';
import { viewerOf } from '../log-knowledge/index.js';
import type { EndpointResult, MenuEndpointDeclaration } from '../menu-dispatch/types.js';
import { holdsPlatformPermission } from '../platform-port/permissions.js';
import type { LogLifecycleContributionDeps } from './deps.js';
import { LOG_MODELS_MENU_ID } from './menu.js';
import { roundVisibleSql } from './repositories/access-visibility.js';

const refusal = (code: RoundLogPreviewRefusal): EndpointResult => ({
  outcome: ROUND_LOG_PREVIEW_REFUSALS[code], data: null, message: code,
});

export function roundLogEntryPreviewEndpoint(deps: LogLifecycleContributionDeps): MenuEndpointDeclaration {
  return {
    spec: {
      id: ROUND_LOG_ENTRY_PREVIEW_ID, menuId: LOG_MODELS_MENU_ID, permission: 'platform:view',
      paramKeys: Object.keys(ROUND_LOG_ENTRY_PREVIEW_PARAMS), requiresScope: false, context: {}, mergeTimeDomain: false,
    },
    authorize: async (actor, tx) => currentAuthContext().kind === 'session' &&
      holdsPlatformPermission(deps.checkService, actor, 'platform:view', tx ? { tx } : {}),
    validate: params => roundLogEntryPreviewRequestSchema.safeParse(params).success
      ? { ok: true } : { ok: false, message: ROUND_LOG_ENTRY_PREVIEW_INVALID },
    async handle({ actor, params, signal }) {
      const role_level = ROLE_LEVEL_VALUES.find(level => level === actor.role_level);
      if (currentAuthContext().kind !== 'session' || !role_level) return { outcome: 'forbidden', data: null };
      const request = roundLogEntryPreviewRequestSchema.safeParse(params);
      const ref = request.success && parseRoundLogFileRef(request.data.fileRef);
      if (!request.success || !ref) return { outcome: 'error', data: null, message: ROUND_LOG_ENTRY_PREVIEW_INVALID };
      const { roundId, line, limit } = request.data;
      const [entry] = await deps.db.select({
        attachmentId: roundLogFiles.attachmentId, entryName: roundLogFiles.entryName,
        contentSha256: roundLogFiles.contentSha256, lineCount: roundLogFiles.lineCount, byteCount: roundLogFiles.byteCount,
      }).from(roundLogFiles).where(and(
        eq(roundLogFiles.workspaceId, actor.workspace_id), eq(roundLogFiles.roundId, roundId),
        eq(roundLogFiles.attachmentId, ref.attachmentId), eq(roundLogFiles.entryName, ref.entryName),
        roundVisibleSql(viewerOf(actor), sql`${roundId}::uuid`),
      )).limit(1);
      if (!entry) return refusal('preview.not_found');
      try {
        const result = await deps.attachmentPreview.previewRoundLogEntry({
          actor: { ...actor, role_level }, roundId, entry, window: { from: line, limit },
          ...(signal ? { signal } : {}),
        });
        return result.ok ? { outcome: 'ok', data: roundLogEntryPreviewSchema.parse(result.preview) } : refusal(result.code);
      } catch (error) {
        if (error instanceof HttpError && error.code === 'permission.denied') return refusal('preview.not_found');
        throw error;
      }
    },
  };
}

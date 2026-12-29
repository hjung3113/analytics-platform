// Ops visibility of the search index (#1506 S-c, design log-knowledge-search §5.1): `logKnowledge.searchIndexStatus` (counts, lag,
// backfill n/N, generations) and `logKnowledge.searchIndexRequeue` (dead notifications -> pending). No screen. They sit on the
// access-management menu behind `knowledge.access.manage` (session-only, Admin through the module bypass): the existing
// admin-style knowledge capability, so no new capability or menu. Counts only, never an Item id. The requeue is not audited: it changes derived index state only, no source data (a new audit event type would need the cross-package audit registry).

import { noReplayTargets } from '../menu-dispatch/replay-targets.js';
import { markTypedHandler, type MenuActionDeclaration, type MenuEndpointDeclaration } from '../menu-dispatch/types.js';
import type { CheckService } from '../permissions/check-service.js';
import { ACCESS_MENU_PERMISSION, accessManageAuthorize, accessMenuAuthorize } from './access-actions.js';
import { LOG_KNOWLEDGE_ACCESS_MENU_ID } from './catalog-menu.js';
import type { LogKnowledgeDeps } from './deps.js';
import { requeueDead, searchIndexStatus } from './repositories/search-index.js';

export function searchIndexEndpoints(deps: LogKnowledgeDeps) {
  return [
    markTypedHandler({
      spec: {
        id: 'logKnowledge.searchIndexStatus' as const,
        menuId: LOG_KNOWLEDGE_ACCESS_MENU_ID,
        paramKeys: [],
        permission: ACCESS_MENU_PERMISSION,
        requiresScope: false,
        context: {},
        mergeTimeDomain: false,
      },
      authorize: accessMenuAuthorize(deps.checkService),
      validate: () => ({ ok: true }),
      async handle(args) {
        return { outcome: 'ok' as const, data: await searchIndexStatus(deps.db, args.actor.workspace_id) };
      },
    } satisfies MenuEndpointDeclaration),
  ];
}

export function searchIndexActions(deps: { checkService: CheckService }) {
  const requeue = markTypedHandler({
    receiptPaths: {},
    replayTargets: noReplayTargets('Search index maintenance returns only a workspace-wide count.'),
    spec: {
      id: 'logKnowledge.searchIndexRequeue' as const,
      menuId: LOG_KNOWLEDGE_ACCESS_MENU_ID,
      inputKeys: [],
      permission: ACCESS_MENU_PERMISSION,
      requiresScope: false,
      concurrency: 'none',
      invalidates: ['logKnowledge.searchIndexStatus'],
    },
    authorize: accessManageAuthorize(deps.checkService),
    validate: () => [],
    async handle(tx, actor) {
      const requeued = await requeueDead(tx, actor.workspace_id);
      return { data: { requeued }, version: null };
    },
  } satisfies MenuActionDeclaration);
  return [requeue];
}

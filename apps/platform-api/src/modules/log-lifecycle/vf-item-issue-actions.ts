// #3809 d: a VF 검토 항목 has no comments of its own; its discussion lives on one linked 사람 등록 항목 (validation issue),
// opened by an explicit create or link. The version of both actions is the item's link state: the client sends
// `expectedVersion: 'unlinked'`, and an item that already has a link answers `conflict` with the linked issue id as the
// version (`'linked'` when the actor cannot see that issue); a re-send with that version is `invalid` (`already_linked`).
// The rights and visibility follow `validation-issue-actions.ts`.
import type { Capability } from '@ap/feature-shared';
import { z } from 'zod';

import type { Tx } from '../../db/tx.js';
import { currentAuthContext } from '../../lib/auth-context.js';
import { createAuditService } from '../core/audit/audit-service.js';
import { viewerOf, type Viewer } from '../log-knowledge/index.js';
import { replayField, replayTargetsOf } from '../menu-dispatch/replay-targets.js';
import { markTypedHandler, MenuActionForbiddenError, MenuActionInvalidError } from '../menu-dispatch/types.js';
import { holdsMenuPermission, type PlatformActor } from '../platform-port/permissions.js';
import { LOG_LIFECYCLE_AUDIT_EVENTS } from './audit-events.js';
import type { LogLifecycleDeps } from './deps.js';
import { vfRowId } from './domain/vf-human-input.js';
import { ISSUE_CREATE_TEXT } from './domain/validation-issue-input.js';
import { vfItemIdField } from './domain/vf-review-snapshot.js';
import {
  insertVfItemIssueLink, lockVfItemIssueLink, lockVfItemIssueProject, readVfItemIssueLink, vfItemIssueRequestTarget, vfItemIssueTarget,
} from './repositories/vf-item-issue-links.js';
import { issueOwner, lockIssueRound, missing } from './repositories/validation-issue-write.js';
import { fieldErrors as issueFieldErrors, withNotFoundTranslation } from './validation-issue-actions.js';
import { createValidationIssueService } from './validation-issue-service.js';

/** The version of an item with no link; any other version names the existing link. */
const UNLINKED_VERSION = 'unlinked';
/** The version of a link whose issue the actor cannot see: the conflict never discloses that issue's id. */
const HIDDEN_LINK_VERSION = 'linked';

const target = { requestId: vfRowId, itemId: vfItemIdField };
const schemas = {
  vfItemCreateIssue: z.object({ ...target, ...ISSUE_CREATE_TEXT, body: ISSUE_CREATE_TEXT.body.optional() }).strict(),
  vfItemLinkIssue: z.object({ ...target, issueId: vfRowId }).strict(),
};
type Name = keyof typeof schemas;
const rights: Record<Name, { permission: string; capability: Capability }> = {
  vfItemCreateIssue: { permission: 'lifecycle:issue-contribute', capability: 'lifecycle.issue.contribute' },
  vfItemLinkIssue: { permission: 'lifecycle:issue-link', capability: 'lifecycle.issue.link' },
};
/**
 * #3809 e: the item, its request and Round are visible but the project is not. The visible Round already names the
 * project, so this is a refused right (`forbidden`, as for a visible target without the capability), never a missing target.
 */
const PROJECT_HIDDEN = Symbol('project hidden');
const fieldErrors = (issues: z.ZodIssue[]) => issues.map(e => ({ path: e.path.map(String), code: e.code === 'custom' ? e.message : 'malformed' }));

export function vfItemIssueActions(deps: LogLifecycleDeps) {
  const audit = createAuditService(LOG_LIFECYCLE_AUDIT_EVENTS);
  const issues = createValidationIssueService(deps);

  return (Object.keys(schemas) as Name[]).map(name => {
    const schema = schemas[name];
    const { permission, capability } = rights[name];
    const allowed = async (actor: PlatformActor, tx: Tx) =>
      currentAuthContext().kind === 'session' && holdsMenuPermission(deps.checkService, actor, capability, { tx });
    const parse = (input: unknown) => {
      const parsed = schema.safeParse(input);
      if (!parsed.success) throw new MenuActionInvalidError(fieldErrors(parsed.error.issues));
      return parsed.data;
    };

    /**
     * The item in the request's current snapshot and, for a link, the actor's visible issue of the same project; a hidden
     * item, request or issue is missing. Judged in that order, so a hidden project answers before any issue is looked at.
     */
    async function visibleTarget(tx: Tx, viewer: Viewer, input: unknown) {
      const parsed = schema.safeParse(input);
      if (!parsed.success) return null;
      const v = parsed.data;
      const found = await vfItemIssueTarget(tx, viewer, v) ?? missing();
      if (!found.projectVisible) return PROJECT_HIDDEN;
      if ('issueId' in v) {
        const issue = await issueOwner(tx, viewer, v.issueId);
        // Another project's issue answers like a missing one: the project of a hidden id is never disclosed.
        if (issue.project_id !== found.projectId) missing();
        return { ...found, issue };
      }
      return found;
    }

    return markTypedHandler(withNotFoundTranslation({
      receiptPaths: { targets: ['issueId'] },
      replayTargets: (input, receipt) => {
        const issueIds = [input.issueId, replayField(receipt, 'issueId')].filter(id => typeof id === 'string');
        return replayTargetsOf(['lifecycle.vfIssueRequest', JSON.stringify([input.requestId, ...new Set(issueIds)])]);
      },
      spec: {
        id: `logLifecycle.${name}`, menuId: 'log-model-round', inputKeys: Object.keys(schema.shape), permission,
        requiresScope: false, concurrency: 'version', invalidates: ['logLifecycle.vfReviewItems'],
      },
      async authorize(actor, tx, input) {
        // Every token is refused before any statement; a hidden target is missing before the capability refusal.
        if (currentAuthContext().kind !== 'session') return false;
        const parsed = schema.safeParse(input);
        if (!parsed.success) return allowed(actor, tx);
        const viewer = viewerOf(actor);
        const request = await vfItemIssueRequestTarget(tx, viewer, parsed.data.requestId) ?? missing();
        if (!request.projectVisible || !await allowed(actor, tx)) {
          // Preserve the missing-target result before disclosing a rights denial.
          await visibleTarget(tx, viewer, input);
          return false;
        }
        if ('issueId' in parsed.data) {
          const issue = await issueOwner(tx, viewer, parsed.data.issueId);
          if (issue.project_id !== request.projectId) missing();
        }
        return true;
      },
      authorizeAtCommit: allowed,
      async authorizeKeyMismatch(actor, tx, input) {
        return await visibleTarget(tx, viewerOf(actor), input) !== PROJECT_HIDDEN;
      },
      validate(input) {
        const parsed = schema.safeParse(input);
        return parsed.success ? [] : fieldErrors(parsed.error.issues);
      },
      // The item lock serialises racing writers, so a second call meets the committed link here and never the primary key.
      async currentVersion(tx, actor, input) {
        const v = parse(input);
        const viewer = viewerOf(actor);
        if (!await vfItemIssueTarget(tx, viewer, v)) return null;
        await lockVfItemIssueLink(tx, viewer.workspaceId, v);
        const link = await readVfItemIssueLink(tx, viewer, v);
        return link ? link.issueId ?? HIDDEN_LINK_VERSION : UNLINKED_VERSION;
      },
      async handle(tx, actor, input) {
        const v = parse(input);
        const viewer = viewerOf(actor);
        // Under the item lock `currentVersion` took: a client that re-sends the version a conflict returned meets the link here.
        if (await readVfItemIssueLink(tx, viewer, v)) throw new MenuActionInvalidError([{ path: ['expectedVersion'], code: 'already_linked' }]);
        // Judge both ends on a fresh statement after the project lock wait, before any issue write.
        if (!await lockVfItemIssueProject(tx, viewer, v.requestId)) missing();
        const found = await visibleTarget(tx, viewer, v);
        if (found === PROJECT_HIDDEN) throw new MenuActionForbiddenError();
        if (!found) missing();
        let issueId: string;
        if ('issue' in found) {
          // Stabilise the issue's project -> Round -> owner access like every issue write.
          await lockIssueRound(tx, viewer, found.issue.project_id, found.issue.first_round_id);
          issueId = found.issue.id;
        } else if ('title' in v) {
          const { projectId, roundId } = found;
          // The register path itself: its rules, its locks (project -> Round -> owner access) and its audit row.
          try {
            ({ id: issueId } = await issues.handle(tx, actor, 'create', { projectId, firstRoundId: roundId, title: v.title, body: v.body ?? v.title }));
          } catch (e) { return issueFieldErrors(e); }
        } else {
          missing();
        }
        // Waits on the Round or its owner can outlast project access. A refusal here also rolls back the register and its audit.
        const finalTarget = await visibleTarget(tx, viewer, v);
        if (finalTarget === PROJECT_HIDDEN) throw new MenuActionForbiddenError();
        if (!finalTarget) missing();
        if (!await insertVfItemIssueLink(tx, viewer, { requestId: v.requestId, itemId: v.itemId, issueId })) {
          throw new Error('VF item issue link written outside its item lock');
        }
        await audit.record(tx, {
          workspace_id: viewer.workspaceId, actor_id: viewer.actorId, event_type: 'lifecycle.validation_issue.vf_item_linked',
          subject_type: 'validation_issue', subject_id: issueId, summary: 'VF review item linked to a validation issue',
          detail: { requestId: v.requestId, itemId: v.itemId },
        });
        return { data: { issueId }, version: issueId } satisfies { data: { issueId: string }; version: string };
      },
    }));
  });
}

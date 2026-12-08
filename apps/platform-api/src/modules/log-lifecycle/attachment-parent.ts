// The two non-VOC attachment parents of log-lifecycle, each judged by the right to read its parent and never by VOC
// rights. The workspace is also gated by the attachment's storage-key prefix before a reader runs.
//
// `validation_round` (#1451, design D6): read right = `platform:view` (every workspace user) and the round exists in the
// actor's workspace and its model / SW version is visible to the actor (#1504). A round of another workspace, a hidden
// round, an unknown round id and a missing `platform:view` all answer `permission.denied`. The write right
// (`lifecycle.round.manage`) is the `roundEvidenceAttach` action's.
//
// `validation_issue` (#3807 b, ADR-0182): read right = the right to read the parent issue (`issueVisibleSql`, the rule
// of `readIssueDetail` and `discussionVisible`) behind `platform:view`. Every read (download; preview from #3807 c1)
// first writes one body-free `attachment_read` audit row; a file is never returned without it. The write right
// (`lifecycle.issue.contribute`) is the `validationIssueAttachFiles` action's.

import { sql } from 'drizzle-orm';
import { HttpError } from '../../lib/errors.js';
import type { AttachmentParentReader } from '../attachments/index.js';
import { createAuditService } from '../core/audit/audit-service.js';
import { viewerOf } from '../log-knowledge/index.js';
import { holdsPlatformPermission } from '../platform-port/permissions.js';
import type { LogLifecycleDeps } from './deps.js';
import { roundInWorkspace } from './repositories/lifecycle-read.js';
import { issueVisibleSql } from './repositories/validation-issue-read.js';

const audit = createAuditService();

export function roundAttachmentParent(deps: Pick<LogLifecycleDeps, 'db' | 'checkService'>): AttachmentParentReader {
  const denied = () => new HttpError('permission.denied', 'attachment not accessible to caller');
  return {
    kind: 'validation_round',
    async assertCanRead({ actor, row }) {
      if (!row.parent_id) throw denied();
      if (!(await holdsPlatformPermission(deps.checkService, actor, 'platform:view'))) throw denied();
      if (!(await roundInWorkspace(deps.db, actor.workspace_id, row.parent_id, viewerOf(actor)))) throw denied();
    },
  };
}

export function issueAttachmentParent(deps: Pick<LogLifecycleDeps, 'db' | 'checkService'>): AttachmentParentReader {
  const denied = () => new HttpError('permission.denied', 'attachment not accessible to caller');
  return {
    kind: 'validation_issue',
    async assertCanRead({ actor, row }) {
      if (!row.parent_id) throw denied();
      if (!(await holdsPlatformPermission(deps.checkService, actor, 'platform:view'))) throw denied();
      const issue = await deps.db.execute(sql`select i.id from log_lifecycle.validation_issue i
        where i.workspace_id = ${actor.workspace_id}::uuid and i.id = ${row.parent_id}::uuid and ${issueVisibleSql(viewerOf(actor), sql`i`)}`);
      if (!issue.rows.length) throw denied();
    },
    // Ids and the way of reading only: the filename can hold PII (ATT-04) and the bytes never enter audit.
    async recordRead({ actor, attachmentId, row, via }) {
      if (!row.parent_id) throw denied();
      const entry = {
        workspace_id: actor.workspace_id,
        actor_id: actor.actor_id,
        event_type: 'attachment_read',
        subject_type: 'attachment',
        subject_id: attachmentId,
        summary: 'attachment read',
        detail: { attachment_id: attachmentId, parent_kind: 'validation_issue', parent_id: row.parent_id, via },
      } as const;
      // Its own transaction, committed before any byte is served: a read is recorded even if the transfer then fails.
      await deps.db.transaction(own => audit.record(own, entry));
    },
  };
}

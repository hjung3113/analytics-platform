// The attachment parents of log-lifecycle, each judged by the right to read its parent and never by VOC
// rights. The workspace is also gated by the attachment's storage-key prefix before a reader runs.
//
// `validation_round` (#1451, design D6): read right = `platform:view` (every workspace user) and the round exists in the
// actor's workspace and its model / SW version is visible to the actor (#1504). A round of another workspace, a hidden
// round, an unknown round id and a missing `platform:view` all answer `permission.denied`. The write right
// (`lifecycle.round.manage`) is the `roundEvidenceAttach` action's.
//
// `validation_issue` (#3807 b, ADR-0182): read right = the right to read the parent issue (`issueVisibleSql`, the rule
// of `readIssueDetail` and `discussionVisible`) behind `platform:view`. Every read (download; preview, #3807 c1, with its
// row window) first writes one body-free `attachment_read` audit row; a file is never returned without it. The write right
// (`lifecycle.issue.contribute`) is the `validationIssueAttachFiles` action's.

import { sql } from 'drizzle-orm';
import { HttpError } from '../../lib/errors.js';
import { type AttachmentParentReader, recordAttachmentRead } from '../attachments/index.js';
import { viewerOf } from '../log-knowledge/index.js';
import { holdsPlatformPermission } from '../platform-port/permissions.js';
import type { LogLifecycleDeps } from './deps.js';
import { roundInWorkspace } from './repositories/lifecycle-read.js';
import { projectVisible } from './repositories/access-visibility.js';
import { issueVisibleSql } from './repositories/validation-issue-read.js';

export function roundAttachmentParent(deps: Pick<LogLifecycleDeps, 'db' | 'checkService'>): AttachmentParentReader {
  const denied = () => new HttpError('permission.denied', 'attachment not accessible to caller');
  return {
    kind: 'validation_round',
    async assertCanRead({ actor, row, tx }) {
      if (!row.parent_id) throw denied();
      if (!(await holdsPlatformPermission(deps.checkService, actor, 'platform:view', ...(tx ? [{ tx }] as const : [])))) throw denied();
      if (!(await roundInWorkspace(tx ?? deps.db, actor.workspace_id, row.parent_id, viewerOf(actor)))) throw denied();
    },
  };
}

export function roundLogAttachmentParent(deps: Pick<LogLifecycleDeps, 'db' | 'checkService'>): AttachmentParentReader {
  return {
    ...roundAttachmentParent(deps),
    kind: 'validation_round_log',
    recordRead: (input) => recordAttachmentRead(deps.db, 'validation_round_log', input),
  };
}

export function issueAttachmentParent(deps: Pick<LogLifecycleDeps, 'db' | 'checkService'>): AttachmentParentReader {
  const denied = () => new HttpError('permission.denied', 'attachment not accessible to caller');
  return {
    kind: 'validation_issue',
    async assertCanRead({ actor, row, tx }) {
      if (!row.parent_id) throw denied();
      if (!(await holdsPlatformPermission(deps.checkService, actor, 'platform:view', ...(tx ? [{ tx }] as const : [])))) throw denied();
      const issue = await (tx ?? deps.db).execute(sql`select i.id from log_lifecycle.validation_issue i
        where i.workspace_id = ${actor.workspace_id}::uuid and i.id = ${row.parent_id}::uuid and ${issueVisibleSql(viewerOf(actor), sql`i`)}`);
      if (!issue.rows.length) throw denied();
    },
    // The Attachments module's one writer: ids, the way of reading and a preview's row window only, never the file name (ATT-04, ATT-12).
    recordRead: (input) => recordAttachmentRead(deps.db, 'validation_issue', input),
  };
}

export function projectAttachmentParent(deps: Pick<LogLifecycleDeps, 'db' | 'checkService'>): AttachmentParentReader {
  return {
    kind: 'development_project',
    async assertCanRead({ actor, row, tx }) {
      if (!row.parent_id
        || !(await holdsPlatformPermission(deps.checkService, actor, 'platform:view', ...(tx ? [{ tx }] as const : [])))
        || !(await projectVisible(tx ?? deps.db, viewerOf(actor), row.parent_id))) {
        throw new HttpError('permission.denied', 'attachment not accessible to caller');
      }
    },
    recordRead: (input) => recordAttachmentRead(deps.db, 'development_project', input),
  };
}

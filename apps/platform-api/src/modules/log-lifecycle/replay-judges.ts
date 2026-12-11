import { sql } from 'drizzle-orm';

import { HttpError } from '../../lib/errors.js';
import { listAttachmentsByParent } from '../attachments/index.js';
import { viewerOf } from '../log-knowledge/index.js';
import { replayVisibility } from '../menu-dispatch/replay-targets.js';
import type { ReplayJudge } from '../menu-dispatch/types.js';
import { attemptVisibleSql, vfRequestVisible } from './repositories/access-visibility.js';
import { lockProject } from './repositories/lifecycle-write.js';
import { issueOwner, lockIssueRound, occurrenceOwner, roundOwner } from './repositories/validation-issue-write.js';
import { vfItemIssueReplayVisibility } from './repositories/vf-item-issue-links.js';
import { vfFollowupVisible } from './repositories/vf-followups.js';
import { lockArchiveOwner } from './round-log-file-delete.js';

const visibleBy = (predicate: typeof attemptVisibleSql): ReplayJudge => async (tx, actor, id) => {
  const { rows } = await tx.execute(sql`select ${predicate(viewerOf(actor), sql`${id}::uuid`)} as visible`);
  return replayVisibility(rows[0]?.visible === true);
};

const visibleUnderLock = (judge: ReplayJudge): ReplayJudge => async (tx, actor, id) => {
  try {
    return await judge(tx, actor, id);
  } catch (error) {
    if (error instanceof HttpError && error.code === 'not_found.record') return 'missing';
    throw error;
  }
};

export const lifecycleReplayJudges = {
  'lifecycle.project': async (tx, actor, id) => replayVisibility(!!await lockProject(tx, actor.workspace_id, id, viewerOf(actor))),
  'lifecycle.projectMaterials': async (tx, actor, key) => {
    const [projectId, ...attachmentIds] = JSON.parse(key) as [string, ...string[]];
    const viewer = viewerOf(actor);
    const rows = await listAttachmentsByParent(tx, {
      workspaceId: viewer.workspaceId, parentKind: 'development_project', parentId: projectId, attachmentIds,
    });
    return replayVisibility(rows.length === attachmentIds.length);
  },
  'lifecycle.round': visibleUnderLock(async (tx, actor, id) => {
    const viewer = viewerOf(actor);
    await lockIssueRound(tx, viewer, await roundOwner(tx, viewer, id), id, 'round');
    return 'visible';
  }),
  'lifecycle.roundLogArchive': async (tx, actor, id) => replayVisibility(!!await lockArchiveOwner(tx, actor, id)),
  'lifecycle.request': async (tx, actor, id) => replayVisibility(await vfRequestVisible(tx, viewerOf(actor), id)),
  'lifecycle.attempt': visibleBy(attemptVisibleSql),
  'lifecycle.followup': async (tx, actor, id) => replayVisibility(await vfFollowupVisible(tx, viewerOf(actor), id)),
  'lifecycle.vfIssueRequest': async (tx, actor, key) => {
    const [requestId, ...issueIds] = JSON.parse(key) as [string, ...string[]];
    return vfItemIssueReplayVisibility(tx, viewerOf(actor), requestId, issueIds);
  },
  'lifecycle.issue': visibleUnderLock(async (tx, actor, id) => {
    const viewer = viewerOf(actor);
    const issue = await issueOwner(tx, viewer, id);
    await lockIssueRound(tx, viewer, issue.project_id, issue.first_round_id);
    await issueOwner(tx, viewer, id);
    return 'visible';
  }),
  'lifecycle.occurrence': visibleUnderLock(async (tx, actor, id) => {
    const viewer = viewerOf(actor);
    const occurrence = await occurrenceOwner(tx, viewer, id);
    await lockIssueRound(tx, viewer, occurrence.project_id, occurrence.round_id);
    await occurrenceOwner(tx, viewer, id);
    return 'visible';
  }),
} satisfies Readonly<Record<string, ReplayJudge>>;

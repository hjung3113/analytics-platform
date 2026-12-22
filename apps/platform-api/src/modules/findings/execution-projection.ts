import type { Tx } from '../../db/tx.js';
import { selectActiveLinksForEndpoint } from '../entity-links/commands.js';
import type { FindingExecutionReconciler } from '../entity-links/index.js';
import { lockFindingById, updateFindingLinkedTask } from './repo.js';

/** Newest first (`created_at`, then `id`), as `selectActiveLinksForEndpoint` answers. */
export async function activeFindingTaskLinks(
  tx: Tx,
  input: { workspaceId: string; findingId: string },
) {
  const links = await selectActiveLinksForEndpoint(tx, {
    workspaceId: input.workspaceId,
    endpointType: 'finding',
    endpointId: input.findingId,
    side: 'source',
  });
  return links.filter(
    (link) => link.target_type === 'task' && link.relation_type === 'requested_task',
  );
}

/**
 * A field that names a Task without an active link moves to the oldest active one, or to null when none is left.
 * Caller holds the workspace recovery lock; Findings alone writes its projection.
 */
export const reconcileFindingExecution: FindingExecutionReconciler = async (tx, input) => {
  const finding = await lockFindingById(tx, input);
  if (!finding || finding.linked_task_id === null) return;
  const links = await activeFindingTaskLinks(tx, input);
  if (links.some((link) => link.target_id === finding.linked_task_id)) return;
  await updateFindingLinkedTask(tx, { ...input, taskId: links.at(-1)?.target_id ?? null });
};

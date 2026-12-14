import { personFallbackLabel } from '@ap/ui';
import { FeatureDetailDrawer } from '@ap/feature-bridge';
import { useTaskDetailParts, useTaskManagedSystemNames, useWorkspaceActors } from '@ap/feature-screens/operator-screens/task-detail';

/**
 * The Task detail of Task 목록 and 내 Task in the shell detail slot. It renders inside `FeatureBridge` (the feature providers) and portals into the slot through
 * `FeatureDetailDrawer`; `onClose` drops `focus`. Key it on the Task.
 */
export function TaskDetailDrawer({ taskId, view, onClose }: { taskId: string; view: 'backlog' | 'my'; onClose: () => void }) {
  const { actors, isPending: actorsPending } = useWorkspaceActors();
  const actorNamesById = new Map((actors ?? []).map(actor => [
    actor.id,
    personFallbackLabel({ id: actor.id, displayName: actor.display_name, email: actor.email, unavailableText: '' }),
  ]));
  const parts = useTaskDetailParts({ taskId, view, onClose, titleInHeader: true, actorNamesById, actorsPending, managedSystemNamesById: useTaskManagedSystemNames() });
  return <FeatureDetailDrawer copyPage={null} parts={parts} onClose={onClose} requestClose={parts.requestClose} />;
}

/** What `TaskBoardScreen` hands `renderDetail` (the board owns the move and the close). */
export type BoardDetailOptions = {
  actorNamesById: ReadonlyMap<string, string>;
  actorsPending?: boolean | undefined;
  managedSystemNamesById: ReadonlyMap<string, string>;
  hasActionFooter: boolean;
  onMoveToNextStatus(taskId: string): void;
  onClose(): void;
};

/** The board's Task detail, rendered in place by the screen (`renderDetail`): the standalone order, body then the next-status footer. Key it on the Task. */
export function BoardTaskDrawer({ taskId, onClose, ...options }: { taskId: string } & BoardDetailOptions) {
  // The next-status footer stays at the end of the body (the board's standalone order), not in the drawer's footer slot.
  const { footer, ...parts } = useTaskDetailParts({ taskId, view: 'board', onClose, titleInHeader: true, ...options });
  return <FeatureDetailDrawer copyPage={null} parts={{ ...parts, body: <>{parts.body}{footer}</> }} onClose={onClose} requestClose={parts.requestClose} />;
}

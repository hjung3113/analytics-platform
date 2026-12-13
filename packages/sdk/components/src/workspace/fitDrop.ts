import type { MoveEdit } from '../dock/dockMoveGeometry';
import { applyWorkspaceCommands } from './state/scope';

export function projectFitDrop(
  previous: Parameters<typeof applyWorkspaceCommands>[0],
  context: Parameters<typeof applyWorkspaceCommands>[2],
  edit: MoveEdit,
) {
  const current = previous.state.layout;
  if (current.mode !== 'fit' || 'below' in edit.target) return null;
  const next = applyWorkspaceCommands(previous, [{ type: 'engineEdit', edit }], context).state.layout;
  return next !== current && next.mode === 'fit' ? next : null;
}

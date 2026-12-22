import { sameDrawing } from '../chart/chartDrawing';
import { observe } from '../observation';
import type { Command, WorkspaceState } from './state/types';

type Shown = { state: WorkspaceState; scope: string | null; compact: boolean };

/**
 * States that the arrangement a workspace shows was committed with another value after commands it sent, stored or compact alike
 * (`observation.ts`). Commands of one commit are named together: the commit does not tell which of them made the change.
 */
export function createEditObserver() {
  let sent: string[] = [];
  let taken: string[] = [];
  let shown: Shown | null = null;
  return {
    send(commands: readonly Command[]) {
      sent = commands.map(command => (command.type === 'engineEdit' ? `engineEdit:${command.edit.kind}` : command.type));
    },
    /** The commands sent last put a state on its way to a commit. Without this call they changed nothing and wait for no commit. */
    take() {
      taken.push(...sent);
      sent = [];
    },
    commit(next: Shown) {
      const commands = taken;
      const before = shown;
      taken = [];
      shown = next;
      // Another scope, or the other side of `compactBelow`, shows another arrangement: that difference is not an edit.
      if (!commands.length || before?.scope !== next.scope || before.compact !== next.compact) return;
      if (!sameDrawing(before.state, next.state)) observe('workspace-edit', { commands });
    },
  };
}

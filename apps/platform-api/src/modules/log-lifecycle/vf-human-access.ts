import type { Capability } from '@ap/feature-shared';

import type { Tx } from '../../db/tx.js';
import { currentAuthContext } from '../../lib/auth-context.js';
import { HttpError } from '../../lib/errors.js';
import { viewerOf, type Viewer } from '../log-knowledge/index.js';
import { MenuActionForbiddenError } from '../menu-dispatch/types.js';
import type { CheckService } from '../permissions/check-service.js';
import type { PlatformActor } from '../platform-port/permissions.js';
import { vfRowId } from './domain/vf-human-input.js';
import { vfRequestVisible } from './repositories/access-visibility.js';
import { actorIsHuman } from './repositories/gate.js';

export const vfRequestNotFound = () => new HttpError('not_found.record', 'validation request not found');

export function vfHumanAccess(
  checkService: CheckService, capability: Capability,
  target: { idKey: string; visible: (tx: Tx, viewer: Viewer, id: string) => Promise<boolean> },
) {
  async function canAct(tx: Tx, actor: PlatformActor): Promise<boolean> {
    // Checking capability first lets the token gate audit a session-only denial.
    const permission = await checkService.checkCapability(actor, capability, { workspace_id: actor.workspace_id }, { tx });
    return permission.allow && currentAuthContext().kind === 'session' && await actorIsHuman(tx, actor.workspace_id, actor.actor_id);
  }

  async function requireHuman(tx: Tx, actor: PlatformActor): Promise<void> {
    if (!await canAct(tx, actor)) throw new MenuActionForbiddenError();
  }

  return {
    /** The capability and human part alone, without the target read: the action's `authorizeAtCommit` (#3431). */
    canAct,
    async authorize(actor: PlatformActor, tx: Tx, input?: Record<string, unknown>) {
      if (!await canAct(tx, actor)) return false;
      const id = vfRowId.safeParse(input?.[target.idKey]);
      if (id.success && !await target.visible(tx, viewerOf(actor), id.data)) throw vfRequestNotFound();
      return true;
    },
    async canReplay(tx: Tx, actor: PlatformActor, input: Record<string, unknown>) {
      await requireHuman(tx, actor);
      const id = vfRowId.safeParse(input[target.idKey]);
      return id.success && await target.visible(tx, viewerOf(actor), id.data);
    },
    async requireAccess(tx: Tx, actor: PlatformActor, requestId: string) {
      await requireHuman(tx, actor);
      if (!await vfRequestVisible(tx, viewerOf(actor), requestId)) throw vfRequestNotFound();
    },
  };
}

import type { Tx } from '../../db/tx.js';
import { MenuActionForbiddenError } from '../menu-dispatch/types.js';
import type { PlatformActor } from '../platform-port/permissions.js';

/**
 * The menu dispatcher judges permission before a handler's own locks (and once more after `currentVersion`), never after a lock
 * the handler takes itself. A write calls this right after its last lock wait: a right lost while waiting answers `forbidden`
 * and the dispatcher rolls the transaction back, so nothing is written (#3431).
 */
export async function requireStillAuthorized(
  authorize: (actor: PlatformActor, tx: Tx) => Promise<boolean>,
  actor: PlatformActor,
  tx: Tx,
): Promise<void> {
  if (!(await authorize(actor, tx))) throw new MenuActionForbiddenError();
}

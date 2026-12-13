import type { ActorListItem } from '@ap/feature-shared';

import type { Db } from '../../db/client.js';
import { HttpError } from '../../lib/errors.js';
import type { FindingAuthorizationActor } from '../findings/authorization.js';
import { readManagedSystemState } from '../managed-systems/index.js';
import type { CheckService } from '../permissions/check-service.js';
import { canHoldTaskResponsibility, checkTaskConversionManage } from './responsibility.js';

export function createTaskAssigneeCandidatesReader(db: Db, checkService: CheckService) {
  return async (
    requester: FindingAuthorizationActor,
    managedSystemId: string,
    readActors: () => Promise<ActorListItem[]>,
  ): Promise<ActorListItem[]> => {
    const system = await readManagedSystemState(db, requester.workspace_id, managedSystemId);
    if (!system || !(await checkTaskConversionManage(checkService, requester, system.id)).allow) {
      throw new HttpError('not_found.record', 'managed_system not found');
    }

    const actors = await readActors();
    const contexts = actors.map((actor) => ({
      actor_id: actor.id,
      workspace_id: requester.workspace_id,
      role_level: actor.role_level,
      actor_type: actor.actor_type,
    }));
    const snapshot = await checkService.loadCapabilitySnapshot(contexts, ['finding.manage']);
    const batchedCheck: Pick<CheckService, 'checkCapability'> = {
      async checkCapability(actor, capability) {
        return snapshot.decision(actor, capability, { managedSystemId: system.id });
      },
    };
    const decisions = await Promise.all(
      contexts.map((context) => canHoldTaskResponsibility(batchedCheck, context, system.id)),
    );
    return actors.filter((_, index) => decisions[index]);
  };
}

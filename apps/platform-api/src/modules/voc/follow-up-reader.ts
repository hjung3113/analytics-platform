import { readOrderedEntityLinks } from '../entity-links/commands.js';
import type { VocFollowUpReader } from '../entity-links/index.js';
import { actorFindingReadScope, isFindingInReadScope } from '../findings/authorization.js';
import { readVocClusterMemberships } from '../voc-clusters/read-projections.js';
import { vocFollowUpRootsSql } from './read-projections.js';

/** Answers the Entity Links follow-up port; a Cluster is read under the Finding read rule. */
export const vocFollowUpReader: VocFollowUpReader = {
  readRootLinks: (db, workspaceId, vocId) =>
    readOrderedEntityLinks(db, vocFollowUpRootsSql(workspaceId, vocId)),
  readClusterMemberships: readVocClusterMemberships,
  canReadCluster: async (db, actor, managedSystemId) =>
    isFindingInReadScope(
      await actorFindingReadScope(db, actor, { requireElevatedRole: true }),
      managedSystemId,
    ),
};

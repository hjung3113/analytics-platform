import type {
  EntityLinkDto,
  EntityLinkTargetSummary,
} from '@ap/feature-shared/core';

import type { Tx } from '../../db/tx.js';
import type { EntityLinksActor } from './provider-types.js';
import type { EntityLinkRow } from './repo.js';

// What Entity Links asks of the products that own the linked records. A product implements each port and server
// composition passes it in; this module imports no product.

/** Brings a Finding's own projection in line with its links, inside the detach transaction. */
export type FindingExecutionReconciler = (
  tx: Tx,
  input: { workspaceId: string; findingId: string },
) => Promise<void>;

/** One disclosed branch of a VOC's follow-up. */
export interface VocFollowUpTrail {
  origin: 'direct' | 'cluster';
  cluster?: Extract<EntityLinkTargetSummary, { type: 'voc_cluster' }> | undefined;
  links: EntityLinkDto[];
}

/**
 * What Entity Links answers about a VOC's follow-up; the VOC detail puts it on the wire as `linked_execution`, and a type
 * test on the VOC side keeps the two exactly equal.
 */
export interface VocFollowUp {
  findingRef: { type: 'finding'; id: string } | null;
  taskRef: { type: 'task'; id: string } | null;
  trails?: VocFollowUpTrail[] | undefined;
}

/** The product half of the VOC follow-up trail. Every method runs on the handle it is given. */
export interface VocFollowUpReader {
  /** Active links that start the VOC's follow-up, directly or through a Cluster, oldest first. No permission is applied. */
  readRootLinks(db: Tx, workspaceId: string, vocId: string): Promise<EntityLinkRow[]>;
  /** Clusters the VOC belongs to, oldest first. No permission is applied: ask `canReadCluster` for each. */
  readClusterMemberships(
    db: Tx,
    workspaceId: string,
    vocId: string,
  ): Promise<readonly { id: string }[]>;
  /** Whether the actor may read a Cluster of this Managed System. */
  canReadCluster(db: Tx, actor: EntityLinksActor, managedSystemId: string): Promise<boolean>;
}

import type { Viewer } from '../log-knowledge/index.js';
// Read-only projections of a visible validation Round for other modules. The source row stays inside log-lifecycle.

import type { Tx } from '../../db/tx.js';
import type { SampleSet } from './domain/sample-set.js';
import { getRoundSourceBinding } from './repositories/lifecycle-read.js';

export interface LifecycleRoundRead {
  /** The round's sample set (files in the user's order), or null for an unknown or other-workspace round. */
  getRoundSampleSet(tx: Tx, workspaceId: string, roundId: string, viewer: Viewer): Promise<SampleSet | null>;
  /** The original Round binding, visible under the same pinned owner as the sample set. */
  getRoundSourceBinding(tx: Tx, workspaceId: string, roundId: string, viewer: Viewer): Promise<{ sampleSet: SampleSet; ownerModelId: string | null } | null>;
}

export const lifecycleRoundRead: LifecycleRoundRead = {
  async getRoundSampleSet(tx, workspaceId, roundId, viewer) {
    return (await getRoundSourceBinding(tx, workspaceId, roundId, viewer))?.sampleSet ?? null;
  },
  getRoundSourceBinding,
};

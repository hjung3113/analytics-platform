import { and, eq } from 'drizzle-orm';

import { datasetCandidates, datasets, regressionSuites } from '../../db/schema/log-datasets.js';
import { replayVisibility } from '../menu-dispatch/replay-targets.js';
import type { ReplayJudge } from '../menu-dispatch/types.js';
import { getVisibleRevision } from './repositories/baseline-read.js';
import { findBaselineOwner } from './repositories/baseline-write.js';
import { reviewLabelVisible } from './repositories/comparison-read.js';
import { allRunItemsVisible } from './repositories/suite-read.js';
import { datasetVisibleTo } from './repositories/dataset-write.js';

const inWorkspace = (table: typeof datasetCandidates | typeof regressionSuites): ReplayJudge => async (tx, actor, id) => {
  const [row] = await tx.select({ id: table.id }).from(table)
    .where(and(eq(table.workspaceId, actor.workspace_id), eq(table.id, id)));
  return replayVisibility(!!row);
};

export const datasetReplayJudges = {
  'datasets.dataset': async (tx, actor, id) => {
    const d = datasets;
    const [row] = await tx.select({ id: d.id }).from(d)
      .where(and(eq(d.workspaceId, actor.workspace_id), eq(d.id, id), datasetVisibleTo(actor.actor_id)));
    return replayVisibility(!!row);
  },
  'datasets.revision': async (tx, actor, id) => replayVisibility(!!await getVisibleRevision(tx, actor.workspace_id, actor.actor_id, id)),
  'datasets.baseline': async (tx, actor, id) => {
    const parent = await findBaselineOwner(tx, actor.workspace_id, id);
    return replayVisibility(!!parent && !!await getVisibleRevision(tx, actor.workspace_id, actor.actor_id, parent.revisionId));
  },
  'datasets.candidate': inWorkspace(datasetCandidates),
  'datasets.suite': inWorkspace(regressionSuites),
  'datasets.reviewLabel': async (tx, actor, key) => {
    const [id, runId, revisionId, ordinal] = JSON.parse(key) as [string, string, string, number];
    return replayVisibility(await reviewLabelVisible(tx, actor.workspace_id, actor.actor_id, id, runId, revisionId, ordinal));
  },
  'datasets.runReceipt': async (tx, actor, id) => replayVisibility(await allRunItemsVisible(tx, actor.workspace_id, actor.actor_id, id)),
} satisfies Readonly<Record<string, ReplayJudge>>;

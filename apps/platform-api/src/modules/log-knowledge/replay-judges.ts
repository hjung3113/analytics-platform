import { and, eq } from 'drizzle-orm';

import { commonConcepts, modelSpecRevisions, processCategories, specConceptMappings, specSwChanges, vendors } from '../../db/schema/knowledge.js';
import { replayVisibility } from '../menu-dispatch/replay-targets.js';
import type { ReplayJudge } from '../menu-dispatch/types.js';
import { canSeeModel, canSeeSoftware, viewerOf } from './repositories/access-visibility.js';
import { allCatalogTargetsVisible } from './repositories/catalog-read.js';
import { draftAccessVisible } from './repositories/draft-read.js';
import { getVisibleJob } from './repositories/import-repo.js';
import { topViewLinkVisible } from './repositories/topview-link.js';
import { lockVisibleItem } from './repositories/item-comment.js';

const forModel = (table: typeof modelSpecRevisions | typeof specConceptMappings): ReplayJudge => async (tx, actor, id) => {
  const [row] = await tx.select({ modelId: table.modelId }).from(table)
    .where(and(eq(table.workspaceId, actor.workspace_id), eq(table.id, id)));
  return replayVisibility(!!row && await canSeeModel(tx, viewerOf(actor), row.modelId));
};

const inWorkspace = (table: typeof vendors | typeof processCategories | typeof commonConcepts): ReplayJudge => async (tx, actor, id) => {
  const [row] = await tx.select({ id: table.id }).from(table)
    .where(and(eq(table.workspaceId, actor.workspace_id), eq(table.id, id)));
  return replayVisibility(!!row);
};

export const knowledgeReplayJudges = {
  'knowledge.vendor': inWorkspace(vendors),
  'knowledge.process': inWorkspace(processCategories),
  'knowledge.model': async (tx, actor, id) => replayVisibility(await canSeeModel(tx, viewerOf(actor), id)),
  'knowledge.software': async (tx, actor, id) => replayVisibility(await canSeeSoftware(tx, viewerOf(actor), id)),
  'knowledge.item': async (tx, actor, id) => replayVisibility(!!await lockVisibleItem(tx, viewerOf(actor), id, 'update')),
  'knowledge.draft': async (tx, actor, id) => replayVisibility(await draftAccessVisible(tx, viewerOf(actor), id)),
  'knowledge.importJob': async (tx, actor, id) => replayVisibility(!!await getVisibleJob(tx, viewerOf(actor), id)),
  'knowledge.topViewLink': async (tx, actor, id) => replayVisibility(await topViewLinkVisible(tx, viewerOf(actor), id)),
  'knowledge.importResolution': async (tx, actor, key) => {
    const [jobId, ids] = JSON.parse(key) as [string, string[]];
    const viewer = viewerOf(actor);
    const job = await getVisibleJob(tx, viewer, jobId);
    return replayVisibility(!!job && await allCatalogTargetsVisible(tx, viewer, job.entityType, ids));
  },
  'knowledge.specRevision': forModel(modelSpecRevisions),
  'knowledge.mapping': forModel(specConceptMappings),
  'knowledge.concept': inWorkspace(commonConcepts),
  'knowledge.specChange': async (tx, actor, id) => {
    const viewer = viewerOf(actor);
    const c = specSwChanges;
    const [row] = await tx.select({ start: c.softwareId, end: c.endsBeforeSoftwareId }).from(c)
      .where(and(eq(c.workspaceId, viewer.workspaceId), eq(c.id, id)));
    return replayVisibility(!!row && await canSeeSoftware(tx, viewer, row.start)
      && (!row.end || await canSeeSoftware(tx, viewer, row.end)));
  },
} satisfies Readonly<Record<string, ReplayJudge>>;

import { and, eq } from 'drizzle-orm';

import { aliasRules, bindings, layoutDrafts, layoutRevisions, templates, typeDictionaries } from '../../db/schema/eqv.js';
import { replayVisibility } from '../menu-dispatch/replay-targets.js';
import type { ReplayJudge } from '../menu-dispatch/types.js';
import { equipmentScope, type ModelLookup } from './onboarding-scope.js';
import { getDraft, getRevision, getTemplate } from './repositories/eqv-read.js';

const inWorkspace = (table: typeof layoutDrafts | typeof layoutRevisions | typeof templates | typeof aliasRules | typeof typeDictionaries): ReplayJudge =>
  async (tx, actor, id) => {
    const [row] = await tx.select({ id: table.id }).from(table)
      .where(and(eq(table.workspaceId, actor.workspace_id), eq(table.id, id)));
    return replayVisibility(!!row);
  };

export function eqvReplayJudges(lookup: ModelLookup): Readonly<Record<string, ReplayJudge>> {
  return {
    'eqv.equipment': async (tx, actor, id) => replayVisibility(!!await equipmentScope(tx, lookup, actor, id)),
    'eqv.draft': async (tx, actor, id) => replayVisibility(!!await getDraft(tx, actor.workspace_id, id)),
    'eqv.draftRow': inWorkspace(layoutDrafts),
    'eqv.revisionRow': inWorkspace(layoutRevisions),
    'eqv.revision': async (tx, actor, key) => {
      const [id, revision] = JSON.parse(key) as [string, string];
      return replayVisibility(!!await getRevision(tx, actor.workspace_id, id, revision));
    },
    'eqv.template': async (tx, actor, id) => replayVisibility(!!await getTemplate(tx, actor.workspace_id, id)),
    'eqv.templateRow': inWorkspace(templates),
    'eqv.alias_rules': inWorkspace(aliasRules),
    'eqv.type_dictionary': inWorkspace(typeDictionaries),
    'eqv.binding': async (tx, actor, id) => {
      const [row] = await tx.select({ equipmentId: bindings.equipmentId }).from(bindings)
        .where(and(eq(bindings.workspaceId, actor.workspace_id), eq(bindings.id, id)));
      return replayVisibility(!!row && !!await equipmentScope(tx, lookup, actor, row.equipmentId));
    },
  };
}

import { viewerOf } from '../log-knowledge/index.js';
import { replayVisibility } from '../menu-dispatch/replay-targets.js';
import type { ReplayJudge } from '../menu-dispatch/types.js';
import type { InvestigationDeps } from './deps.js';
import { getOwned } from './repositories/investigation-read.js';

export function explorerReplayJudges(deps: InvestigationDeps): Readonly<Record<string, ReplayJudge>> {
  const round: ReplayJudge = async (tx, actor, id) =>
    replayVisibility(!!await deps.lifecycleRead.getRoundSampleSet(tx, actor.workspace_id, id, viewerOf(actor)));
  return {
    'explorer.investigation': async (tx, actor, id) => {
      const row = await getOwned(tx, actor.workspace_id, actor.actor_id, id);
      if (!row) return 'missing';
      if (row.origin === 'round') return row.roundId ? round(tx, actor, row.roundId) : 'missing';
      return 'visible';
    },
    'explorer.round': round,
    'explorer.draft': async (tx, actor, id) => replayVisibility(!!await deps.handoff?.draftIntake.canRead(tx, actor, id)),
  };
}

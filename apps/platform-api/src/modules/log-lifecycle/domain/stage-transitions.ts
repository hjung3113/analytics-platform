// The stage flow of a development project (design §3, #1444 c). Pure. The service (`projectSetStage`, `projectReopen`)
// and the DB guard trigger `log_lifecycle.project_guard` (migration of #1444 c) use the same table: `LEGAL_STAGE_PAIRS`
// is the union of both actions and its SQL twin sits between the `LEGAL_STAGE_PAIRS begin/end` comments of the
// migration; `log-lifecycle.integration.test.ts` checks the installed guard. Only the Gate (node e) may move `beta -> completed`,
// which the trigger cannot know: `canSetStage` refuses it with `gate_required`.

import { OPEN_PROJECT_STAGES, PROJECT_STAGES, type OpenProjectStage, type ProjectStage } from '@ap/feature-shared/enums';

export { PROJECT_STAGES as STAGES };
export type Stage = ProjectStage;
export type OpenStage = OpenProjectStage;

export const isOpenStage = (stage: string): stage is OpenStage => (OPEN_PROJECT_STAGES as readonly string[]).includes(stage);
export const isStage = (value: unknown): value is Stage => typeof value === 'string' && (PROJECT_STAGES as readonly string[]).includes(value);

/** Every move the guard trigger accepts, `from -> allowed tos` (SQL order). */
export const LEGAL_STAGE_PAIRS: Readonly<Record<Stage, readonly Stage[]>> = {
  registered: ['kickoff', 'cancelled'],
  kickoff: ['alpha', 'cancelled'],
  alpha: ['beta', 'cancelled'],
  beta: ['completed', 'cancelled'],
  cancelled: ['registered', 'kickoff', 'alpha', 'beta'],
  completed: ['beta'],
};

const FORWARD: Readonly<Partial<Record<Stage, Stage>>> = { registered: 'kickoff', kickoff: 'alpha', alpha: 'beta' };

export type SetStageVerdict = 'ok' | 'gate_required' | 'illegal_transition';

/** `projectSetStage`: one step forward among `registered -> kickoff -> alpha -> beta`, or `cancelled` from an open stage. `completed` needs the Gate. */
export function canSetStage(from: Stage, to: Stage): SetStageVerdict {
  if (to === 'completed') return 'gate_required';
  if (!isStage(from) || !isStage(to)) return 'illegal_transition';
  if (to === 'cancelled') return isOpenStage(from) ? 'ok' : 'illegal_transition';
  return FORWARD[from] === to ? 'ok' : 'illegal_transition';
}

/** `projectReopen`: `cancelled -> the stage before the cancel`, `completed -> beta`; null = not reopenable. */
export function reopenTarget(from: Stage, stageBeforeCancel: Stage | null): OpenStage | null {
  if (from === 'completed') return 'beta';
  if (from === 'cancelled' && stageBeforeCancel !== null && isOpenStage(stageBeforeCancel)) return stageBeforeCancel;
  return null;
}

/** The one stage the Gate may take a project to (#1446 e): the next step forward, `beta -> completed` included; `cancelled` is never a Gate target. */
export function gateTargetFor(from: Stage): Stage | null {
  if (from === 'beta') return 'completed';
  return FORWARD[from] ?? null;
}

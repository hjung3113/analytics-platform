import { GATE_DECISIONS } from '@ap/feature-shared/enums';
import { viewerOf } from '../log-knowledge/index.js';
// Screen hint only. gateDecide rechecks under locks; this read never reserves a decision or writes a verdict.
import type { DrizzleTx, Tx } from '../../db/tx.js';
import { currentAuthContext } from '../../lib/auth-context.js';
import { applyAdminModuleBypass } from '../permissions/check-service.js';
import type { PlatformActor } from '../platform-port/permissions.js';
import type { LogLifecycleDeps } from './deps.js';
import { buildBasis, decisiveAttempt, judgeDecision, judgeTarget, movesStage } from './domain/gate-rules.js';
import type { Verdict } from './domain/request-states.js';
import { gateTargetFor, isOpenStage } from './domain/stage-transitions.js';
import { LIFECYCLE_GATE_PERMISSION } from './gate-actions.js';
import { actorIsHuman, gateProject, latestRequest, latestRoundId, succeededAttempts } from './repositories/gate.js';
import { type RoundDetail } from './repositories/lifecycle-read.js';
import { readRoundEvidenceLinks } from './round-evidence-links.js';

type GateRound = Pick<RoundDetail, 'id' | 'projectId' | 'stage'>;
type GateCheckDeps = Pick<LogLifecycleDeps, 'checkService'>;

async function readGateContext(deps: GateCheckDeps, tx: Tx, actor: PlatformActor, round: GateRound) {
  const ws = actor.workspace_id;
  const viewer = viewerOf(actor);
  const project = await gateProject(tx, ws, round.id, viewer);
  const latest = await latestRoundId(tx, ws, round.projectId, viewer);
  const reasons: string[] = [];
  if (currentAuthContext().kind !== 'session' || !(await actorIsHuman(tx, ws, actor.actor_id))) reasons.push('session_required');
  if (!reasons.includes('session_required')) {
    const permission = await deps.checkService.checkCapability(actor, LIFECYCLE_GATE_PERMISSION, { workspace_id: ws }, { tx });
    if (!applyAdminModuleBypass(actor.role_level, LIFECYCLE_GATE_PERMISSION, permission).allow) reasons.push('permission_denied');
  }
  if (!project || !isOpenStage(project.stage)) reasons.push('project_not_open');
  if (latest !== round.id) reasons.push('round_not_current');
  if (project && round.stage !== project.stage) reasons.push('round_stage_mismatch');
  const targetStage = project ? gateTargetFor(project.stage) : null;
  return { project, targetStage, projectVersion: project?.version ?? '', reasons };
}

function gateOptions({ project, targetStage, projectVersion, reasons }: Awaited<ReturnType<typeof readGateContext>>, verdict: Verdict | null) {
  const decisions = Object.fromEntries(GATE_DECISIONS.map(decision => {
    const refusal = judgeDecision({ decision, verdict });
    const target = project && targetStage ? judgeTarget(project.stage, targetStage, project.softwareId, movesStage(decision)) : null;
    let ownerReason: string | null = null;
    if (movesStage(decision) && project) {
      if (project.ownerModelId === null) ownerReason = 'round_owner_unresolved';
      else if (project.ownerModelId !== project.modelId || project.ownerSoftwareId !== project.softwareId) ownerReason = 'round_owner_mismatch';
    }
    const ownReasons = [...reasons, ...(ownerReason ? [ownerReason] : []), ...(refusal ? [refusal.code] : []), ...(target && !target.ok ? [target.error.code] : [])];
    return [decision, { allowed: ownReasons.length === 0 && targetStage !== null, reasons: ownReasons }];
  }));
  return { targetStage, projectVersion, reasons, decisions };
}

export async function readWorkspaceGateAvailability(deps: LogLifecycleDeps, tx: Tx, actor: PlatformActor, round: GateRound) {
  const viewer = viewerOf(actor);
  const context = await readGateContext(deps, tx, actor, round);
  const attempts = await succeededAttempts(tx, viewer.workspaceId, round.id, viewer);
  const { decisions, reasons } = gateOptions(context, decisiveAttempt(attempts)?.verdict ?? null);
  const options = Object.values(decisions);
  const allowed = options.some(option => option.allowed);
  return { allowed, reasons: reasons.length || allowed ? reasons : [...new Set(options.flatMap(option => option.reasons))] };
}

export async function gateAvailability(deps: GateCheckDeps, tx: DrizzleTx, actor: PlatformActor, round: RoundDetail) {
  const viewer = viewerOf(actor);
  const ws = actor.workspace_id;
  const context = await readGateContext(deps, tx, actor, round);
  const attempts = await succeededAttempts(tx, ws, round.id, viewer);
  const request = await latestRequest(tx, ws, round.id, viewer);
  const links = await readRoundEvidenceLinks({ db: tx, checkService: deps.checkService }, actor, round.id);
  const decisive = decisiveAttempt(attempts);
  return {
    ...gateOptions(context, decisive?.verdict ?? null),
    basis: buildBasis({ attempts, specPin: round.specPin, sampleManifestDigest: round.sampleManifestDigest, requestDigest: decisive?.requestDigest ?? request?.requestDigest ?? null, evidenceLinks: (links ?? []).map(l => ({ attachmentId: l.attachmentId, linkedAt: l.linkedAt })) }),
  };
}

import { isRecord, type roundLogFiles } from '@ap/contracts';
/** Synthetic fixture only. No Validator integration or real equipment data. */
import { MOCK_PEOPLE, type RoleId } from '@ap/mock-server';
import type { Model, Project, ProjectEvent, RoundDetail, RequestDetail, RuleResult } from '../endpoints';
export const fixtureId = (n: number) => `14470000-0000-4000-8000-${String(n).padStart(12, '0')}`;
export const PROJECT_ID = fixtureId(101), ROUND_ID = fixtureId(201), REQUEST_ID = fixtureId(301), ATTEMPT_ID = fixtureId(401);
export const RECURRING_ROUND_ID = fixtureId(202);
/** The synthetic developer the lifecycle fixtures act as (owner, requester, reporter, commenter, linker). */
export const DEVELOPER = { id: fixtureId(41), displayName: '김개발' } as const;
/**
 * People the fixtures name, for the app's one mock people list (`createMockAdapter({ people })` and the saved-view store's
 * directory): item details then show the same name the project history shows (3763i).
 */
export const logModelsPeople = [{ userId: DEVELOPER.id, displayName: DEVELOPER.displayName, affiliation: '합성 개발팀' }] as const;
/** The people this menu's mock names actors from (`personRef`): the one mock list plus the fixtures' own people. */
export const LIFECYCLE_PEOPLE = [...MOCK_PEOPLE, ...logModelsPeople];
const at = '2026-11-07T00:30:00Z', sha = 'a'.repeat(64);
export type CatalogModel = Omit<Model, 'project' | 'validation' | 'pendingRequests' | 'gateDecision'>;
export const models: CatalogModel[] = [
  { id: fixtureId(1), code: 'ETCH-300', name: '식각 모델', vendorName: '한빛설비', vendorId: fixtureId(11), processes: [{ id: fixtureId(21), name: '식각' }], updatedAt: at },
  { id: fixtureId(2), code: 'CLEAN-90', name: '세정 모델', vendorName: '다온장비', vendorId: fixtureId(12), processes: [{ id: fixtureId(22), name: '세정' }], updatedAt: at },
  // This project-free model shares its id with the log-knowledge catalog's A-100 fixture (v1.0 and v2.0).
  {
    id: '00000003-0000-4000-8000-000000000008', code: 'A-100', name: 'Alpha 100', vendorName: 'Alpha Semicap',
    vendorId: '00000001-0000-4000-8000-000000000001', processes: [], updatedAt: at,
  },
];
type RoundOwner = { readonly ownerModelId: string; readonly ownerSoftwareId: string | null };
export type StoredRound = RoundDetail & RoundOwner & { closedAt?: string | null; hasReceivedLogs?: boolean; receivedEntries?: ReturnType<typeof roundLogFiles> };
export const roundOwner = (project: Pick<Project, 'modelId' | 'softwareId'>): RoundOwner => ({
  ownerModelId: project.modelId,
  ownerSoftwareId: project.softwareId,
});
export const projects: Omit<Project, 'softwareLabel'>[] = [{ id: PROJECT_ID, modelId: fixtureId(1), model: { code: 'ETCH-300', name: '식각 모델', vendorName: '한빛설비' }, softwareId: fixtureId(31), kind: 'new', stage: 'alpha', owner: { ...DEVELOPER }, targetDate: '2026-11-20', nextStages: ['beta', 'cancelled'], reopenTo: null, openRound: { id: ROUND_ID, seq: 3 }, version: '1', gateTarget: 'beta', gate: { latest: null } }];
export const rounds: StoredRound[] = [{ ...roundOwner(projects[0]!), id: ROUND_ID, projectId: PROJECT_ID, seq: 3, stage: 'alpha', status: 'open', sampleManifestDigest: sha, specPin: null, note: '합성 fixture', version: '1', createdAt: at, sampleSet: { sourceOwner: 'synthetic-team', files: [{ fileRef: 's3://synthetic/sample-01.log', order: 1, sha256: sha }] }, gateDecisions: [], gateAvailability: { targetStage: 'beta', projectVersion: '1', reasons: [], decisions: { approved: { allowed: false, reasons: ['verdict_not_pass'] }, rejected: { allowed: true, reasons: [] }, exception: { allowed: true, reasons: [] } }, basis: { decisiveVerdict: 'incomplete', sampleManifestDigest: sha, specPin: null } } }];
rounds.push({ ...structuredClone(rounds[0]!), id: RECURRING_ROUND_ID, seq: 2, status: 'closed', sampleSet: { sourceOwner: 'synthetic-team', files: [] } });
type StoredRequest = Omit<RequestDetail, 'softwareLabel'> & { cancelledFrom?: 'queued' | 'claimed'; updatedAt?: string };
export const requests: StoredRequest[] = [{ id: REQUEST_ID, roundId: ROUND_ID, projectId: PROJECT_ID, modelId: fixtureId(1), modelCode: 'ETCH-300', roundSeq: 3, priority: 2, immediate: true, state: 'succeeded', attemptCount: 1, maxAttempts: 3, leaseExpiresAt: null, lastHeartbeatAt: at, requestedBy: { ...DEVELOPER }, createdAt: at, endedAt: at, latestVerdict: 'incomplete', version: '1', cancelReason: null, attempts: [{ id: ATTEMPT_ID, attemptNo: 1, outcome: 'succeeded', workerActorId: fixtureId(51), verdict: 'incomplete', manifestMatches: true, counts: { ERROR: 1, NOT_CHECKED: 1, PASS: 1 }, requiredUnchecked: 2, ruleCount: 3, startedAt: at, endedAt: at, ruleSetRevision: 'synthetic-v1', ruleSet: { state: 'matched', ruleSetKey: 'core', revision: 'synthetic-v1', isCurrent: true, status: 'active' }, inputManifestDigest: sha, opinionCount: 0 }] }];
export const rules: RuleResult[] = ['ERROR', 'NOT_CHECKED', 'PASS'].map((result, i) => ({ id: fixtureId(501 + i), ruleId: ['TIME-001', 'SEQ-002', 'HEAD-005'][i] ?? '', result, required: true, expected: '이벤트 순서와 해석 형식 일치', observed: result === 'PASS' ? '일치' : '미검증', evidence: [{ fileRef: 's3://synthetic/sample-01.log', line: 184 + i, fileSha256: i === 1 ? 'b'.repeat(64) : sha, hasExcerpt: true }, ...(i === 0 ? [{ fileRef: 's3://synthetic/sample-01.log', line: 184, fileSha256: sha, hasExcerpt: false }] : [])], hasExcerpt: true, opinion: null }));
/** Stored excerpts per (rule result, evidence index), like the server's excerpt rows: an erased one keeps only its deletion time. SEQ-002's evidence pins another hash than the Round manifest. */
export const excerpts: { ruleResultId: string; evidenceIndex: number; body: string | null; deletedAt: string | null }[] = [
  { ruleResultId: fixtureId(501), evidenceIndex: 0, body: 'SYNTHETIC FIXTURE · 이벤트 형식 해석 실패', deletedAt: null },
  { ruleResultId: fixtureId(502), evidenceIndex: 0, body: null, deletedAt: at },
  { ruleResultId: fixtureId(503), evidenceIndex: 0, body: 'SYNTHETIC FIXTURE · 헤더 형식 일치', deletedAt: null },
];
/** The per-Source-owner right `lifecycle.excerpt.read`: the mock roles holding it. A `viewer` session sees every row of that owner as `no_permission`. */
export const excerptReaders: Record<string, readonly string[]> = { 'synthetic-team': ['engineer', 'admin'] };
export const events: (ProjectEvent & { projectId: string })[] = [{ id: fixtureId(601), projectId: PROJECT_ID, kind: 'created', actor: { ...DEVELOPER }, at, before: null, after: { stage: 'registered' }, reason: null }];
models.push({ ...structuredClone(models[0]!), id: fixtureId(3), code: 'CMP-120', name: '연마 모델', processes: [] });
models[0]!.processes.push({ id: fixtureId(23), name: '박막' });
projects.push({ ...structuredClone(projects[0]!), id: fixtureId(102), modelId: fixtureId(3), softwareId: null, model: { code: 'CMP-120', name: '연마 모델', vendorName: '한빛설비' }, stage: 'cancelled', nextStages: [], reopenTo: 'alpha', gateTarget: null, openRound: null });
/** A second completed request exercises independent opinion reads with neutral synthetic values. */
export const OPINION_REQUEST_ID = fixtureId(1778301), OPINION_ATTEMPT_ID = fixtureId(1778401);
requests.push({ ...structuredClone(requests[0]!), id: OPINION_REQUEST_ID, createdAt: '2026-11-07T00:35:00Z', endedAt: '2026-11-07T00:35:00Z', latestVerdict: 'fail', attempts: [{ ...structuredClone(requests[0]!.attempts[0]!), id: OPINION_ATTEMPT_ID, verdict: 'fail', opinionCount: 7, endedAt: '2026-11-07T00:35:00Z', counts: { ERROR: 1, PASS: 3, FAIL: 1 }, requiredUnchecked: 1, ruleCount: 5 }] });
/** The Rounds the log-cross defect queue's mock rows open (#3481): VF-007 and VF-009 sit on MODEL-B's project, VF-012 on CMP-120's cancelled one. */
export const DEFECT_QUEUE_TARGETS = [
  { projectId: fixtureId(3411), roundId: fixtureId(3421), requestId: fixtureId(3431), attemptId: fixtureId(3441), seq: 1, status: 'open' },
  { projectId: fixtureId(102), roundId: fixtureId(3422), requestId: fixtureId(3432), attemptId: fixtureId(3442), seq: 2, status: 'closed' },
  { projectId: fixtureId(3411), roundId: fixtureId(3429), requestId: fixtureId(3439), attemptId: fixtureId(3449), seq: 1, status: 'closed' },
] as const;
const MODEL_B_ID = fixtureId(3427);
projects.push({ ...structuredClone(projects[0]!), id: fixtureId(3411), modelId: MODEL_B_ID, model: { code: 'MODEL-B', name: '모델 B', vendorName: '한빛설비' }, softwareId: fixtureId(3401), openRound: { id: fixtureId(3421), seq: 1 } });
for (const target of DEFECT_QUEUE_TARGETS) {
  const project = projects.find(p => p.id === target.projectId)!;
  rounds.push({ ...structuredClone(rounds[0]!), ...roundOwner(project), id: target.roundId, projectId: target.projectId, seq: target.seq, status: target.status, stage: project.stage, gateDecisions: [] });
  requests.push({ ...structuredClone(requests[0]!), id: target.requestId, roundId: target.roundId, projectId: target.projectId, modelId: project.modelId, modelCode: project.model?.code ?? '', roundSeq: target.seq, attempts: [{ ...structuredClone(requests[0]!.attempts[0]!), id: target.attemptId }] });
}
// Opt-in project ACL fixtures for materials. A restricted project grants only the listed actors, including for admins.
const projectMaterialReaders = new Map<string, readonly RoleId[]>();
// Opt-in software ACL fixtures: restricted software grants only the listed actors.
const softwareReaders = new Map<string, readonly RoleId[]>();
export function setMockSoftwareReaders(softwareId: string, readers: readonly RoleId[]) {
  softwareReaders.set(softwareId.toLowerCase(), readers);
}
export function mockSoftwareVisible(softwareId: string | null | undefined, actor: RoleId): boolean {
  if (!softwareId) return true;
  const readers = softwareReaders.get(softwareId.toLowerCase());
  return !readers || readers.includes(actor);
}
export function findMaterialProject(id: string, actor: RoleId) {
  const readers = projectMaterialReaders.get(id);
  if (readers && !readers.includes(actor)) return undefined;
  const project = projects.find(p => p.id === id);
  if (!project || !mockSoftwareVisible(project.softwareId, actor)) return undefined;
  return project;
}

// A Round keeps the Model and Software Version pinned at open, independent of the current project ACL.
const roundOwnerReaders = new Map<string, readonly RoleId[]>();
const roundOwnerKey = ({ ownerModelId, ownerSoftwareId }: RoundOwner) => `${ownerModelId}/${ownerSoftwareId ?? ''}`;
export function mockRoundOwnerVisible(round: StoredRound, actor: RoleId): boolean {
  const readers = roundOwnerReaders.get(roundOwnerKey(round));
  if (readers && !readers.includes(actor)) return false;
  return mockSoftwareVisible(round.ownerSoftwareId, actor);
}

export function visibleMockLogRound(roundId: unknown, actor: RoleId) {
  const round = rounds.find(r => r.id === String(roundId).toLowerCase());
  return round && mockRoundOwnerVisible(round, actor) ? round : undefined;
}

/** Single mock discriminator for Round-scoped project events, reused by visibility, history and activity rank. */
const ROUND_SCOPED_EVENT_KINDS = new Set(['round_logs_opened', 'round_log_file_deleted', 'result_sent']);
export const isRoundScopedMockEvent = (kind: string): boolean => ROUND_SCOPED_EVENT_KINDS.has(kind);

/** Shared visibility predicate for mock project history (`projectEvents`) and activity sorting (`projectActivity`). */
export function isMockProjectEventVisible(event: (typeof events)[number], projectId: string, actor: RoleId): boolean {
  if (event.projectId !== projectId) return false;
  if (isRecord(event.before) && typeof event.before.softwareId === 'string' && !mockSoftwareVisible(event.before.softwareId, actor)) {
    return false;
  }
  if (isRecord(event.after) && typeof event.after.softwareId === 'string' && !mockSoftwareVisible(event.after.softwareId, actor)) {
    return false;
  }
  if (event.kind === 'gate_decided') {
    const gateDecisionId = isRecord(event.after) && typeof event.after.gateDecisionId === 'string' ? event.after.gateDecisionId : null;
    if (!gateDecisionId) return false;
    const round = rounds.find(r => r.projectId === projectId && r.gateDecisions.some(g => g.id === gateDecisionId));
    if (round) return mockRoundOwnerVisible(round, actor);
    if (isRecord(event.after) && typeof event.after.roundId === 'string') {
      return visibleMockLogRound(event.after.roundId, actor)?.projectId === projectId;
    }
    return true;
  }
  if (isRoundScopedMockEvent(event.kind)) {
    return isRecord(event.after) && visibleMockLogRound(event.after.roundId, actor)?.projectId === projectId;
  }
  return true;
}

export type MockRoundEvidenceRef = { roundId: string; fileRef: string; line: number; fileSha256: string; actorId: string; at: string };
export const roundEvidenceRefs: MockRoundEvidenceRef[] = [];
export function recordMockRoundEvidenceRefs(
  roundId: string,
  refs: readonly { fileRef: string; line: number; fileSha256: string }[],
  actor: RoleId,
  at = new Date().toISOString(),
): number {
  const normalizedRoundId = roundId.toLowerCase();
  let added = 0;
  for (const ref of refs) {
    const duplicate = roundEvidenceRefs.some(
      entry => entry.roundId === normalizedRoundId && entry.fileRef === ref.fileRef && entry.line === ref.line && entry.fileSha256 === ref.fileSha256,
    );
    if (duplicate) continue;
    roundEvidenceRefs.push({ roundId: normalizedRoundId, fileRef: ref.fileRef, line: ref.line, fileSha256: ref.fileSha256, actorId: actor, at });
    added += 1;
  }
  return added;
}

const initial = structuredClone({ models, projects, rounds, requests, rules, events });
export function resetLifecycle() { projectMaterialReaders.clear(); softwareReaders.clear(); roundOwnerReaders.clear(); roundEvidenceRefs.splice(0, roundEvidenceRefs.length); models.splice(0, models.length, ...structuredClone(initial.models)); projects.splice(0, projects.length, ...structuredClone(initial.projects)); rounds.splice(0, rounds.length, ...structuredClone(initial.rounds)); requests.splice(0, requests.length, ...structuredClone(initial.requests)); rules.splice(0, rules.length, ...structuredClone(initial.rules)); events.splice(0, events.length, ...structuredClone(initial.events)); }

/** Each conformance request gets independent targets; no successful write consumes another test's baseline row. */
export function stageLifecycleFixture(options: { withoutProject?: boolean; noOpenRound?: boolean; cancelled?: boolean; cancelledRequest?: boolean; unclaimedProfile?: string; materialReaders?: readonly RoleId[]; roundOwnerReaders?: readonly RoleId[] } = {}) {
  const modelId = crypto.randomUUID(), projectId = crypto.randomUUID(), roundId = crypto.randomUUID(), requestId = crypto.randomUUID();
  const m = { ...structuredClone(models[0]!), id: modelId, code: `SYNTH-${modelId.slice(0, 8)}` };
  models.push(m);
  if (options.withoutProject) return { modelId, projectId, roundId, requestId };
  const p = { ...structuredClone(projects[0]!), id: projectId, modelId, softwareId: null, version: '1', stage: options.cancelled ? 'cancelled' : 'alpha', nextStages: options.cancelled ? [] : ['beta', 'cancelled'], reopenTo: options.cancelled ? 'alpha' : null, gateTarget: options.cancelled ? null : 'beta', gate: { latest: null }, openRound: options.noOpenRound || options.cancelled ? null : { id: roundId, seq: 1 } };
  projects.push(p);
  if (options.materialReaders) projectMaterialReaders.set(projectId, options.materialReaders);
  if (options.roundOwnerReaders) roundOwnerReaders.set(roundOwnerKey(roundOwner(p)), options.roundOwnerReaders);
  if (options.noOpenRound || options.cancelled) return { modelId, projectId, roundId, requestId };
  const r = { ...structuredClone(rounds[0]!), id: roundId, projectId, seq: 1, version: '1', stage: 'alpha', status: 'open', gateDecisions: [] };
  rounds.push({ ...r, ...roundOwner(p) });
  requests.push({
    ...structuredClone(initial.requests[0]!),
    id: requestId, modelId, projectId, roundId, roundSeq: 1,
    version: options.cancelledRequest ? '2' : '1',
    state: options.cancelledRequest ? 'cancelled' : 'queued',
    cancelledFrom: options.cancelledRequest ? 'queued' : undefined,
    endedAt: options.cancelledRequest ? at : null,
    attempts: [], attemptCount: 0, latestVerdict: null,
    ...(options.unclaimedProfile === undefined ? {} : { engineProfileRef: options.unclaimedProfile }),
  });
  return { modelId, projectId, roundId, requestId };
}

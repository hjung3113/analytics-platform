import { isRecord, isWellFormedText, ROUND_LOG_ENTRY_PREVIEW_INVALID, ROUND_LOG_PREVIEW_REFUSALS, parseRoundLogFileRef, validRoundLogPreviewParams, type ColumnFilter, type FieldError, type PageSort } from '@ap/contracts';
import { inspectStagedRoundLogs, defineMockAction, defineMockAsyncEndpoint, defineMockEndpoint, mockFilePreview, mockPreviewParamsError, previewClaimedLogEntry, MockRequestError, MockActionInvalid, personRef, type AnyMockAction, type AnyMockEndpoint, type RoleId } from '@ap/mock-server';
import { actions, endpoints, issueAttachmentPreviewEndpoint, roundLogEntryPreviewEndpoint, roundLogInspectEndpoint, roundWorkspaceEndpoint, ROUND_MANAGE, isUuid, isDiagnosticProducer, isDiagnosticItemKey, type Project, type RoundDetail } from '../endpoints';
import { LIFECYCLE_PEOPLE, OPINION_ATTEMPT_ID, events, excerptReaders, excerpts, findMaterialProject, isMockProjectEventVisible, projects, requests, roundOwner, rounds, visibleMockLogRound, type StoredRound, resetLifecycle as resetFixtures } from './fixtures';
import { isProjectMaterialAction, readProjectMaterials, resetProjectMaterials, validateProjectMaterialAction, writeProjectMaterials } from './project-materials';
import { ISSUE_ACTIONS, ISSUE_READS, findIssuePreviewFile, handleIssueAction, isIssueReplayTargetVisible, isIssueTargetVisible, issueStateVersion, mayChangeState, readIssues, resetIssues, uuidError, validateIssueAction, validateIssueRead } from './issues';
import { opinionScale, opinionRules, unlinkedOpinions, opinionHistory } from './opinions';
import { readDiagnostics } from './diagnostics';
import { catalogSoftwareLabel, findCatalogSoftware, roundSoftwareLabel } from './software';
import { compareMockModelCode, isOpenMockProject, mockProjectActivityAt, readCatalogModels, readModels } from './model-catalog';
import { readHierarchy, validateHierarchy } from './hierarchy';
import { handleVfCommand, handleVfIssueCommand, isVfCommand, isVfIssueCommand, isVfIssueReplayVisible, isVfIssueTargetVisible, readVfReview, resetVfReview, validateVfIssueCommand, validateVfRead, vfIssueVersion } from './vf-review/model';
import {
  mockRoundLogDeleteTargetVisible, deleteMockRoundLog, mockRoundLogContents, mockRoundLogDeleted, readMockRoundLogs, resetReceivedLogs,
  roundLogIdErrors, roundLogOpenErrors, storeMockRoundLogs, validateMockRoundLogDelete,
} from './round-logs';
import { mockRoundResultSendTargetVisible, sendMockRoundResult, validateMockRoundResultSend } from './round-result-send';
import { mockRoundState, nextMockRoundSeq, readMockRoundWorkspace } from './round-workspace';
import { previewWorkspaceFixture, seedWorkspaceFixtures, ruleResultsByAttempt } from './workspace-fixtures';
export { PROJECT_ID, ROUND_ID, REQUEST_ID, ATTEMPT_ID, fixtureId, logModelsPeople, recordMockRoundEvidenceRefs, setMockSoftwareReaders, stageLifecycleFixture } from './fixtures';
export { stageValidationIssue } from './issues';
export { setLifecycleMockModelCatalog } from './model-catalog';
export { mockVfWaitingRows } from './vf-review/model';
export function resetLifecycle() { resetFixtures(); resetIssues(); resetVfReview(); resetProjectMaterials(); resetReceivedLogs(); seedWorkspaceFixtures(); }
seedWorkspaceFixtures();

type Params = Record<string, unknown>;
function page<T>(rows: T[], params: Params) { const start = Number(params.page ?? 0) * Number(params.pageSize ?? 25); return { rows: rows.slice(start, start + Number(params.pageSize ?? 25)), total: rows.length }; }
const findProject = (id: unknown) => projects.find(p => p.id === id);
const roundOf = (id: unknown) => rounds.find(r => r.id === id);
const requestOf = (id: unknown) => requests.find(r => r.id === id);
const engineProfiles = ['VF (synthetic)', 'Validator (synthetic)'];
const defaultEngineProfile = 'VF (synthetic)';
export const mockProjectTransitions: Readonly<Record<string, { next: readonly string[]; gate: string | null }>> = {
  registered: { next: ['kickoff', 'cancelled'], gate: 'kickoff' },
  kickoff: { next: ['alpha', 'cancelled'], gate: 'alpha' },
  alpha: { next: ['beta', 'cancelled'], gate: 'beta' },
  beta: { next: ['cancelled'], gate: 'completed' },
  completed: { next: [], gate: null },
  cancelled: { next: [], gate: null },
};
function syncProjectState(p: Project) {
  p.version = String(Number(p.version) + 1);
  const transition = Object.hasOwn(mockProjectTransitions, p.stage) ? mockProjectTransitions[p.stage] : undefined;
  p.nextStages = [...(transition?.next ?? [])];
  p.gateTarget = transition?.gate ?? null;
  p.reopenTo = p.stage === 'cancelled' ? p.reopenTo : p.stage === 'completed' ? 'beta' : null;
}
function refreshProject(
  p: Project,
  actor = 'synthetic',
  event?: Partial<Pick<typeof events[number], 'kind' | 'at' | 'before' | 'after' | 'reason'>>,
) {
  syncProjectState(p);
  events.push({
    id: crypto.randomUUID(),
    projectId: p.id,
    kind: 'stage_changed',
    actor: personRef(LIFECYCLE_PEOPLE, actor),
    at: new Date().toISOString(),
    before: null,
    after: { stage: p.stage },
    reason: null,
    ...event,
  });
}
const publicRound = ({ ownerModelId: _modelId, ownerSoftwareId: _softwareId, hasReceivedLogs: _hasReceivedLogs, receivedEntries: _receivedEntries, ...round }: StoredRound): RoundDetail => round;
const field = (path: string, code: string): FieldError => ({ path: path.split('.'), code });

export { setProjectMockSoftwareCatalog } from './software';

function validatedProjectSoftwareId(modelId: string, softwareId: unknown): string | null {
  if (softwareId === undefined || softwareId === null) return null;
  const software = typeof softwareId === 'string' ? findCatalogSoftware(modelId, softwareId) : undefined;
  if (!software) {
    throw new MockActionInvalid([field('softwareId', 'not_found')]);
  }
  return software.id;
}
function availability(r: RoundDetail, actor: string) {
  const p = findProject(r.projectId);
  const newest = rounds.filter(x => x.projectId === r.projectId).sort((a,b) => b.seq - a.seq)[0];
  const reasons = [...(actor === 'admin' ? [] : ['permission_denied']), ...(!p?.gateTarget ? ['project_not_open'] : []), ...(newest?.id === r.id ? [] : ['round_not_current']), ...(p?.stage === r.stage ? [] : ['round_stage_mismatch'])];
  const roundRequests = requests.filter(q => q.roundId === r.id);
  const completed = roundRequests.flatMap(q => q.attempts.filter(a => a.outcome === 'succeeded').map(a => ({ ...a, requestId: q.id }))).sort((a,b) => a.endedAt!.localeCompare(b.endedAt!) || a.startedAt.localeCompare(b.startedAt) || a.id.localeCompare(b.id));
  const decisive = completed.at(-1);
  const verdict = decisive?.verdict;
  const basis = { version: 1, attempts: completed.map(a => ({ attemptId: a.id, attemptNo: a.attemptNo, requestId: a.requestId, verdict: a.verdict, ruleSetRevision: a.ruleSetRevision, inputManifestDigest: a.inputManifestDigest, endedAt: a.endedAt })), decisiveAttemptId: decisive?.id ?? null, decisiveVerdict: verdict ?? null, specPin: r.specPin, sampleManifestDigest: r.sampleManifestDigest, requestDigest: null, evidenceLinks: [] };
  return { targetStage: p?.gateTarget ?? null, projectVersion: p?.version ?? '', reasons, decisions: { approved: { allowed: reasons.length === 0 && verdict === 'pass', reasons: [...reasons, ...(verdict === 'pass' ? [] : ['verdict_not_pass'])] }, rejected: { allowed: reasons.length === 0, reasons }, exception: { allowed: reasons.length === 0 && verdict !== 'pass', reasons: [...reasons, ...(verdict === 'pass' ? ['exception_not_needed'] : [])] } }, basis };
}
/** The rule result and the Round whose sample manifest and Source owner it is judged against. */
function sourceTarget(ruleResultId: unknown) {
  const attemptId = Object.keys(ruleResultsByAttempt).find(id => ruleResultsByAttempt[id]?.some(rule => rule.id === ruleResultId));
  const rule = attemptId && ruleResultsByAttempt[attemptId]?.find(row => row.id === ruleResultId);
  const request = requests.find(q => q.attempts.some(a => a.id === attemptId));
  const round = roundOf(request?.roundId);
  return rule && round ? { rule, round } : null;
}
function read(name: string, p: Params, actor: RoleId): unknown {
  if (name === 'diagnostics' || name === 'diagnosticItem') return readDiagnostics(name, p, actor);
  if (name === 'vfReviewItems') return readVfReview(p, actor);
  if (name === 'hierarchy') return readHierarchy(p, actor);
  if (ISSUE_READS.has(name)) return readIssues(name, p, actor);
  if (name === 'queueStatus') {
    // The real server also waits a lookback before it flags a profile; the mock flags a waiting profile that no request has ever started.
    const claimed = new Set(requests.filter(q => q.attempts.length > 0).map(q => q.engineProfileRef));
    const unclaimedProfiles = [...new Set(requests
      .filter(q => q.state === 'queued' && roundOf(q.roundId)?.status === 'open' && !claimed.has(q.engineProfileRef))
      .flatMap(q => q.engineProfileRef == null ? [] : [q.engineProfileRef]))].slice(0, 50);
    return { engineProfiles, defaultEngineProfile, runWindow: { timezone: 'Asia/Seoul', weekday: { fromHour: 22, toHour: 6 }, weekendAllDay: true }, immediateLimit: 5, serverAt: '2026-11-07T00:30:00Z', withinWindow: true, unclaimedProfiles };
  }
  if (name === 'models') {
    let rows = readModels(actor, { includeClosedProjects: p.includeClosedProjects === true }).filter(m => !p.q || `${m.code} ${m.name}`.toLowerCase().includes(String(p.q).toLowerCase()));
    for (const f of (p.filters ?? []) as ColumnFilter[]) {
      if (f.id === 'active' && (f.op === 'in' || f.op === 'notIn')) rows = rows.filter(m => f.op === 'in' ? f.value.includes(String(m.active !== false)) : !f.value.includes(String(m.active !== false)));
      if (f.id === 'stage') rows = rows.filter(({ project }) => {
        const stage = project?.stage ?? null;
        switch (f.op) {
          case 'isEmpty': return stage === null;
          case 'isNotEmpty': return stage !== null;
          case 'in': return stage !== null && f.value.includes(stage);
          case 'notIn': return stage !== null && !f.value.includes(stage);
          case 'after':
          case 'before':
          case 'between':
          case 'contains':
          case 'endsWith':
          case 'eq':
          case 'equals':
          case 'gt':
          case 'gte':
          case 'lt':
          case 'lte':
          case 'neq':
          case 'notContains':
          case 'notEquals':
          case 'startsWith':
          default: return false;
        }
      });
      if (f.id === 'validation' && f.op === 'in') rows = rows.filter(m => f.value.includes(m.validation));
      if (f.id === 'vendorId' && f.op === 'in') rows = rows.filter(m => f.value.includes(m.vendorId));
      if (f.id === 'id' && f.op === 'in') rows = rows.filter(m => f.value.includes(m.id));
      if (f.id === 'processes' && f.op === 'isEmpty') rows = rows.filter(m => m.processes.length === 0);
      if (f.id === 'processes' && f.op === 'in') rows = rows.filter(m => m.processes.some(x => f.value.includes(x.id)));
    }
    const sorting = (p.sorting ?? []) as PageSort[];
    const effectiveSorting: readonly PageSort[] = sorting.length > 0 ? sorting : [{ id: 'code', desc: false }];
    const sortByActivity = effectiveSorting.some(sort => sort.id === 'projectActivity');
    const activityByModel = sortByActivity
      ? new Map(rows.map(row => [row.id, mockProjectActivityAt(row.project?.projectId, actor)]))
      : null;
    rows.sort((a, b) => {
      for (const sort of effectiveSorting) {
        if (sort.id === 'projectActivity') {
          const left = activityByModel?.get(a.id) ?? null;
          const right = activityByModel?.get(b.id) ?? null;
          if (left === null && right === null) continue;
          if (left === null) return 1;
          if (right === null) return -1;
          const diff = left - right;
          if (diff) return diff * (sort.desc ? -1 : 1);
          continue;
        }
        if (sort.id === 'code') {
          const order = compareMockModelCode(a.code, b.code);
          if (order) return order * (sort.desc ? -1 : 1);
          continue;
        }
        const left = sort.id === 'stage' ? a.project?.stage ?? '' : a[sort.id as keyof typeof a];
        const right = sort.id === 'stage' ? b.project?.stage ?? '' : b[sort.id as keyof typeof b];
        const order = typeof left === 'number' && typeof right === 'number' ? left - right : String(left ?? '').localeCompare(String(right ?? ''));
        if (order) return order * (sort.desc ? -1 : 1);
      }
      if (sortByActivity && !effectiveSorting.some(sort => sort.id === 'code')) {
        const order = compareMockModelCode(a.code, b.code);
        if (order) return order;
      }
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
    return page(rows, p);
  }
  if (name === 'roundLogFiles') return readMockRoundLogs(p.roundId, actor);
  if (name === 'projectMaterials') {
    const project = findMaterialProject(String(p.projectId).toLowerCase(), actor);
    return project ? readProjectMaterials(project.id) : null;
  }
  if (name === 'projectDetail') {
    const project = findProject(p.projectId);
    if (!project) return null;
    const softwareLabel = catalogSoftwareLabel(project.modelId, project.softwareId);
    return { ...project, softwareLabel };
  }
  if (name === 'rounds') return { rows: rounds.filter(r => r.projectId === p.projectId).sort((a,b) => b.seq - a.seq).map(r => ({ ...publicRound(r), sampleCount: r.sampleSet.files.length, ...mockRoundState(r).summary })) };
  if (name === 'projectEvents') {
    const project = findMaterialProject(String(p.projectId).toLowerCase(), actor);
    if (!project) return page([], p);
    const visibleEvents = events.filter(e => isMockProjectEventVisible(e, project.id, actor));
    return page(visibleEvents.map((event, index) => ({ ...event, seq: index + 1 })).reverse(), p);
  }
  if (name === 'roundDetail') { const r = roundOf(p.roundId); return r ? { ...publicRound(r), gateAvailability: availability(r, actor) } : null; }
  if (name === 'roundEvidence') return roundOf(p.roundId) ? { rows: [] } : null;
  if (name === 'requests') {
    const matching = requests.filter(r =>
      (!p.from || Date.parse(r.createdAt) >= Date.parse(String(p.from))) &&
      (!p.to || Date.parse(r.createdAt) < Date.parse(String(p.to))) &&
      (!p.roundId || r.roundId === p.roundId) &&
      (!p.states || (p.states as string[]).includes(r.state)) &&
      (p.priority === undefined || p.priority === r.priority) &&
      (!p.modelId || p.modelId === r.modelId));
    const { rows, total } = page(matching, p);
    return { rows: rows.map(({ attempts: _attempts, cancelReason: _cancelReason, cancelledFrom: _cancelledFrom, ...row }) => ({
      ...row, softwareLabel: roundSoftwareLabel(row.roundId),
    })), total };
  }
  if (name === 'requestDetail') {
    const request = requestOf(p.requestId);
    if (!request) return null;
    const { cancelledFrom: _cancelledFrom, ...detail } = request;
    return { ...detail, softwareLabel: roundSoftwareLabel(detail.roundId) };
  }
  if (name === 'opinionScale') return opinionScale;
  if (name === 'opinions') {
    if (p.attemptId !== OPINION_ATTEMPT_ID) return page([], p);
    if (p.unlinked === true && !p.itemKey) return page(unlinkedOpinions, p);
    if (!p.itemKey && !p.ruleResultId) return page([
      ...opinionRules.filter(r => r.opinion).map(r => ({ itemKey: r.ruleId, ...r.opinion! })),
      ...unlinkedOpinions,
    ].sort((a, b) => b.at.localeCompare(a.at) || a.itemKey.localeCompare(b.itemKey)), p);
    return page(opinionHistory.filter(row => (!p.itemKey || row.itemKey === p.itemKey) && (!p.ruleResultId || row.ruleResultId === p.ruleResultId)), p);
  }
  if (name === 'ruleResults') {
    const attemptRules = ruleResultsByAttempt[String(p.attemptId)] ?? [];
    const selected = attemptRules.filter(r => (!p.opinionGrade || (p.opinionGrade === 'none' ? !r.opinion : r.opinion?.grade.key === p.opinionGrade)) && (!p.results || (p.results as string[]).includes(r.result)) && (p.required === undefined || p.required === r.required));
    const sort = (p.sorting as PageSort[] | undefined)?.[0];
    if (sort) selected.sort((a,b) => String(a[sort.id as 'ruleId']).localeCompare(String(b[sort.id as 'ruleId'])) * (sort.desc ? -1 : 1));
    return page(selected, p);
  }
  if (name === 'evidenceStates' || name === 'excerpt') {
    // Same rules as the server (`domain/evidence-states.ts`): the right is judged per Source owner of the rule's Round, a hash
    // mismatch needs a different pinned hash for the same manifest file, and an erased excerpt has no provenance (`unknown`).
    const target = sourceTarget(p.ruleResultId);
    if (!target) return null;
    const allowed = excerptReaders[target.round.sampleSet.sourceOwner]?.includes(actor) ?? false;
    const stored = (index: number) => excerpts.find(x => x.ruleResultId === target.rule.id && x.evidenceIndex === index);
    if (name === 'excerpt') {
      // The mock cannot answer `forbidden` from data; without the right it serves no body (the screen offers no read then).
      const found = allowed && target.rule.evidence[Number(p.evidenceIndex)]?.hasExcerpt ? stored(Number(p.evidenceIndex)) : undefined;
      return found ? { ruleResultId: target.rule.id, evidenceIndex: found.evidenceIndex, deleted: found.deletedAt !== null, excerpt: found.deletedAt === null ? found.body : null } : null;
    }
    return { rows: target.rule.evidence.map((e, evidenceIndex) => {
      const kept = stored(evidenceIndex);
      const sample = target.round.sampleSet.files.find(f => f.fileRef === e.fileRef);
      return { ruleResultId: target.rule.id, evidenceIndex, evidenceRef: { fileRef: e.fileRef, line: e.line, fileSha256: e.fileSha256 },
        excerptState: !e.hasExcerpt ? 'not_submitted' : !allowed ? 'no_permission' : kept && kept.deletedAt === null ? 'not_loaded' : 'unknown',
        sourceState: !allowed ? 'no_permission' : sample && sample.sha256 !== e.fileSha256 ? 'hash_mismatch' : 'not_checked' };
    }) };
  }
  return null;
}
export const logLifecycleMock: readonly AnyMockEndpoint[] = [
  defineMockEndpoint(issueAttachmentPreviewEndpoint, {
    mart: false,
    validate: ({ params }) => mockPreviewParamsError(params.issueId, params),
    handle: ({ params, actor }) => mockFilePreview(params, findIssuePreviewFile(params.issueId, params.attachmentId, actor)),
  }),
  defineMockAsyncEndpoint(roundLogEntryPreviewEndpoint, {
    mart: false,
    validate: ({ params }) => validRoundLogPreviewParams(params) ? null : ROUND_LOG_ENTRY_PREVIEW_INVALID,
    async handle({ params, actor, signal }) {
      const { roundId, fileRef, line, limit } = params;
      const round = visibleMockLogRound(roundId, actor);
      const ref = parseRoundLogFileRef(fileRef);
      if (!round?.hasReceivedLogs || !ref || mockRoundLogDeleted(round.id, ref.attachmentId)) {
        throw new MockRequestError('preview.not_found', 'ok');
      }
      const pinned = round.sampleSet.files.find(file => file.fileRef === `${ref.attachmentId}#${ref.entryName}`);
      if (!pinned) throw new MockRequestError('preview.not_found', 'ok');
      const result = await previewWorkspaceFixture(params) ?? await previewClaimedLogEntry({ ...ref, sha256: pinned.sha256, line, limit, signal });
      if (!result.ok) throw new MockRequestError(result.code, ROUND_LOG_PREVIEW_REFUSALS[result.code]);
      return result.data;
    },
  }),
  defineMockEndpoint(roundWorkspaceEndpoint, {
    mart: false,
    validate: ({ params }) => typeof params.projectId === 'string' && isUuid(params.projectId) ? null : 'projectId must be a uuid string',
    handle: ({ params, actor, can }) => readMockRoundWorkspace(params.projectId.toLowerCase(), actor, { canOpenRound: can?.(ROUND_MANAGE) === true }, availability),
  }),
  defineMockEndpoint(roundLogInspectEndpoint, {
    mart: false,
    validate: ({ params }) => roundLogIdErrors(params.attachmentIds).length ? 'attachmentIds must contain 1–1000 distinct UUIDs' : null,
    handle: ({ params, actor }) => inspectStagedRoundLogs(actor, (params.attachmentIds as string[]).map(id => id.toLowerCase())),
  }),
  ...Object.entries(endpoints).map(([name, spec]) => defineMockEndpoint(spec, { mart: false, validate: ({ params }) => {
  if (name === 'roundLogFiles') return typeof params.roundId === 'string' && isUuid(params.roundId) ? null : 'roundId must be a uuid string';
  if (name === 'vfReviewItems') return validateVfRead(params);
  if (name === 'hierarchy') return validateHierarchy(params);
  if (ISSUE_READS.has(name)) return validateIssueRead(name, params, isUuid);
  if (name === 'diagnostics' && params.ruleResultId !== undefined && (typeof params.ruleResultId !== 'string' || !isUuid(params.ruleResultId))) return 'ruleResultId must be UUID';
  if (name === 'diagnosticItem' && (typeof params.producer !== 'string' || !isDiagnosticProducer(params.producer) || typeof params.itemKey !== 'string' || !isDiagnosticItemKey(params.itemKey))) return 'Invalid diagnostic identity';
  const idKey = { projectMaterials: 'projectId', projectDetail: 'projectId', projectEvents: 'projectId', rounds: 'projectId', roundDetail: 'roundId', roundEvidence: 'roundId', requestDetail: 'requestId', ruleResults: 'attemptId', opinions: 'attemptId', diagnostics: 'attemptId', diagnosticItem: 'attemptId', excerpt: 'ruleResultId', evidenceStates: 'ruleResultId' }[name];
  return idKey && (typeof params[idKey] !== 'string' || !isUuid(params[idKey] as string)) ? `${idKey} must be UUID` : null;
}, handle: ({ params, actor }) => read(name, params, actor) })),
];
/** The current version each version-concurrent action compares `expectedVersion` with; the rest use the project's. */
const versionOf: Record<string, (input: Record<string, unknown>, actor: RoleId) => string | null> = {
  validationIssueChangeState: (input, actor) => issueStateVersion(input, actor),
  gateDecide: input => findProject(roundOf(input.roundId)?.projectId)?.version ?? null,
  requestCancel: input => requestOf(input.id)?.version ?? null,
  requestRestore: input => requestOf(input.id)?.version ?? null,
  roundClose: input => roundOf(input.id)?.version ?? null,
};
export const logModelsActionsMock: readonly AnyMockAction[] = Object.entries(actions).map(([name, spec]) => defineMockAction(spec, {
  ...(ISSUE_ACTIONS.has(name) ? {
    isTargetVisible: ({ input, actor }) => isIssueTargetVisible(name, input, actor, spec.inputKeys),
    isReplayTargetVisible: ({ input, actor }) => isIssueReplayTargetVisible(name, input, actor),
  } : {}),
  ...(isVfIssueCommand(name) ? {
    isTargetVisible: ({ input, actor }) => isVfIssueTargetVisible(name, input, actor, spec.inputKeys),
    isReplayTargetVisible: ({ input, actor }) => isVfIssueReplayVisible(input, actor),
  } : {}),
  ...(name === 'roundResultSend' ? { isTargetVisible: ({ input, actor }) => mockRoundResultSendTargetVisible(input, actor) } : {}),
  ...(name === 'roundLogFileDelete' ? { isReplayTargetVisible: ({ input, actor }) => mockRoundLogDeleteTargetVisible(input, actor) } : {}),
  ...(name === 'validationIssueChangeState' ? { authorize: ({ input, can }) => mayChangeState(input, can) } : {}),
  version: ({ input, actor }) => isVfIssueCommand(name) ? vfIssueVersion(input, actor) : (versionOf[name] ?? (i => findProject(i.id)?.version ?? null))(input, actor),
  validate: input => {
    if (name === 'projectCreate' && input.kickoff !== undefined) {
      if (!isRecord(input.kickoff)) return [field('kickoff', 'malformed')];
      const errors: FieldError[] = [];
      const { reason } = input.kickoff;
      if (typeof reason !== 'string') errors.push(field('kickoff.reason', 'required'));
      else if (!isWellFormedText(reason)) errors.push(field('kickoff.reason', 'malformed'));
      else if ([...reason].length > 2000) errors.push(field('kickoff.reason', 'too_long'));
      else if (!reason.trim()) errors.push(field('kickoff.reason', 'required'));
      if (Object.keys(input.kickoff).some(key => key !== 'reason')) errors.push(field('kickoff', 'unexpected_field'));
      if (errors.length) return errors;
    }
    if (name === 'roundOpen') {
      const errors = input.logUploads !== undefined || input.sampleSet === undefined ? roundLogOpenErrors(input) : [];
      if (input.expectedStage !== undefined && (typeof input.expectedStage !== 'string' || !Object.hasOwn(mockProjectTransitions, input.expectedStage))) {
        errors.unshift(field('expectedStage', 'malformed'));
      }
      if (input.expectedRoundSeq !== undefined && (typeof input.expectedRoundSeq !== 'number' || !Number.isSafeInteger(input.expectedRoundSeq) || input.expectedRoundSeq < 1)) {
        errors.push(field('expectedRoundSeq', 'malformed'));
      }
      return errors;
    }
    if (name === 'roundResultSend') return validateMockRoundResultSend(input);
    if (name === 'roundLogFileDelete') return validateMockRoundLogDelete(input);
    if (isProjectMaterialAction(name)) return validateProjectMaterialAction(name, input);
    if (isVfIssueCommand(name)) return validateVfIssueCommand(name, input);
    if (ISSUE_ACTIONS.has(name)) {
      return [
        ...(name === 'validationIssueRegister' ? [...uuidError(input, 'projectId'), ...uuidError(input, 'firstRoundId')] : []),
        ...validateIssueAction(name, input),
      ];
    }
    if (name === 'requestCancel' && input.reason !== undefined) {
      if (typeof input.reason !== 'string') return [field('reason', 'malformed')];
      if (!input.reason.trim()) return [field('reason', 'required')];
    }
    const reasonRequired = name === 'projectReopen' || name === 'gateDecide'
      || (name === 'projectSetStage' && input.toStage === 'cancelled');
    return reasonRequired && !String(input.reason ?? '').trim() ? [field('reason', 'required')] : [];
  },
  handle: ({ input, actor, idempotencyKey, ...uploads }) => {
    if (name === 'roundResultSend') return sendMockRoundResult(input, actor);
    if (name === 'roundLogFileDelete') return deleteMockRoundLog(input, actor);
    if (isProjectMaterialAction(name)) return writeProjectMaterials(name, input, actor, findMaterialProject(String(input.projectId).toLowerCase(), actor)?.id, uploads);
    if (isVfCommand(name)) return handleVfCommand(name, input, actor, idempotencyKey);
    if (isVfIssueCommand(name)) return handleVfIssueCommand(name, input, actor);
    if (ISSUE_ACTIONS.has(name)) return handleIssueAction(name, input, actor, uploads);
    if (name === 'projectCreate') {
      const model = readCatalogModels().find(m => m.id === input.modelId);
      if (!model) throw new MockActionInvalid([field('modelId', 'not_found')]);
      if (model.active === false) throw new MockActionInvalid([field('modelId', 'inactive')]);
      if (projects.some(project => project.modelId === model.id && isOpenMockProject(project))) throw new MockActionInvalid([field('modelId', 'open_project_exists')]);
      const p: Project = {
        id: crypto.randomUUID(), modelId: model.id, model: { code: model.code, name: model.name, vendorName: model.vendorName },
        softwareId: validatedProjectSoftwareId(model.id, input.softwareId), kind: 'new', stage: 'registered',
        owner: personRef(LIFECYCLE_PEOPLE, String(input.ownerActorId)), targetDate: typeof input.targetDate === 'string' ? input.targetDate : null,
        nextStages: [], reopenTo: null, openRound: null, gateTarget: null, version: '0', gate: { latest: null },
      };
      projects.push(p);
      const kickoff = input.kickoff as { reason: string } | undefined;
      refreshProject(p, actor, kickoff && { kind: 'created', before: {}, reason: null });
      if (kickoff) {
        p.stage = 'kickoff';
        refreshProject(p, actor, { kind: 'stage_changed', before: { stage: 'registered' }, reason: kickoff.reason.trim() });
      }
      return { data: { projectId: p.id, version: p.version }, version: kickoff ? null : p.version };
    }
    if (name === 'roundOpen') {
      const p = findMaterialProject(String(input.projectId).toLowerCase(), actor);
      if (!p) throw new MockActionInvalid([field('projectId', 'not_found')]);
      if (input.expectedStage !== undefined && p.stage !== input.expectedStage) throw new MockActionInvalid([field('expectedStage', 'project_stage_changed')]);
      if (!isOpenMockProject(p)) throw new MockActionInvalid([field('projectId', 'project_not_open')]);
      const seq = nextMockRoundSeq(p.id);
      if (input.expectedRoundSeq !== undefined && seq !== input.expectedRoundSeq) throw new MockActionInvalid([field('expectedRoundSeq', 'round_seq_changed')]);
      const attachmentIds = ((input.logUploads as { attachmentIds: string[] } | undefined)?.attachmentIds ?? []).map(id => id.toLowerCase());
      const received = attachmentIds.length ? mockRoundLogContents(actor, attachmentIds) : undefined;
      const sampleSet = received?.sampleSet ?? input.sampleSet as RoundDetail['sampleSet'];
      if (p.openRound) throw new MockActionInvalid([field('projectId', 'open_round_exists')]);
      const r: StoredRound = { ...structuredClone(rounds[0]!), ...roundOwner(p), id: crypto.randomUUID(), projectId: p.id, seq, stage: p.stage, status: 'open', gateDecisions: [], sampleSet, hasReceivedLogs: attachmentIds.length > 0, receivedEntries: received?.files ?? [], note: String(input.note ?? ''), createdAt: new Date().toISOString() };
      if (received) {
        uploads.claimUploads?.(attachmentIds);
        storeMockRoundLogs(r.id, received.names);
        events.push({ id: crypto.randomUUID(), projectId: p.id, kind: 'round_logs_opened',
          actor: personRef(LIFECYCLE_PEOPLE, actor), at: r.createdAt, before: {},
          after: { roundId: r.id, roundSeq: r.seq, fileCount: sampleSet.files.length }, reason: null });
      }
      rounds.push(r); p.openRound = { id: r.id, seq: r.seq };
      return { data: { roundId: r.id, seq: r.seq, version: r.version }, version: null };
    }
    if (name === 'requestCreate') {
      const r = roundOf(input.roundId);
      const p = r && findMaterialProject(r.projectId, actor);
      if (!r || !p) throw new MockActionInvalid([field('roundId', 'not_found')]);
      if (r.status !== 'open') throw new MockActionInvalid([field('roundId', 'round_closed')]);
      const engineProfileRef = input.engineProfileRef === undefined ? defaultEngineProfile : input.engineProfileRef;
      if (engineProfileRef !== null && (typeof engineProfileRef !== 'string' || !engineProfiles.includes(engineProfileRef))) {
        throw new MockActionInvalid([field('engineProfileRef', 'unknown_engine_profile')]);
      }
      const nowIso = new Date().toISOString();
      const q = { ...structuredClone(requests[0]!), id: crypto.randomUUID(), engineProfileRef, roundId: r.id, roundSeq: r.seq, projectId: p.id, modelId: r.ownerModelId, modelCode: p.model?.code ?? '', priority: Number(input.priority), immediate: input.immediate === true, state: 'queued', cancelledFrom: undefined, cancelReason: null, leaseExpiresAt: null, attempts: [], attemptCount: 0, latestVerdict: null, lastHeartbeatAt: null, requestedBy: personRef(LIFECYCLE_PEOPLE, actor), version: '1', createdAt: nowIso, updatedAt: nowIso, endedAt: null };
      requests.unshift(q);
      return { data: { requestId: q.id, version: q.version }, version: q.version };
    }
    if (name === 'requestCancel') {
      const q = requestOf(input.id);
      if (!q || (q.state !== 'queued' && q.state !== 'claimed')) throw new MockActionInvalid([field('id', 'illegal_transition')]);
      const reason = typeof input.reason === 'string' ? input.reason.trim() : null;
      if (q.state === 'claimed' && !reason) throw new MockActionInvalid([field('reason', 'required')]);
      q.cancelledFrom = q.state;
      q.state = 'cancelled';
      q.cancelReason = reason;
      const nowIso = new Date().toISOString();
      q.endedAt = nowIso;
      q.updatedAt = nowIso;
      q.leaseExpiresAt = null;
      q.version = String(Number(q.version) + 1);
      return { data: { requestId: q.id, version: q.version }, version: q.version };
    }
    if (name === 'requestRestore') {
      const q = requestOf(input.id);
      if (!q || q.state !== 'cancelled' || q.cancelledFrom !== 'queued') throw new MockActionInvalid([field('id', 'illegal_transition')]);
      if (roundOf(q.roundId)?.status !== 'open') throw new MockActionInvalid([field('roundId', 'round_closed')]);
      q.state = 'queued';
      q.cancelledFrom = undefined;
      q.cancelReason = null;
      q.endedAt = null;
      q.updatedAt = new Date().toISOString();
      q.version = String(Number(q.version) + 1);
      return { data: { requestId: q.id, version: q.version }, version: q.version };
    }
    if (name === 'roundClose') { const r = roundOf(input.id); if (!r) throw new MockActionInvalid([field('id', 'not_found')]); r.status = 'closed'; r.closedAt = new Date().toISOString(); r.version = String(Number(r.version) + 1); const p = findProject(r.projectId); if (p) p.openRound = null; return { data: { roundId: r.id }, version: r.version }; }
    if (name === 'gateDecide') {
      const r = roundOf(input.roundId), p = findProject(r?.projectId); if (!r || !p) throw new MockActionInvalid([field('roundId', 'not_found')]);
      const d = String(input.decision) as 'approved' | 'rejected' | 'exception'; const available = availability(r, actor); if (!available.decisions[d]?.allowed) throw new MockActionInvalid([field('decision', available.decisions[d]?.reasons[0] ?? 'malformed')]);
      if (d === 'exception' && (!input.exception || !String((input.exception as { scope?: string }).scope ?? '').trim())) throw new MockActionInvalid([field('exception.scope', 'required')]);
      const previousStage = p.stage;
      const entry = { id: crypto.randomUUID(), decision: d, targetStage: String(input.targetStage), reason: String(input.reason), selfApproved: true, decidedBy: personRef(LIFECYCLE_PEOPLE, actor), at: new Date().toISOString(), exception: (input.exception ?? null) as RoundDetail['gateDecisions'][number]['exception'], basis: available.basis, basisSummary: { attemptCount: 1, decisiveVerdict: 'incomplete', evidenceLinkCount: 0 } };
      r.gateDecisions.push(entry); p.gate.latest = entry; if (d !== 'rejected') p.stage = String(input.targetStage);
      refreshProject(p, actor, {
        kind: 'gate_decided',
        at: entry.at,
        before: { stage: previousStage },
        after: { stage: p.stage, decision: d, targetStage: entry.targetStage, gateDecisionId: entry.id, selfApproved: entry.selfApproved },
        reason: entry.reason,
      });
      return { data: { gateDecisionId: entry.id, stage: p.stage }, version: p.version };
    }
    const p = findProject(input.id); if (!p) throw new MockActionInvalid([field('id', 'not_found')]);
    if (name === 'projectUpdate') {
      const inputSoftwareId = typeof input.softwareId === 'string' ? input.softwareId.toLowerCase() : (input.softwareId ?? null);
      const currentSoftwareId = p.softwareId?.toLowerCase() ?? null;
      const softwareChanging = 'softwareId' in input && inputSoftwareId !== currentSoftwareId;
      const nextSoftwareId = softwareChanging ? validatedProjectSoftwareId(p.modelId, input.softwareId) : p.softwareId;
      const ownerBefore: Record<string, unknown> = {};
      const ownerAfter: Record<string, unknown> = {};
      const targetBefore: Record<string, unknown> = {};
      const targetAfter: Record<string, unknown> = {};
      let ownerChanged = false;
      let targetChanged = false;
      if (input.ownerActorId !== undefined && String(input.ownerActorId) !== p.owner.id) {
        ownerBefore.ownerActorId = p.owner.id;
        p.owner = personRef(LIFECYCLE_PEOPLE, String(input.ownerActorId));
        ownerAfter.ownerActorId = p.owner.id;
        ownerChanged = true;
      }
      if ('targetDate' in input && (input.targetDate as string | null) !== p.targetDate) {
        targetBefore.targetDate = p.targetDate;
        p.targetDate = input.targetDate as string | null;
        targetAfter.targetDate = p.targetDate;
        targetChanged = true;
      }
      if (softwareChanging) {
        targetBefore.softwareId = p.softwareId;
        p.softwareId = nextSoftwareId;
        targetAfter.softwareId = p.softwareId;
        targetChanged = true;
      }
      if (!ownerChanged && !targetChanged) {
        return { data: { projectId: p.id, version: p.version }, version: p.version };
      }
      syncProjectState(p);
      const nowIso = new Date().toISOString();
      if (ownerChanged) {
        events.push({ id: crypto.randomUUID(), projectId: p.id, kind: 'owner_changed', actor: personRef(LIFECYCLE_PEOPLE, actor), at: nowIso, before: ownerBefore, after: ownerAfter, reason: null });
      }
      if (targetChanged) {
        events.push({ id: crypto.randomUUID(), projectId: p.id, kind: 'target_changed', actor: personRef(LIFECYCLE_PEOPLE, actor), at: nowIso, before: targetBefore, after: targetAfter, reason: null });
      }
      return { data: { projectId: p.id, version: p.version }, version: p.version };
    }
    if (name === 'projectSetStage') {
      if (!p.nextStages.includes(String(input.toStage))) throw new MockActionInvalid([field('toStage', 'illegal_transition')]);
      if (input.toStage !== 'cancelled' && roundOf(p.openRound?.id)?.stage === p.stage) {
        throw new MockActionInvalid([field('toStage', 'open_round_exists')]);
      }
      if (input.toStage === 'cancelled') p.reopenTo = p.stage;
      p.stage = String(input.toStage);
    }
    if (name === 'projectReopen') p.stage = p.reopenTo ?? p.stage;
    refreshProject(p, actor); return { data: { projectId: p.id, version: p.version }, version: p.version };
  },
}));
/** The generator-wired name of the endpoint mocks (tooling/gen-menu spreads `<group>Mock`). */
export const logModelsMock = logLifecycleMock;

export { logModelsWriteSamples, setConformanceIssueFilesToDelete, setConformanceIssueUploads, setConformanceProjectFilesToDelete, setConformanceProjectUploads, setConformanceRoundArchives } from './write-samples';

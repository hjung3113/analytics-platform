import type { AnyActionSpec, FieldError } from '@ap/contracts';
import { MockActionForbidden, MockActionInvalid, mockDigest as mockDigestOf, MockRequestError, personRef, type RoleId } from '@ap/mock-server';
import {
  isUuid, isVfItemId, VF_BINDING_KEYS, VF_CHOICE_BY_CLASS, VF_CHOICES, VF_DECISION_CLASSES, VF_EXCEPTIONS, VF_ITEM_UNLINKED,
  VF_LEGACY_CLASS_BY_CHOICE, VF_RECOMMENDATION_AGREEMENT_REASON, type VfDecisionClass, type VfBinding, type VfChoice, type VfDecision, type VfDetail, type VfException,
  type VfFollowup, type VfFrozenDecision, type VfIssueLink, type VfReview, type VfRow,
} from '../../endpoints';
import { ATTEMPT_ID, DEFECT_QUEUE_TARGETS, LIFECYCLE_PEOPLE, REQUEST_ID, findMaterialProject, fixtureId, requests, rounds, stageLifecycleFixture, visibleMockLogRound } from '../fixtures';
import { roundSoftwareLabel } from '../software';
import { createMockValidationIssue, isMockIssueVisible, issueProject, mockIssueFirstRoundId, stageValidationIssue, validateIssueAction } from '../issues';

type Params = Record<string, unknown>;
type VfCommand = 'itemDecide' | 'vfFollowupCreate' | 'vfFollowupCancel';
/** `verdictRevision` and `snapshotDigest` are those of the submission; a claim delivers them as stored, never the current ones. */
type StoredDecision = Omit<VfDecision, 'classification'> & {
  classification?: VfDecisionClass; verdictRevision?: string; snapshotDigest?: string; reason: string; digest: string;
};
type Item = {
  id: string; reviewKind: VfRow['reviewKind']; state: VfRow['reviewState']; seedStale?: true;
  reasonCode: string; decisions: StoredDecision[]; waitingSince?: string;
};
type Followup = VfFollowup & { cancelReason?: string };
type Snapshot = { attemptId: string; items: Item[]; followups: Followup[] };
const REVISION = 'synthetic-v2';
const AT = '2026-12-01T00:20:00Z';
const SEED_WAITING_SINCE = '2026-12-01T00:05:00Z';
const MOCK_LEASE_MS = 60_000;
const HISTORY_LIMIT = 50;
const CURSOR_MAX = 4096;
const MAX_LIMIT = 100;
const DEFAULT_LIMIT = 50;
const snapshots = new Map<string, Snapshot>();
const decisionReceipts = new Map<string, { submitted: string; data: Params }>();
/** Follow-up creations by Workspace command ID (the idempotency key), as the server's `vfFollowupByCommandId`: any Actor's reuse is judged. */
const followupReceipts = new Map<string, { actor: RoleId; submitted: string; data: Params }>();
/**
 * #3809 d: the discussion issue of each VF item, keyed by request and item; insert-only like the server's link table.
 * `hidden` (#3809 e): the mock viewer cannot see that issue, as the server judges with object access.
 */
const issueLinks = new Map<string, { requestId: string; itemId: string; issueId: string; hidden: boolean; createdAt: string }>();
const linkKey = (requestId: string, itemId: string) => `${requestId}\n${itemId}`;
/** A seeded issue no mock viewer can see (not in the issue store): the target of VF-003's hidden link. */
const HIDDEN_ISSUE_ID = fixtureId(1809301);
/**
 * COPY of the server's `vfIssueLinkState` (`apps/platform-api/src/modules/log-lifecycle/domain/vf-issue-link.ts`): menus
 * may not import the server. Pinned by `apps/platform-api/src/modules/log-lifecycle/__tests__/vf-issue-link.test.ts`.
 */
const issueLinkState = (linked: boolean, visible: boolean): VfIssueLink => !linked ? 'none' : visible ? 'visible' : 'hidden';
const binding: VfBinding = {
  verdictRevision: REVISION, snapshotDigest: 'a'.repeat(64), claimDigest: 'b'.repeat(64),
  membershipDigest: 'c'.repeat(64), evidenceDigest: 'd'.repeat(64), ruleDigest: 'e'.repeat(64),
};

// Synthetic equality token for mock projections, as wide as the server's SHA-256 hex. Requests to the server use the real SHA-256.
const mockDigest = (value: unknown): string => mockDigestOf(value, 64);
const seededDecision = (id: number, choice: VfChoice, reason: string, by: { actor: number; name: string; version: number; at: string } = { actor: 342641, name: '검토자 A', version: 1, at: AT }): StoredDecision => ({
  decisionId: fixtureId(id), choice, actor: { id: fixtureId(by.actor), displayName: by.name },
  version: by.version, recordedAt: by.at, reason, digest: mockDigest(id),
});
const reviewerB = { actor: 342642, name: '검토자 B', version: 1 };
/** The items behind the log-cross defect queue's mock rows (#3481), one request each, in `DEFECT_QUEUE_TARGETS` order. */
function defectQueueItems(): Item[][] {
  return [
    [{ id: 'VF-007', reviewKind: 'defect_candidate', state: 'decidable', reasonCode: 'duplicate_event', decisions: [seededDecision(342707, 'confirm', '동일한 이벤트가 두 번 기록됐습니다.', { ...reviewerB, at: '2026-11-21T09:32:00Z' })] }],
    [{ id: 'VF-012', reviewKind: 'defect_candidate', state: 'decidable', reasonCode: 'end_event_late', decisions: [seededDecision(342712, 'confirm', '센서 종료 이벤트가 기준 시각을 초과했습니다.', { actor: 342641, name: '검토자 A', version: 2, at: '2026-10-15T04:10:00Z' })] }],
    [{ id: 'VF-009', reviewKind: 'defect_candidate', state: 'decidable', reasonCode: 'evidence_changed', seedStale: true, decisions: [seededDecision(342709, 'confirm', '종료된 차수에서 재병합한 뒤 이전 확인 근거가 바뀌었습니다.', { ...reviewerB, at: '2026-11-28T06:00:00Z' })] }],
  ];
}
function seedItems(): Item[] {
  return [
    { id: 'VF-001', reviewKind: 'defect_candidate', state: 'decidable', reasonCode: 'event_order_mismatch', decisions: [{ ...seededDecision(342651, 'confirm', '두 이벤트의 순서가 명세와 다릅니다.'), verdictRevision: 'synthetic-v1', snapshotDigest: mockDigest('synthetic-v1-snapshot') }] },
    { id: 'VF-002', reviewKind: 'defect_candidate', state: 'decidable', reasonCode: 'end_event_missing', decisions: [], waitingSince: SEED_WAITING_SINCE },
    { id: 'VF-003', reviewKind: 'defect_candidate', state: 'hold', reasonCode: 'format_evidence_insufficient', decisions: [] },
    { id: 'VF-004', reviewKind: 'defect_candidate', state: 'decidable', reasonCode: 'field_range_exceeded', seedStale: true, decisions: [seededDecision(342654, 'confirm', '필드 값이 허용 범위를 벗어납니다.')], waitingSince: '2026-12-01T00:27:00Z' },
    { id: 'VF-005', reviewKind: 'defect_candidate', state: 'decidable', reasonCode: 'required_field_missing', decisions: [], waitingSince: SEED_WAITING_SINCE },
    { id: 'VF-006', reviewKind: 'review_candidate', state: 'missing', reasonCode: 'start_header_missing', decisions: [seededDecision(342656, 'close_unverified', '스냅샷에서 항목을 찾지 못했습니다.')] },
  ];
}
function followup(followupId: string, kind: VfFollowup['kind'], state: VfFollowup['state'], requestedByActorId: string, options: {
  createdAt: string; verdictRevision: string; decisionSetDigest: string | null; frozenDecisions?: VfFrozenDecision[];
}): Followup {
  return {
    followupId, kind, state, requestedByActorId, ...options,
    frozenDecisions: options.frozenDecisions ?? null, cancelledAt: null, cancelledByActorId: null,
    attemptNo: 0, failureCode: null, unchanged: false, late: false, exportDigest: null, reportRef: null,
  };
}
export function resetVfReview() {
  snapshots.clear();
  decisionReceipts.clear();
  followupReceipts.clear();
  issueLinks.clear();
  const applied = followup(fixtureId(342661), 'apply', 'succeeded', fixtureId(342642), {
    createdAt: AT, verdictRevision: 'synthetic-v1', decisionSetDigest: mockDigest([]),
  });
  snapshots.set(REQUEST_ID, { attemptId: ATTEMPT_ID, items: seedItems(), followups: [applied] });
  // VF-003 is on hold and is excluded from both workspace queues.
  issueLinks.set(linkKey(REQUEST_ID, 'VF-003'), { requestId: REQUEST_ID, itemId: 'VF-003', issueId: HIDDEN_ISSUE_ID, hidden: true, createdAt: AT });
  defectQueueItems().forEach((items, i) => snapshots.set(DEFECT_QUEUE_TARGETS[i]!.requestId, { attemptId: DEFECT_QUEUE_TARGETS[i]!.attemptId, items, followups: [] }));
}
resetVfReview();

const summary = ({ reason: _reason, digest: _digest, verdictRevision: _revision, ...decision }: StoredDecision): VfDecision => ({
  ...decision, classification: decision.classification ?? VF_LEGACY_CLASS_BY_CHOICE[decision.choice],
});
const recommendedClass = (item: Item) => item.reviewKind === 'defect_candidate' ? 'defect' : 'practice';
const isDefect = (item: Item, decision: StoredDecision | undefined) =>
  decision?.classification !== undefined ? decision.classification === 'defect'
    : item.reviewKind === 'defect_candidate' && decision?.choice === 'confirm';
const isOpen = (entry: Followup) => entry.state === 'queued' || entry.state === 'claimed';
const publicFollowup = ({ cancelReason: _reason, ...entry }: Followup): VfFollowup => entry;
const requestOf = (id: unknown) => requests.find(request => request.id === id);
const hasOpenRound = (roundId: string) => rounds.some(round => round.id === roundId && round.status === 'open');

function frozenMockDecisions(snapshot: Snapshot, followup: Followup) {
  return (followup.frozenDecisions ?? []).map(frozen => {
    const history = snapshot.items.find(item => item.id === frozen.itemId)?.decisions ?? [];
    const index = history.findIndex(decision => decision.decisionId === frozen.decisionId);
    const decision = history[index];
    if (!decision) throw new Error('Mock VF frozen decision is missing');
    const predecessor = history[index + 1];
    return { frozen, decision, predecessor };
  });
}

function mockWaitingReason(snapshot: Snapshot, followup: Followup) {
  return followup.state === 'queued' && followup.kind === 'apply' &&
    frozenMockDecisions(snapshot, followup).some(({ decision }) => (decision.verdictRevision ?? REVISION) !== followup.verdictRevision)
    ? 'worker_capability' as const : null;
}

/** Synthetic worker REST claim over the same fixtures as the mock menu actions. */
export function claimVfFollowupMock(input: unknown) {
  const carriedDecisions = typeof input === 'object' && input !== null &&
    'carriedDecisions' in input && input.carriedDecisions === true;
  const available = [...snapshots.entries()].flatMap(([requestId, snapshot]) => {
    const request = requestOf(requestId);
    if (!request || !hasOpenRound(request.roundId)) return [];
    return snapshot.followups
      .filter(entry => entry.state === 'queued' && (carriedDecisions || !mockWaitingReason(snapshot, entry)))
      .map(entry => ({ request, snapshot, entry }));
  });
  available.sort((a, b) =>
    a.entry.createdAt.localeCompare(b.entry.createdAt) || a.entry.followupId.localeCompare(b.entry.followupId));
  const next = available[0];
  if (!next) return { status: 204, body: null };
  const { entry, request, snapshot } = next;
  const apply = entry.kind === 'apply' ? {
    decisionSetDigest: entry.decisionSetDigest,
    decisions: frozenMockDecisions(snapshot, entry).map(({ frozen, decision, predecessor }) => ({
      contract_version: '0.1.0', run_id: request.id, item_id: frozen.itemId,
      verdict_revision: decision.verdictRevision ?? REVISION, snapshot_digest: decision.snapshotDigest ?? binding.snapshotDigest,
      claim_digest: binding.claimDigest, membership_digest: binding.membershipDigest,
      evidence_digest: binding.evidenceDigest, rule_digest: binding.ruleDigest,
      decision_id: decision.decisionId, actor_id: decision.actor.id, choice: decision.choice, reason: decision.reason,
      ...(predecessor && { supersedes_decision_id: predecessor.decisionId }), submitted_at: decision.recordedAt,
      decisionVersion: frozen.decisionVersion, decisionDigest: frozen.decisionDigest,
    })),
  } : {};
  entry.state = 'claimed';
  entry.attemptNo += 1;
  return { status: 200, body: {
    request: { id: entry.followupId, kind: entry.kind, requestId: request.id, roundId: request.roundId,
      runId: request.id, verdictRevision: entry.verdictRevision, ...apply },
    attemptNo: entry.attemptNo, leaseExpiresAt: new Date(Date.now() + MOCK_LEASE_MS).toISOString(),
  } };
}

function decisionState(item: Item) {
  const stored = item.decisions[0];
  const stale = item.seedStale === true && item.decisions.length === 1;
  const current = stale || item.state === 'missing' ? undefined : stored;
  const pending = item.state === 'decidable' && !current;
  const reason = stale ? 'binding_changed' as const : 'undecided' as const;
  return { stored, stale, current, pending, waitingReason: pending ? reason : null };
}

function itemIssueLink(requestId: string, itemId: string, actor: RoleId) {
  const link = issueLinks.get(linkKey(requestId, itemId));
  const firstRoundId = link && !link.hidden ? mockIssueFirstRoundId(link.issueId) : null;
  const visible = !!link && !link.hidden && (firstRoundId === null || Boolean(visibleMockLogRound(firstRoundId, actor)));
  const issueLink = issueLinkState(link !== undefined, visible);
  return { issueLink, validationIssueId: issueLink === 'visible' ? link?.issueId ?? null : null };
}

export function mockVfWaitingRows(actor: RoleId) {
  return [...snapshots].flatMap(([requestId, snapshot]) => {
    const request = requestOf(requestId);
    if (!request) return [];
    const round = visibleMockLogRound(request.roundId, actor);
    if (round?.status !== 'open') return [];
    return snapshot.items.flatMap(item => {
      const { waitingReason } = decisionState(item);
      if (waitingReason === null) return [];
      return [{
        requestId, attemptId: snapshot.attemptId, projectId: request.projectId, roundId: round.id,
        modelId: request.modelId, modelCode: request.modelCode, softwareId: round.ownerSoftwareId, roundSeq: round.seq,
        itemId: item.id, checkIds: mockCheckIds(item), itemKind: 'single' as const, reviewKind: item.reviewKind, reviewState: item.state,
        waitingSince: item.waitingSince ?? AT, waitingReason, ...itemIssueLink(requestId, item.id, actor),
      }];
    });
  });
}

function projection(request: NonNullable<ReturnType<typeof requestOf>>, snapshot: Snapshot, actor: RoleId) {
  const { id: requestId, roundId, projectId, modelId, modelCode, roundSeq } = request;
  const softwareLabel = roundSoftwareLabel(roundId);
  const { attemptId, items, followups } = snapshot;
  const lastApply = followups.find(entry => entry.kind === 'apply' && entry.state === 'succeeded');
  const counts = { all: items.length, pending: 0, stale: 0, hold: 0, missing: 0 };
  const included: VfReview['apply']['included'] = [];
  const excluded: VfReview['apply']['excluded'] = [];
  const frozen: VfFrozenDecision[] = [];
  const rows = items.map((item): VfRow => {
    const { stored, stale, current, pending, waitingReason } = decisionState(item);
    const decision = stored ? summary(stored) : null;
    const currentDecision = current ? decision : null;
    const previousDecision = currentDecision ? null : decision;
    const classification = { itemId: item.id, itemKind: 'single' as const, reviewKind: item.reviewKind };
    const applicable = item.state === 'decidable' && stored && currentDecision;
    const applied = lastApply?.frozenDecisions?.find(entry => entry.itemId === item.id);
    if (pending) counts.pending++;
    if (pending && stale) counts.stale++;
    if (item.state === 'hold' || item.state === 'missing') counts[item.state]++;
    if (applicable) {
      included.push({ ...classification, decision: currentDecision });
      frozen.push({ itemId: item.id, decisionId: stored.decisionId, decisionVersion: stored.version, decisionDigest: stored.digest });
    } else if (item.state !== 'missing') {
      excluded.push({ ...classification, reason: item.state === 'hold' ? 'hold' : stale ? 'stale' : 'pending' });
    }
    return {
      ...classification, requestId, roundId, attemptId, projectId, modelId, modelCode, softwareLabel, roundSeq,
      reviewState: item.state, stale, pending, waitingReason,
      decisionVersion: decision?.version ?? 0, currentDecision, previousDecision,
      ...itemIssueLink(requestId, item.id, actor),
      confirmedDefect: item.state === 'decidable' && currentDecision !== null && isDefect(item, stored),
      staleReconfirmEligible: pending && stale && isDefect(item, stored),
      applyState: applied ? (applied.decisionId === currentDecision?.decisionId ? 'applied' : 'changed') : 'unapplied',
      reasonReentryRequired: false,
    };
  });
  const decisionSetDigest = mockDigest(frozen);
  const open = followups.find(isOpen);
  return {
    rows, counts, frozen, decisionSetDigest, apply: { included, excluded, missingCount: counts.missing },
    followups: {
      open: open ? { ...publicFollowup(open), waitingReason: mockWaitingReason(snapshot, open) } : null, lastSuccessfulApply: lastApply ? publicFollowup(lastApply) : null,
      history: followups.slice(0, HISTORY_LIMIT).map(publicFollowup), hasMoreHistory: followups.length > HISTORY_LIMIT,
      updateNeeded: !!lastApply && lastApply.decisionSetDigest !== decisionSetDigest,
    },
  };
}

const matchesException = (row: VfRow, chip: VfException) =>
  chip === 'stale' ? row.pending && row.stale : chip === row.reviewState;
const mockCheckIds = (item: Item) => [item.id];

function detail(row: VfRow, item: Item): VfDetail {
  const locator = `artifact:vf-review.${item.id}`;
  const file = rounds.find(round => round.id === row.roundId)?.sampleSet.files[0];
  const defect = item.reviewKind === 'defect_candidate';
  return {
    ...row, binding: item.state === 'missing' ? { ...binding, verdictRevision: 'synthetic-v1' } : binding,
    reason: item.decisions[0]?.reason ?? null,
    ...(item.state === 'hold' ? { holdReasonCode: item.reasonCode } : { candidateReasonCode: item.reasonCode }),
    evidenceRefs: [{ artifactId: 'vf-review', sha256: binding.evidenceDigest, locator, contentClass: 'synthetic', mediaType: 'application/json' }],
    ruleResultIds: row.attemptId === ATTEMPT_ID && ['VF-001', 'VF-002'].includes(row.itemId) ? [fixtureId(501)] : [],
    stableKey: `${item.id}|synthetic-module`,
    recommendation: {
      recommendedClass: recommendedClass(item),
      rationale: defect ? '합성 검사에서 기준과 다른 이벤트를 관측했습니다.' : '합성 검사에서 정상 동작을 관측했습니다.',
      checks: [{ checkId: item.id, expected: '기준 이벤트', observed: defect ? '다른 이벤트' : '기준 이벤트' }],
    },
    logRefs: file ? [{ fileRef: file.fileRef, lineRange: { start: 1, end: 1 }, role: defect ? 'defect' : 'related' }] : [],
    checkIds: mockCheckIds(item), memberCount: 1,
    decisions: item.decisions.slice(0, HISTORY_LIMIT).map(d => ({ ...summary(d), reason: d.reason })),
    hasMoreDecisions: item.decisions.length > HISTORY_LIMIT,
  };
}

const validId = (value: unknown): value is string => typeof value === 'string' && isUuid(value);
const validVfId = (value: unknown): value is string => typeof value === 'string' && isVfItemId(value);
const validDigest = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value);
const validExceptions = (value: unknown): value is VfException[] => Array.isArray(value) &&
  value.length <= VF_EXCEPTIONS.length && value.every(chip => VF_EXCEPTIONS.includes(chip));
export function validateVfRead(params: Params) {
  const { roundId, requestId, attemptId, itemId, filter, exceptions, limit, cursor } = params;
  const validLimit = limit === undefined || (typeof limit === 'number' && Number.isInteger(limit) && limit > 0 && limit <= MAX_LIMIT);
  const validCursor = cursor === undefined || (typeof cursor === 'string' && cursor.length > 0 && cursor.length <= CURSOR_MAX);
  return validId(roundId) && validId(requestId) && validId(attemptId) && (itemId === undefined || validVfId(itemId)) &&
    (filter === undefined || filter === 'all' || filter === 'pending') && (exceptions === undefined || validExceptions(exceptions)) &&
    validLimit && validCursor ? null : 'invalid VF review params';
}
export function seedWorkspaceVfSnapshot(requestId: string, attemptId: string) {
  snapshots.set(requestId, { attemptId, items: [], followups: [] });
}

export function mockRoundVfSnapshot(roundId: string) {
  const current = [...snapshots.entries()].reverse().find(([requestId]) => requestOf(requestId)?.roundId === roundId);
  if (!current) return null;
  const [requestId, snapshot] = current;
  return {
    requestId, attemptId: snapshot.attemptId, verdictRevision: REVISION, itemCount: snapshot.items.length,
    pendingCount: snapshot.items.filter(item => decisionState(item).pending).length, recordedAt: AT,
  };
}

/** VF decision, follow-up and visible issue-link timestamps for requests on rounds visible to the caller. */
export function mockVfActivityTimestamps(
  visibleRequestIds: ReadonlySet<string>,
  projectId: string,
  visibleRoundIds: ReadonlySet<string>,
): string[] {
  const times: string[] = [];
  for (const requestId of visibleRequestIds) {
    const snapshot = snapshots.get(requestId);
    if (!snapshot) continue;
    times.push(AT);
    for (const item of snapshot.items) {
      for (const decision of item.decisions) times.push(decision.recordedAt);
    }
    for (const entry of snapshot.followups) {
      times.push(entry.createdAt);
      if (entry.cancelledAt) times.push(entry.cancelledAt);
    }
  }
  for (const link of issueLinks.values()) {
    if (!visibleRequestIds.has(link.requestId) || link.hidden) continue;
    if (!isMockIssueVisible(link.issueId, projectId, visibleRoundIds)) continue;
    times.push(link.createdAt);
  }
  return times;
}

export function readVfReview(params: Params, actor: RoleId): VfReview | null {
  const request = requestOf(String(params.requestId).toLowerCase());
  const attemptId = String(params.attemptId).toLowerCase();
  if (!request || request.roundId !== String(params.roundId).toLowerCase() || !request.attempts.some(attempt => attempt.id === attemptId)) return null;
  const flags = { canDecide: actor !== 'viewer' && hasOpenRound(request.roundId), canRequestFollowup: actor !== 'viewer' };
  const snapshot = snapshots.get(request.id);
  if (!snapshot || snapshot.attemptId !== attemptId) {
    if (params.cursor) throw new MockRequestError('cursor_invalid');
    return {
      verdictRevision: null, decisionSetDigest: null, counts: { all: 0, pending: 0, stale: 0, hold: 0, missing: 0 },
      rows: [], selected: null, nextCursor: null, ...flags,
      apply: { included: [], excluded: [], missingCount: 0 },
      followups: { open: null, lastSuccessfulApply: null, history: [], hasMoreHistory: false, updateNeeded: false },
    };
  }
  const { rows, counts, decisionSetDigest, followups, apply } = projection(request, snapshot, actor);
  const filter = params.filter ?? 'all';
  const exceptions = validExceptions(params.exceptions) ? [...new Set(params.exceptions)].sort() : [];
  const limit = Number(params.limit ?? DEFAULT_LIMIT);
  const eligible = rows.filter(row => (filter !== 'pending' || row.pending) &&
    (exceptions.length === 0 || exceptions.some(chip => matchesException(row, chip))));
  const cursor = (row: VfRow) => mockDigest([actor, request.id, attemptId, REVISION, filter, exceptions, limit, row.itemId]);
  const previousIndex = params.cursor ? eligible.findIndex(row => cursor(row) === params.cursor) : -1;
  if (params.cursor && previousIndex === -1) throw new MockRequestError('cursor_invalid');
  const start = previousIndex + 1;
  const window = eligible.slice(start, start + limit);
  const last = window.at(-1);
  const selected = rows.findIndex(row => row.itemId === params.itemId);
  const chosen = rows[selected];
  const item = snapshot.items[selected];
  return {
    verdictRevision: REVISION, decisionSetDigest, counts, rows: window,
    selected: chosen && item ? detail(chosen, item) : null,
    nextCursor: last && start + window.length < eligible.length ? cursor(last) : null,
    apply, followups, ...flags,
  };
}

const invalid = (path: string, code: string) => { throw new MockActionInvalid([{ path: [path], code }]); };
function reasonText(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) return invalid('reason', 'required');
  if (/[\p{Cc}\p{Zl}\p{Zp}]/u.test(value)) return invalid('reason', 'malformed');
  const reason = value.trim();
  if ([...reason].length > 1000) return invalid('reason', 'too_long');
  return reason;
}
const commandNames: readonly VfCommand[] = ['itemDecide', 'vfFollowupCreate', 'vfFollowupCancel'];
export const isVfCommand = (name: string): name is VfCommand => commandNames.some(value => value === name);
export function handleVfCommand(name: VfCommand, input: Params, actor: RoleId, idempotencyKey?: string): { data: Params; version: null } {
  if (name === 'vfFollowupCancel') {
    if (!validId(input.followupId)) return invalid('followupId', 'malformed');
    const followupId = input.followupId.toLowerCase();
    const reason = reasonText(input.reason);
    const entry = [...snapshots.values()].flatMap(snapshot => snapshot.followups).find(row => row.followupId === followupId);
    if (!entry || !isOpen(entry)) return invalid('followupId', 'illegal_transition');
    Object.assign(entry, { state: 'cancelled', cancelledAt: new Date().toISOString(), cancelledByActorId: actor, cancelReason: reason });
    return { data: { followupId: entry.followupId, state: entry.state }, version: null };
  }

  if (!validId(input.requestId)) return invalid('requestId', 'malformed');
  const requestId = input.requestId.toLowerCase();
  const request = requestOf(requestId);
  const snapshot = snapshots.get(requestId);
  if (name === 'itemDecide') {
    if (!validVfId(input.itemId)) return invalid('itemId', 'malformed');
    const classification = VF_DECISION_CLASSES.find(value => value === input.classification);
    if (input.classification !== undefined && !classification) return invalid('classification', 'malformed');
    if (classification && input.choice !== undefined) return invalid('choice', 'unexpected_field');
    const choice = classification ? VF_CHOICE_BY_CLASS[classification] : VF_CHOICES.find(value => value === input.choice);
    if (!choice) return invalid('choice', input.choice === undefined ? 'required' : 'malformed');
    const item = snapshot?.items.find(row => row.id === input.itemId);
    const submittedReason = input.reason === undefined && classification ? undefined : reasonText(input.reason);
    const decisionId = idempotencyKey ?? crypto.randomUUID();
    const submitted = JSON.stringify([requestId, item?.id ?? input.itemId, actor, classification, choice, submittedReason,
      input.expectedVersion, ...VF_BINDING_KEYS.map(key => input[key])]);
    const replay = decisionReceipts.get(decisionId);
    if (replay) {
      if (replay.submitted !== submitted) return invalid('idempotencyKey', 'decision_id_reused');
      return { data: replay.data, version: null };
    }
    if ([...snapshots.values()].some(record => record.items.some(row => row.decisions.some(decision => decision.decisionId === decisionId)))) {
      return invalid('idempotencyKey', 'decision_id_reused');
    }
    if (!item || item.state !== 'decidable' || !request || !hasOpenRound(request.roundId)) return invalid('itemId', 'item_not_decidable');
    if (VF_BINDING_KEYS.some(key => binding[key] !== input[key])) return invalid('verdictRevision', 'binding_stale');
    const version = item.decisions[0]?.version ?? 0;
    if (version !== input.expectedVersion) return invalid('expectedVersion', 'supersedes_mismatch');
    const reason = submittedReason ?? (classification === recommendedClass(item) ? VF_RECOMMENDATION_AGREEMENT_REASON : null);
    if (reason === null) return invalid('reason', 'required');
    const recordedAt = new Date().toISOString();
    const decisionVersion = version + 1;
    const decisionDigest = mockDigest([decisionId, reason, choice, decisionVersion]);
    item.decisions.unshift({ decisionId, choice, ...(classification ? { classification } : {}), reason, actor: personRef(LIFECYCLE_PEOPLE, actor), recordedAt, version: decisionVersion, digest: decisionDigest });
    const data = { decisionId, requestId, itemId: item.id, verdictRevision: REVISION, decisionDigest, decisionVersion, recordedAt };
    decisionReceipts.set(decisionId, { submitted, data });
    return { data, version: null };
  }

  const kind = input.kind;
  if (kind !== 'apply' && kind !== 'remerge') return invalid('kind', 'malformed');
  if (kind === 'apply' && !validDigest(input.decisionSetDigest)) return invalid('decisionSetDigest', 'malformed');
  // Before any Round or revision check, like the server: a saved creation answers only its own Actor and normalized input.
  const commandId = idempotencyKey ?? crypto.randomUUID();
  const submitted = JSON.stringify([requestId, kind, input.verdictRevision, kind === 'apply' ? input.decisionSetDigest : null]);
  const saved = followupReceipts.get(commandId);
  if (saved) {
    if (saved.actor !== actor || saved.submitted !== submitted) return invalid('idempotencyKey', 'idempotency_key_reuse');
    return { data: saved.data, version: null };
  }
  if (!request || !hasOpenRound(request.roundId)) return invalid('requestId', 'round_closed');
  if (!snapshot) return invalid('verdictRevision', 'proposal_pending');
  if (input.verdictRevision !== REVISION) return invalid('verdictRevision', 'projection_changed');
  const projected = projection(request, snapshot, actor);
  if (kind === 'apply' && input.decisionSetDigest !== projected.decisionSetDigest) return invalid('decisionSetDigest', 'projection_changed');
  if (kind === 'apply' && !projected.frozen.length) return invalid('decisionSetDigest', 'no_applicable_decisions');
  if (snapshot.followups.some(isOpen)) return invalid('kind', 'followup_already_open');
  const decisionSetDigest = kind === 'apply' ? projected.decisionSetDigest : null;
  const followupId = crypto.randomUUID();
  snapshot.followups.unshift(followup(followupId, kind, 'queued', actor, {
    createdAt: new Date().toISOString(), verdictRevision: REVISION, decisionSetDigest,
    ...(kind === 'apply' ? { frozenDecisions: projected.frozen } : {}),
  }));
  const data = { followupId, requestId, kind, state: 'queued', verdictRevision: REVISION, decisionSetDigest };
  followupReceipts.set(commandId, { actor, submitted, data });
  return { data, version: null };
}

type VfIssueCommand = 'vfItemCreateIssue' | 'vfItemLinkIssue';
const issueCommandNames: readonly VfIssueCommand[] = ['vfItemCreateIssue', 'vfItemLinkIssue'];
export const isVfIssueCommand = (name: string): name is VfIssueCommand => issueCommandNames.some(value => value === name);
/** The item in the request's current snapshot (a `missing` item is not in it) with the request's Round and project. */
function issueTarget(input: Params) {
  if (!validId(input.requestId) || !validVfId(input.itemId)) return null;
  const request = requestOf(input.requestId.toLowerCase());
  const item = request && snapshots.get(request.id)?.items.find(row => row.id === input.itemId && row.state !== 'missing');
  return request && item ? { requestId: request.id, itemId: item.id, roundId: request.roundId, projectId: request.projectId } : null;
}
function visibleIssueRequest(input: Params, actor: RoleId) {
  const request = validId(input.requestId) ? requestOf(input.requestId.toLowerCase()) : undefined;
  return request && visibleMockLogRound(request.roundId, actor) ? request : undefined;
}

function visibleDiscussionIssue(issueId: string, projectId: string, actor: RoleId): boolean {
  const id = issueId.toLowerCase();
  return issueProject(id) === projectId && Boolean(visibleMockLogRound(mockIssueFirstRoundId(id), actor));
}

export function isVfIssueTargetVisible(name: VfIssueCommand, input: Params, actor: RoleId, inputKeys: AnyActionSpec['inputKeys']): boolean {
  // Malformed inputs follow the adapter's existing permission and validation path.
  if (Object.keys(input).some(key => !Object.hasOwn(inputKeys, key)) || validateVfIssueCommand(name, input).length) return true;
  const request = visibleIssueRequest(input, actor);
  if (!request) return false;
  // A saved link remains eligible for replay independently of the current item.
  if (!issueTarget(input) && !issueLinks.has(linkKey(request.id, String(input.itemId)))) return false;
  // The adapter's version hook returns the fresh hidden-project refusal before looking up the link target.
  if (!findMaterialProject(request.projectId, actor)) return true;
  return name === 'vfItemCreateIssue' || visibleDiscussionIssue(String(input.issueId), request.projectId, actor);
}

export function isVfIssueReplayVisible(input: Params, actor: RoleId): boolean {
  const request = visibleIssueRequest(input, actor);
  if (!request || !findMaterialProject(request.projectId, actor)) return false;
  const link = issueLinks.get(linkKey(request.id, String(input.itemId)));
  return link !== undefined && !link.hidden && visibleDiscussionIssue(link.issueId, request.projectId, actor);
}

export function vfIssueVersion(input: Params, actor: RoleId): string | null {
  const target = issueTarget(input);
  if (!target || !visibleMockLogRound(target.roundId, actor)) return null;
  if (!findMaterialProject(target.projectId, actor)) throw new MockActionForbidden();
  const { issueLink, validationIssueId } = itemIssueLink(target.requestId, target.itemId, actor);
  if (issueLink === 'none') return VF_ITEM_UNLINKED;
  return validationIssueId ?? 'linked';
}
export function validateVfIssueCommand(name: VfIssueCommand, input: Params): FieldError[] {
  const ids: FieldError[] = [
    ...(validId(input.requestId) ? [] : [{ path: ['requestId'], code: 'malformed' }]),
    ...(validVfId(input.itemId) ? [] : [{ path: ['itemId'], code: 'malformed' }]),
  ];
  if (name === 'vfItemLinkIssue') return validId(input.issueId) ? ids : [...ids, { path: ['issueId'], code: 'malformed' }];
  // The register rules; a missing body takes the title on write, so only a body that was sent is judged. The server's `body`
  // is an optional string, so a null body is malformed, not absent (#3809 e).
  const text = validateIssueAction('validationIssueRegister', { title: input.title, body: input.body ?? input.title });
  const title = text.filter(error => error.path[0] !== 'body');
  if (input.body === null) return [...ids, ...title, { path: ['body'], code: 'malformed' }];
  return [...ids, ...(input.body === undefined ? title : text)];
}
export function handleVfIssueCommand(name: VfIssueCommand, input: Params, actor: RoleId): { data: Params; version: string } {
  const target = issueTarget(input);
  if (!target) return invalid('itemId', 'not_found');
  // Insert-only like the server: a re-send with the version a conflict returned is refused and never re-points the link.
  if (issueLinks.has(linkKey(target.requestId, target.itemId))) return invalid('expectedVersion', 'already_linked');
  let issueId = String(input.issueId).toLowerCase();
  if (name === 'vfItemCreateIssue') {
    const round = rounds.find(row => row.id === target.roundId && row.projectId === target.projectId);
    if (!round) return invalid('firstRoundId', 'not_found');
    issueId = createMockValidationIssue(round, { title: input.title, body: input.body ?? input.title }, actor);
  }
  issueLinks.set(linkKey(target.requestId, target.itemId), {
    requestId: target.requestId, itemId: target.itemId, issueId, hidden: false, createdAt: new Date().toISOString(),
  });
  return { data: { issueId }, version: issueId };
}
/** A fresh request with a VF snapshot per conformance request; a link sample also gets a fresh issue of that project. */
export function stageVfIssueSample(name: VfIssueCommand): Params {
  const { requestId, itemId } = stageVfSample('itemDecide');
  if (name === 'vfItemCreateIssue') return { requestId, itemId, title: '합성 적합성 토론' };
  const request = requestOf(requestId)!;
  return { requestId, itemId, issueId: stageValidationIssue({ projectId: request.projectId, roundId: request.roundId }).issueId };
}

export function stageVfSample(name: VfCommand): Params {
  const { requestId } = stageLifecycleFixture();
  const request = requestOf(requestId)!;
  const attemptId = crypto.randomUUID();
  request.attempts = [{ ...requests[0]!.attempts[0]!, id: attemptId }];
  request.attemptCount = 1;
  request.state = 'succeeded';
  request.latestVerdict = request.attempts[0]?.verdict ?? null;
  const items = seedItems().filter(item => item.state !== 'missing').map(item => ({ ...item, decisions: [] }));
  const snapshot: Snapshot = { attemptId, items, followups: [] };
  snapshots.set(requestId, snapshot);
  if (name === 'itemDecide') return { requestId, itemId: 'VF-002', ...binding, expectedVersion: 0, choice: 'confirm', reason: '합성 적합성 검토' };
  if (name === 'vfFollowupCreate') return { requestId, kind: 'remerge', verdictRevision: REVISION };
  const followupId = crypto.randomUUID();
  snapshot.followups.push(followup(followupId, 'remerge', 'queued', 'admin', { createdAt: AT, verdictRevision: REVISION, decisionSetDigest: null }));
  return { followupId, reason: '합성 적합성 취소' };
}

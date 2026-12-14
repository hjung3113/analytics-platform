/**
 * Synthetic human validation records (#1808): the server's wire shapes (cursor pages without totals, ids only,
 * reference-only evidence) for the mock app. Nothing here touches rule results, verdicts, opinions or the Gate.
 */
import { COMMENT_BODY_MAX, isRecord, isUuid, isWellFormedText, normalizeCommentDocument, randomUuidV4, UPLOAD_FILE_MAX_BYTES_BY_PROFILE, type FieldError } from '@ap/contracts';
import { rowReferenceFileErrors, rowReferenceShapeErrors, MockActionForbidden, MockActionInvalid, MockActionNotFound, MockRequestError, mockFileDeleteReasonErrors, mockReasonNamesFile, scrubFileDeleteReason, type RoleId, type UploadContent } from '@ap/mock-server';
import type { RowReference, RowReferenceRead } from '@ap/contracts';
import type { CursorPage, DiscussionComment, IssueHistoryEvent, IssueOccurrence, RoundDetail, ValidationIssueRow } from '../endpoints';
import { ACTIVITY_CATEGORIES, type ActivityCategory, type IssueActivityEntry, type IssueActivityPage, type TipTapDoc, type ValidationIssueDetail } from '../endpoints';
import { DEVELOPER, fixtureId, RECURRING_ROUND_ID, ATTEMPT_ID, PROJECT_ID, ROUND_ID, findMaterialProject, requests, visibleMockLogRound } from './fixtures';
import { TRANSITION_FIELDS, allowedTransitionsFor, isMockIssueState, judgeTransition, transitionPolicy, type TransitionCapability, type TransitionField, type TransitionRights } from './issue-states';
import { ruleResultsByAttempt } from './workspace-fixtures';

type Params = Record<string, unknown>;
/** Stored originals; state, assignee, version and allowed moves are derived from the transitions on every read, as on the server. */
type Issue = Omit<ValidationIssueDetail, 'occurrences' | 'state' | 'assigneeActorId' | 'stateVersion' | 'lastTransition' | 'allowedTransitions'>;
type Transition = NonNullable<ValidationIssueDetail['lastTransition']> & { issueId: string };
/** Stored evidence keeps its insert time so a page can apply the snapshot cutoff, as the server does; it is stripped on output. */
type StoredOccurrence = Omit<IssueOccurrence, 'evidence'> & { issueId: string; evidence: (IssueOccurrence['evidence'][number] & { createdAt: string })[] };
type Comment = DiscussionComment & { target: string; bodyRichContent?: TipTapDoc; references?: RowReference[] };
type IssueFile = { fileName: string; sizeBytes: number; sha256: string; archived: boolean };
type AttachmentEvent = Omit<Extract<IssueActivityEntry, { kind: 'attachment' }>, 'kind' | 'at' | 'fileName' | 'sizeBytes'> & { issueId: string; createdAt: string };
/** COPY of `VALIDATION_ISSUE_LIMITS` (`@ap/feature-shared`; `evidence` = `evidencePerOccurrence`): menus may not import feature packages. Pinned by `packages/feature/shared/src/__tests__/validation-issue-limits.test.ts`. */
const LIMIT = { title: 200, body: 8000, reason: 4000, evidence: 20, pageDefault: 50, pageMax: 100 } as const;
const at = new Date('2026-11-07T00:40:00Z').toISOString();
const ISSUE_ID = fixtureId(1808501);
const store = { issues: [] as Issue[], occurrences: [] as StoredOccurrence[], comments: [] as Comment[], events: [] as (IssueHistoryEvent & { issueId: string })[], transitions: [] as Transition[], attachments: [] as AttachmentEvent[] };
const issueFiles = new Map<string, IssueFile>();
let clock = 0;
function seed() {
  clock = 0;
  store.issues = [{ displayNo: 1, id: ISSUE_ID, projectId: PROJECT_ID, firstRoundId: ROUND_ID, title: '종료 이벤트 순서 확인 필요', body: '합성 설명: 샘플 1의 종료 이벤트가 시작보다 먼저 보입니다.', expected: null, actual: null, repro: null, reporterActorId: DEVELOPER.id, createdAt: at }];
  store.occurrences = [{ id: fixtureId(1808601), issueId: ISSUE_ID, roundId: ROUND_ID, attemptId: ATTEMPT_ID, ruleResultId: fixtureId(501), linkerActorId: DEVELOPER.id, createdAt: at, evidence: [{ fileRef: 's3://synthetic/sample-01.log', line: 184, fileSha256: 'a'.repeat(64), createdAt: at }] }, { id: fixtureId(1808602), issueId: ISSUE_ID, roundId: RECURRING_ROUND_ID, attemptId: null, ruleResultId: null, linkerActorId: DEVELOPER.id, createdAt: '2026-11-07T00:45:00.000Z', evidence: [] }];
  store.comments = [{ id: fixtureId(1808701), target: `issue:${ISSUE_ID}`, authorActorId: DEVELOPER.id, body: '합성 댓글: 다음 차수에서 다시 확인합니다.', correctsCommentId: null, createdAt: at }, { id: fixtureId(1808702), target: `round:${ROUND_ID}`, authorActorId: DEVELOPER.id, body: '합성 차수 의견: 샘플 구성은 확인했습니다.', correctsCommentId: null, createdAt: at }];
  store.events = [{ id: fixtureId(1808801), issueId: ISSUE_ID, kind: 'field_corrected', field: 'body', body: store.issues[0]!.body, correctsEventId: null, actorId: DEVELOPER.id, createdAt: '2026-11-07T00:42:00.000Z' }];
  store.transitions = [];
  const attached = { issueId: ISSUE_ID, actorId: DEVELOPER.id, reason: null };
  const activeId = fixtureId(1808911);
  const archivedId = fixtureId(1808912);
  issueFiles.clear();
  issueFiles.set(activeId, { fileName: 'synthetic-sample-01.log', sizeBytes: 2048, sha256: 'd'.repeat(64), archived: false });
  issueFiles.set(archivedId, { fileName: 'synthetic-sample-02.log', sizeBytes: 2048, sha256: 'e'.repeat(64), archived: true });
  store.attachments = [
    { ...attached, id: fixtureId(1808901), attachmentId: activeId, action: 'attached', createdAt: '2026-11-07T00:43:00.000Z' },
    { ...attached, id: fixtureId(1808902), attachmentId: archivedId, action: 'attached', createdAt: '2026-11-07T00:43:30.000Z' },
    { ...attached, id: fixtureId(1808903), attachmentId: archivedId, action: 'deleted', reason: '합성 사유: 다른 항목에 잘못 올린 파일', createdAt: '2026-11-07T00:44:00.000Z' },
  ];
}
seed();
export const resetIssues = seed;

/** Whether `issueId` belongs to `projectId` and its first Round is in `visibleRoundIds`. */
export function isMockIssueVisible(issueId: string, projectId: string, visibleRoundIds: ReadonlySet<string>): boolean {
  const issue = store.issues.find(candidate => candidate.id === issueId);
  return !!issue && issue.projectId === projectId && visibleRoundIds.has(issue.firstRoundId);
}

/** First Round id of a stored mock issue, or `null` when unknown. */
export const mockIssueFirstRoundId = (issueId: string): string | null =>
  store.issues.find(candidate => candidate.id === issueId)?.firstRoundId ?? null;

/** Activity timestamps for visible issues of one project and comments on its visible rounds. */
export function mockIssueActivityTimestamps(projectId: string, visibleRoundIds: ReadonlySet<string>): string[] {
  const times: string[] = [];
  const visibleIssueIds = new Set<string>();
  for (const issue of store.issues) {
    if (issue.projectId !== projectId || !visibleRoundIds.has(issue.firstRoundId)) continue;
    visibleIssueIds.add(issue.id);
    times.push(issue.createdAt);
  }
  for (const occ of store.occurrences) {
    if (!visibleIssueIds.has(occ.issueId) || !visibleRoundIds.has(occ.roundId)) continue;
    times.push(occ.createdAt);
    for (const ref of occ.evidence) times.push(ref.createdAt);
  }
  for (const comment of store.comments) {
    if (comment.target.startsWith('issue:') && visibleIssueIds.has(comment.target.slice(6))) {
      times.push(comment.createdAt);
    } else if (comment.target.startsWith('round:') && visibleRoundIds.has(comment.target.slice(6))) {
      times.push(comment.createdAt);
    }
  }
  for (const event of store.events) {
    if (visibleIssueIds.has(event.issueId)) times.push(event.createdAt);
  }
  for (const transition of store.transitions) {
    if (visibleIssueIds.has(transition.issueId)) times.push(transition.createdAt);
  }
  for (const att of store.attachments) {
    if (visibleIssueIds.has(att.issueId)) times.push(att.createdAt);
  }
  return times;
}

/** Stages the attachment row's archived state independently of its activity history. */
export function archiveIssueFile(attachmentId: string) {
  const file = issueFiles.get(attachmentId);
  if (!file) throw new Error(`no attached file ${attachmentId}`);
  file.archived = true;
}

const field = (path: string, code: string): FieldError => ({ path: path.split('.'), code });
const length = (value: unknown) => typeof value === 'string' ? [...value.trim()].length : 0;
function prose(input: Params, key: string, max: number, required: boolean): FieldError[] {
  const value = input[key];
  if (value === undefined || value === null) return required ? [field(key, 'required')] : [];
  if (typeof value !== 'string') return [field(key, 'malformed')];
  if (required && length(value) === 0) return [field(key, 'required')];
  return length(value) > max ? [field(key, 'too_long')] : [];
}
/** Strictly increasing write and snapshot times, so a write after a first page is always past that page's cutoff. */
const now = () => { clock = Math.max(Date.now(), clock + 1); return new Date(clock).toISOString(); };
const ms = (value: string) => Date.parse(value);
const CURSOR_TTL_MS = 30 * 60 * 1000;
type Key = { at: string; id: string };
const compare = (a: Key, b: Key) => ms(a.at) - ms(b.at) || a.id.localeCompare(b.id);
/**
 * The server's observable paging rules (`validation-issue-read.ts`), without its AES-GCM: the first page takes a timestamp
 * cutoff that later pages keep, so rows written after it never appear on them; pages continue after the last row's sort
 * key (keyset, not offset), so a reordered or grown list neither repeats nor skips rows; the opaque cursor binds actor,
 * target/filters and limit and expires after 30 minutes. Any mismatch is `cursor_invalid`.
 */
function pageOf<T extends { id: string; createdAt: string }>(params: Params, scope: string, actor: string, direction: 'asc' | 'desc', read: (snapshot: string) => T[], key: (row: T) => string, identity: (row: T) => string = row => row.id): CursorPage<T> {
  const limit = typeof params.limit === 'number' ? params.limit : LIMIT.pageDefault;
  const binding = `${actor}|${scope}|${limit}`;
  let snapshot = '';
  let after: Key | null = null;
  let expires = 0;
  if (params.cursor !== undefined) {
    let decoded: { b?: unknown; s?: unknown; a?: { at?: unknown; id?: unknown }; e?: unknown } = {};
    try { decoded = JSON.parse(atob(String(params.cursor))) as typeof decoded; } catch { throw new MockRequestError('cursor_invalid'); }
    if (decoded.b !== binding || typeof decoded.s !== 'string' || typeof decoded.a?.at !== 'string' || typeof decoded.a.id !== 'string' || typeof decoded.e !== 'number' || decoded.e < Date.now()) throw new MockRequestError('cursor_invalid');
    snapshot = decoded.s; after = { at: decoded.a.at, id: decoded.a.id }; expires = decoded.e;
  } else { snapshot = now(); expires = Date.now() + CURSOR_TTL_MS; }
  const sign = direction === 'asc' ? 1 : -1;
  const sorted = read(snapshot).sort((a, b) => sign * compare({ at: key(a), id: identity(a) }, { at: key(b), id: identity(b) }));
  const rows = (after ? sorted.filter(row => sign * compare({ at: key(row), id: identity(row) }, after) > 0) : sorted).slice(0, limit + 1);
  const visible = rows.slice(0, limit);
  const last = visible.at(-1);
  return { rows: visible, ...(last && rows.length > limit ? { nextCursor: btoa(JSON.stringify({ b: binding, s: snapshot, a: { at: key(last), id: identity(last) }, e: expires })) } : {}) };
}
const until = (snapshot: string) => (value: { createdAt: string }) => ms(value.createdAt) <= ms(snapshot);
/** A list row as of the snapshot: counts and visible activity only include what existed at the cutoff. */
function row(issue: Issue, snapshot: string, actor: RoleId): ValidationIssueRow {
  const seen = until(snapshot);
  const occ = visibleOccurrences(issue, actor).filter(seen);
  const comments = store.comments.filter(c => c.target === `issue:${issue.id}` && seen(c));
  const times = [issue.createdAt, ...occ.map(o => o.createdAt), ...occ.flatMap(o => o.evidence.filter(seen).map(e => e.createdAt)), ...comments.map(c => c.createdAt), ...store.events.filter(e => e.issueId === issue.id && seen(e)).map(e => e.createdAt), ...store.transitions.filter(t => t.issueId === issue.id && seen(t)).map(t => t.createdAt)];
  const lastActivityAt = times.reduce((a, b) => ms(b) > ms(a) ? b : a);
  const head = store.transitions.filter(t => t.issueId === issue.id && seen(t)).at(-1);
  return { id: issue.id, displayNo: issue.displayNo, state: head?.toState ?? 'reported', assigneeActorId: head?.assigneeActorId ?? null, projectId: issue.projectId, firstRoundId: issue.firstRoundId, title: issue.title, reporterActorId: issue.reporterActorId, createdAt: issue.createdAt, lastActivityAt, commentCount: comments.length, occurrenceCount: occ.length, roundCount: new Set(occ.map(o => o.roundId)).size };
}
const strip = <T extends { issueId?: string; target?: string }>(value: T) => { const { issueId: _issueId, target: _target, ...rest } = value; return rest; };
const issueVisible = (issue: Issue, actor: RoleId) =>
  Boolean(findMaterialProject(issue.projectId, actor) && visibleMockLogRound(issue.firstRoundId, actor));

function visibleIssue(issueId: unknown, actor: RoleId) {
  const issue = typeof issueId === 'string' ? store.issues.find(i => i.id === issueId.toLowerCase()) : undefined;
  return issue && issueVisible(issue, actor) ? issue : undefined;
}

const occurrenceRound = (occurrence: StoredOccurrence, actor: RoleId) => visibleMockLogRound(occurrence.roundId, actor);
const visibleOccurrences = (issue: Issue, actor: RoleId) =>
  store.occurrences.filter(occurrence => occurrence.issueId === issue.id && occurrenceRound(occurrence, actor));

function visibleOccurrence(occurrenceId: unknown, actor: RoleId) {
  const occurrence = typeof occurrenceId === 'string' ? store.occurrences.find(o => o.id === occurrenceId.toLowerCase()) : undefined;
  const round = occurrence && occurrenceRound(occurrence, actor);
  return occurrence && round && visibleIssue(occurrence.issueId, actor) ? { occurrence, round } : undefined;
}

function visibleRegistrationRound(input: Params, actor: RoleId) {
  const round = visibleMockLogRound(input.firstRoundId, actor);
  return round && round.projectId === String(input.projectId).toLowerCase() && findMaterialProject(round.projectId, actor) ? round : undefined;
}

function visibleTransition(transition: Transition, actor: RoleId) {
  const { occurrenceId, duplicateOfIssueId } = transition;
  return {
    ...strip(transition),
    occurrenceId: visibleOccurrence(occurrenceId, actor)?.occurrence.id ?? null,
    duplicateOfIssueId: visibleIssue(duplicateOfIssueId, actor)?.id ?? null,
  };
}
const headOf = (issueId: string) => store.transitions.filter(t => t.issueId === issueId).at(-1) ?? null;

/** The menu permission each server capability of `transitionPolicy` maps to (`validation-issue-actions.ts` VALIDATION_ISSUE_PERMISSIONS). */
const CAPABILITY_PERMISSION: Record<TransitionCapability, string> = { 'lifecycle.issue.triage': 'lifecycle:issue-triage', 'lifecycle.gate.decide': 'lifecycle:gate-decide' };
/**
 * A read handler gets only the role. The mock world (`@ap/mock-server` `createUsers`) gives admin and engineer every lifecycle
 * permission of the app vocabulary and viewer none; every mock actor is a human session.
 */
function transitionRights(actor: string): TransitionRights {
  const held = actor !== 'viewer';
  return { capabilities: { 'lifecycle.issue.triage': held, 'lifecycle.gate.decide': held }, isHuman: true };
}
/** State, assignee, version and this viewer's moves, derived from the last transition as the server's detail read does. */
function stateOf(issue: Issue, actor: RoleId): Pick<ValidationIssueDetail, 'state' | 'assigneeActorId' | 'stateVersion' | 'lastTransition' | 'allowedTransitions'> {
  const head = headOf(issue.id);
  const lastTransition = head && visibleTransition(head, actor);
  const state = head?.toState ?? 'reported';
  return { state, assigneeActorId: head?.assigneeActorId ?? null, stateVersion: String(head?.seq ?? 0), lastTransition, allowedTransitions: allowedTransitionsFor(state, head?.seq ?? 0, transitionRights(actor)) };
}
/** The `version` concurrency key of `validationIssueChangeState`: the issue's last transition seq, null for a missing issue. */
export function issueStateVersion(input: Params, actor: RoleId = 'admin'): string | null {
  const issue = visibleIssue(input.issueId, actor);
  return issue ? String(headOf(issue.id)?.seq ?? 0) : null;
}
/** The server's `transitionPolicy` as the action's input-dependent right; an unknown target is judged with the triage rule. */
export function mayChangeState(input: Params, can: (permission: string) => boolean): boolean {
  const policy = transitionPolicy(isMockIssueState(input.toState) ? input.toState : 'investigating');
  return policy.capabilities.every(capability => can(CAPABILITY_PERMISSION[capability]));
}
/** The server's `changeState` (`validation-issue-service.ts`): table refusals first, then the cited rows. */
function changeState(issue: Issue, input: Params, actor: RoleId): { data: Record<string, unknown>; version: string } {
  const head = headOf(issue.id);
  const fromState = head?.toState ?? 'reported';
  const seq = (head?.seq ?? 0) + 1;
  if (!isMockIssueState(input.toState)) throw new MockActionInvalid([field('toState', 'malformed')]);
  const toState = input.toState;
  const value = (key: TransitionField) => typeof input[key] === 'string' && (input[key] as string).trim() ? (input[key] as string).trim() : null;
  const given = Object.fromEntries(TRANSITION_FIELDS.map(key => [key, value(key)])) as Record<TransitionField, string | null>;
  const refusals = judgeTransition(fromState, toState, seq, given);
  if (refusals.length) throw new MockActionInvalid(refusals.map(r => field(r.path, r.code)));
  if (given.basisCommentId && !store.comments.some(c => c.target === `issue:${issue.id}` && c.id === given.basisCommentId?.toLowerCase())) throw new MockActionInvalid([field('basisCommentId', 'not_found')]);
  if (given.duplicateOfIssueId) {
    const other = visibleIssue(given.duplicateOfIssueId, actor);
    if (other?.id === issue.id) throw new MockActionInvalid([field('duplicateOfIssueId', 'self')]);
    if (!other) throw new MockActionInvalid([field('duplicateOfIssueId', 'not_found')]);
    if (other.projectId !== issue.projectId) throw new MockActionInvalid([field('duplicateOfIssueId', 'other_project')]);
  }
  if (given.occurrenceId) {
    // fix_verified comes only from fix_requested, so the head is the entry into fix_requested.
    const target = visibleOccurrence(given.occurrenceId, actor);
    if (!head || target?.occurrence.issueId !== issue.id) throw new MockActionInvalid([field('occurrenceId', 'not_found')]);
    if (ms(target.round.createdAt) <= ms(head.createdAt)) throw new MockActionInvalid([field('occurrenceId', 'round_too_early')]);
  }
  const transition: Transition = { id: crypto.randomUUID(), issueId: issue.id, seq, fromState, toState, ...given, actorId: actor, createdAt: now() };
  store.transitions.push(transition);
  return { data: { id: transition.id, issueId: issue.id, seq, state: toState }, version: String(seq) };
}

export const ISSUE_READS = new Set(['validationIssues', 'validationIssueDetail', 'validationIssueActivity', 'roundDiscussion']);
export function validateIssueRead(name: string, params: Params, isUuid: (v: string) => boolean): string | null {
  for (const key of ['projectId', 'roundId', 'issueId']) if (params[key] !== undefined && (typeof params[key] !== 'string' || !isUuid(params[key] as string))) return `${key} must be UUID`;
  if (name !== 'validationIssues' && params[name === 'roundDiscussion' ? 'roundId' : 'issueId'] === undefined) return 'target required';
  if (params.limit !== undefined && (!Number.isInteger(params.limit) || (params.limit as number) < 1 || (params.limit as number) > LIMIT.pageMax)) return 'limit out of range';
  if (name === 'validationIssueActivity' && params.categories !== undefined) {
    const categories = params.categories as ActivityCategory[];
    if (!Array.isArray(categories) || !categories.length || categories.some(c => !ACTIVITY_CATEGORIES.includes(c)) ||
      new Set(categories).size !== categories.length) return 'categories malformed';
  }
  if (params.cursor !== undefined && (typeof params.cursor !== 'string' || params.cursor.length === 0 || params.cursor.length > 4096)) return 'cursor malformed';
  return null;
}
const activityRank = { comment: 0, transition: 1, correction: 2, occurrence: 3, attachment: 4 };
const fileDeleted = (attachmentId: string) => issueFiles.get(attachmentId)?.archived === true;
/** A comment can cite the issue's attached, active files by their stored hashes. */
const activeFiles = (issueId: string) => new Map(store.attachments
  .filter(a => a.issueId === issueId && a.action === 'attached' && !fileDeleted(a.attachmentId))
  .map(a => [a.attachmentId, issueFiles.get(a.attachmentId)!.sha256]));
function findActiveIssueFile(issueId: string, attachmentId: string) {
  return activeFiles(issueId).has(attachmentId) ? issueFiles.get(attachmentId) : undefined;
}
export function findIssuePreviewFile(issueId: string, attachmentId: string, actor: RoleId) {
  const issue = visibleIssue(issueId, actor);
  return issue && findActiveIssueFile(issue.id, attachmentId.toLowerCase());
}
function citationRead(ref: RowReference): RowReferenceRead {
  const deleted = fileDeleted(ref.attachmentId);
  const file = issueFiles.get(ref.attachmentId);
  return { ...ref, fileName: deleted ? null : file?.fileName ?? null, deleted };
}
function activityPage(issue: Issue, params: Params, actor: RoleId): IssueActivityPage {
  const categories = [...(params.categories as ActivityCategory[] | undefined ?? [])].sort();
  const includes = (category: ActivityCategory) => categories.length === 0 || categories.includes(category);
  const page = pageOf(params, `activity|${issue.id}|${categories.join(',')}`, actor, 'desc', snapshot => {
    const entries: (IssueActivityEntry & { createdAt: string })[] = [];
    const seen = until(snapshot);
    if (includes('comment')) for (const c of store.comments) {
      if (c.target !== `issue:${issue.id}` || !seen(c)) continue;
      entries.push({ kind: 'comment', id: c.id, actorId: c.authorActorId, at: c.createdAt, createdAt: c.createdAt,
        body: c.body, bodyRichContent: c.bodyRichContent ?? null, correctsCommentId: c.correctsCommentId, references: (c.references ?? []).map(citationRead) });
    }
    if (includes('history')) {
      for (const t of store.transitions) {
        if (t.issueId !== issue.id || !seen(t)) continue;
        const { occurrenceId, duplicateOfIssueId } = visibleTransition(t, actor);
        entries.push({ kind: 'transition', id: t.id, actorId: t.actorId, at: t.createdAt, createdAt: t.createdAt, from: t.fromState, to: t.toState,
          reason: t.reason, assigneeActorId: t.assigneeActorId, basisCommentId: t.basisCommentId, occurrenceId, duplicateOfIssueId });
      }
      for (const e of store.events) {
        if (e.issueId !== issue.id || !seen(e)) continue;
        entries.push({ kind: 'correction', id: e.id, actorId: e.actorId, at: e.createdAt, createdAt: e.createdAt,
          field: e.field, body: e.body, correctsEventId: e.correctsEventId });
      }
      for (const o of visibleOccurrences(issue, actor)) {
        if (!seen(o)) continue;
        entries.push({ kind: 'occurrence', id: o.id, actorId: o.linkerActorId, at: o.createdAt, createdAt: o.createdAt,
          roundId: o.roundId, attemptId: o.attemptId, ruleResultId: o.ruleResultId, evidenceCount: o.evidence.filter(seen).length });
      }
    }
    if (includes('attachment')) for (const a of store.attachments) {
      if (a.issueId !== issue.id || !seen(a)) continue;
      const { issueId: _issueId, createdAt, ...event } = a;
      const file = issueFiles.get(a.attachmentId)!;
      entries.push({ kind: 'attachment', ...event, fileName: fileDeleted(a.attachmentId) ? null : file.fileName, sizeBytes: file.sizeBytes, at: createdAt, createdAt });
    }
    return entries;
  }, entry => entry.at, entry => `${entry.id}:${activityRank[entry.kind]}`);
  return { rows: page.rows.reverse().map(({ createdAt: _createdAt, ...entry }) => entry),
    ...(page.nextCursor ? { olderCursor: page.nextCursor } : {}) };
}

export function readIssues(name: string, p: Params, actor: RoleId): unknown {
  const byTime = (value: { createdAt: string }) => value.createdAt;
  if (name === 'validationIssues') {
    return pageOf(p, `issues|${String(p.projectId ?? '')}|${String(p.roundId ?? '')}`, actor, 'desc', snapshot => store.issues
      .filter(i => issueVisible(i, actor) && until(snapshot)(i) && (!p.projectId || i.projectId === p.projectId)
        && (!p.roundId || i.firstRoundId === p.roundId || visibleOccurrences(i, actor).some(o => o.roundId === p.roundId && until(snapshot)(o))))
      .map(i => row(i, snapshot, actor)), r => r.lastActivityAt);
  }
  if (name === 'roundDiscussion') {
    const round = visibleMockLogRound(p.roundId, actor);
    return round ? pageOf(p, `round|${round.id}`, actor, 'asc', snapshot =>
      store.comments.filter(c => c.target === `round:${round.id}` && until(snapshot)(c)).map(strip), byTime) : null;
  }
  const issue = visibleIssue(p.issueId, actor);
  if (!issue) return null;
  if (name === 'validationIssueActivity') return activityPage(issue, p, actor);
  const occurrences = pageOf(p, `occurrences|${issue.id}`, actor, 'asc', snapshot => visibleOccurrences(issue, actor)
    .filter(until(snapshot)).map(o => ({ ...strip(o), evidence: o.evidence.filter(until(snapshot)).map(({ fileRef, line, fileSha256 }) => ({ fileRef, line, fileSha256 })) })), byTime);
  return { ...issue, ...stateOf(issue, actor), occurrences };
}

/** A rich comment goes through the server's own check (`@ap/contracts`): surface `comment` nodes and marks, safe text, plain-text length. */
const richComment = (input: Params) => Object.hasOwn(input, 'bodyRichContent') ? normalizeCommentDocument(input.bodyRichContent) : undefined;
function commentErrors(input: Params, rich: ReturnType<typeof richComment>): FieldError[] {
  if (!rich) return prose(input, 'body', COMMENT_BODY_MAX, true);
  if (Object.hasOwn(input, 'body')) return [field('bodyRichContent', 'mutually_exclusive')];
  return rich.ok ? [] : [field(rich.field, rich.code)];
}
export const ISSUE_ACTIONS = new Set(['validationIssueRegister', 'validationIssueComment', 'validationIssueCorrect', 'validationIssueLinkOccurrence', 'validationIssueLinkEvidence', 'roundDiscussionComment', 'validationIssueChangeState', 'validationIssueAttachFiles', 'validationIssueDeleteFile']);
const FILES_PER_ATTACH = 10;

function validateIssueFileAction(name: string, input: Params): FieldError[] {
  const errors = typeof input.issueId === 'string' && isUuid(input.issueId) ? [] : [field('issueId', 'malformed')];
  if (name === 'validationIssueDeleteFile') {
    if (typeof input.attachmentId !== 'string' || !isUuid(input.attachmentId)) errors.push(field('attachmentId', 'malformed'));
    return [...errors, ...mockFileDeleteReasonErrors(input.reason)];
  }
  const ids = input.attachmentIds;
  if (!Array.isArray(ids) || ids.length === 0) return [...errors, field('attachmentIds', 'required')];
  if (ids.length > FILES_PER_ATTACH) return [...errors, field('attachmentIds', 'too_many')];
  ids.forEach((id, index) => { if (typeof id !== 'string' || !isUuid(id)) errors.push(field(`attachmentIds.${index}`, 'malformed')); });
  if (!errors.length && new Set(ids.map(id => id.toLowerCase())).size !== ids.length) errors.push(field('attachmentIds', 'duplicate'));
  return errors;
}

export const uuidError = (input: Params, key: string, required = true): FieldError[] => {
  const value = input[key];
  if (value === undefined || value === null) return required ? [field(key, 'malformed')] : [];
  return typeof value === 'string' && isUuid(value) ? [] : [field(key, 'malformed')];
};

function evidenceRefErrors(refs: unknown): FieldError[] {
  if (!Array.isArray(refs)) return [field('refs', 'malformed')];
  if (refs.length === 0) return [field('refs', 'required')];
  if (refs.length > LIMIT.evidence) return [field('refs', 'too_long')];
  const seen = new Set<string>();
  return refs.flatMap((ref: unknown, index) => {
    const path = `refs.${index}`;
    if (!isRecord(ref)) return [field(path, 'malformed')];
    const { fileRef, line, fileSha256 } = ref;
    const errors: FieldError[] = [];
    if (Object.keys(ref).some(key => !['fileRef', 'line', 'fileSha256'].includes(key))) errors.push(field(path, 'malformed'));
    if (typeof fileRef !== 'string' || !isWellFormedText(fileRef) || [...fileRef].some(c => c.charCodeAt(0) < 32 || (c.charCodeAt(0) >= 127 && c.charCodeAt(0) <= 159))) {
      errors.push(field(`${path}.fileRef`, 'malformed'));
    } else if (!fileRef) errors.push(field(`${path}.fileRef`, 'required'));
    else if ([...fileRef].length > 1024) errors.push(field(`${path}.fileRef`, 'too_long'));
    if (typeof line !== 'number' || !Number.isSafeInteger(line) || line < 1) errors.push(field(`${path}.line`, 'malformed'));
    if (typeof fileSha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(fileSha256)) errors.push(field(`${path}.fileSha256`, 'malformed'));
    if (errors.length) return errors;
    const key = JSON.stringify([fileRef, line, String(fileSha256).toLowerCase()]);
    if (seen.has(key)) return [field(path, 'duplicate')];
    seen.add(key);
    return [];
  });
}

export function validateIssueAction(name: string, input: Params): FieldError[] {
  if (name === 'validationIssueAttachFiles' || name === 'validationIssueDeleteFile') return validateIssueFileAction(name, input);
  if (name === 'validationIssueRegister') return [...prose(input, 'title', LIMIT.title, true), ...prose(input, 'body', LIMIT.body, true), ...['expected', 'actual', 'repro'].flatMap(k => prose(input, k, LIMIT.body, false))];
  if (name === 'validationIssueComment') return [...uuidError(input, 'issueId'), ...uuidError(input, 'correctsCommentId', false), ...commentErrors(input, richComment(input)), ...rowReferenceShapeErrors(input.references)];
  if (name === 'roundDiscussionComment') return [...uuidError(input, 'roundId'), ...uuidError(input, 'correctsCommentId', false), ...prose(input, 'body', COMMENT_BODY_MAX, true)];
  if (name === 'validationIssueCorrect') return [...uuidError(input, 'issueId'), ...uuidError(input, 'correctsEventId', false), ...(['title', 'body', 'expected', 'actual', 'repro'].includes(String(input.field)) ? [] : [field('field', 'malformed')]), ...prose(input, 'body', input.field === 'title' ? LIMIT.title : LIMIT.body, input.field === 'title' || input.field === 'body')];
  if (name === 'validationIssueLinkOccurrence') return [...uuidError(input, 'issueId'), ...uuidError(input, 'roundId'), ...uuidError(input, 'attemptId', false), ...uuidError(input, 'ruleResultId', false), ...(input.ruleResultId && !input.attemptId ? [field('attemptId', 'required')] : [])];
  if (name === 'validationIssueLinkEvidence') return [...uuidError(input, 'occurrenceId'), ...evidenceRefErrors(input.refs)];
  if (name === 'validationIssueChangeState') return [
    ...uuidError(input, 'issueId'), ...(isMockIssueState(input.toState) ? [] : [field('toState', 'malformed')]),
    ...prose(input, 'reason', LIMIT.reason, false),
    ...['basisCommentId', 'occurrenceId', 'duplicateOfIssueId'].flatMap(key => uuidError(input, key, false)),
    ...(input.assigneeActorId != null && typeof input.assigneeActorId !== 'string' ? [field('assigneeActorId', 'malformed')] : []),
  ];
  return [];
}

/** Pre-capability target visibility check (`visibleTarget` parity): defers malformed inputs to permission/validation. */
export function isIssueTargetVisible(name: string, input: Params, actor: RoleId, allowedKeys?: Readonly<Record<string, true>>): boolean {
  if (allowedKeys && Object.keys(input).some(k => !Object.hasOwn(allowedKeys, k))) return true;
  if (name === 'validationIssueRegister' && (uuidError(input, 'projectId').length > 0 || uuidError(input, 'firstRoundId').length > 0)) return true;
  if (validateIssueAction(name, input).length > 0) return true;
  switch (name) {
    case 'validationIssueRegister':
      return Boolean(visibleRegistrationRound(input, actor));
    case 'roundDiscussionComment':
      return Boolean(visibleMockLogRound(input.roundId, actor));
    case 'validationIssueLinkEvidence':
      return Boolean(visibleOccurrence(input.occurrenceId, actor));
    case 'validationIssueLinkOccurrence':
      return Boolean(visibleIssue(input.issueId, actor) && visibleMockLogRound(input.roundId, actor));
    case 'validationIssueComment':
    case 'validationIssueCorrect':
    case 'validationIssueChangeState':
    case 'validationIssueAttachFiles':
    case 'validationIssueDeleteFile':
      return Boolean(visibleIssue(input.issueId, actor));
    default:
      return true;
  }
}

/** Replay target visibility check (`replayTargets` parity), including `changeState` optional `occurrenceId`. */
export function isIssueReplayTargetVisible(name: string, input: Params, actor: RoleId): boolean {
  if (name === 'validationIssueChangeState') {
    if (!visibleIssue(input.issueId, actor)) return false;
    if (typeof input.occurrenceId === 'string' && input.occurrenceId && !visibleOccurrence(input.occurrenceId, actor)) return false;
    if (typeof input.duplicateOfIssueId === 'string' && input.duplicateOfIssueId && !visibleIssue(input.duplicateOfIssueId, actor)) return false;
  }
  return true;
}

/** Body-free answers: ids and counts only, as the server's receipts; the state change answers its new `stateVersion`. */
type IssueUploads = {
  readUpload?(id: string): UploadContent | null;
  claimUploads?(ids: readonly string[]): void;
};

const issueText = (input: Params, key: string) => typeof input[key] === 'string' ? input[key].trim() || null : null;

/** The caller resolves the Round according to its declaration's visibility policy. */
export function createMockValidationIssue(round: Pick<RoundDetail, 'id' | 'projectId'>, input: Params, actor: RoleId) {
  const issue: Issue = {
    displayNo: store.issues.length + 1, id: crypto.randomUUID(), projectId: round.projectId, firstRoundId: round.id,
    title: issueText(input, 'title') ?? '', body: issueText(input, 'body') ?? '', expected: issueText(input, 'expected'),
    actual: issueText(input, 'actual'), repro: issueText(input, 'repro'), reporterActorId: actor, createdAt: now(),
  };
  store.issues.push(issue);
  return issue.id;
}

export function handleIssueAction(name: string, input: Params, actor: RoleId, uploads?: IssueUploads): { data: Record<string, unknown>; version: string | null } {
  if (name === 'validationIssueAttachFiles' || name === 'validationIssueDeleteFile') {
    const issue = visibleIssue(input.issueId, actor);
    if (!issue) throw new MockActionNotFound();
    const issueId = issue.id;
    if (name === 'validationIssueAttachFiles') {
      const files = (input.attachmentIds as string[]).map(id => uploads?.readUpload?.(id.toLowerCase()) ?? null);
      const createdAt = now();
      const linked = files.map((file, index) => {
        if (!file?.sha256 || !/^[a-f0-9]{64}$/.test(file.sha256) || file.size > UPLOAD_FILE_MAX_BYTES_BY_PROFILE['data-file']) {
          throw new MockActionInvalid([field(`attachmentIds.${index}`, 'invalid')]);
        }
        return { id: file.id, fileName: file.name, sizeBytes: file.size, sha256: file.sha256, archived: false };
      });
      for (const { id, ...file } of linked) {
        issueFiles.set(id, file);
        store.attachments.push({ issueId, attachmentId: id, id: randomUuidV4(), action: 'attached', actorId: actor, reason: null, createdAt });
      }
      uploads?.claimUploads?.(linked.map(file => file.id));
      return { data: { id: issueId, issueId, count: linked.length }, version: null };
    }
    const attachmentId = String(input.attachmentId).toLowerCase();
    const file = findActiveIssueFile(issueId, attachmentId);
    if (!file) throw new MockActionNotFound();
    const reason = scrubFileDeleteReason(String(input.reason));
    if (mockReasonNamesFile(reason, file.fileName)) throw new MockActionInvalid([field('reason', 'contains_file_name')]);
    const id = recordIssueFileDeletion(attachmentId, reason, actor);
    return { data: { id, issueId }, version: null };
  }
  if (name === 'validationIssueRegister') {
    const round = visibleRegistrationRound(input, actor);
    if (!round) throw new MockActionNotFound();
    return { data: { id: createMockValidationIssue(round, input, actor) }, version: null };
  }
  if (name === 'roundDiscussionComment') {
    const round = visibleMockLogRound(input.roundId, actor);
    if (!round) throw new MockActionNotFound();
    const correctsCommentId = typeof input.correctsCommentId === 'string' ? input.correctsCommentId.toLowerCase() : null;
    if (correctsCommentId) {
      const target = store.comments.find(comment => comment.target === `round:${round.id}` && comment.id === correctsCommentId);
      if (target && target.authorActorId !== actor) throw new MockActionForbidden();
      if (!target) throw new MockActionInvalid([field('correctsCommentId', 'not_found')]);
    }
    const c: Comment = { id: crypto.randomUUID(), target: `round:${round.id}`, authorActorId: actor, body: issueText(input, 'body') ?? '', correctsCommentId, createdAt: now() };
    store.comments.push(c);
    return { data: { id: c.id }, version: null };
  }
  if (name === 'validationIssueLinkEvidence') {
    const target = visibleOccurrence(input.occurrenceId, actor);
    if (!target) throw new MockActionNotFound();
    const { occurrence: occ, round } = target;
    const files = round.sampleSet.files;
    const refs = (input.refs as { fileRef: string; line: number; fileSha256: string }[])
      .map(ref => ({ ...ref, fileSha256: ref.fileSha256.toLowerCase() }));
    const errors = refs.flatMap((ref, i) => files.some(f => f.fileRef === ref.fileRef) ? [] : [field(`refs.${i}.fileRef`, 'not_in_sample')]);
    if (errors.length) throw new MockActionInvalid(errors);
    const fresh = refs.filter(ref => !occ.evidence.some(e => e.fileRef === ref.fileRef && e.line === ref.line && e.fileSha256 === ref.fileSha256));
    if (occ.evidence.length + fresh.length > LIMIT.evidence) throw new MockActionInvalid([field('refs', 'too_long')]);
    const linkedAt = now();
    occ.evidence.push(...fresh.map(({ fileRef, line, fileSha256 }) => ({ fileRef, line, fileSha256, createdAt: linkedAt })));
    return { data: { id: occ.id, issueId: occ.issueId, count: fresh.length }, version: null };
  }
  const issue = visibleIssue(input.issueId, actor);
  if (!issue) throw new MockActionNotFound();
  if (name === 'validationIssueChangeState') return changeState(issue, input, actor);
  if (name === 'validationIssueComment') {
    const correctsCommentId = typeof input.correctsCommentId === 'string' ? input.correctsCommentId.toLowerCase() : null;
    if (correctsCommentId) {
      const target = store.comments.find(comment => comment.target === `issue:${issue.id}` && comment.id === correctsCommentId);
      if (target && target.authorActorId !== actor) throw new MockActionForbidden();
      if (!target) throw new MockActionInvalid([field('correctsCommentId', 'not_found')]);
    }
    const rich = richComment(input);
    const errors = [...commentErrors(input, rich), ...rowReferenceShapeErrors(input.references)];
    if (errors.length) throw new MockActionInvalid(errors);
    // #3807 d: each citation names an active file of this issue with its stored hash; stored in the order given.
    const references = ((input.references ?? []) as RowReference[]).map(ref => ({ ...ref, attachmentId: ref.attachmentId.toLowerCase() }));
    const fileErrors = rowReferenceFileErrors(references, activeFiles(issue.id));
    if (fileErrors.length) throw new MockActionInvalid(fileErrors);
    const c: Comment = { id: crypto.randomUUID(), target: `issue:${issue.id}`, authorActorId: actor,
      body: rich?.ok ? rich.body : issueText(input, 'body') ?? '', ...(rich?.ok ? { bodyRichContent: rich.bodyRichContent as TipTapDoc } : {}),
      correctsCommentId, references, createdAt: now() };
    store.comments.push(c);
    return { data: { id: c.id, issueId: issue.id }, version: null };
  }
  if (name === 'validationIssueCorrect') {
    if (issue.reporterActorId !== actor) throw new MockActionForbidden();
    const correctsEventId = typeof input.correctsEventId === 'string' ? input.correctsEventId.toLowerCase() : null;
    if (correctsEventId && !store.events.some(event => event.issueId === issue.id && event.id === correctsEventId && event.field === String(input.field))) {
      throw new MockActionInvalid([field('correctsEventId', 'not_found')]);
    }
    const e = { id: crypto.randomUUID(), issueId: issue.id, kind: 'field_corrected' as const, field: String(input.field), body: issueText(input, 'body') ?? '', correctsEventId, actorId: actor, createdAt: now() };
    store.events.push(e);
    const key = e.field as 'title' | 'body' | 'expected' | 'actual' | 'repro';
    issue[key] = e.body;
    return { data: { id: e.id, issueId: issue.id }, version: null };
  }
  // validationIssueLinkOccurrence: the same (issue, Round, attempt, rule result) tuple answers the existing occurrence.
  const round = visibleMockLogRound(input.roundId, actor);
  if (!round || round.projectId !== issue.projectId) throw new MockActionNotFound();
  const attemptId = typeof input.attemptId === 'string' ? input.attemptId.toLowerCase() : null;
  const ruleResultId = typeof input.ruleResultId === 'string' ? input.ruleResultId.toLowerCase() : null;
  if (attemptId) {
    const attemptFound = requests.some(q => q.roundId === round.id && q.attempts.some(a => a.id === attemptId));
    const ruleFound = !ruleResultId || ruleResultsByAttempt[attemptId]?.some(r => r.id === ruleResultId);
    if (!attemptFound || !ruleFound) throw new MockActionInvalid([field('attemptId', 'invalid_location')]);
  }
  const tuple = { attemptId, ruleResultId };
  const existing = store.occurrences.find(o => o.issueId === issue.id && o.roundId === round.id && o.attemptId === tuple.attemptId && o.ruleResultId === tuple.ruleResultId);
  if (existing) return { data: { id: existing.id, issueId: issue.id, added: false }, version: null };
  const occ: StoredOccurrence = { id: crypto.randomUUID(), issueId: issue.id, roundId: round.id, ...tuple, linkerActorId: actor, createdAt: now(), evidence: [] };
  store.occurrences.push(occ);
  return { data: { id: occ.id, issueId: issue.id, added: true }, version: null };
}
/** Mirrors the admin delete by archiving the file and recording its deletion history. */
export function recordIssueFileDeletion(attachmentId: string, reason: string, actorId?: string) {
  const file = store.attachments.find(a => a.attachmentId === attachmentId && a.action === 'attached');
  if (!file) throw new Error(`no attached file ${attachmentId}`);
  archiveIssueFile(attachmentId);
  const id = randomUuidV4();
  store.attachments.push({ ...file, id, actorId: actorId ?? file.actorId, action: 'deleted', reason, createdAt: now() });
  return id;
}
/** The project of an issue, or `null` for an unknown id (#3809 d: a VF item links only an issue of its own project). */
export const issueProject = (issueId: string) => store.issues.find(i => i.id === issueId)?.projectId ?? null;
/** A fresh issue on a fresh Round per conformance request. */
export function stageValidationIssue(target: { projectId: string; roundId: string }) {
  const issue: Issue = { displayNo: store.issues.length + 1, id: crypto.randomUUID(), projectId: target.projectId, firstRoundId: target.roundId, title: '합성 적합성 항목', body: '합성 설명', expected: null, actual: null, repro: null, reporterActorId: 'admin', createdAt: now() };
  store.issues.push(issue);
  const occurrenceId = crypto.randomUUID();
  store.occurrences.push({ id: occurrenceId, issueId: issue.id, roundId: target.roundId, attemptId: null, ruleResultId: null, linkerActorId: 'admin', createdAt: now(), evidence: [] });
  return { issueId: issue.id, occurrenceId };
}

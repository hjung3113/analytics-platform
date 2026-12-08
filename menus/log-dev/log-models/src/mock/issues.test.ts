import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyGlobal, KERNEL_PERMISSIONS } from '@ap/contracts';
import { logModelsActionsMock as logLifecycleActionsMock, logLifecycleMock, ATTEMPT_ID, PROJECT_ID, ROUND_ID, REQUEST_ID, fixtureId, resetLifecycle, stageLifecycleFixture, stageValidationIssue } from './index';
import { rounds } from './fixtures';
import { archiveIssueFile, recordIssueFileDeletion } from './issues';
import { createMockAdapter, getRole, setRole, type RoleId } from '@ap/mock-server';
import { FOLLOWUP_REQUEST, GATE_DECIDE, ISSUE_CONTRIBUTE, ISSUE_LINK, ISSUE_TRIAGE, ITEM_DECIDE, PROJECT_MANAGE, ROUND_MANAGE, type CursorPage, type DiscussionComment, type IssueActivityPage, type RequestDetail, type RoundDetail, type ValidationIssueDetail, type ValidationIssueRow } from '../endpoints';

type Params = Record<string, unknown>;
const endpoint = (name: string) => logLifecycleMock.find(e => e.spec.id === `logLifecycle.${name}`)!;
const read = (name: string, params: Params, actor: RoleId = 'admin') => endpoint(name).handle({ params, context: emptyGlobal, equipment: [], actor });
const action = (name: string) => logLifecycleActionsMock.find(a => a.spec.id === `logLifecycle.${name}`)!;
const write = (name: string, input: Params, actor: RoleId = 'admin') => action(name).handle({ input, actor, scopeId: null });
beforeEach(resetLifecycle);
afterEach(() => { vi.restoreAllMocks(); });

describe('synthetic human validation records (#1808)', () => {
  it('registers without a rule, comments as another person and keeps Round and issue discussions apart', () => {
    const { id } = write('validationIssueRegister', { projectId: PROJECT_ID, firstRoundId: ROUND_ID, title: '규칙 밖 관찰', body: '설명' }).data as { id: string };
    write('validationIssueComment', { issueId: id, body: '다른 사람 댓글' }, 'engineer');
    write('roundDiscussionComment', { roundId: ROUND_ID, body: 'Round 의견' });
    const comments = read('validationIssueActivity', { issueId: id, categories: ['comment'] }) as IssueActivityPage;
    expect(comments.rows).toMatchObject([{ kind: 'comment', actorId: 'engineer', body: '다른 사람 댓글' }]);
    const round = read('roundDiscussion', { roundId: ROUND_ID }) as CursorPage<DiscussionComment>;
    expect(round.rows.map(r => r.body)).not.toContain('다른 사람 댓글');
    expect((read('validationIssues', { roundId: ROUND_ID }) as CursorPage<ValidationIssueRow>).rows[0]).toMatchObject({ id, commentCount: 1, occurrenceCount: 0 });
    expect(read('validationIssueDetail', { issueId: id })).toMatchObject({ title: '규칙 밖 관찰', reporterActorId: 'admin', occurrences: { rows: [] } });
  });
  it('pages with bound cursors and refuses a cursor reused for another target or actor', () => {
    const issueId = fixtureId(1808501);
    const other = (write('validationIssueRegister', { projectId: PROJECT_ID, firstRoundId: ROUND_ID, title: '다른 항목', body: '설명' }).data as { id: string }).id;
    for (let i = 0; i < 3; i++) write('validationIssueComment', { issueId, body: `댓글 ${i}` });
    const comments = { categories: ['comment'], limit: 2 };
    const first = read('validationIssueActivity', { issueId, ...comments }) as IssueActivityPage;
    expect(first.rows).toHaveLength(2);
    const second = read('validationIssueActivity', { issueId, ...comments, cursor: first.olderCursor }) as IssueActivityPage;
    expect(second.rows).toHaveLength(2);
    expect(second.olderCursor).toBeUndefined();
    expect(() => read('validationIssueActivity', { issueId: other, ...comments, cursor: first.olderCursor })).toThrow('cursor_invalid');
    expect(() => read('validationIssueActivity', { issueId, ...comments, cursor: first.olderCursor }, 'engineer')).toThrow('cursor_invalid');
  });
  it('keeps the first page cutoff: a comment written after it is not on the old cursor’s pages, only on a fresh first page', () => {
    // The Round discussion is the remaining ascending cursor read with a snapshot cutoff (the issue thread read is gone).
    for (let i = 0; i < 2; i++) write('roundDiscussionComment', { roundId: ROUND_ID, body: `댓글 ${i}` });
    const first = read('roundDiscussion', { roundId: ROUND_ID, limit: 2 }) as CursorPage<DiscussionComment>;
    write('roundDiscussionComment', { roundId: ROUND_ID, body: '첫 페이지 뒤 댓글' });
    const rest = (cursor: string | undefined): DiscussionComment[] => {
      if (!cursor) return [];
      const page = read('roundDiscussion', { roundId: ROUND_ID, limit: 2, cursor }) as CursorPage<DiscussionComment>;
      return [...page.rows, ...rest(page.nextCursor)];
    };
    expect([...first.rows, ...rest(first.nextCursor)].map(r => r.body)).not.toContain('첫 페이지 뒤 댓글');
    const fresh = read('roundDiscussion', { roundId: ROUND_ID, limit: 2 }) as CursorPage<DiscussionComment>;
    expect([...fresh.rows, ...rest(fresh.nextCursor)].map(r => r.body).slice(-2)).toEqual(['댓글 1', '첫 페이지 뒤 댓글']);
  });
  it('continues the activity-ordered list by keyset at the cutoff: reordering or a new issue neither repeats nor skips rows', () => {
    const a = (write('validationIssueRegister', { projectId: PROJECT_ID, firstRoundId: ROUND_ID, title: 'A', body: '설명' }).data as { id: string }).id;
    const b = (write('validationIssueRegister', { projectId: PROJECT_ID, firstRoundId: ROUND_ID, title: 'B', body: '설명' }).data as { id: string }).id;
    const first = read('validationIssues', { roundId: ROUND_ID, limit: 1 }) as CursorPage<ValidationIssueRow>;
    expect(first.rows.map(r => r.id)).toEqual([b]);
    // A gains activity (now newest) and a new issue arrives: an offset cursor would repeat A's neighbour or skip a row.
    write('validationIssueComment', { issueId: a, body: '활동' });
    write('validationIssueRegister', { projectId: PROJECT_ID, firstRoundId: ROUND_ID, title: 'C', body: '설명' });
    const ids: string[] = [...first.rows.map(r => r.id)];
    let cursor = first.nextCursor;
    while (cursor) { const page = read('validationIssues', { roundId: ROUND_ID, limit: 1, cursor }) as CursorPage<ValidationIssueRow>; ids.push(...page.rows.map(r => r.id)); cursor = page.nextCursor; }
    expect(ids).toEqual([b, a, fixtureId(1808501)]);
    // The old snapshot's row reports its activity and counts as of the cutoff.
    const again = read('validationIssues', { roundId: ROUND_ID, limit: 1, cursor: first.nextCursor }) as CursorPage<ValidationIssueRow>;
    expect(again.rows[0]).toMatchObject({ id: a, commentCount: 0 });
    expect((read('validationIssues', { roundId: ROUND_ID }) as CursorPage<ValidationIssueRow>).rows.map(r => r.title).slice(0, 2)).toEqual(['C', 'A']);
  });
  it('expires a cursor after 30 minutes', () => {
    const issueId = fixtureId(1808501);
    for (let i = 0; i < 2; i++) write('validationIssueComment', { issueId, body: `댓글 ${i}` });
    const first = read('validationIssueActivity', { issueId, categories: ['comment'], limit: 1 }) as IssueActivityPage;
    const later = Date.now() + 31 * 60 * 1000;
    vi.spyOn(Date, 'now').mockReturnValue(later);
    expect(() => read('validationIssueActivity', { issueId, categories: ['comment'], limit: 1, cursor: first.olderCursor })).toThrow('cursor_invalid');
  });
  it('links a rule result once and adds only new in-sample evidence references', () => {
    const issueId = fixtureId(1808501);
    const input = { issueId, roundId: ROUND_ID, attemptId: ATTEMPT_ID, ruleResultId: fixtureId(502) };
    const first = write('validationIssueLinkOccurrence', input).data as { id: string; added: boolean };
    expect(first.added).toBe(true);
    expect(write('validationIssueLinkOccurrence', input).data).toEqual({ id: first.id, issueId, added: false });
    const ref = { fileRef: 's3://synthetic/sample-01.log', line: 185, fileSha256: 'a'.repeat(64) };
    expect(write('validationIssueLinkEvidence', { occurrenceId: first.id, refs: [ref] }).data).toEqual({ id: first.id, issueId, count: 1 });
    expect(write('validationIssueLinkEvidence', { occurrenceId: first.id, refs: [ref] }).data).toEqual({ id: first.id, issueId, count: 0 });
    expect(() => write('validationIssueLinkEvidence', { occurrenceId: first.id, refs: [{ ...ref, fileRef: 's3://synthetic/other.log' }] })).toThrow();
  });
  it('rejects oversize or empty prose instead of truncating it', () => {
    const validate = (name: string, input: Params) => action(name).validate?.(input) ?? [];
    expect(validate('validationIssueRegister', { projectId: PROJECT_ID, firstRoundId: ROUND_ID, title: '가'.repeat(201), body: '' })).toEqual([{ path: ['title'], code: 'too_long' }, { path: ['body'], code: 'required' }]);
    expect(validate('roundDiscussionComment', { roundId: ROUND_ID, body: '가'.repeat(4001) })).toEqual([{ path: ['body'], code: 'too_long' }]);
  });
  it('never changes machine results, verdicts or the Gate', () => {
    const before = JSON.stringify([read('roundDetail', { roundId: ROUND_ID }) as RoundDetail, read('requestDetail', { requestId: REQUEST_ID }) as RequestDetail, read('ruleResults', { attemptId: ATTEMPT_ID })]);
    const { id } = write('validationIssueRegister', { projectId: PROJECT_ID, firstRoundId: ROUND_ID, title: '관찰', body: '설명' }).data as { id: string };
    write('validationIssueLinkOccurrence', { issueId: id, roundId: ROUND_ID, attemptId: ATTEMPT_ID, ruleResultId: fixtureId(501) });
    write('roundDiscussionComment', { roundId: ROUND_ID, body: '의견' });
    expect(JSON.stringify([read('roundDetail', { roundId: ROUND_ID }), read('requestDetail', { requestId: REQUEST_ID }), read('ruleResults', { attemptId: ATTEMPT_ID })])).toBe(before);
    expect((read('validationIssueDetail', { issueId: id }) as ValidationIssueDetail).occurrences.rows).toHaveLength(1);
  });
});

describe('merged issue activity', () => {
  const issueId = fixtureId(1808501);
  it('pages newest windows in ascending order and binds its cursor', () => {
    write('validationIssueComment', { issueId, body: 'Middle comment' });
    write('validationIssueComment', { issueId, body: 'Newest comment' });
    const first = read('validationIssueActivity', { issueId, categories: ['comment'], limit: 2 }) as { rows: { body: string }[]; olderCursor: string };
    expect(first.rows.map(row => row.body)).toEqual(['Middle comment', 'Newest comment']);
    expect(first.olderCursor).toBeTruthy();
    write('validationIssueComment', { issueId, body: 'Written after cutoff' });
    const older = read('validationIssueActivity', { issueId, categories: ['comment'], limit: 2, cursor: first.olderCursor });
    expect(older).toEqual({ rows: [expect.objectContaining({ kind: 'comment', body: expect.stringContaining('합성 댓글') })] });
    expect(() => read('validationIssueActivity', { issueId, limit: 2, cursor: first.olderCursor })).toThrow('cursor_invalid');
    expect(() => read('validationIssueActivity', { issueId, categories: ['comment'], limit: 2, cursor: first.olderCursor }, 'engineer')).toThrow('cursor_invalid');
    expect(() => read('validationIssueActivity', { issueId, categories: ['comment'], limit: 1, cursor: first.olderCursor })).toThrow('cursor_invalid');
  });

  it('distinguishes history, attachments and an unreadable issue', () => {
    const all = read('validationIssueActivity', { issueId });
    expect(all).toMatchObject({ rows: expect.arrayContaining([expect.objectContaining({ kind: 'comment' }), expect.objectContaining({ kind: 'occurrence' })]) });
    const history = read('validationIssueActivity', { issueId, categories: ['history'] }) as { rows: { kind: string }[] };
    expect(history.rows.map(row => row.kind)).toContain('occurrence');
    expect(history.rows.map(row => row.kind)).not.toContain('comment');
    // The seeded item has one file attached and one attached then deleted (Q34); attachments stay out of the history category.
    // #3807 (lead decision): as the server, a file whose deletion is recorded is named on none of its entries, and its
    // `deleted` entry carries the reason.
    const attachments = read('validationIssueActivity', { issueId, categories: ['attachment'] }) as IssueActivityPage;
    expect(attachments.rows.map(row => row.kind === 'attachment' ? [row.action, row.fileName, row.reason] : row.kind)).toEqual([
      ['attached', 'synthetic-sample-01.log', null], ['attached', null, null], ['deleted', null, '합성 사유: 다른 항목에 잘못 올린 파일'],
    ]);
    expect(history.rows.map(row => row.kind)).not.toContain('attachment');
    expect(read('validationIssueActivity', { issueId: fixtureId(999) })).toBeNull();
  });

  it('stores the rich comment with its derived plain text', () => {
    const doc = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Synthetic bold comment', marks: [{ type: 'bold' }] }] }] };
    const input = { issueId, bodyRichContent: doc };
    expect(action('validationIssueComment').validate?.({ ...input, body: 'ambiguous' }))
      .toEqual([{ path: ['bodyRichContent'], code: 'mutually_exclusive' }]);
    expect(action('validationIssueComment').validate?.(input)).toEqual([]);
    write('validationIssueComment', input);
    const activity = read('validationIssueActivity', { issueId, categories: ['comment'] }) as IssueActivityPage;
    expect(activity.rows.at(-1)).toMatchObject({ kind: 'comment', body: 'Synthetic bold comment', bodyRichContent: doc });
    expect(JSON.stringify(read('roundDiscussion', { roundId: ROUND_ID }))).not.toContain('Synthetic bold comment');
  });

  it('C3 rejects a rich comment the server refuses (a mention on the comment surface) and stores nothing', () => {
    const doc = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Synthetic note ' }, { type: 'mention', attrs: { id: fixtureId(41), label: 'Synthetic actor' } }] }] };
    const input = { issueId, bodyRichContent: doc };
    const before = (read('validationIssueActivity', { issueId, categories: ['comment'] }) as IssueActivityPage).rows.length;
    expect(action('validationIssueComment').validate?.(input)).toEqual([{ path: ['bodyRichContent'], code: 'disallowed_node' }]);
    expect(() => write('validationIssueComment', input)).toThrow();
    expect((read('validationIssueActivity', { issueId, categories: ['comment'] }) as IssueActivityPage).rows).toHaveLength(before);
  });

  function registerCaseFixture() {
    const uuid = vi.spyOn(crypto, 'randomUUID').mockReturnValueOnce('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');
    const { id } = write('validationIssueRegister', { projectId: PROJECT_ID, firstRoundId: ROUND_ID, title: 'Case', body: 'Description' }).data as { id: string };
    uuid.mockRestore();
    return id;
  }

  it('C2 reads the canonical issue for mixed-case UUID input', () => {
    const id = registerCaseFixture();
    expect(read('validationIssueDetail', { issueId: id.toUpperCase() })).toMatchObject({ id });
  });

  it('C2 writes to the canonical issue for mixed-case UUID input', () => {
    const id = registerCaseFixture();
    expect(write('validationIssueComment', { issueId: id.toUpperCase(), body: 'Mixed-case target' }).data).toMatchObject({ issueId: id });
    expect(read('validationIssueActivity', { issueId: id })).toMatchObject({
      rows: expect.arrayContaining([expect.objectContaining({ body: 'Mixed-case target' })]),
    });
  });

  it('assigns a stable number and default state to seeded and registered items', () => {
    expect(read('validationIssueDetail', { issueId })).toMatchObject({ displayNo: 1, state: 'reported', stateVersion: '0', assigneeActorId: null });
    const { id } = write('validationIssueRegister', { projectId: PROJECT_ID, firstRoundId: ROUND_ID, title: 'Next item', body: 'Description' }).data as { id: string };
    expect(read('validationIssueDetail', { issueId: id })).toMatchObject({ displayNo: 2, state: 'reported', lastTransition: null, occurrences: { rows: [] } });
    expect((read('validationIssueDetail', { issueId: id }, 'viewer') as ValidationIssueDetail).allowedTransitions).toEqual([]);
  });
});

describe('issue state change (#3763f)', () => {
  const issueId = fixtureId(1808501);
  type RegisteredMenu = Parameters<typeof createMockAdapter>[0]['registry']['menus'][number];
  // Registration reads only a menu's id, permission and Scope need; mocks may not import the manifests ('../index').
  const menus = ['log-models', 'log-validation-requests', 'log-model-round'].map(id => ({ id, permission: 'platform:view', requiresScope: false }) as unknown as RegisteredMenu);
  const adapter = createMockAdapter({
    endpoints: logLifecycleMock, actions: logLifecycleActionsMock, registry: { menus }, latency: 0,
    permissions: [...KERNEL_PERMISSIONS, PROJECT_MANAGE, ROUND_MANAGE, GATE_DECIDE, ISSUE_CONTRIBUTE, ISSUE_LINK, ISSUE_TRIAGE, ITEM_DECIDE, FOLLOWUP_REQUEST],
  });
  const previousRole = getRole();
  afterEach(() => { setRole(previousRole); });
  async function change(input: Params, expectedVersion: string, role: RoleId = 'engineer') {
    setRole(role);
    return adapter.menuAction({ action: 'logLifecycle.validationIssueChangeState', context: {}, input: { issueId, ...input }, idempotencyKey: crypto.randomUUID(), expectedVersion });
  }
  const detail = (actor: RoleId = 'engineer') => read('validationIssueDetail', { issueId }, actor) as ValidationIssueDetail;
  const transitions = () => (read('validationIssueActivity', { issueId, categories: ['history'] }) as IssueActivityPage).rows.filter(row => row.kind === 'transition');

  it('moves the item with reason and assignee; detail and the newest activity page show the transition', async () => {
    expect(detail()).toMatchObject({ state: 'reported', stateVersion: '0', lastTransition: null });
    expect(detail().allowedTransitions.map(t => t.toState)).toEqual(['investigating', 'dismissed']);
    expect(await change({ toState: 'investigating', assigneeActorId: 'engineer' }, '0')).toMatchObject({ outcome: 'ok', version: '1', data: { seq: 1, state: 'investigating' } });
    expect(detail()).toMatchObject({ state: 'investigating', assigneeActorId: 'engineer', stateVersion: '1', lastTransition: { seq: 1, fromState: 'reported', toState: 'investigating', reason: null, actorId: 'engineer' } });
    expect(detail().allowedTransitions.map(t => t.toState)).toEqual(['fix_requested', 'vendor_inquiry', 'on_hold', 'by_design', 'waived', 'dismissed']);
    expect(detail().allowedTransitions.find(t => t.toState === 'on_hold')?.requirements).toMatchObject({ reason: 'required', basisCommentId: 'required', occurrenceId: 'forbidden' });
    expect(await change({ toState: 'fix_requested', assigneeActorId: 'admin', reason: '설비사 수정 필요' }, '1')).toMatchObject({ outcome: 'ok', version: '2' });
    const newest = read('validationIssueActivity', { issueId, limit: 1 }) as IssueActivityPage;
    expect(newest.rows).toMatchObject([{ kind: 'transition', from: 'investigating', to: 'fix_requested', reason: '설비사 수정 필요', assigneeActorId: 'admin' }]);
    expect((read('validationIssues', { roundId: ROUND_ID }) as CursorPage<ValidationIssueRow>).rows[0]?.lastActivityAt).toBe(newest.rows[0]?.at);
  });

  it('gives each list row its number, current state and assignee', async () => {
    const row = () => (read('validationIssues', { roundId: ROUND_ID }) as CursorPage<ValidationIssueRow>).rows.find(r => r.id === issueId);
    expect(row()).toMatchObject({ displayNo: 1, state: 'reported', assigneeActorId: null });
    expect(await change({ toState: 'investigating', assigneeActorId: 'engineer' }, '0')).toMatchObject({ outcome: 'ok' });
    expect(row()).toMatchObject({ displayNo: 1, state: 'investigating', assigneeActorId: 'engineer' });
  });

  it('answers conflict with the current version on a stale stateVersion and writes nothing', async () => {
    expect((await change({ toState: 'investigating', assigneeActorId: 'engineer' }, '0')).outcome).toBe('ok');
    expect(await change({ toState: 'dismissed', reason: '중복' }, '0')).toMatchObject({ outcome: 'conflict', version: '1' });
    expect(transitions()).toHaveLength(1);
  });

  it('gives a viewer without lifecycle:issue-triage no moves and refuses its change', async () => {
    expect(detail('viewer')).toMatchObject({ state: 'reported', allowedTransitions: [] });
    expect((await change({ toState: 'investigating', assigneeActorId: 'viewer' }, '0', 'viewer')).outcome).toBe('forbidden');
    expect(transitions()).toEqual([]);
  });

  it('needs the Gate right as well for waived only', () => {
    const authorize = action('validationIssueChangeState').authorize!;
    const triageOnly = (permission: string) => permission === 'lifecycle:issue-triage';
    expect(authorize({ input: { toState: 'waived' }, can: triageOnly })).toBe(false);
    expect(authorize({ input: { toState: 'on_hold' }, can: triageOnly })).toBe(true);
    expect(authorize({ input: { toState: 'waived' }, can: () => true })).toBe(true);
    expect(authorize({ input: { toState: 'investigating' }, can: () => false })).toBe(false);
  });

  it('refuses what the server refuses: the table first, then the cited rows', () => {
    const refusal = (input: Params) => { try { write('validationIssueChangeState', { issueId, ...input }); return null; } catch (e) { return (e as { fieldErrors?: unknown }).fieldErrors; } };
    expect(refusal({ toState: 'fix_verified', reason: 'r' })).toEqual([{ path: ['toState'], code: 'illegal_transition' }]);
    expect(refusal({ toState: 'investigating' })).toEqual([{ path: ['assigneeActorId'], code: 'required' }]);
    expect(refusal({ toState: 'investigating', assigneeActorId: 'admin', occurrenceId: fixtureId(1808601) })).toEqual([{ path: ['occurrenceId'], code: 'not_allowed' }]);
    expect(refusal({ toState: 'dismissed', reason: 'r', duplicateOfIssueId: issueId })).toEqual([{ path: ['duplicateOfIssueId'], code: 'self' }]);
    const elsewhere = stageValidationIssue(stageLifecycleFixture()).issueId;
    expect(refusal({ toState: 'dismissed', reason: 'r', duplicateOfIssueId: elsewhere })).toEqual([{ path: ['duplicateOfIssueId'], code: 'other_project' }]);
    expect(refusal({ toState: 'investigating', assigneeActorId: 'admin' })).toBeNull();
    expect(refusal({ toState: 'fix_requested', assigneeActorId: 'admin' })).toEqual([{ path: ['reason'], code: 'required' }]);
    expect(refusal({ toState: 'on_hold', assigneeActorId: 'admin', reason: 'r' })).toEqual([{ path: ['basisCommentId'], code: 'required' }]);
    const foreign = (write('validationIssueComment', { issueId: elsewhere, body: '다른 항목 댓글' }).data as { id: string }).id;
    expect(refusal({ toState: 'on_hold', assigneeActorId: 'admin', reason: 'r', basisCommentId: foreign })).toEqual([{ path: ['basisCommentId'], code: 'not_found' }]);
    expect(refusal({ toState: 'fix_requested', assigneeActorId: 'admin', reason: 'r' })).toBeNull();
    // Both seeded occurrences sit in Rounds opened before fix_requested.
    expect(refusal({ toState: 'fix_verified', assigneeActorId: 'admin', reason: 'r', occurrenceId: fixtureId(1808601) })).toEqual([{ path: ['occurrenceId'], code: 'round_too_early' }]);
    const later = { ...structuredClone(rounds[0]!), id: crypto.randomUUID(), projectId: PROJECT_ID, createdAt: '2099-01-01T00:00:00.000Z' };
    rounds.push(later);
    const fresh = (write('validationIssueLinkOccurrence', { issueId, roundId: later.id }).data as { id: string }).id;
    expect(refusal({ toState: 'fix_verified', assigneeActorId: 'admin', reason: 'r', occurrenceId: fresh })).toBeNull();
    expect(detail()).toMatchObject({ state: 'fix_verified', stateVersion: '3', lastTransition: { occurrenceId: fresh } });
  });
});

describe('comment row references (#3807 d)', () => {
  const issueId = fixtureId(1808501);
  // The seeded item's files: 1808911 is attached, 1808912 attached and then deleted.
  const active = fixtureId(1808911);
  const text = (attachmentId = active, rows: [number, number] = [2, 4], sha256 = 'd'.repeat(64)) =>
    ({ attachmentId, sha256, sheet: null, rowFrom: rows[0], rowTo: rows[1], delimiter: 'tab' });
  const comments = (id = issueId) => (read('validationIssueActivity', { issueId: id, categories: ['comment'] }) as IssueActivityPage).rows
    .flatMap(row => row.kind === 'comment' ? [row] : []);
  const refusal = (input: Params) => {
    try { write('validationIssueComment', { body: 'Synthetic citation', ...input }); return null; } catch (e) { return (e as { fieldErrors?: unknown }).fieldErrors; }
  };

  it('stores the references in order and reads them with the file name; a comment without them reads none', () => {
    const refs = [text(active, [10, 12]), { ...text(), sheet: 'Sheet 1', delimiter: null }];
    write('validationIssueComment', { issueId, body: 'Synthetic citation', references: refs });
    write('validationIssueComment', { issueId, body: 'No citation' });
    expect(comments().slice(-2).map(c => c.references)).toEqual([
      refs.map(ref => ({ ...ref, fileName: 'synthetic-sample-01.log', deleted: false })),
      [],
    ]);
  });

  it.each<[string, () => Params, { path: string[]; code: string }]>([
    ['another issue’s file', () => ({ issueId: stageValidationIssue(stageLifecycleFixture()).issueId, references: [text()] }), { path: ['references', '0', 'attachmentId'], code: 'not_found' }],
    ['an unlinked or unknown file', () => ({ issueId, references: [text(fixtureId(999))] }), { path: ['references', '0', 'attachmentId'], code: 'not_found' }],
    ['a deleted file', () => ({ issueId, references: [text(fixtureId(1808912), [1, 1], 'e'.repeat(64))] }), { path: ['references', '0', 'attachmentId'], code: 'not_found' }],
    ['a wrong sha256', () => ({ issueId, references: [text(active, [1, 1], 'f'.repeat(64))] }), { path: ['references', '0', 'sha256'], code: 'mismatch' }],
    ['a sheet of 129 characters', () => ({ issueId, references: [{ ...text(), sheet: 'S'.repeat(129), delimiter: null }] }), { path: ['references', '0', 'sheet'], code: 'too_long' }],
    ['an unknown delimiter', () => ({ issueId, references: [{ ...text(), delimiter: 'semicolon' }] }), { path: ['references', '0', 'delimiter'], code: 'malformed' }],
    ['rowFrom > rowTo', () => ({ issueId, references: [text(active, [5, 4])] }), { path: ['references', '0', 'rowTo'], code: 'before_row_from' }],
    ['rowFrom 0', () => ({ issueId, references: [text(active, [0, 4])] }), { path: ['references', '0', 'rowFrom'], code: 'malformed' }],
    ['a span of 1001 rows', () => ({ issueId, references: [text(active, [1, 1001])] }), { path: ['references', '0', 'rowTo'], code: 'too_many_rows' }],
    ['11 references', () => ({ issueId, references: Array.from({ length: 11 }, () => text()) }), { path: ['references'], code: 'too_many' }],
  ])('refuses %s with the server’s field error and stores no comment', (_label, input, error) => {
    const target = input();
    const before = comments(String(target.issueId)).length;
    expect(refusal(target)).toEqual([error]);
    expect(comments(String(target.issueId))).toHaveLength(before);
  });

  it('hides an archived file and refuses new citations without a deletion event', () => {
    const reference = text();
    write('validationIssueComment', { issueId, body: 'Synthetic citation', references: [reference] });
    archiveIssueFile(active);

    const activity = read('validationIssueActivity', { issueId, categories: ['attachment'] }) as IssueActivityPage;
    expect.soft(activity.rows.filter(row => row.kind === 'attachment' && row.attachmentId === active))
      .toMatchObject([{ action: 'attached', fileName: null }]);
    expect.soft(comments().at(-1)?.references).toEqual([{ ...reference, deleted: true, fileName: null }]);
    expect(refusal({ issueId, references: [reference] }))
      .toEqual([{ path: ['references', '0', 'attachmentId'], code: 'not_found' }]);
  });

  it('gives a correction its own references and reads a deleted file’s citation as deleted, without its name', () => {
    const original = (write('validationIssueComment', { issueId, body: 'Original', references: [text(active, [1, 2])] }).data as { id: string }).id;
    write('validationIssueComment', { issueId, body: 'Correction', correctsCommentId: original, references: [text(active, [7, 9])] });
    recordIssueFileDeletion(active, '합성 사유: 잘못 올린 파일');
    const [first, correction] = comments().slice(-2);
    expect(first?.references).toEqual([{ ...text(active, [1, 2]), fileName: null, deleted: true }]);
    expect(correction).toMatchObject({ correctsCommentId: original, references: [{ ...text(active, [7, 9]), fileName: null, deleted: true }] });
  });
});

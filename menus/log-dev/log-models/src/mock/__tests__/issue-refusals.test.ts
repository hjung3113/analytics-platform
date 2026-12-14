// #4201 mock parity (CPMENU-10): verifies `isTargetVisible` before capability denial, `200 not_found` across all nine
// issue actions, D1 (`changeState` invalid occurrenceId + replay visibility), correction ownership/provenance, and
// `attemptId: invalid_location`.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { KERNEL_PERMISSIONS } from '@ap/contracts';
import { createMockAdapter, getRole, setRole, type RoleId } from '@ap/mock-server';
import {
  FOLLOWUP_REQUEST, GATE_DECIDE, ISSUE_CONTRIBUTE, ISSUE_LINK, ISSUE_TRIAGE, ITEM_DECIDE, PROJECT_MANAGE, ROUND_MANAGE, VF_ITEM_UNLINKED,
  type IssueActivityPage,
} from '../../endpoints';
import {
  ATTEMPT_ID, PROJECT_ID, ROUND_ID, fixtureId, logLifecycleMock, logModelsActionsMock,
  resetLifecycle, setProjectMockSoftwareCatalog, setMockSoftwareReaders, stageLifecycleFixture, stageValidationIssue,
} from '../index';
import { OPINION_ATTEMPT_ID, RECURRING_ROUND_ID, projects, requests, rounds } from '../fixtures';
import { stageVfIssueSample } from '../vf-review/model';

type RegisteredMenu = Parameters<typeof createMockAdapter>[0]['registry']['menus'][number];
const menus = ['log-models', 'log-validation-requests', 'log-model-round'].map(
  id => ({ id, permission: 'platform:view', requiresScope: false }) as unknown as RegisteredMenu,
);

function createAdapter() {
  return createMockAdapter({
    endpoints: logLifecycleMock,
    actions: logModelsActionsMock,
    registry: { menus },
    latency: 0,
    permissions: [
      ...KERNEL_PERMISSIONS,
      PROJECT_MANAGE, ROUND_MANAGE, GATE_DECIDE, ISSUE_CONTRIBUTE, ISSUE_LINK, ISSUE_TRIAGE, ITEM_DECIDE, FOLLOWUP_REQUEST,
    ],
  });
}

const ISSUE_ID = fixtureId(1808501);
const OCCURRENCE_ID = fixtureId(1808601);
const ACTIVE_FILE_ID = fixtureId(1808911);
const UNKNOWN_ID = '99999999-9999-4999-8999-999999999999';

const send = (
  adapter: ReturnType<typeof createAdapter>,
  action: string,
  input: Record<string, unknown>,
  opts: { role?: RoleId; expectedVersion?: string; key?: string } = {},
) => {
  setRole(opts.role ?? 'admin');
  return adapter.menuAction({
    action: `logLifecycle.${action}`,
    context: {},
    input,
    idempotencyKey: opts.key ?? crypto.randomUUID(),
    ...(opts.expectedVersion !== undefined ? { expectedVersion: opts.expectedVersion } : {}),
  });
};

let previousRole: RoleId;
beforeEach(() => {
  previousRole = getRole();
  resetLifecycle();
  setRole('admin');
});
afterEach(() => {
  setRole(previousRole);
});

describe('validation issue mock parity (#4201)', () => {
  it.each<[string, string, () => Record<string, unknown>, string | undefined]>([
    ['register / unknown firstRoundId', 'validationIssueRegister', () => ({ projectId: PROJECT_ID, firstRoundId: UNKNOWN_ID, title: 'T', body: 'B' }), undefined],
    ['register / projectId not Round project', 'validationIssueRegister', () => ({ projectId: stageLifecycleFixture().projectId, firstRoundId: ROUND_ID, title: 'T', body: 'B' }), undefined],
    ['comment / unknown issueId', 'validationIssueComment', () => ({ issueId: UNKNOWN_ID, body: 'B' }), undefined],
    ['correct / unknown issueId', 'validationIssueCorrect', () => ({ issueId: UNKNOWN_ID, field: 'title', body: 'B' }), undefined],
    ['linkOccurrence / unknown issueId', 'validationIssueLinkOccurrence', () => ({ issueId: UNKNOWN_ID, roundId: ROUND_ID }), undefined],
    ['linkOccurrence / unknown roundId', 'validationIssueLinkOccurrence', () => ({ issueId: ISSUE_ID, roundId: UNKNOWN_ID }), undefined],
    ['linkOccurrence / roundId of another project', 'validationIssueLinkOccurrence', () => ({ issueId: ISSUE_ID, roundId: stageLifecycleFixture().roundId }), undefined],
    ['linkEvidence / unknown occurrenceId', 'validationIssueLinkEvidence', () => ({ occurrenceId: UNKNOWN_ID, refs: [{ fileRef: 's3://synthetic/sample-01.log', line: 1, fileSha256: 'a'.repeat(64) }] }), undefined],
    ['roundDiscussionComment / unknown roundId', 'roundDiscussionComment', () => ({ roundId: UNKNOWN_ID, body: 'B' }), undefined],
    ['attachFiles / unknown issueId', 'validationIssueAttachFiles', () => ({ issueId: UNKNOWN_ID, attachmentIds: [UNKNOWN_ID] }), undefined],
    ['deleteFile / unknown issueId', 'validationIssueDeleteFile', () => ({ issueId: UNKNOWN_ID, attachmentId: ACTIVE_FILE_ID, reason: 'Synthetic reason' }), undefined],
    ['deleteFile / unknown attachmentId', 'validationIssueDeleteFile', () => ({ issueId: ISSUE_ID, attachmentId: UNKNOWN_ID, reason: 'Synthetic reason' }), undefined],
    ['changeState / unknown issueId', 'validationIssueChangeState', () => ({ issueId: UNKNOWN_ID, toState: 'investigating', assigneeActorId: 'admin' }), '0'],
  ])('%s answers 200 not_found', async (_label, action, getInput, expectedVersion) => {
    const adapter = createAdapter();
    const res = await send(adapter, action, getInput(), { expectedVersion });
    expect(res).toMatchObject({ outcome: 'not_found', data: null, fieldErrors: [] });
  });

  const read = (adapter: ReturnType<typeof createAdapter>, name: string, params: Record<string, unknown>) =>
    adapter.menuQuery({ endpoint: `logLifecycle.${name}`, params, context: {} });
  const refs = [{ fileRef: 's3://synthetic/sample-01.log', line: 1, fileSha256: 'a'.repeat(64) }];
  type Fixture = { issueId: string; attachmentId: string };
  const operations: {
    name: string;
    input?: (f: Fixture) => Record<string, unknown>;
    version?: string;
    ruleResultAttempt?: string;
  }[] = [
    { name: 'validationIssues' },
    { name: 'validationIssueDetail' },
    { name: 'validationIssueActivity' },
    { name: 'issueAttachmentPreview' },
    { name: 'roundDiscussion' },
    { name: 'validationIssueRegister', input: () => ({ projectId: PROJECT_ID, firstRoundId: ROUND_ID, title: 'T', body: 'B' }) },
    { name: 'validationIssueComment', input: f => ({ issueId: f.issueId, body: 'B' }) },
    { name: 'validationIssueCorrect', input: f => ({ issueId: f.issueId, field: 'title', body: 'B' }) },
    { name: 'validationIssueLinkOccurrence', input: f => ({ issueId: f.issueId, roundId: ROUND_ID }), ruleResultAttempt: OPINION_ATTEMPT_ID },
    { name: 'validationIssueLinkEvidence', input: () => ({ occurrenceId: OCCURRENCE_ID, refs }) },
    { name: 'roundDiscussionComment', input: () => ({ roundId: ROUND_ID, body: 'B' }) },
    { name: 'validationIssueAttachFiles', input: f => ({ issueId: f.issueId, attachmentIds: [f.attachmentId] }) },
    { name: 'validationIssueDeleteFile', input: () => ({ issueId: ISSUE_ID, attachmentId: ACTIVE_FILE_ID, reason: 'Synthetic reason' }) },
    { name: 'validationIssueChangeState', input: f => ({ issueId: f.issueId, toState: 'investigating', assigneeActorId: 'admin' }), version: '0' },
  ];
  // Only occurrence linking accepts Attempt/Rule Result provenance. Reads have no write-time loss phase;
  // their visible → hidden Round sequence verifies the read side of that transition.
  it.each(operations)('$name shares visibility across visible, hidden project, hidden Round and access loss', async ({ name, input, version }) => {
    const adapter = createAdapter();
    const project = projects.find(p => p.id === PROJECT_ID)!;
    const roundIndex = rounds.findIndex(r => r.id === ROUND_ID);
    const round = rounds[roundIndex]!;
    const projectSoftware = project.softwareId!;
    const roundSoftware = fixtureId(420102);
    rounds[roundIndex] = { ...round, ownerSoftwareId: roundSoftware };
    const { issueId } = stageValidationIssue({ projectId: project.id, roundId: round.id });
    let attachmentId = UNKNOWN_ID;
    if (name === 'validationIssueAttachFiles') {
      const upload = await adapter.uploadFile!({
        file: new Blob(['fixture'], { type: 'text/plain' }), name: 'fixture.txt',
        profile: 'data-file', idempotencyKey: crypto.randomUUID(),
      });
      expect(upload.outcome).toBe('ok');
      attachmentId = upload.data!.id;
    }
    const target = input?.({ issueId, attachmentId });
    const expectedVersion = version;
    const roundOnly = name === 'roundDiscussion' || name === 'roundDiscussionComment';
    const readParams = name === 'validationIssues' ? { projectId: project.id }
      : name === 'roundDiscussion' ? { roundId: round.id }
        : name === 'issueAttachmentPreview' ? { issueId: ISSUE_ID, attachmentId: ACTIVE_FILE_ID, from: 1, limit: 10 }
          : { issueId: ISSUE_ID };
    const protectedDetail = () => read(adapter, 'validationIssueDetail', { issueId: ISSUE_ID });
    const protectedActivity = () => read(adapter, 'validationIssueActivity', { issueId: ISSUE_ID });
    if (!target) {
      const visible = await read(adapter, name, readParams);
      expect(visible.outcome).toBe('ok');
      expect(visible.data).toEqual(name === 'validationIssueDetail' ? expect.objectContaining({ id: ISSUE_ID })
        : name === 'issueAttachmentPreview' ? expect.any(Object) : expect.objectContaining({ rows: expect.any(Array) }));
    }

    for (const software of [projectSoftware, roundSoftware]) {
      expect((await protectedDetail()).data).toMatchObject({ id: ISSUE_ID });
      expect((await protectedActivity()).data).toMatchObject({ rows: expect.arrayContaining([expect.objectContaining({ kind: 'occurrence' })]) });
      setMockSoftwareReaders(software, []);
      // Round discussions use the pinned Round ACL, even when the current project version is hidden.
      const remainsVisible = roundOnly && software === projectSoftware;
      if (target) {
        const answer = await send(adapter, name, target, { expectedVersion });
        if (remainsVisible) expect(answer.outcome).toBe('ok');
        else expect(answer).toMatchObject({ outcome: 'not_found', data: null, fieldErrors: [], replayed: false });
        expect((await send(adapter, name, target, { role: 'viewer', expectedVersion })).outcome).toBe(remainsVisible ? 'forbidden' : 'not_found');
        setRole('admin');
      } else {
        const hidden = await read(adapter, name, readParams);
        expect(hidden).toMatchObject({ outcome: 'ok', data: name === 'validationIssues' ? { rows: [] }
          : remainsVisible ? expect.objectContaining({ rows: expect.any(Array) }) : null });
        if (name === 'issueAttachmentPreview') expect(hidden.message).toBe('preview.not_found');
      }
      expect((await protectedDetail()).data).toBeNull();
      expect((await protectedActivity()).data).toBeNull();
      setMockSoftwareReaders(software, ['admin', 'viewer']);
    }
    if (target) expect((await send(adapter, name, target, { expectedVersion })).outcome).toBe('ok');
  });

  it('filters linked occurrences from detail, activity and list counts when only their Round is hidden', async () => {
    const adapter = createAdapter();
    const laterIndex = rounds.findIndex(r => r.id === RECURRING_ROUND_ID);
    const later = rounds[laterIndex]!;
    const software = fixtureId(420103);
    rounds[laterIndex] = { ...later, ownerSoftwareId: software };
    const all = (await read(adapter, 'validationIssueDetail', { issueId: ISSUE_ID })).data;
    expect(all).toMatchObject({ occurrences: { rows: expect.arrayContaining([expect.objectContaining({ roundId: later.id })]) } });
    setMockSoftwareReaders(software, []);
    expect((await read(adapter, 'validationIssueDetail', { issueId: ISSUE_ID })).data).toMatchObject({ occurrences: { rows: [expect.objectContaining({ roundId: ROUND_ID })] } });
    const history = (await read(adapter, 'validationIssueActivity', { issueId: ISSUE_ID })).data as { rows: { roundId?: string }[] };
    expect(history.rows.filter(row => row.roundId)).toEqual([expect.objectContaining({ roundId: ROUND_ID })]);
    expect((await read(adapter, 'validationIssues', { projectId: PROJECT_ID })).data).toMatchObject({ rows: [expect.objectContaining({ id: ISSUE_ID, occurrenceCount: 1, roundCount: 1 })] });
    expect((await read(adapter, 'validationIssues', { roundId: later.id })).data).toEqual({ rows: [] });
    expect(await send(adapter, 'validationIssueLinkOccurrence', { issueId: ISSUE_ID, roundId: later.id }, { role: 'viewer' }))
      .toMatchObject({ outcome: 'not_found', data: null });
  });

  it.each(operations.filter(operation => operation.ruleResultAttempt))('$name rejects a known Rule Result from the other Attempt on the same Round', async ({ name, ruleResultAttempt }) => {
    const adapter = createAdapter();
    const attemptRounds = [ATTEMPT_ID, ruleResultAttempt].map(id => requests.find(request => request.attempts.some(attempt => attempt.id === id))?.roundId);
    expect(attemptRounds).toEqual([ROUND_ID, ROUND_ID]);
    const { data } = await read(adapter, 'ruleResults', { attemptId: ruleResultAttempt });
    const ruleResultId = (data as { rows: { id: string }[] }).rows[0]!.id;
    const input = { issueId: ISSUE_ID, roundId: ROUND_ID, ruleResultId };
    expect(await send(adapter, name, { ...input, attemptId: ATTEMPT_ID }))
      .toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['attemptId'], code: 'invalid_location' }] });
    expect(await send(adapter, name, { ...input, attemptId: ruleResultAttempt }))
      .toMatchObject({ outcome: 'ok', data: { added: true } });
  });

  it.each(['vfItemCreateIssue', 'vfItemLinkIssue'] as const)('refuses %s when its Round is visible and its project is hidden', async name => {
    const adapter = createAdapter();
    const input = stageVfIssueSample(name);
    const request = requests.find(row => row.id === input.requestId)!;
    const project = projects.find(row => row.id === request.projectId)!;
    const before = await read(adapter, 'validationIssues', { projectId: project.id });
    const software = fixtureId(420104);
    project.softwareId = software;
    setMockSoftwareReaders(software, []);
    const opts = { expectedVersion: VF_ITEM_UNLINKED, key: crypto.randomUUID() };
    expect(await send(adapter, name, input, opts)).toMatchObject({ outcome: 'forbidden', data: null, version: null });
    expect(await send(adapter, 'vfItemLinkIssue', { requestId: input.requestId, itemId: input.itemId, issueId: UNKNOWN_ID }, opts))
      .toMatchObject({ outcome: 'forbidden', data: null });
    expect(await send(adapter, name, { ...input, itemId: 'absent' }, opts)).toMatchObject({ outcome: 'not_found', data: null });
    setMockSoftwareReaders(software, ['admin']);
    expect((await read(adapter, 'validationIssues', { projectId: project.id })).data).toEqual(before.data);
    const saved = await send(adapter, name, input, opts);
    expect(saved).toMatchObject({ outcome: 'ok', data: { issueId: expect.any(String) } });
    setMockSoftwareReaders(software, []);
    // The adapter's boolean replay gate conceals the receipt on project loss.
    expect(await send(adapter, name, input, opts)).toMatchObject({ outcome: 'not_found', data: null, replayed: false });
    setMockSoftwareReaders(software, ['admin']);
    expect(await send(adapter, name, input, opts)).toMatchObject({ outcome: 'ok', data: saved.data, replayed: true });
  });

  it.each(['vfItemCreateIssue', 'vfItemLinkIssue'] as const)('VF mock %s protects a saved issue when its first Round becomes hidden', async name => {
    const adapter = createAdapter();
    const input = stageVfIssueSample(name);
    const request = requests.find(row => row.id === input.requestId)!;
    const issueRound = rounds.find(row => row.id === request.roundId)!;
    if (name === 'vfItemLinkIssue') {
      const other = stageLifecycleFixture();
      const otherRound = rounds.find(row => row.id === other.roundId)!;
      otherRound.projectId = request.projectId;
      input.issueId = stageValidationIssue({ projectId: request.projectId, roundId: other.roundId }).issueId;
      const opts = { expectedVersion: VF_ITEM_UNLINKED, key: crypto.randomUUID() };
      expect(await send(adapter, name, input, opts)).toMatchObject({ outcome: 'ok', replayed: false });
      const software = fixtureId(421101);
      rounds[rounds.indexOf(otherRound)] = { ...otherRound, ownerSoftwareId: software };
      setMockSoftwareReaders(software, []);
      expect(await send(adapter, name, input, opts)).toMatchObject({ outcome: 'not_found', data: null, version: null, replayed: false });
      expect(await send(adapter, name, input, { expectedVersion: VF_ITEM_UNLINKED })).toMatchObject({ outcome: 'not_found', data: null, version: null });
      return;
    }
    const opts = { expectedVersion: VF_ITEM_UNLINKED, key: crypto.randomUUID() };
    const saved = await send(adapter, name, input, opts);
    expect(saved).toMatchObject({ outcome: 'ok', replayed: false });
    const software = fixtureId(421102);
    rounds[rounds.indexOf(issueRound)] = { ...issueRound, ownerSoftwareId: software };
    setMockSoftwareReaders(software, []);
    expect(await send(adapter, name, input, opts)).toMatchObject({ outcome: 'not_found', data: null, version: null, replayed: false });
    setMockSoftwareReaders(software, ['admin']);
    expect(await send(adapter, name, input, opts)).toMatchObject({ outcome: 'ok', data: saved.data, replayed: true });
  });

  it('VF mock concurrent creates leave one issue and one replayable link', async () => {
    const adapter = createAdapter();
    const input = stageVfIssueSample('vfItemCreateIssue');
    const request = requests.find(row => row.id === input.requestId)!;
    const opts = { expectedVersion: VF_ITEM_UNLINKED, key: crypto.randomUUID() };
    const duplicate = { ...opts, key: crypto.randomUUID() };
    const answers = await Promise.all([send(adapter, 'vfItemCreateIssue', input, opts), send(adapter, 'vfItemCreateIssue', input, duplicate)]);
    expect(answers.map(answer => answer.outcome).sort()).toEqual(['conflict', 'ok']);
    const won = answers.findIndex(answer => answer.outcome === 'ok');
    const saved = answers[won]!;
    expect(answers[1 - won]).toMatchObject({ outcome: 'conflict', version: saved.version, data: null });
    expect(await send(adapter, 'vfItemCreateIssue', input, won === 0 ? opts : duplicate))
      .toMatchObject({ outcome: 'ok', data: saved.data, version: saved.version, replayed: true });
    expect((await read(adapter, 'validationIssues', { projectId: request.projectId })).data)
      .toMatchObject({ rows: [expect.objectContaining({ id: saved.version })] });
  });

  it.each([
    { name: 'validationIssueLinkEvidence', input: { occurrenceId: UNKNOWN_ID, refs: [null] }, path: ['refs', '0'] },
    { name: 'validationIssueChangeState', input: { issueId: UNKNOWN_ID, toState: 'investigating', occurrenceId: 'not-a-uuid' }, path: ['occurrenceId'], version: '0' },
  ])('$name judges malformed declared fields after capability and before concealment', async ({ name, input, path, version }) => {
    const adapter = createAdapter();
    expect(await send(adapter, name, input, { role: 'viewer', expectedVersion: version })).toMatchObject({ outcome: 'forbidden' });
    expect(await send(adapter, name, input, { expectedVersion: version }))
      .toMatchObject({ outcome: 'invalid', fieldErrors: [{ path, code: 'malformed' }] });
  });

  it('matches visible-target S5/S6 permission precedence for linkOccurrence and deleteFile', async () => {
    const adapter = createAdapter();
    const otherRound = stageLifecycleFixture().roundId;
    expect(await send(adapter, 'validationIssueLinkOccurrence', { issueId: ISSUE_ID, roundId: otherRound }, { role: 'viewer' })).toMatchObject({ outcome: 'forbidden' });
    expect(await send(adapter, 'validationIssueLinkOccurrence', { issueId: ISSUE_ID, roundId: otherRound }, { role: 'admin' })).toMatchObject({ outcome: 'not_found' });

    expect(await send(adapter, 'validationIssueDeleteFile', { issueId: ISSUE_ID, attachmentId: UNKNOWN_ID, reason: 'Synthetic reason' }, { role: 'engineer' })).toMatchObject({ outcome: 'forbidden' });
    expect(await send(adapter, 'validationIssueDeleteFile', { issueId: ISSUE_ID, attachmentId: UNKNOWN_ID, reason: 'Synthetic reason' }, { role: 'admin' })).toMatchObject({ outcome: 'not_found' });
  });

  it('D1: changeState answers invalid occurrenceId: not_found on fresh write and not_found on hidden replay', async () => {
    const adapter = createAdapter();
    const swId = fixtureId(420101);
    setProjectMockSoftwareCatalog(m => m === fixtureId(1) ? [{ id: swId, versionLabel: 'sec-1' }] : []);
    const laterRoundId = crypto.randomUUID();
    rounds.push({
      ...structuredClone(rounds[0]!),
      id: laterRoundId,
      seq: 4,
      ownerModelId: fixtureId(1),
      ownerSoftwareId: swId,
      createdAt: '2099-01-01T00:00:00.000Z',
    });
    const freshOcc = (await send(adapter, 'validationIssueLinkOccurrence', { issueId: ISSUE_ID, roundId: laterRoundId })).data as { id: string };
    expect((await send(adapter, 'validationIssueChangeState', { issueId: ISSUE_ID, toState: 'investigating', assigneeActorId: 'admin' }, { expectedVersion: '0' })).outcome).toBe('ok');
    expect((await send(adapter, 'validationIssueChangeState', { issueId: ISSUE_ID, toState: 'fix_requested', assigneeActorId: 'admin', reason: 'Fix' }, { expectedVersion: '1' })).outcome).toBe('ok');

    expect(await send(adapter, 'validationIssueChangeState', { issueId: ISSUE_ID, toState: 'fix_verified', assigneeActorId: 'admin', reason: 'V', occurrenceId: UNKNOWN_ID }, { expectedVersion: '2' }))
      .toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['occurrenceId'], code: 'not_found' }] });

    const key = crypto.randomUUID();
    expect((await send(adapter, 'validationIssueChangeState', { issueId: ISSUE_ID, toState: 'fix_verified', assigneeActorId: 'admin', reason: 'V', occurrenceId: freshOcc.id }, { role: 'engineer', expectedVersion: '2', key })).outcome).toBe('ok');
    setMockSoftwareReaders(swId, ['admin']);
    expect(await send(adapter, 'validationIssueChangeState', { issueId: ISSUE_ID, toState: 'fix_verified', assigneeActorId: 'admin', reason: 'V', occurrenceId: freshOcc.id }, { role: 'engineer', expectedVersion: '2', key }))
      .toMatchObject({ outcome: 'not_found', data: null });
    expect(await send(adapter, 'validationIssueLinkEvidence', { occurrenceId: freshOcc.id, refs }, { role: 'engineer' }))
      .toMatchObject({ outcome: 'not_found', data: null });
    expect((await read(adapter, 'validationIssueDetail', { issueId: ISSUE_ID })).data)
      .toMatchObject({ id: ISSUE_ID, lastTransition: { occurrenceId: null } });
    const activity = (await read(adapter, 'validationIssueActivity', { issueId: ISSUE_ID })).data as IssueActivityPage;
    expect(activity.rows.find(row => row.kind === 'transition' && row.to === 'fix_verified'))
      .toMatchObject({ occurrenceId: null });
  });

  it('closes correction ownership/provenance and attemptId invalid_location gaps', async () => {
    const adapter = createAdapter();
    const adminIssue = stageValidationIssue({ projectId: PROJECT_ID, roundId: ROUND_ID });
    const titleEvent = (await send(adapter, 'validationIssueCorrect', { issueId: adminIssue.issueId, field: 'title', body: 'Updated' }, { role: 'admin' })).data as { id: string };
    // Non-reporter field correction -> forbidden
    expect(await send(adapter, 'validationIssueCorrect', { issueId: adminIssue.issueId, field: 'title', body: 'Peer' }, { role: 'engineer' })).toMatchObject({ outcome: 'forbidden' });
    // Unknown / wrong-field correctsEventId -> invalid
    expect(await send(adapter, 'validationIssueCorrect', { issueId: adminIssue.issueId, field: 'title', body: 'Bad', correctsEventId: UNKNOWN_ID }, { role: 'admin' }))
      .toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['correctsEventId'], code: 'not_found' }] });
    expect(await send(adapter, 'validationIssueCorrect', { issueId: adminIssue.issueId, field: 'body', body: 'Bad', correctsEventId: titleEvent.id }, { role: 'admin' }))
      .toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['correctsEventId'], code: 'not_found' }] });

    // Non-author issue comment correction -> forbidden; unknown correctsCommentId -> invalid
    const adminComment = (await send(adapter, 'validationIssueComment', { issueId: ISSUE_ID, body: 'Admin note' }, { role: 'admin' })).data as { id: string };
    expect(await send(adapter, 'validationIssueComment', { issueId: ISSUE_ID, body: 'Peer fix', correctsCommentId: adminComment.id }, { role: 'engineer' }))
      .toMatchObject({ outcome: 'forbidden' });
    expect(await send(adapter, 'validationIssueComment', { issueId: ISSUE_ID, body: 'Bad', correctsCommentId: UNKNOWN_ID }, { role: 'admin' }))
      .toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['correctsCommentId'], code: 'not_found' }] });

    // Non-author round comment correction -> forbidden; unknown correctsCommentId -> invalid
    const adminRoundComment = (await send(adapter, 'roundDiscussionComment', { roundId: ROUND_ID, body: 'Admin round' }, { role: 'admin' })).data as { id: string };
    expect(await send(adapter, 'roundDiscussionComment', { roundId: ROUND_ID, body: 'Peer fix', correctsCommentId: adminRoundComment.id }, { role: 'engineer' }))
      .toMatchObject({ outcome: 'forbidden' });
    expect(await send(adapter, 'roundDiscussionComment', { roundId: ROUND_ID, body: 'Bad', correctsCommentId: UNKNOWN_ID }, { role: 'admin' }))
      .toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['correctsCommentId'], code: 'not_found' }] });

    // attemptId / ruleResultId mismatch -> attemptId: invalid_location
    const otherAttempt = fixtureId(3441);
    expect(await send(adapter, 'validationIssueLinkOccurrence', { issueId: ISSUE_ID, roundId: ROUND_ID, attemptId: otherAttempt })).toMatchObject({
      outcome: 'invalid', fieldErrors: [{ path: ['attemptId'], code: 'invalid_location' }],
    });
    expect(await send(adapter, 'validationIssueLinkOccurrence', { issueId: ISSUE_ID, roundId: ROUND_ID, attemptId: ATTEMPT_ID, ruleResultId: UNKNOWN_ID })).toMatchObject({
      outcome: 'invalid', fieldErrors: [{ path: ['attemptId'], code: 'invalid_location' }],
    });
  });

  it('replays same-key deleteFile as ok and rejects a new key for the deleted file as not_found', async () => {
    const adapter = createAdapter();
    const key = crypto.randomUUID();
    const first = await send(adapter, 'validationIssueDeleteFile', { issueId: ISSUE_ID, attachmentId: ACTIVE_FILE_ID, reason: 'Synthetic reason' }, { key });
    expect(first.outcome).toBe('ok');
    expect(await send(adapter, 'validationIssueDeleteFile', { issueId: ISSUE_ID, attachmentId: ACTIVE_FILE_ID, reason: 'Synthetic reason' }, { key }))
      .toMatchObject({ outcome: 'ok', data: first.data, replayed: true });
    expect(await send(adapter, 'validationIssueDeleteFile', { issueId: ISSUE_ID, attachmentId: ACTIVE_FILE_ID, reason: 'Synthetic reason' }))
      .toMatchObject({ outcome: 'not_found', data: null });
  });
});

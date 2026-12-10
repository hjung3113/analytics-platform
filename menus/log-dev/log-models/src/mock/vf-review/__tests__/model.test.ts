import { beforeEach, expect, it } from 'vitest';
import { contextCapabilities, emptyGlobal, NO_FEATURES } from '@ap/contracts';
import { ISSUE_CONTRIBUTE, ISSUE_LINK, ITEM_DECIDE, VF_ITEM_UNLINKED } from '../../../endpoints';
import { ATTEMPT_ID, OPINION_ATTEMPT_ID, OPINION_REQUEST_ID, REQUEST_ID, ROUND_ID, requests, rounds, stageLifecycleFixture } from '../../fixtures';
import { stageValidationIssue } from '../../issues';
import { logLifecycleMock, logModelsActionsMock, resetLifecycle } from '../../index';
import { logModelsWriteSamples } from '../../write-samples';
import { claimVfFollowupMock } from '../model';

const target = { roundId: ROUND_ID, requestId: REQUEST_ID, attemptId: ATTEMPT_ID };
const query = (params: Record<string, unknown> = {}, actor: 'admin' | 'viewer' = 'admin') =>
  logLifecycleMock.find(entry => entry.spec.id === 'logLifecycle.vfReviewItems')?.handle({ params: { ...target, ...params }, actor, context: emptyGlobal, equipment: [] });
const action = (name: string) => logModelsActionsMock.find(entry => entry.spec.id === `logLifecycle.${name}`)!;
const sample = (name: string) => logModelsWriteSamples[`logLifecycle.${name}`]!();
const write = (name: string, input: Record<string, unknown>) => action(name).handle({ input, actor: 'admin', scopeId: null });
const invalid = (name: string, input: Record<string, unknown>, path: string, code: string) =>
  expect(() => write(name, input)).toThrow(expect.objectContaining({ fieldErrors: [{ path: [path], code }] }));
beforeEach(resetLifecycle);

it('counts before filters and pagination, with independent selected detail', () => {
  const all = query();
  const filtered = query({ filter: 'pending', exceptions: ['stale', 'hold'], itemId: 'VF-003', limit: 1 });
  expect(all).toMatchObject({ counts: { all: 6, pending: 3, stale: 1, hold: 1, missing: 1 } });
  expect(filtered).toMatchObject({ counts: all.counts, rows: [{ itemId: 'VF-004' }], selected: { itemId: 'VF-003', reviewState: 'hold' }, nextCursor: null });
});

it('pages in ID order and rejects a cursor reused with other filters', () => {
  const first = query({ limit: 1 });
  expect(first.rows).toMatchObject([{ itemId: 'VF-001' }]);
  const second = query({ limit: 1, cursor: first.nextCursor });
  expect(second.rows).toMatchObject([{ itemId: 'VF-002' }]);
  expect(second.nextCursor).toEqual(expect.any(String));
  expect(() => query({ limit: 1, cursor: second.nextCursor, filter: 'pending' })).toThrow('cursor_invalid');
});

it('keeps visibility, no snapshot and capability states distinct', () => {
  expect(query({ attemptId: OPINION_ATTEMPT_ID })).toBeNull();
  expect(query({ requestId: OPINION_REQUEST_ID, attemptId: OPINION_ATTEMPT_ID })).toMatchObject({ verdictRevision: null, rows: [], selected: null });
  expect(query({ itemId: 'unknown' }, 'viewer')).toMatchObject({ canDecide: false, canRequestFollowup: false, selected: null });
});

it('judges item state, binding and expected version in order and saves valid input', () => {
  const input = sample('itemDecide');
  invalid('itemDecide', { ...input, itemId: 'VF-003', claimDigest: '0'.repeat(64), expectedVersion: 4 }, 'itemId', 'item_not_decidable');
  invalid('itemDecide', { ...input, claimDigest: '0'.repeat(64), expectedVersion: 4 }, 'verdictRevision', 'binding_stale');
  invalid('itemDecide', { ...input, expectedVersion: 4 }, 'expectedVersion', 'supersedes_mismatch');
  expect(write('itemDecide', input)).toMatchObject({ version: null, data: { itemId: input.itemId, decisionVersion: 1 } });
  invalid('itemDecide', input, 'expectedVersion', 'supersedes_mismatch');
  expect(write('itemDecide', sample('itemDecide'))).toMatchObject({ data: { decisionVersion: 1 } });
});

it('distinguishes follow-up admissibility, projection and transition errors', () => {
  const input = sample('vfFollowupCreate');
  invalid('vfFollowupCreate', { ...input, requestId: OPINION_REQUEST_ID }, 'verdictRevision', 'proposal_pending');
  invalid('vfFollowupCreate', { ...input, verdictRevision: 'old' }, 'verdictRevision', 'projection_changed');
  const staged = requests.find(request => request.id === input.requestId)!;
  const empty = query({ roundId: staged.roundId, requestId: staged.id, attemptId: staged.attempts[0]?.id });
  const apply = { ...input, kind: 'apply', decisionSetDigest: empty.decisionSetDigest };
  invalid('vfFollowupCreate', { ...apply, decisionSetDigest: '0'.repeat(64) }, 'decisionSetDigest', 'projection_changed');
  invalid('vfFollowupCreate', apply, 'decisionSetDigest', 'no_applicable_decisions');
  expect(write('vfFollowupCreate', input)).toMatchObject({ version: null, data: { state: 'queued' } });
  invalid('vfFollowupCreate', input, 'kind', 'followup_already_open');
  rounds.find(round => round.id === staged.roundId)!.status = 'closed';
  invalid('vfFollowupCreate', { ...input, verdictRevision: 'old' }, 'requestId', 'round_closed');
  const cancel = sample('vfFollowupCancel');
  expect(write('vfFollowupCancel', cancel)).toMatchObject({ version: null, data: { state: 'cancelled' } });
  invalid('vfFollowupCancel', cancel, 'followupId', 'illegal_transition');
});

it('rejects a reused Workspace decision ID before assessing a different item', async () => {
  const { createMockAdapter, getRole, setRole } = await import('@ap/mock-server');
  const label = { ko: 'Round', en: 'Round' };
  const adapter = createMockAdapter({
    endpoints: logLifecycleMock.filter(entry => entry.spec.id === 'logLifecycle.vfReviewItems'),
    actions: [action('itemDecide')], permissions: [ITEM_DECIDE], latency: 0,
    registry: { menus: [{
      id: 'log-model-round', path: '/test/round', label, description: label, pageType: 'management',
      permission: 'platform:view', requiresScope: false, context: contextCapabilities(), features: NO_FEATURES, pageKeys: [],
    }] },
  });
  const previous = getRole();
  setRole('admin');
  try {
    const key = 'e551ee45-fc2d-449b-8000-ff0000000001';
    const input = sample('itemDecide');
    const request = { action: 'logLifecycle.itemDecide', input, context: {}, idempotencyKey: key };
    const saved = await adapter.menuAction!(request);
    expect(saved).toMatchObject({ outcome: 'ok', data: { decisionId: key } });
    expect(await adapter.menuAction!(request)).toMatchObject({ outcome: 'ok', replayed: true });
    setRole('engineer');
    const reused = await adapter.menuAction!({ ...request, input: { ...input, itemId: 'VF-003', claimDigest: '0'.repeat(64), expectedVersion: 4 } });
    expect(reused).toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['idempotencyKey'], code: 'decision_id_reused' }] });
  } finally { setRole(previous); }
});

it('keys follow-up creation on the Workspace command ID, refusing another Actor\'s reuse', () => {
  const key = 'e551ee45-fc2d-449b-8000-ff0000000002';
  const create = (actor: 'admin' | 'engineer', input: Record<string, unknown>) =>
    action('vfFollowupCreate').handle({ input, actor, scopeId: null, idempotencyKey: key });
  const first = sample('vfFollowupCreate');
  const saved = create('admin', first);
  expect(saved).toMatchObject({ data: { state: 'queued', requestId: first.requestId } });
  expect(create('admin', first)).toEqual(saved);
  const other = sample('vfFollowupCreate');
  expect(() => create('engineer', other)).toThrow(expect.objectContaining({ fieldErrors: [{ path: ['idempotencyKey'], code: 'idempotency_key_reuse' }] }));
  expect(() => create('engineer', first)).toThrow(expect.objectContaining({ fieldErrors: [{ path: ['idempotencyKey'], code: 'idempotency_key_reuse' }] }));
  expect(() => create('admin', { ...first, kind: 'apply', decisionSetDigest: '0'.repeat(64) })).toThrow(expect.objectContaining({ fieldErrors: [{ path: ['idempotencyKey'], code: 'idempotency_key_reuse' }] }));
  const staged = requests.find(request => request.id === other.requestId)!;
  expect(query({ roundId: staged.roundId, requestId: staged.id, attemptId: staged.attempts[0]?.id }).followups.open).toBeNull();
});

// #3809 d: the VF item ↔ 사람 등록 항목 link through the mock write engine, as the server answers it.
async function issueLinkAdapter() {
  const { createMockAdapter } = await import('@ap/mock-server');
  const label = { ko: 'Round', en: 'Round' };
  return createMockAdapter({
    endpoints: logLifecycleMock.filter(entry => entry.spec.id === 'logLifecycle.vfReviewItems'),
    actions: [action('vfItemCreateIssue'), action('vfItemLinkIssue')], permissions: [ISSUE_CONTRIBUTE, ISSUE_LINK], latency: 0,
    registry: { menus: [{
      id: 'log-model-round', path: '/test/round', label, description: label, pageType: 'management',
      permission: 'platform:view', requiresScope: false, context: contextCapabilities(), features: NO_FEATURES, pageKeys: [],
    }] },
  });
}
const linkCall = (name: string, input: Record<string, unknown>, expectedVersion = VF_ITEM_UNLINKED) =>
  ({ action: `logLifecycle.${name}`, input, context: {}, idempotencyKey: crypto.randomUUID(), expectedVersion });
const linkedIssueOf = (input: Record<string, unknown>, itemId = input.itemId) => {
  const request = requests.find(row => row.id === input.requestId)!;
  const review = query({ roundId: request.roundId, requestId: request.id, attemptId: request.attempts[0]!.id, itemId });
  return [review.rows.find((row: { itemId: string }) => row.itemId === itemId)?.validationIssueId, review.selected?.validationIssueId];
};

it('creates an issue in the request Round and links it once; a second create or link conflicts with that issue id', async () => {
  const adapter = await issueLinkAdapter();
  const { getRole, setRole } = await import('@ap/mock-server');
  const previous = getRole();
  setRole('admin');
  try {
    const input = sample('vfItemCreateIssue');
    expect(linkedIssueOf(input)).toEqual([null, null]);
    const created = await adapter.menuAction!(linkCall('vfItemCreateIssue', input));
    expect(created).toMatchObject({ outcome: 'ok', data: { issueId: expect.any(String) } });
    const issueId = (created.data as { issueId: string }).issueId;
    expect(created.version).toBe(issueId);
    expect(linkedIssueOf(input)).toEqual([issueId, issueId]);
    const request = requests.find(row => row.id === input.requestId)!;
    const detail = logLifecycleMock.find(entry => entry.spec.id === 'logLifecycle.validationIssueDetail')!
      .handle({ params: { issueId }, actor: 'admin', context: emptyGlobal, equipment: [] });
    // A missing body takes the title, as on the server.
    expect(detail).toMatchObject({ projectId: request.projectId, firstRoundId: request.roundId, title: input.title, body: input.title });

    const other = stageValidationIssue({ projectId: request.projectId, roundId: request.roundId }).issueId;
    for (const again of [linkCall('vfItemCreateIssue', input), linkCall('vfItemLinkIssue', { requestId: input.requestId, itemId: input.itemId, issueId: other })]) {
      expect(await adapter.menuAction!(again)).toMatchObject({ outcome: 'conflict', version: issueId, data: null });
    }
    // A re-send with the version the conflict returned is refused like the server and never re-points the link.
    for (const again of [linkCall('vfItemCreateIssue', input, issueId), linkCall('vfItemLinkIssue', { requestId: input.requestId, itemId: input.itemId, issueId: other }, issueId)]) {
      expect(await adapter.menuAction!(again)).toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['expectedVersion'], code: 'already_linked' }] });
    }
    expect(linkedIssueOf(input)).toEqual([issueId, issueId]);
  } finally { setRole(previous); }
});

it('links an issue of the same project only, and answers an unknown item or another project as not found', async () => {
  const adapter = await issueLinkAdapter();
  const { getRole, setRole } = await import('@ap/mock-server');
  const previous = getRole();
  setRole('admin');
  try {
    const input = sample('vfItemLinkIssue');
    const foreign = stageValidationIssue(stageLifecycleFixture()).issueId;
    expect(await adapter.menuAction!(linkCall('vfItemLinkIssue', { ...input, issueId: foreign }))).toMatchObject({ outcome: 'not_found' });
    expect(await adapter.menuAction!(linkCall('vfItemLinkIssue', { ...input, itemId: 'VF-999' }))).toMatchObject({ outcome: 'not_found' });
    expect(await adapter.menuAction!(linkCall('vfItemCreateIssue', { requestId: input.requestId, itemId: 'VF-999', title: 'x' }))).toMatchObject({ outcome: 'not_found' });
    expect(linkedIssueOf(input)).toEqual([null, null]);
    expect(await adapter.menuAction!(linkCall('vfItemLinkIssue', input))).toMatchObject({ outcome: 'ok', data: { issueId: input.issueId }, version: input.issueId });
    expect(linkedIssueOf(input)).toEqual([input.issueId, input.issueId]);
  } finally { setRole(previous); }
});

it('validates the link commands with the register text rules', () => {
  const create = sample('vfItemCreateIssue');
  expect(action('vfItemCreateIssue').validate!({ ...create, title: '  ' })).toEqual([{ path: ['title'], code: 'required' }]);
  expect(action('vfItemCreateIssue').validate!({ ...create, body: '' })).toEqual([{ path: ['body'], code: 'required' }]);
  // #3809 e: `body: null` is malformed on the server (`body` is an optional string), never read as an absent body.
  expect(action('vfItemCreateIssue').validate!({ ...create, body: null })).toEqual([{ path: ['body'], code: 'malformed' }]);
  expect(action('vfItemCreateIssue').validate!({ ...create, itemId: 'bad id' })).toEqual([{ path: ['itemId'], code: 'malformed' }]);
  expect(action('vfItemLinkIssue').validate!({ ...sample('vfItemLinkIssue'), issueId: 'not-a-uuid' })).toEqual([{ path: ['issueId'], code: 'malformed' }]);
});

// #3809 e: the seeded VF-003 is linked to an issue the mock viewer cannot see, as the server reports it.
it('reports the link state: none, visible, and a seeded hidden link whose id never shows', async () => {
  const review = query({ itemId: 'VF-003' });
  const states = Object.fromEntries(review.rows.map((row: { itemId: string; issueLink: string; validationIssueId: string | null }) => [row.itemId, [row.issueLink, row.validationIssueId]]));
  expect(states).toMatchObject({ 'VF-001': ['none', null], 'VF-002': ['none', null], 'VF-003': ['hidden', null] });
  expect(review.selected).toMatchObject({ itemId: 'VF-003', issueLink: 'hidden', validationIssueId: null });
  const adapter = await issueLinkAdapter();
  const { getRole, setRole } = await import('@ap/mock-server');
  const previous = getRole();
  setRole('admin');
  try {
    // Create or link on a hidden link conflicts with the server's hidden version, and the read keeps saying `hidden`.
    const input = { requestId: REQUEST_ID, itemId: 'VF-003', title: 'x' };
    expect(await adapter.menuAction!(linkCall('vfItemCreateIssue', input))).toMatchObject({ outcome: 'conflict', version: 'linked', data: null });
    const created = await adapter.menuAction!(linkCall('vfItemCreateIssue', { ...input, itemId: 'VF-002' }));
    expect(created).toMatchObject({ outcome: 'ok' });
    expect(query({ itemId: 'VF-002' }).selected).toMatchObject({ issueLink: 'visible', validationIssueId: (created.data as { issueId: string }).issueId });
  } finally { setRole(previous); }
});

it('skips carried applies in mock claims until the worker opts in', () => {
  const review = query();
  const waiting = write('vfFollowupCreate', {
    requestId: REQUEST_ID, kind: 'apply', verdictRevision: review.verdictRevision, decisionSetDigest: review.decisionSetDigest,
  }).data;
  const eligible = write('vfFollowupCreate', sample('vfFollowupCreate')).data;
  expect(query().followups.open).toMatchObject({ followupId: waiting.followupId, attemptNo: 0, waitingReason: 'worker_capability' });
  expect(claimVfFollowupMock({ carriedDecisions: 'true' })).toMatchObject({ status: 200, body: { request: { id: eligible.followupId } } });
  expect(claimVfFollowupMock({})).toEqual({ status: 204, body: null });
  expect(query().followups.open).toMatchObject({ state: 'queued', attemptNo: 0 });
  expect(claimVfFollowupMock({ carriedDecisions: true, extra: 'ignored' })).toMatchObject({
    status: 200,
    body: { attemptNo: 1, request: { id: waiting.followupId, verdictRevision: review.verdictRevision,
      decisions: [{ item_id: 'VF-001', verdict_revision: 'synthetic-v1', snapshot_digest: expect.not.stringMatching(/^a{64}$/u), choice: 'confirm' }],
    } },
  });
});

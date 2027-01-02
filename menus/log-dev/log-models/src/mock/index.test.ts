import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyGlobal, type HierarchyNode, type HierarchyPage } from '@ap/contracts';
import { logModelsActionsMock as logLifecycleActionsMock, logLifecycleMock, PROJECT_ID, ROUND_ID, REQUEST_ID, ATTEMPT_ID, resetLifecycle, fixtureId, setProjectMockSoftwareCatalog } from './index';
import { models, OPINION_ATTEMPT_ID, OPINION_REQUEST_ID, recordMockRoundEvidenceRefs, requests, rounds, rules, setMockSoftwareReaders, stageLifecycleFixture } from './fixtures';
import { stageValidationIssue } from './issues';
import { stageVfSample } from './vf-review/model';
import type { RequestDetail, RuleResult, RoundDetail } from '../endpoints';
import type { PageSort } from '@ap/contracts';

type Params = Record<string, unknown>;
const read = (name: string, params: Params = {}) => logLifecycleMock.find(e => e.spec.id === `logLifecycle.${name}`)?.handle({ params, context: emptyGlobal, equipment: [], actor: 'admin' });
const readAs = (actor: string, name: string, params: Params = {}) => logLifecycleMock.find(e => e.spec.id === `logLifecycle.${name}`)?.handle({ params, context: emptyGlobal, equipment: [], actor: actor as 'admin' });
const write = (name: string, input: Params) => logLifecycleActionsMock.find(a => a.spec.id === `logLifecycle.${name}`)?.handle({ input, actor: 'admin', scopeId: null });
beforeEach(() => {
  resetLifecycle();
  setProjectMockSoftwareCatalog(modelId => modelId === fixtureId(1) ? [{ id: fixtureId(31), versionLabel: '3.2.1' }] : []);
});
describe('synthetic lifecycle screen fixture', () => {
  it('reports both the missing kickoff reason and an unexpected key', () => {
    const create = logLifecycleActionsMock.find(action => action.spec.id === 'logLifecycle.projectCreate');
    expect(create?.validate?.({ kickoff: { toStage: 'alpha' } })).toEqual([
      { path: ['kickoff', 'reason'], code: 'required' },
      { path: ['kickoff'], code: 'unexpected_field' },
    ]);
  });

  it('creates a project at kickoff and opens its first Round at kickoff', () => {
    const { modelId } = stageLifecycleFixture({ withoutProject: true });
    const created = write('projectCreate', { modelId, ownerActorId: 'admin', kind: 'new', kickoff: { reason: '등록 시작' } });
    expect(created).toEqual({ data: { projectId: expect.any(String), version: '2' }, version: null });
    const { projectId } = created?.data as { projectId: string };
    expect(read('projectDetail', { projectId })).toMatchObject({ stage: 'kickoff', version: '2' });
    expect(read('projectEvents', { projectId })).toMatchObject({ rows: [
      { seq: 2, kind: 'stage_changed', before: { stage: 'registered' }, after: { stage: 'kickoff' }, reason: '등록 시작' },
      { seq: 1, kind: 'created', after: { stage: 'registered' } },
    ] });
    const opened = write('roundOpen', { projectId, sampleSet: { files: [], sourceOwner: 'fab-team' } });
    const { roundId } = opened?.data as { roundId: string };
    expect(read('roundDetail', { roundId })).toMatchObject({ stage: 'kickoff', gateAvailability: { targetStage: 'alpha' } });
  });
  it('refuses a stale expected project stage before opening a Round in the mock', () => {
    const { modelId } = stageLifecycleFixture({ withoutProject: true });
    const created = write('projectCreate', { modelId, ownerActorId: 'admin', kind: 'new', kickoff: { reason: 'Registration start' } });
    const { projectId } = created?.data as { projectId: string };
    write('projectSetStage', { id: projectId, toStage: 'alpha', reason: 'Advance to Alpha' });
    const input = {
      projectId,
      sampleSet: { files: [{ fileRef: 'first.log', order: 1, sha256: 'a'.repeat(64) }], sourceOwner: 'fab-team' },
    };
    expect(() => write('roundOpen', { ...input, expectedStage: 'kickoff' })).toThrow(expect.objectContaining({
      fieldErrors: [{ path: ['expectedStage'], code: 'project_stage_changed' }],
    }));
    expect(read('roundWorkspace', { projectId })).toMatchObject({ rounds: [] });
    const { roundId } = write('roundOpen', input)?.data as { roundId: string };
    expect(read('roundDetail', { roundId })).toMatchObject({ stage: 'alpha' });
  });

  it.each(['kickoff', 'alpha', 'beta'])('refuses a move to %s while the current stage has an open Round', toStage => {
    const { modelId } = stageLifecycleFixture({ withoutProject: true });
    const { projectId } = write('projectCreate', { modelId, ownerActorId: 'admin', kind: 'new' })?.data as { projectId: string };
    for (const stage of ['kickoff', 'alpha', 'beta']) {
      if (stage === toStage) break;
      write('projectSetStage', { id: projectId, toStage: stage, reason: 'advance' });
    }
    write('roundOpen', { projectId, sampleSet: { files: [], sourceOwner: 'fab-team' } });
    expect(() => write('projectSetStage', { id: projectId, toStage, reason: 'advance' })).toThrow(expect.objectContaining({
      fieldErrors: [{ path: ['toStage'], code: 'open_round_exists' }],
    }));
    expect(write('projectSetStage', { id: projectId, toStage: 'cancelled', reason: 'stop' })).toBeDefined();
  });

  it('reports the open Round for a forward move with no reason', () => {
    const { modelId } = stageLifecycleFixture({ withoutProject: true });
    const { projectId } = write('projectCreate', { modelId, ownerActorId: 'admin', kind: 'new' })?.data as { projectId: string };
    write('roundOpen', { projectId, sampleSet: { files: [], sourceOwner: 'fab-team' } });
    const input = { id: projectId, toStage: 'kickoff' };
    const setStage = logLifecycleActionsMock.find(action => action.spec.id === 'logLifecycle.projectSetStage');
    expect(setStage?.validate?.(input)).toEqual([]);
    expect(() => write('projectSetStage', input)).toThrow(expect.objectContaining({
      fieldErrors: [{ path: ['toStage'], code: 'open_round_exists' }],
    }));
    expect(setStage?.validate?.({ ...input, toStage: 'cancelled' })).toEqual([{ path: ['reason'], code: 'required' }]);
  });

  it('restores kickoff when reopening a cancelled project whose Round is still open', () => {
    const { modelId } = stageLifecycleFixture({ withoutProject: true });
    const { projectId } = write('projectCreate', { modelId, ownerActorId: 'admin', kind: 'new', kickoff: { reason: 'start' } })?.data as { projectId: string };
    const { roundId } = write('roundOpen', { projectId, sampleSet: { files: [], sourceOwner: 'fab-team' } })?.data as { roundId: string };
    write('projectSetStage', { id: projectId, toStage: 'cancelled', reason: 'stop' });
    write('projectReopen', { id: projectId, reason: 'resume' });
    expect(read('projectDetail', { projectId })).toMatchObject({ stage: 'kickoff', openRound: { id: roundId } });
  });

  it('matches the VF review pending count and validation window in the workspace', () => {
    const review = read('vfReviewItems', { roundId: ROUND_ID, requestId: REQUEST_ID, attemptId: ATTEMPT_ID });
    expect(review).toMatchObject({ counts: { pending: 3 } });
    const request = requests.find(q => q.id === OPINION_REQUEST_ID)!;
    const attempt = request.attempts.find(a => a.id === OPINION_ATTEMPT_ID)!;
    expect(read('roundWorkspace', { projectId: PROJECT_ID })).toMatchObject({
      rounds: expect.arrayContaining([expect.objectContaining({
        id: ROUND_ID, vfSnapshot: expect.objectContaining({ pendingCount: 3 }),
        latestRequestCreatedAt: request.createdAt,
        latestAttempt: expect.objectContaining({ startedAt: attempt.startedAt, endedAt: attempt.endedAt }),
      })]),
    });
  });
  it('locates the first matching FAIL line from the file result submission when another attempt started later', () => {
    const round = rounds.find(row => row.id === ROUND_ID)!;
    const attachmentId = fixtureId(996);
    const fileRef = `${attachmentId}#received.gz`;
    const hash = 'a'.repeat(64);
    round.receivedEntries = [{ attachmentId, entryName: 'received.gz', contentSha256: hash, order: 1, byteCount: 80, lineCount: 8 }];
    const submittedRequest = requests.find(row => row.id === REQUEST_ID)!;
    const submitted = submittedRequest.attempts[0]!;
    submitted.endedAt = '2026-11-07T00:45:00Z';
    submittedRequest.endedAt = submitted.endedAt;
    submitted.verdict = 'fail';
    const later = requests.find(row => row.id === OPINION_REQUEST_ID)!;
    later.attempts[0]!.startedAt = later.createdAt;
    const rule = rules[0]!;
    const ref = { fileRef, fileSha256: hash, hasExcerpt: false };
    rules.splice(0, rules.length,
      { ...rule, ruleId: 'a', result: 'FAIL', evidence: [{ ...ref, line: 4 }, { ...ref, line: 3 }, { ...ref, line: 1, fileSha256: 'b'.repeat(64) }] },
      { ...rule, ruleId: 'b', result: 'PASS', evidence: [{ ...ref, line: 2 }] },
    );
    expect(read('roundWorkspace', { projectId: PROJECT_ID })).toMatchObject({
      rounds: expect.arrayContaining([expect.objectContaining({
        id: ROUND_ID, latestAttempt: expect.objectContaining({ id: OPINION_ATTEMPT_ID }),
        roundLogFiles: expect.objectContaining({ rows: [expect.objectContaining({ fileRef, result: 'fail', firstFailure: { ruleId: 'a', line: 3 } })] }),
      })]),
    });
  });
  it('serves the assembled hierarchy with four levels, two paths, unassigned models and paging', () => {
    const children = (parentId: string | null, extra: Params = {}) => read('hierarchy', { op: 'children', parentId, ...extra }) as HierarchyPage;
    const vendor = `v/${fixtureId(11)}`;
    const processes = children(vendor).nodes;
    expect(processes).toHaveLength(3);
    expect(processes.find(n => n.id === `${vendor}/p/none`)?.label).toBe('미분류');
    expect(read('projectDetail', { projectId: PROJECT_ID })).toMatchObject({ softwareLabel: '3.2.1' });
    const p = children(vendor, { limit: 1 });
    expect(children(vendor, { limit: 1, cursor: p.nextCursor }).nodes[0]?.id).not.toBe(p.nodes[0]?.id);
    const model = children(`${vendor}/p/${fixtureId(21)}`).nodes[0]!;
    expect(model.target).toEqual({ menuId: 'log-model-project', params: { projectId: PROJECT_ID }, page: { node: model.id } });
    expect(children(`${vendor}/p/${fixtureId(23)}`).nodes[0]?.id).not.toBe(model.id);
    const sw = children(model.id).nodes[0]!;
    expect(sw).toMatchObject({ kind: 'software', hasChildren: false, target: { ...model.target, page: { node: sw.id } } });
    expect((read('hierarchy', { op: 'ancestors', nodeId: sw.id }) as HierarchyNode[]).map(n => n.id)).toEqual([vendor, model.parentId, model.id]);
    expect(children(`${vendor}/p/none`).nodes[0]).toMatchObject({ label: '연마 모델', target: { menuId: 'log-models', page: { vendorId: fixtureId(11), processId: 'none', modelId: fixtureId(3) } } });
    expect((read('hierarchy', { op: 'search', query: '식각' }) as HierarchyPage).nodes.filter(n => n.kind === 'model')).toHaveLength(2);
    expect(read('hierarchy', { op: 'ancestors', nodeId: 'missing' })).toEqual({ failure: 'deleted' });
  });
  it('pages and filters rule results without exposing excerpt bodies', () => {
    const data = read('ruleResults', { attemptId: ATTEMPT_ID, results: ['ERROR'], pageSize: 1, sorting: [{ id: 'ruleId', desc: false }] satisfies PageSort[] });
    expect(data).toMatchObject({ total: 1, rows: [{ ruleId: 'TIME-001', hasExcerpt: true }] });
    expect(JSON.stringify(data)).not.toContain('SYNTHETIC FIXTURE');
  });
  it('derives evidence states from the manifest, the stored excerpts and the Source owner right', () => {
    type Row = { evidenceIndex: number; excerptState: string; sourceState: string };
    const rows = (n: number, actor = 'admin') => (readAs(actor, 'evidenceStates', { ruleResultId: fixtureId(501 + n) }) as { rows: Row[] }).rows.map(r => [r.evidenceIndex, r.excerptState, r.sourceState]);
    // Same pinned hash as the Round manifest → not_checked; a stored excerpt → not_loaded; no submitted excerpt → not_submitted.
    expect(rows(0)).toEqual([[0, 'not_loaded', 'not_checked'], [1, 'not_submitted', 'not_checked']]);
    // A different pinned hash for the manifest file → hash_mismatch; an erased excerpt → unknown (no provenance).
    expect(rows(1)).toEqual([[0, 'unknown', 'hash_mismatch']]);
    expect(rows(2)).toEqual([[0, 'not_loaded', 'not_checked']]);
    // Without the right for the Round's Source owner every rule of that Round reads no_permission (not_submitted stays).
    expect([0, 1, 2].map(n => rows(n, 'viewer'))).toEqual([[[0, 'no_permission', 'no_permission'], [1, 'not_submitted', 'no_permission']], [[0, 'no_permission', 'no_permission']], [[0, 'no_permission', 'no_permission']]]);
    expect(read('evidenceStates', { ruleResultId: fixtureId(999) })).toBeNull();
    expect(JSON.stringify(rows(0))).not.toContain('SYNTHETIC FIXTURE');
  });
  it('serves an excerpt body only from the same fixture: stored, erased, not submitted, no right', () => {
    expect(read('excerpt', { ruleResultId: fixtureId(501), evidenceIndex: 0 })).toMatchObject({ deleted: false, excerpt: 'SYNTHETIC FIXTURE · 이벤트 형식 해석 실패' });
    expect(read('excerpt', { ruleResultId: fixtureId(502), evidenceIndex: 0 })).toMatchObject({ deleted: true, excerpt: null });
    expect(read('excerpt', { ruleResultId: fixtureId(501), evidenceIndex: 1 })).toBeNull();
    expect(readAs('viewer', 'excerpt', { ruleResultId: fixtureId(501), evidenceIndex: 0 })).toBeNull();
  });
  it('records a human rejection independently from the machine verdict', () => {
    const saved = write('gateDecide', { roundId: ROUND_ID, targetStage: 'beta', decision: 'rejected', reason: '필수 규칙 재확인' });
    expect(saved?.version).toBe('2');
    expect(read('projectDetail', { projectId: PROJECT_ID })).toMatchObject({ stage: 'alpha', gate: { latest: { decision: 'rejected' } } });
    expect(read('requestDetail', { requestId: REQUEST_ID })).toMatchObject({ latestVerdict: 'incomplete' });
  });
  it('shows the same Round validation and recorded Gate decision in both reads', () => {
    const expectSummary = (validation: string, gateDecision: string | null) => {
      const summary = { id: ROUND_ID, validation, gateDecision };
      const params = { projectId: PROJECT_ID };
      expect(read('rounds', params)).toMatchObject({ rows: expect.arrayContaining([expect.objectContaining(summary)]) });
      expect(read('roundWorkspace', params)).toMatchObject({ rounds: expect.arrayContaining([expect.objectContaining(summary)]) });
    };

    expectSummary('fail', null);
    const queued = write('requestCreate', { roundId: ROUND_ID, priority: 2 });
    expect(queued).toMatchObject({ data: { requestId: expect.any(String) } });
    expectSummary('queued', null);
    const request = requests.find(q => q.id === queued?.data.requestId)!;
    request.state = 'claimed';
    expectSummary('claimed', null);

    expect(write('gateDecide', { roundId: ROUND_ID, targetStage: 'beta', decision: 'rejected', reason: '필수 규칙 재확인' }))
      .toMatchObject({ data: { gateDecisionId: expect.any(String) } });
    expectSummary('claimed', 'rejected');

    // A newer request finished earlier than the fixture's successful attempt.
    request.state = 'succeeded';
    const original = requests.find(q => q.id === REQUEST_ID)!.attempts[0]!;
    request.attempts = [{ ...original, id: fixtureId(950), verdict: 'pass', endedAt: '2020-01-01T00:00:00Z' }];
    request.latestVerdict = 'pass';
    expectSummary('fail', 'rejected');
  });

  it('cancels without a reason and restores a queued request at its old position', () => {
    const { data: { requestId: id } } = write('requestCreate', { roundId: ROUND_ID, priority: 2, engineProfileRef: 'Validator (synthetic)' })!;
    const detail = read('requestDetail', { requestId: id }) as RequestDetail;
    const cancel = logLifecycleActionsMock.find(a => a.spec.id === 'logLifecycle.requestCancel')!;
    const restore = logLifecycleActionsMock.find(a => a.spec.id === 'logLifecycle.requestRestore')!;
    expect(cancel.validate?.({ id })).toEqual([]);
    expect(cancel.validate?.({ id, reason: '  ' })).toEqual([{ path: ['reason'], code: 'required' }]);
    expect(write('requestCancel', { id })).toMatchObject({ data: { requestId: id, version: '2' }, version: '2' });
    expect(restore.version?.({ input: { id }, actor: 'admin', scopeId: null })).toBe('2');
    expect(read('requestDetail', { requestId: id })).toMatchObject({ state: 'cancelled', cancelReason: null });
    expect(write('requestRestore', { id })).toMatchObject({ data: { requestId: id, version: '3' }, version: '3' });
    expect(read('requestDetail', { requestId: id })).toMatchObject({ state: 'queued', cancelReason: null, endedAt: null, createdAt: detail.createdAt, priority: 2, engineProfileRef: 'Validator (synthetic)' });
  });

  it('requires a reason for a claimed mock cancellation and refuses its restore', () => {
    const { data: { requestId: id } } = write('requestCreate', { roundId: ROUND_ID, priority: 1 })!;
    requests.find(request => request.id === id)!.state = 'claimed';
    expect(() => write('requestCancel', { id })).toThrow(expect.objectContaining({
      fieldErrors: [{ path: ['reason'], code: 'required' }],
    }));
    write('requestCancel', { id, reason: 'stop' });
    expect(() => write('requestRestore', { id })).toThrow(expect.objectContaining({
      fieldErrors: [{ path: ['id'], code: 'illegal_transition' }],
    }));
    expect(read('requestDetail', { requestId: id })).toMatchObject({ state: 'cancelled', cancelReason: 'stop' });
  });

  it('registers and cancels a queued request while preserving its reason', () => {
    const saved = write('requestCreate', { roundId: ROUND_ID, priority: 1, immediate: false });
    const id = saved?.data.requestId;
    expect(read('requestDetail', { requestId: id })).toMatchObject({ state: 'queued', attempts: [], roundId: ROUND_ID });
    write('requestCancel', { id, reason: '샘플 교체' });
    expect(read('requestDetail', { requestId: id })).toMatchObject({ state: 'cancelled', cancelReason: '샘플 교체', version: '2' });
  });
});


it('keeps the real Gate basis identities when a new queued request has no attempt', () => {
  const before = read('roundDetail', { roundId: ROUND_ID }) as RoundDetail;
  const created = write('requestCreate', { roundId: ROUND_ID, priority: 1, immediate: false });
  const after = read('roundDetail', { roundId: ROUND_ID }) as RoundDetail;
  expect(after.gateAvailability.basis).toMatchObject({
    version: 1,
    decisiveAttemptId: fixtureId(1778401),
    decisiveVerdict: 'fail',
    attempts: [
      { attemptId: ATTEMPT_ID, requestId: REQUEST_ID, attemptNo: 1, verdict: 'incomplete', ruleSetRevision: 'synthetic-v1', inputManifestDigest: 'a'.repeat(64), endedAt: '2026-11-07T00:30:00Z' },
      { attemptId: fixtureId(1778401), requestId: fixtureId(1778301), verdict: 'fail' },
    ],
    evidenceLinks: [],
  });
  expect(after.gateAvailability.basis).toEqual(before.gateAvailability.basis);
  const basis = after.gateAvailability.basis as { decisiveAttemptId: string; attempts: { attemptId: string; requestId: string }[] };
  const reference = basis.attempts.find(a => a.attemptId === basis.decisiveAttemptId)!;
  const detail = read('requestDetail', { requestId: reference.requestId }) as RequestDetail;
  expect(detail.attempts.find(a => a.id === reference.attemptId)).toMatchObject({ outcome: 'succeeded', counts: { FAIL: 1 }, ruleCount: 5 });
  const failing = read('ruleResults', { attemptId: reference.attemptId, results: ['FAIL'], page: 0, pageSize: 25 }) as { rows: RuleResult[]; total: number };
  expect(failing).toMatchObject({ total: 1, rows: [{ ruleId: 'RULE-005', result: 'FAIL' }] });
  expect(read('requestDetail', { requestId: created?.data.requestId })).toMatchObject({ state: 'queued', attempts: [] });
});

describe('minor mock parity (#2056)', () => {
  it('filters active models and sorts before paging', () => {
    models[0]!.active = false; models[1]!.active = true;
    const all = read('models', { pageSize: 200 }) as { rows: { code: string; active: boolean }[] };
    expect(all.rows.length).toBeGreaterThan(1);
    expect(read('models', { filters: [{ id: 'active', op: 'in', value: ['false'] }], pageSize: 200 })).toMatchObject({ rows: all.rows.filter(m => m.active === false) });
    const sorted = [...all.rows].sort((a, b) => a.code.localeCompare(b.code));
    expect(read('models', { sorting: [{ id: 'code', desc: false }], pageSize: 1 })).toMatchObject({ rows: sorted.slice(0, 1) });
  });
  it('applies both request time boundaries using instants', () => {
    const all = read('requests', { pageSize: 200 }) as { rows: { createdAt: string }[] };
    expect(all.rows.length).toBeGreaterThan(0);
    expect(read('requests', { from: '2099-01-01T00:00:00Z' })).toMatchObject({ rows: [], total: 0 });
    expect(read('requests', { to: all.rows[0]!.createdAt })).toMatchObject({ rows: all.rows.filter(r => Date.parse(r.createdAt) < Date.parse(all.rows[0]!.createdAt)) });
  });
});

describe('unclaimed execution profiles (#3524)', () => {
  const unclaimed = () => (read('queueStatus') as { unclaimedProfiles: string[] }).unclaimedProfiles;
  it('lists a staged waiting profile that no request has started and nothing in the default fixture', () => {
    expect(unclaimed()).toEqual([]);
    stageLifecycleFixture({ unclaimedProfile: 'VF missing worker' });
    expect(unclaimed()).toEqual(['VF missing worker']);
  });
  it('does not list a profile whose request has been started, nor a finished request', () => {
    const staged = stageLifecycleFixture({ unclaimedProfile: 'VF started' });
    const started = requests.find(r => r.id === staged.requestId)!;
    started.attempts = structuredClone(requests[0]!.attempts);
    expect(unclaimed()).toEqual([]);
    started.attempts = [];
    started.state = 'succeeded';
    expect(unclaimed()).toEqual([]);
  });
});
describe('synthetic attempt diagnostics (#1815 B2)', () => {
  it('preserves shape and locations after erasure and hides titles for a Source-denied reader', () => {
    const list = read('diagnostics', { attemptId: ATTEMPT_ID }) as { rows: { producer: string; itemKey: string; bodyState: string; title: string | null }[] };
    expect(list.rows).toHaveLength(4);
    for (const row of list.rows.filter(r => r.bodyState !== 'live')) {
      expect(row.title).toBeNull();
      expect(read('diagnosticItem', { attemptId: ATTEMPT_ID, producer: row.producer, itemKey: row.itemKey })).toMatchObject({ item: { title: null, explanation: null, evidenceRefs: [{ line: 184 }], tables: [{ totalRows: 3, rows: [] }] } });
    }
    expect(readAs('viewer', 'diagnostics', { attemptId: ATTEMPT_ID })).toMatchObject({ access: 'no_permission', rows: list.rows.map(r => ({ producer: r.producer, itemKey: r.itemKey, title: null })) });
    expect(readAs('viewer', 'diagnosticItem', { attemptId: ATTEMPT_ID, producer: 'synthetic-validator', itemKey: 'synthetic-timing' })).toBeNull();
  });
  it('filters by ruleResultId, supplies 16 columns and never substitutes an unknown item', () => {
    expect(read('diagnostics', { attemptId: ATTEMPT_ID, ruleResultId: fixtureId(501) })).toMatchObject({ total: 1, rows: [{ itemKey: 'synthetic-timing' }] });
    expect(read('diagnostics', { attemptId: ATTEMPT_ID, ruleResultId: fixtureId(999) })).toMatchObject({ total: 0, rows: [] });
    const detail = read('diagnosticItem', { attemptId: ATTEMPT_ID, producer: 'synthetic-validator', itemKey: 'synthetic-long' }) as { item: { tables: { columns: unknown[] }[] } };
    expect(detail.item.tables[0]!.columns).toHaveLength(16);
    expect(read('diagnosticItem', { attemptId: ATTEMPT_ID, producer: 'synthetic-validator', itemKey: 'unknown' })).toBeNull();
    expect(read('diagnostics', { attemptId: fixtureId(999) })).toBeNull();
  });
});

describe('actor names from the one mock people list (3763i Q38)', () => {
  it('names the acting role, a picked owner and the fixture developer as the people list does, never by a bare id', () => {
    write('gateDecide', { roundId: ROUND_ID, targetStage: 'beta', decision: 'rejected', reason: '필수 규칙 재확인' });
    expect((read('roundDetail', { roundId: ROUND_ID }) as RoundDetail).gateDecisions.at(-1)?.decidedBy).toEqual({ id: 'admin', displayName: '오세진' });
    const history = read('projectEvents', { projectId: PROJECT_ID }) as { rows: { actor: { id: string; displayName: string } }[] };
    expect(history.rows[0]?.actor).toEqual({ id: 'admin', displayName: '오세진' });
    expect(history.rows.at(-1)?.actor).toEqual({ id: fixtureId(41), displayName: '김개발' });
    const request = write('requestCreate', { roundId: ROUND_ID, priority: 1, immediate: false });
    expect((read('requestDetail', { requestId: request?.data.requestId }) as RequestDetail).requestedBy).toEqual({ id: 'admin', displayName: '오세진' });
    write('projectUpdate', { id: PROJECT_ID, ownerActorId: 'u-kangminseo' });
    expect(read('projectDetail', { projectId: PROJECT_ID })).toMatchObject({ owner: { id: 'u-kangminseo', displayName: '강민서' } });
  });
});

describe('models projectActivity sorting (#4133)', () => {
  // The dates below are later than every write of a test, whatever day it runs.
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-01T00:00:00.000Z') }); });
  afterEach(() => { vi.useRealTimers(); });

  const listByActivity = (ids: string[], actor = 'admin', extra: Params = {}) =>
    readAs(actor, 'models', {
      page: 0, pageSize: 10, includeClosedProjects: false,
      filters: [{ id: 'id', op: 'in', value: ids }],
      sorting: [{ id: 'projectActivity', desc: true }],
      ...extra,
    }) as { rows: { id: string; code: string }[]; total: number };

  it('orders open projects by recent write activity, ignoring model updatedAt, and breaks ties by code then id', () => {
    const mA = stageLifecycleFixture({ withoutProject: true });
    const mB = stageLifecycleFixture({ withoutProject: true });
    const mC = stageLifecycleFixture({ withoutProject: true });
    const mNone = stageLifecycleFixture({ withoutProject: true });
    models.find(m => m.id === mA.modelId)!.code = 'ACT-A';
    models.find(m => m.id === mB.modelId)!.code = 'ACT-B';
    models.find(m => m.id === mC.modelId)!.code = 'ACT-C';
    models.find(m => m.id === mNone.modelId)!.code = 'ACT-0';

    const pA = (write('projectCreate', { modelId: mA.modelId, ownerActorId: 'admin', kind: 'new' })?.data as { projectId: string }).projectId;
    const pB = (write('projectCreate', { modelId: mB.modelId, ownerActorId: 'admin', kind: 'new' })?.data as { projectId: string }).projectId;
    const pC = (write('projectCreate', { modelId: mC.modelId, ownerActorId: 'admin', kind: 'new' })?.data as { projectId: string }).projectId;

    // Make A's model.updatedAt far in the future; projectActivity must not use it.
    models.find(m => m.id === mA.modelId)!.updatedAt = '2099-01-01T00:00:00.000Z';

    // Open a round on A with a future timestamp, and set a later request on C.
    const rA = (write('roundOpen', { projectId: pA, sampleSet: { files: [{ fileRef: 'a.log', order: 1, sha256: 'a'.repeat(64) }], sourceOwner: 'fab' } })?.data as { roundId: string }).roundId;
    const rC = (write('roundOpen', { projectId: pC, sampleSet: { files: [{ fileRef: 'c.log', order: 1, sha256: 'a'.repeat(64) }], sourceOwner: 'fab' } })?.data as { roundId: string }).roundId;
    rounds.find(r => r.id === rA)!.createdAt = '2027-01-02T00:00:00.000Z';
    rounds.find(r => r.id === rC)!.createdAt = '2027-01-01T00:00:00.000Z';
    const qC = (write('requestCreate', { roundId: rC, priority: 1, immediate: false })?.data as { requestId: string }).requestId;
    requests.find(q => q.id === qC)!.createdAt = '2027-01-03T00:00:00.000Z';

    // Order before paging: C (Jan 3), A (Jan 2), B (creation time), None (no project -> last).
    const ids = [mA.modelId, mB.modelId, mC.modelId, mNone.modelId];
    const page0 = listByActivity(ids, 'admin', { page: 0, pageSize: 2 });
    const page1 = listByActivity(ids, 'admin', { page: 1, pageSize: 2 });
    expect(page0.total).toBe(4);
    expect(page0.rows.map(r => r.code)).toEqual(['ACT-C', 'ACT-A']);
    expect(page1.rows.map(r => r.code)).toEqual(['ACT-B', 'ACT-0']);

    // Force an exact tie between A and C -> tie-breaker orders by model code (ACT-A before ACT-C).
    requests.find(q => q.id === qC)!.createdAt = '2027-01-02T00:00:00.000Z';
    expect(listByActivity([mA.modelId, mC.modelId]).rows.map(r => r.code)).toEqual(['ACT-A', 'ACT-C']);
    expect(pB).toBeTruthy();
  });

  it('excludes activity on rounds hidden from the viewer when sorting by projectActivity', () => {
    const hidden = stageLifecycleFixture({ roundOwnerReaders: ['admin'] });
    const visible = stageLifecycleFixture();
    models.find(m => m.id === hidden.modelId)!.code = 'VIS-A';
    models.find(m => m.id === visible.modelId)!.code = 'VIS-B';
    rounds.find(r => r.id === hidden.roundId)!.createdAt = '2027-02-02T00:00:00.000Z';
    requests.find(q => q.id === hidden.requestId)!.createdAt = '2027-02-02T00:00:00.000Z';
    rounds.find(r => r.id === visible.roundId)!.createdAt = '2027-02-01T00:00:00.000Z';
    requests.find(q => q.id === visible.requestId)!.createdAt = '2027-02-01T00:00:00.000Z';

    const ids = [hidden.modelId, visible.modelId];
    expect(listByActivity(ids, 'admin').rows.map(r => r.code)).toEqual(['VIS-A', 'VIS-B']);
    expect(listByActivity(ids, 'viewer').rows.map(r => r.code)).toEqual(['VIS-B', 'VIS-A']);
  });

  it('C2: excludes rejected Gate on a hidden Round from both mock history and projectActivity for restricted viewers', () => {
    const hidden = stageLifecycleFixture({ roundOwnerReaders: ['admin'] });
    const visible = stageLifecycleFixture();
    models.find(m => m.id === hidden.modelId)!.code = 'GATE-HID';
    models.find(m => m.id === visible.modelId)!.code = 'GATE-VIS';
    // Put visible strictly ahead of hidden before the hidden-Round rejected Gate.
    rounds.find(r => r.id === hidden.roundId)!.createdAt = '2026-12-01T00:00:00.000Z';
    requests.find(q => q.id === hidden.requestId)!.createdAt = '2026-12-01T00:00:00.000Z';
    rounds.find(r => r.id === visible.roundId)!.createdAt = '2026-12-02T00:00:00.000Z';
    requests.find(q => q.id === visible.requestId)!.createdAt = '2026-12-02T00:00:00.000Z';

    const ids = [hidden.modelId, visible.modelId];
    expect(listByActivity(ids, 'admin').rows.map(r => r.code)).toEqual(['GATE-VIS', 'GATE-HID']);
    expect(listByActivity(ids, 'viewer').rows.map(r => r.code)).toEqual(['GATE-VIS', 'GATE-HID']);

    vi.setSystemTime(new Date('2026-12-20T00:00:00.000Z'));
    write('gateDecide', { roundId: hidden.roundId, targetStage: 'beta', decision: 'rejected', reason: '숨김 차수 거절' });

    const adminEvents = readAs('admin', 'projectEvents', { projectId: hidden.projectId, page: 0, pageSize: 20 }) as { rows: { kind: string }[] };
    const viewerEvents = readAs('viewer', 'projectEvents', { projectId: hidden.projectId, page: 0, pageSize: 20 }) as { rows: { kind: string }[] };
    expect(adminEvents.rows.some(e => e.kind === 'gate_decided')).toBe(true);
    expect(viewerEvents.rows.some(e => e.kind === 'gate_decided')).toBe(false);
    expect(listByActivity(ids, 'admin').rows.map(r => r.code)).toEqual(['GATE-HID', 'GATE-VIS']);
    expect(listByActivity(ids, 'viewer').rows.map(r => r.code)).toEqual(['GATE-VIS', 'GATE-HID']);
  });

  it('C2: treats unchanged projectUpdate as a no-op without promoting projectActivity', () => {
    const target = stageLifecycleFixture();
    const ahead = stageLifecycleFixture();
    models.find(m => m.id === target.modelId)!.code = 'NOOP-A';
    models.find(m => m.id === ahead.modelId)!.code = 'NOOP-B';
    rounds.find(r => r.id === target.roundId)!.createdAt = '2026-12-01T00:00:00.000Z';
    requests.find(q => q.id === target.requestId)!.createdAt = '2026-12-01T00:00:00.000Z';
    rounds.find(r => r.id === ahead.roundId)!.createdAt = '2026-12-02T00:00:00.000Z';
    requests.find(q => q.id === ahead.requestId)!.createdAt = '2026-12-02T00:00:00.000Z';

    const beforeDetail = read('projectDetail', { projectId: target.projectId }) as { version: string; owner: { id: string }; targetDate: string | null; softwareId: string | null };
    const beforeEvents = read('projectEvents', { projectId: target.projectId, page: 0, pageSize: 50 }) as { total: number };
    const ids = [target.modelId, ahead.modelId];
    expect(listByActivity(ids, 'admin').rows.map(r => r.code)).toEqual(['NOOP-B', 'NOOP-A']);

    const res = write('projectUpdate', {
      id: target.projectId,
      ownerActorId: beforeDetail.owner.id,
      targetDate: beforeDetail.targetDate,
      softwareId: beforeDetail.softwareId,
    });
    expect(res?.version).toBe(beforeDetail.version);
    expect((read('projectEvents', { projectId: target.projectId, page: 0, pageSize: 50 }) as { total: number }).total).toBe(beforeEvents.total);
    expect(listByActivity(ids, 'admin').rows.map(r => r.code)).toEqual(['NOOP-B', 'NOOP-A']);
  });

  it('C2: records VF issue-link instants and promotes projectActivity only when the linked issue is visible', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-12-10T00:00:00.000Z'));
      const sample = stageVfSample('itemDecide') as { requestId: string; itemId: string };
      const req = requests.find(q => q.id === sample.requestId)!;
      const ahead = stageLifecycleFixture();
      models.find(m => m.id === req.modelId)!.code = 'VFLINK-A';
      models.find(m => m.id === ahead.modelId)!.code = 'VFLINK-B';

      const visibleIssue = stageValidationIssue({ projectId: req.projectId, roundId: req.roundId });
      vi.advanceTimersByTime(5_000);
      write('projectUpdate', { id: ahead.projectId, targetDate: '2026-12-31' });

      const ids = [req.modelId, ahead.modelId];
      expect(listByActivity(ids, 'admin').rows.map(r => r.code)).toEqual(['VFLINK-B', 'VFLINK-A']);

      vi.advanceTimersByTime(5_000);
      write('vfItemLinkIssue', { requestId: sample.requestId, itemId: sample.itemId, issueId: visibleIssue.issueId });
      expect(listByActivity(ids, 'admin').rows.map(r => r.code)).toEqual(['VFLINK-A', 'VFLINK-B']);
      expect(listByActivity(ids, 'viewer').rows.map(r => r.code)).toEqual(['VFLINK-A', 'VFLINK-B']);

      // Now stage a hidden Round (via restricted software) on the same project and a hidden issue on that Round.
      const secretSwId = fixtureId(413301);
      setProjectMockSoftwareCatalog(modelId => modelId === req.modelId ? [{ id: secretSwId, versionLabel: 'secret-1.0' }] : []);
      setMockSoftwareReaders(secretSwId, ['admin']);
      const hiddenRoundId = crypto.randomUUID();
      rounds.push({
        ...structuredClone(rounds.find(r => r.id === req.roundId)!),
        id: hiddenRoundId,
        seq: 2,
        ownerModelId: req.modelId,
        ownerSoftwareId: secretSwId,
        createdAt: '2026-12-01T00:00:00.000Z',
        gateDecisions: [],
      });
      const hiddenIssue = stageValidationIssue({ projectId: req.projectId, roundId: hiddenRoundId });

      // Put `ahead` back at #1 before linking VF-005 to the hidden issue.
      vi.advanceTimersByTime(5_000);
      write('projectUpdate', { id: ahead.projectId, targetDate: '2027-01-15' });
      expect(listByActivity(ids, 'admin').rows.map(r => r.code)).toEqual(['VFLINK-B', 'VFLINK-A']);
      expect(listByActivity(ids, 'viewer').rows.map(r => r.code)).toEqual(['VFLINK-B', 'VFLINK-A']);

      vi.advanceTimersByTime(5_000);
      write('vfItemLinkIssue', { requestId: sample.requestId, itemId: 'VF-005', issueId: hiddenIssue.issueId });

      // Admin sees the hidden issue link and VFLINK-A promoted; viewer sees issueLink='hidden' and VFLINK-B still #1.
      const adminReview = readAs('admin', 'vfReviewItems', { roundId: req.roundId, requestId: req.id, attemptId: req.attempts[0]!.id }) as { rows: { itemId: string; issueLink: string; validationIssueId: string | null }[] };
      const viewerReview = readAs('viewer', 'vfReviewItems', { roundId: req.roundId, requestId: req.id, attemptId: req.attempts[0]!.id }) as { rows: { itemId: string; issueLink: string; validationIssueId: string | null }[] };
      expect(adminReview.rows.find(r => r.itemId === 'VF-005')).toMatchObject({ issueLink: 'visible', validationIssueId: hiddenIssue.issueId });
      expect(viewerReview.rows.find(r => r.itemId === 'VF-005')).toMatchObject({ issueLink: 'hidden', validationIssueId: null });
      expect(listByActivity(ids, 'admin').rows.map(r => r.code)).toEqual(['VFLINK-A', 'VFLINK-B']);
      expect(listByActivity(ids, 'viewer').rows.map(r => r.code)).toEqual(['VFLINK-B', 'VFLINK-A']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('C2: preserves restricted software provenance on projectUpdate and records Round handoff instants', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-12-10T00:00:00.000Z'));
      const target = stageLifecycleFixture({ noOpenRound: true });
      const ahead = stageLifecycleFixture({ noOpenRound: true });
      models.find(m => m.id === target.modelId)!.code = 'SWPROV-A';
      models.find(m => m.id === ahead.modelId)!.code = 'SWPROV-B';
      const restrictedSw = fixtureId(413302);
      setProjectMockSoftwareCatalog(modelId => modelId === target.modelId ? [{ id: restrictedSw, versionLabel: 'sec-2.0' }] : []);
      setMockSoftwareReaders(restrictedSw, ['admin']);

      // Put `ahead` strictly above `target` for both actors.
      vi.advanceTimersByTime(5_000);
      write('projectUpdate', { id: ahead.projectId, targetDate: '2026-12-31' });
      const ids = [target.modelId, ahead.modelId];
      expect(listByActivity(ids, 'admin').rows.map(r => r.code)).toEqual(['SWPROV-B', 'SWPROV-A']);
      expect(listByActivity(ids, 'viewer').rows.map(r => r.code)).toEqual(['SWPROV-B', 'SWPROV-A']);

      // Attach restricted SW then detach it so `viewer` can see the project again, while both software events stay hidden.
      vi.advanceTimersByTime(5_000);
      write('projectUpdate', { id: target.projectId, softwareId: restrictedSw });
      // While restricted SW is attached, viewer cannot see target's project at all.
      expect(listByActivity(ids, 'viewer', { filters: [{ id: 'id', op: 'in', value: ids }, { id: 'stage', op: 'isNotEmpty' }] }).total).toBe(1);
      vi.advanceTimersByTime(5_000);
      write('projectUpdate', { id: target.projectId, softwareId: null });

      const adminEvents = readAs('admin', 'projectEvents', { projectId: target.projectId, page: 0, pageSize: 20 }) as { rows: { kind: string }[] };
      const viewerEvents = readAs('viewer', 'projectEvents', { projectId: target.projectId, page: 0, pageSize: 20 }) as { rows: { kind: string }[] };
      expect(adminEvents.rows.filter(e => e.kind === 'target_changed')).toHaveLength(2);
      expect(viewerEvents.rows.filter(e => e.kind === 'target_changed')).toHaveLength(0);
      expect(listByActivity(ids, 'admin').rows.map(r => r.code)).toEqual(['SWPROV-A', 'SWPROV-B']);
      expect(listByActivity(ids, 'viewer').rows.map(r => r.code)).toEqual(['SWPROV-B', 'SWPROV-A']);

      // Open a visible Round on target, put ahead back on top, then record an Explorer Round handoff ref.
      vi.advanceTimersByTime(5_000);
      const opened = write('roundOpen', {
        projectId: target.projectId,
        sampleSet: { files: [{ fileRef: 'handoff.log', order: 1, sha256: 'a'.repeat(64) }], sourceOwner: 'fab' },
      })?.data as { roundId: string };
      vi.advanceTimersByTime(5_000);
      write('projectUpdate', { id: ahead.projectId, targetDate: '2027-01-20' });
      expect(listByActivity(ids, 'admin').rows.map(r => r.code)).toEqual(['SWPROV-B', 'SWPROV-A']);
      expect(listByActivity(ids, 'viewer').rows.map(r => r.code)).toEqual(['SWPROV-B', 'SWPROV-A']);

      vi.advanceTimersByTime(5_000);
      const added = recordMockRoundEvidenceRefs(opened.roundId, [{ fileRef: 'handoff.log', line: 10, fileSha256: 'a'.repeat(64) }], 'admin');
      expect(added).toBe(1);
      expect(listByActivity(ids, 'admin').rows.map(r => r.code)).toEqual(['SWPROV-A', 'SWPROV-B']);
      expect(listByActivity(ids, 'viewer').rows.map(r => r.code)).toEqual(['SWPROV-A', 'SWPROV-B']);

      // Duplicate handoff ref records no new timestamp.
      vi.advanceTimersByTime(5_000);
      write('projectUpdate', { id: ahead.projectId, targetDate: '2027-02-01' });
      vi.advanceTimersByTime(5_000);
      expect(recordMockRoundEvidenceRefs(opened.roundId, [{ fileRef: 'handoff.log', line: 10, fileSha256: 'a'.repeat(64) }], 'admin')).toBe(0);
      expect(listByActivity(ids, 'admin').rows.map(r => r.code)).toEqual(['SWPROV-B', 'SWPROV-A']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('C5: compares normalized code keys identically to the server for explicit code and combined activity+code sorts', () => {
    const first = stageLifecycleFixture({ withoutProject: true });
    const second = stageLifecycleFixture({ withoutProject: true });
    // Pick IDs so lowercase code has the smaller UUID and uppercase has the larger UUID (or vice versa):
    // localeCompare('tie-abc', 'TIE-ABC') is non-zero, while normalized code keys are equal -> must settle by id asc.
    const [smaller, larger] = first.modelId < second.modelId ? [first, second] : [second, first];
    models.find(m => m.id === smaller.modelId)!.code = 'TIE-ABC';
    models.find(m => m.id === larger.modelId)!.code = 'tie-abc';

    const ids = [larger.modelId, smaller.modelId];
    for (const sorting of [
      [{ id: 'code', desc: false }],
      [{ id: 'code', desc: true }],
      [{ id: 'projectActivity', desc: true }, { id: 'code', desc: false }],
      [{ id: 'projectActivity', desc: true }, { id: 'code', desc: true }],
      [{ id: 'projectActivity', desc: false }, { id: 'code', desc: true }],
      [{ id: 'projectActivity', desc: true }],
      [{ id: 'projectActivity', desc: false }],
    ]) {
      const res = read('models', {
        page: 0,
        pageSize: 10,
        filters: [{ id: 'id', op: 'in', value: ids }],
        sorting,
      }) as { rows: { id: string }[] };
      expect(res.rows.map(r => r.id), JSON.stringify(sorting)).toEqual([smaller.modelId, larger.modelId]);
    }
  });

  it('N2: validates softwareId before mutating owner or targetDate on projectUpdate', () => {
    const target = stageLifecycleFixture();
    const beforeDetail = read('projectDetail', { projectId: target.projectId }) as {
      version: string;
      owner: { id: string };
      targetDate: string | null;
      softwareId: string | null;
    };
    const beforeEvents = read('projectEvents', { projectId: target.projectId, page: 0, pageSize: 50 }) as { total: number };
    const nextOwner = beforeDetail.owner.id === 'u-kangminseo' ? 'admin' : 'u-kangminseo';

    expect(() => write('projectUpdate', {
      id: target.projectId,
      ownerActorId: nextOwner,
      targetDate: '2099-01-01',
      softwareId: fixtureId(999999),
    })).toThrow(expect.objectContaining({
      fieldErrors: [{ path: ['softwareId'], code: 'not_found' }],
    }));

    const afterDetail = read('projectDetail', { projectId: target.projectId }) as typeof beforeDetail;
    const afterEvents = read('projectEvents', { projectId: target.projectId, page: 0, pageSize: 50 }) as { total: number };
    expect(afterDetail.owner.id).toBe(beforeDetail.owner.id);
    expect(afterDetail.targetDate).toBe(beforeDetail.targetDate);
    expect(afterDetail.softwareId).toBe(beforeDetail.softwareId);
    expect(afterDetail.version).toBe(beforeDetail.version);
    expect(afterEvents.total).toBe(beforeEvents.total);
  });
});

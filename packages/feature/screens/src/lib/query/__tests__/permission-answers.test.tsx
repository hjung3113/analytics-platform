import { QueryClientProvider, useQuery, type QueryKey } from '@tanstack/react-query';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { surveyResultsReadDenialKeys } from '../../../features/surveys/policy/resultsReadDenial';
import { ApiError } from '../../api/types';
import type { FindingCommentDto, MilestoneDto, SurveyResultDto } from '@ap/feature-shared';
import type { OutcomeSurveyReadPayload } from '../../../features/surveys/hooks/useOutcomeFollowUp';
import { linkedTask, populatedFinding } from '../../../test/fixtures/finding-detail';
import { surveyEmptyBuilderVisualFixture } from '../../../test/fixtures/surveys';
import { createFeatureQueryClient } from '../query-client';
import { withdrawOnRefusal } from '../refused-read';

const A = '10000000-0000-4000-8000-000000000001';
const B = '10000000-0000-4000-8000-000000000002';
const client = createFeatureQueryClient();
const approved = { state: 'approved', decision: { allow: true } };
const denied = { state: 'request_access', decision: { allow: false } };
const point = (capability: string, system: string) => ['permission-check', capability, system];
const scope = (capability: string, ...systems: string[]) =>
  client.setQueryData(['permission-scope', capability], { scope: { kind: 'scoped', managed_system_ids: systems } });

afterEach(() => {
  cleanup();
  client.clear();
});

function mount(key: QueryKey, read: () => Promise<unknown>, readers = 1) {
  function Reader() {
    useQuery({ queryKey: key, queryFn: read, staleTime: Infinity, retry: false, behavior: withdrawOnRefusal<unknown>() });
    return null;
  }
  return render(<QueryClientProvider client={client}>
    <Reader />
    {readers === 2 && <Reader />}
  </QueryClientProvider>);
}

it.each<[string, QueryKey]>([
  ['voc.read', ['vocs', 'inbox', 'pages', { managedSystemId: A }]],
  ['voc.triage', ['voc-public-update-candidates', 'entry']],
  ['voc.triage', ['vocs', 'triage', undefined, 'queue']],
  ['voc.triage', ['voc', 'entry', 'owner-candidates']],
  ['voc.triage', ['voc-recommendations', 'entry']],
  ['voc.triage', ['nav-counts', A]],
  ['finding.manage', ['finding-owner-candidates', 'workspace', 'entry']],
  ['finding.manage', ['tasks', 'backlog', A, 'pages', {}]],
  ['finding.manage', ['tasks', 'my', A, 'pages', {}]],
  ['finding.manage', ['tasks', 'board', { managedSystem: A }]],
  ['finding.manage', ['tasks', 'board-summary', { managedSystem: A }]],
  ['finding.manage', ['milestones', 'board-options', A]],
  ['finding.manage', ['progress-notes', 'task', 'entry']],
  ['finding.manage', ['task-assignee-candidates', 'workspace', A]],
  ['finding.manage', ['milestones', 'list', A, 'active']],
  ['finding.manage', ['milestones', 'counts', A]],
  ['finding.manage', ['tasks', { milestone_id: 'entry' }]],
  ['finding.manage', ['tasks', 'backlog-picker', A]],
  ['finding.manage', ['milestones', A]],
  ['finding.manage', ['tasks', 'finding-link-picker', A]],
  ['finding.manage', ['tasks', 'survey-outcome-picker', A, '']],
  ['survey.read', ['surveys', 'entry', 'results']],
  ['survey.read', ['surveys', 'entry', 'outcome-read']],
  ['survey.manage', ['survey-templates', A]],
  ['survey.manage', ['survey-copy-sources', A, '']],
  ['survey.read', ['survey-copy-source', 'entry']],
  ['finding.manage', ['task', 'entry']],
])('loaded values follow the current permission (%#)', async (capability, key) => {
  const read = vi.fn(async () => 'current');
  client.setQueryData(key, 'previous');
  mount(key, read, 2);
  scope(capability, A, B);
  expect(client.getQueryData(key)).toBe('previous');
  expect(read).not.toHaveBeenCalled();

  act(() => scope(capability, B));
  expect(client.getQueryData(key)).toBeUndefined();
  await waitFor(() => expect(client.getQueryData(key)).toBe('current'));
  act(() => { client.setQueryData([...point(capability, A), 'duplicate'], denied); });
  expect(read).toHaveBeenCalledTimes(1);

  read.mockResolvedValue('next');
  act(() => { client.setQueryData(point(capability, A), approved); });
  await waitFor(() => expect(client.getQueryData(key)).toBe('next'));
  act(() => scope(capability, A, B));
  expect(read).toHaveBeenCalledTimes(2);
});

it('loaded values follow the current permission (1)', async () => {
  const key = ['task', 'entry'];
  let finish!: (value: unknown) => void;
  const read = vi.fn<() => Promise<unknown>>()
    .mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }))
    .mockResolvedValue('current');
  const other = ['tasks', 'backlog', B, 'pages', {}];
  client.setQueryData(other, 'other');
  client.setQueryData(point('finding.manage', A), approved);
  mount(key, read);
  await waitFor(() => expect(read).toHaveBeenCalledTimes(1));

  act(() => { client.setQueryData(point('finding.manage', A), denied); });
  await waitFor(() => expect(client.getQueryData(key)).toBe('current'));
  await act(async () => finish('previous'));
  expect(client.getQueryData(key)).toBe('current');
  expect(client.getQueryData(other)).toBe('other');

  for (const status of [401, 503]) {
    await client.fetchQuery({
      queryKey: [...point('finding.manage', A), status],
      queryFn: async () => { throw new ApiError(status, { code: 'internal.unexpected', message: 'Unavailable' }); },
      retry: false,
    }).catch(() => undefined);
  }
  expect(read).toHaveBeenCalledTimes(2);
});

it('loaded values follow the current permission (2)', async () => {
  const live = ['task', 'live'];
  const cached = ['task', 'cached'];
  const task = { primary_managed_system_id: A };
  client.setQueryData(live, task);
  client.setQueryData(cached, task);
  let finish!: (error: Error) => void;
  const read = vi.fn(() => new Promise<unknown>((_resolve, reject) => { finish = reject; }));
  mount(live, read);

  act(() => { client.setQueryData(point('finding.manage', A), denied); });
  expect(client.getQueryData(live)).toEqual(task);
  expect(client.getQueryData(cached)).toBeUndefined();
  expect(read).toHaveBeenCalledTimes(1);
  await act(async () => finish(new ApiError(404, { code: 'not_found.record', message: 'Unavailable' })));
  await waitFor(() => expect(client.getQueryData(live)).toBeUndefined());
});

it('loaded values follow the current permission (3)', async () => {
  const key = ['task', 'entry'];
  const notes = ['progress-notes', 'task', 'entry'];
  const milestone = ['milestone', 'linked'];
  const other = ['milestone', 'other'];
  client.setQueryData(key, { primary_managed_system_id: A, milestone_id: 'linked' });
  client.setQueryData(notes, 'notes');
  client.setQueryData(milestone, 'milestone');
  client.setQueryData(other, 'other');
  const read = vi.fn(async () => { throw new ApiError(404, { code: 'not_found.record', message: 'Unavailable' }); });
  mount(key, read);

  await act(async () => { await client.refetchQueries({ queryKey: key, exact: true }); });
  expect(client.getQueryData(key)).toBeUndefined();
  expect(client.getQueryData(notes)).toBeUndefined();
  expect(client.getQueryData(milestone)).toBeUndefined();
  expect(client.getQueryData(other)).toBe('other');
});

it('loaded values follow the current permission (4)', async () => {
  const capability = 'voc.triage';
  const key = ['vocs', 'triage', A];
  const other = ['vocs', 'triage', B];
  const workspace = ['nav-counts', null];
  const read = vi.fn(async () => 'current');
  const readOther = vi.fn(async () => 'other');
  const readWorkspace = vi.fn(async () => 'total');
  client.setQueryData(key, 'previous');
  client.setQueryData(other, 'other');
  client.setQueryData(workspace, 'previous');
  client.setQueryData(['permission-scope', capability], { scope: { kind: 'all' } });
  mount(key, read);
  mount(other, readOther);
  mount(workspace, readWorkspace);
  act(() => scope(capability, B));
  await waitFor(() => expect(client.getQueryData(key)).toBe('current'));
  expect(readOther).not.toHaveBeenCalled();
  expect(readWorkspace).toHaveBeenCalledTimes(1);
  act(() => { client.setQueryData(['permission-scope', capability], { scope: { kind: 'all' } }); });
  expect(read).toHaveBeenCalledTimes(2);
  expect(readWorkspace).toHaveBeenCalledTimes(2);
  expect(readOther).not.toHaveBeenCalled();
});

it('loaded values follow the current permission (5)', () => {
  const capability = 'finding.manage';
  const key = ['tasks', 'backlog-picker', A];
  client.setQueryData(point(capability, A), denied);
  client.clear();
  client.setQueryData(key, 'previous');
  client.setQueryData(point(capability, A), denied);
  expect(client.getQueryData(key)).toBeUndefined();
});

it.each([
  ['finding.read', 'findings.all', 'surveys.all'],
  ['survey.read', 'surveys.all', 'findings.all'],
] as const)('verifies shared count answers (%s)', async (authority, affectedCount, otherCount) => {
  const key = ['nav-counts', A];
  const inactive = ['nav-counts', undefined];
  const other = ['nav-counts', B];
  const previous = { counts: { [affectedCount]: 1, [otherCount]: 2, 'voc.inbox': 3 } };
  const current = { counts: { [otherCount]: 2, 'voc.inbox': 3 } };
  client.setQueryData(key, previous);
  client.setQueryData(inactive, previous);
  client.setQueryData(other, previous);
  scope(authority, A, B);
  let finish!: (answer: typeof current) => void;
  const read = vi.fn(() => new Promise<typeof current>((resolve) => { finish = resolve; }));
  mount(key, read);

  act(() => scope(authority, B));
  expect(read).toHaveBeenCalledTimes(1);
  expect(client.getQueryData(key)).toEqual(current);
  expect(client.getQueryData(inactive)).toEqual(current);
  expect(client.getQueryState(inactive)?.isInvalidated).toBe(true);
  expect(client.getQueryState(other)?.isInvalidated).toBe(false);
  await act(async () => finish(current));
  expect(client.getQueryData(key)).toEqual(current);
});

it('loaded values follow the current permission (6)', async () => {
  const key = ['surveys', 'entry', 'outcome-read'];
  const read = vi.fn(async () => 'current');
  client.setQueryData(key, 'previous');
  client.setQueryData(['surveys', 'entry'], { primary_managed_system_id: A });
  const marker = surveyResultsReadDenialKeys.bySurvey('entry');
  client.setQueryData(marker, { personalLossAt: 1 });
  client.setQueryData(point('survey.read', A), approved);
  mount(key, read);
  act(() => { client.setQueryData(point('survey.read', A), denied); });
  expect(client.getQueryData(marker)).toMatchObject({ blocked: true, personalLossAt: 1, at: expect.any(Number) });
  expect(client.getQueryData(key)).toBeUndefined();
  await waitFor(() => expect(client.getQueryData(key)).toBe('current'));
});

const capability = 'finding.manage';
const scoped = (...ids: string[]) => ({ scope: { kind: 'scoped', managed_system_ids: ids } });
const taskKey = ['tasks', 'backlog-picker', A];
const { source: _source, ...task } = linkedTask;
const taskPage = { items: [{ ...task, primary_managed_system_id: A }], page: { has_more: false } };
const scopeKey = ['permission-scope', capability];

function holdAnswer(key: QueryKey) {
  let finish!: (answer: unknown) => void;
  const read = client.fetchQuery({
    queryKey: key,
    queryFn: () => new Promise((resolve) => { finish = resolve; }),
  });
  return async (answer: unknown) => { finish(answer); await read; };
}

const vocCapability = 'voc.triage';
const vocQueueKey = ['vocs', 'triage', A];
const vocScopeKey = ['permission-scope', vocCapability];

it.each([false, true])('uses issued decisions in order (%s)', async (scopeFirst) => {
  const check = point(vocCapability, A);
  client.setQueryData(vocQueueKey, 'previous');
  const older = holdAnswer(scopeFirst ? vocScopeKey : check);
  const newer = holdAnswer(scopeFirst ? check : vocScopeKey);
  await newer(scopeFirst ? approved : scoped(B));
  await older(scopeFirst ? scoped(B) : approved);
  expect(client.getQueryData(vocQueueKey)).toBe('previous');

  if (!scopeFirst) {
    expect(client.getQueryState(vocQueueKey)?.isInvalidated).toBe(false);
    await holdAnswer(check)(approved);
    await holdAnswer(['permission-scope', vocCapability, 'alternate'])(scoped(B));
    expect(client.getQueryData(vocQueueKey)).toBeUndefined();
  } else {
    await holdAnswer(['managed-system-scope', 'actor', vocCapability])(scoped(B));
    expect(client.getQueryData(vocQueueKey)).toBeUndefined();
  }
});

it('uses the first scope with existing decisions', async () => {
  client.setQueryData(vocQueueKey, 'previous');
  await holdAnswer(point(vocCapability, A))(approved);
  await holdAnswer(vocScopeKey)(scoped(B));
  expect(client.getQueryData(vocQueueKey)).toBeUndefined();
});

it('orders restarted requests with the same key', async () => {
  await holdAnswer(vocScopeKey)(scoped(B));
  client.setQueryData(vocQueueKey, 'previous');
  const finishes: Array<(answer: unknown) => void> = [];
  const first = client.fetchQuery({
    queryKey: vocScopeKey,
    queryFn: () => new Promise((resolve) => { finishes.push(resolve); }),
  }).catch(() => undefined);
  await holdAnswer(point(vocCapability, A))(approved);
  const second = client.refetchQueries({ queryKey: vocScopeKey, exact: true });
  expect(finishes).toHaveLength(2);
  const [finishFirst, finishSecond] = finishes;
  if (!finishFirst || !finishSecond) throw new Error('Missing reads');
  finishSecond(scoped(B));
  await second;
  expect(client.getQueryData(vocQueueKey)).toBeUndefined();
  finishFirst(scoped(A, B));
  await first;
  expect(client.getQueryData(vocQueueKey)).toBeUndefined();
});

it('uses the newest answer for each system', async () => {
  const check = point(capability, A);
  await holdAnswer(scopeKey)(scoped(B));
  const late = holdAnswer([...check, 'other']);
  await holdAnswer(check)(approved);
  const read = vi.fn(async () => taskPage);
  client.setQueryData(taskKey, taskPage);
  mount(taskKey, read);
  await late(denied);
  expect(read).not.toHaveBeenCalled();
  expect(client.getQueryData(taskKey)).toEqual(taskPage);
});

it.each([false, true])('reuses eligible requests (%s)', async (earlier) => {
  await holdAnswer(point(capability, A))(denied);
  client.setQueryData(taskKey, taskPage);
  const reads: Array<{ finish: (value: unknown) => void; signal: AbortSignal }> = [];
  const read = vi.fn(({ signal }: { signal: AbortSignal }) =>
    new Promise((finish) => { reads.push({ finish, signal }); }));
  function Reader() {
    useQuery({ queryKey: taskKey, queryFn: read, staleTime: Infinity, refetchOnWindowFocus: 'always' });
    return null;
  }
  render(<QueryClientProvider client={client}><Reader /></QueryClientProvider>);
  let decide!: ReturnType<typeof holdAnswer>;
  await act(async () => {
    if (earlier) {
      client.getQueryCache().onFocus();
      await Promise.resolve();
      decide = holdAnswer(point(capability, A));
    } else {
      client.getQueryCache().onFocus();
      decide = holdAnswer(point(capability, A));
    }
    await decide(approved);
  });
  expect(read).toHaveBeenCalledTimes(2);
  expect(reads[0]?.signal.aborted).toBe(true);
  const fresh = { ...taskPage, items: [] };
  await act(async () => {
    reads.at(-1)?.finish(fresh);
    reads[0]?.finish(taskPage);
  });
  expect(client.getQueryData(taskKey)).toEqual(fresh);
});

it('uses tracked detail for related answers', async () => {
  const ids = [populatedFinding.id, surveyEmptyBuilderVisualFixture.id] as const;
  const detail = (id: string, system: string) => ({
    data: { ...surveyEmptyBuilderVisualFixture, id, primary_managed_system_id: system },
    readStartedAt: 1,
  });
  const results = (id: string) => ({
    data: {
      survey_id: id, status: 'closed', identity_protected: false, response_state: 'visible',
      anonymity_threshold: 1, response_count: 1, questions: [], next_actions: [],
    } satisfies SurveyResultDto,
    readStartedAt: 2,
  });
  client.setQueryData(['surveys', ids[0]], detail(ids[0], A));
  client.setQueryData(['surveys', ids[1]], detail(ids[1], B));
  const affected = ['surveys', ids[0], 'results'];
  const kept = ['surveys', ids[1], 'outcome-read'];
  const sibling = ['surveys', ids[1], 'results'];
  client.setQueryData(affected, results(ids[0]));
  const outcome: OutcomeSurveyReadPayload = {
    kind: 'agreed',
    access: 'non-holder',
    results: { ...results(ids[1]).data, personal_response_access: 'blocked' },
    followUp: {
      survey_id: ids[1], personal_access: false, items: null, classifiable: true, follow_up_needed: false,
    },
    followUpStartedAt: 3,
    followUpStartedOn: 1,
  };
  client.setQueryData(kept, { data: outcome, readStartedAt: 3 });
  client.setQueryData(sibling, results(ids[1]));
  const before = client.getQueryData(kept);
  const replace = vi.fn(() => new Promise(() => undefined));
  const unrelated = vi.fn(() => new Promise(() => undefined));
  mount(affected, replace);
  mount(kept, unrelated);
  await holdAnswer(['permission-scope', 'survey.read'])(scoped(A, B));
  await act(async () => { await holdAnswer(point('survey.read', A))(denied); });
  expect(client.getQueryData(affected)).toBeUndefined();
  expect(replace).toHaveBeenCalledOnce();
  expect(client.getQueryData(kept)).toBe(before);
  expect(client.getQueryData(sibling)).toEqual(results(ids[1]));
  expect(unrelated).not.toHaveBeenCalled();
  expect(client.getQueryData(surveyResultsReadDenialKeys.bySurvey(ids[1]))).toBeUndefined();
});

const finding = { ...populatedFinding, primary_managed_system_id: A };
const findingPage = { items: [finding], page: { has_more: false } };
const survey = { ...surveyEmptyBuilderVisualFixture, primary_managed_system_id: A };
const { questions: _questions, result_availability: _availability, ...surveyItem } = survey;
const milestone: MilestoneDto = {
  id: B, workspace_id: finding.workspace_id, display_id: 'MS-1', primary_managed_system_id: A,
  title: 'Milestone', why: 'Fixture', status: 'active', owner_actor_id: finding.created_by,
  analytics_area_id: null, start_date: '2026-01-01', target_date: '2026-02-01',
  created_by: finding.created_by, created_at: finding.created_at, updated_at: finding.updated_at,
  progress: { released_done: 0, in_flight: 0, queued: 0, total: 0, percent: 0 },
};
const note: FindingCommentDto = {
  id: B, finding_id: finding.id, actor_id: finding.created_by, kind: 'note',
  from_status: null, to_status: null, body_rich_content: { type: 'doc', content: [] }, created_at: finding.created_at,
};
const notes = { items: [note], page: { has_more: false } };
it.each<[string, QueryKey, unknown]>([
  [capability, ['home-my-tasks', 'actor', A], taskPage],
  ['finding.read', ['finding', finding.id], finding],
  ['finding.read', ['progress-notes', 'finding', finding.id], { pages: [notes], pageParams: [''] }],
  ['finding.read', ['findings', 'pages', { managedSystemId: A }], { pages: [findingPage], pageParams: [undefined] }],
  ['finding.read', ['findings', 'total', { managedSystemId: A }], { ...findingPage, page: { ...findingPage.page, total: 1 } }],
  ['finding.read', ['findings', { managedSystemId: A, execution: undefined }], findingPage],
  ['survey.read', ['surveys'], [surveyItem]],
  ['survey.read', ['findings', 'survey-evidence-catalog'], [surveyItem]],
  ['survey.read', ['surveys', { managedSystemId: A }, { status: 'draft' }], [surveyItem]],
  ['survey.read', ['surveys', survey.id], { data: survey, readStartedAt: 1 }],
  [capability, ['milestone', milestone.id], { ...milestone, source_finding: null }],
  [capability, ['milestones', 'task-options', A], { items: [milestone] }],
])('refreshes registered answers (%#)', async (authority, key, payload) => {
  client.setQueryData(['finding', finding.id], finding);
  client.setQueryData(key, payload);
  await holdAnswer(point(authority, A))(approved);
  await holdAnswer(point(authority, A))(denied);
  expect(client.getQueryData(key)).toBeUndefined();
});

// Decision 1 (C1): a same-pass active read is cancelled on gain so a newer answer wins.
it('cancels a same-pass active read on gain so the newer answer wins', async () => {
  await holdAnswer(scopeKey)(scoped(B));
  const queueKey = ['tasks', 'backlog-picker', undefined];
  client.setQueryData(queueKey, 'only-B');
  const reads: Array<{ finish: (value: unknown) => void; signal: AbortSignal }> = [];
  const read = vi.fn(({ signal }: { signal: AbortSignal }) =>
    new Promise((finish) => { reads.push({ finish, signal }); }));
  function Reader() {
    useQuery({ queryKey: queueKey, queryFn: read, staleTime: Infinity, refetchOnWindowFocus: 'always' });
    return null;
  }
  render(<QueryClientProvider client={client}><Reader /></QueryClientProvider>);

  await act(async () => {
    client.getQueryCache().onFocus();
    const decide = holdAnswer(scopeKey);
    await decide(scoped(A, B));
  });

  expect(read).toHaveBeenCalledTimes(2);
  expect(reads[0]?.signal.aborted).toBe(true);
  await act(async () => {
    reads[0]?.finish('only-B');
    reads[1]?.finish('A-and-B');
  });
  expect(client.getQueryData(queueKey)).toBe('A-and-B');
});

// Decision 3 (C2): nav-counts removes only the fields for the lost capability and keeps the rest.
it.each([
  ['voc.read', ['voc.inbox', 'voc.inbox.no-link', 'voc.triage', 'voc.tab.high', 'voc.tab.unassigned']],
  ['voc.triage', ['voc.triage', 'voc.tab.high', 'voc.tab.unassigned']],
  ['finding.read', ['findings.all', 'voc.clusters']],
  ['survey.read', ['surveys.all']],
] as const)('removes only affected shared count fields on loss (%s)', async (authority, removedKeys) => {
  const key = ['nav-counts', A];
  const inactive = ['nav-counts', undefined];
  const other = ['nav-counts', B];
  const fullCounts: Record<string, number> = {
    'voc.inbox': 1,
    'voc.inbox.no-link': 2,
    'voc.triage': 3,
    'voc.tab.high': 4,
    'voc.tab.unassigned': 5,
    'voc.my': 6,
    'findings.all': 7,
    'voc.clusters': 8,
    'surveys.all': 9,
  };
  const expectedRemaining = Object.fromEntries(
    Object.entries(fullCounts).filter(([k]) => !(removedKeys as readonly string[]).includes(k)),
  );
  client.setQueryData(key, { counts: fullCounts });
  client.setQueryData(inactive, { counts: fullCounts });
  client.setQueryData(other, { counts: fullCounts });
  scope(authority, A, B);
  let finish!: (answer: { counts: Record<string, number> }) => void;
  const read = vi.fn(() => new Promise<{ counts: Record<string, number> }>((resolve) => { finish = resolve; }));
  mount(key, read);

  act(() => scope(authority, B));
  expect(read).toHaveBeenCalledTimes(1);
  expect(client.getQueryData(key)).toEqual({ counts: expectedRemaining });
  expect(client.getQueryData(inactive)).toEqual({ counts: expectedRemaining });
  expect(client.getQueryState(inactive)?.isInvalidated).toBe(true);
  expect(client.getQueryData(other)).toEqual({ counts: fullCounts });
  expect(client.getQueryState(other)?.isInvalidated).toBe(false);

  const fresh = { counts: { ...expectedRemaining, 'voc.my': 10 } };
  await act(async () => finish(fresh));
  expect(client.getQueryData(key)).toEqual(fresh);
});

// Decision 4 (C7): finding evidence-highlights is bound to parent finding.read.
it('clears finding evidence highlights on parent capability loss', async () => {
  const highlightsKey = ['finding', finding.id, 'evidence-highlights'];
  const otherFinding = { ...finding, id: B, primary_managed_system_id: B };
  const otherHighlightsKey = ['finding', otherFinding.id, 'evidence-highlights'];
  client.setQueryData(['finding', finding.id], finding);
  client.setQueryData(highlightsKey, [{ id: 'h1' }]);
  client.setQueryData(['finding', otherFinding.id], otherFinding);
  client.setQueryData(otherHighlightsKey, [{ id: 'h2' }]);

  let finish!: (value: unknown) => void;
  const read = vi.fn(() => new Promise((resolve) => { finish = resolve; }));
  mount(highlightsKey, read);

  await holdAnswer(point('finding.read', A))(approved);
  await act(async () => { await holdAnswer(point('finding.read', A))(denied); });

  expect(client.getQueryData(highlightsKey)).toBeUndefined();
  expect(read).toHaveBeenCalledTimes(1);
  expect(client.getQueryData(otherHighlightsKey)).toEqual([{ id: 'h2' }]);
  await act(async () => finish([]));
  expect(client.getQueryData(highlightsKey)).toEqual([]);
});

// Decision 5 (Rule 1): unclaimed queries are marked stale and re-asked once on a known decision change, never on first denial.
it('marks unclaimed queries stale and asks active ones once on a known decision change', async () => {
  const activeUnclaimed = ['unclaimed-active', 'entry'];
  const hiddenUnclaimed = ['unclaimed-hidden', 'entry'];
  const localOnly = ['unclaimed-local', 'entry'];
  const otherSystemClaimed = ['tasks', 'backlog-picker', B];

  client.setQueryData(activeUnclaimed, 'old-active');
  client.setQueryData(hiddenUnclaimed, 'old-hidden');
  client.setQueryData(localOnly, 'local-value');
  client.setQueryData(otherSystemClaimed, taskPage);

  const readUnclaimed = vi.fn(async () => 'new-active');
  const readOther = vi.fn(async () => taskPage);
  mount(activeUnclaimed, readUnclaimed);
  mount(otherSystemClaimed, readOther);

  // First denial must not mark or re-ask unclaimed queries.
  await act(async () => { await holdAnswer(point(capability, A))(denied); });
  expect(readUnclaimed).not.toHaveBeenCalled();
  expect(client.getQueryState(hiddenUnclaimed)?.isInvalidated).toBe(false);
  expect(readOther).not.toHaveBeenCalled();

  // Known decision change (denied -> approved) marks unclaimed queries stale and asks active ones once.
  await act(async () => { await holdAnswer(point(capability, A))(approved); });
  await waitFor(() => expect(client.getQueryData(activeUnclaimed)).toBe('new-active'));
  expect(readUnclaimed).toHaveBeenCalledTimes(1);
  expect(client.getQueryState(hiddenUnclaimed)?.isInvalidated).toBe(true);
  expect(client.getQueryData(localOnly)).toBe('local-value');
  expect(readOther).not.toHaveBeenCalled();
  expect(client.getQueryState(otherSystemClaimed)?.isInvalidated).toBe(false);
});

// Decision 6 (Rule 2): unlisted system is not a loss on scope narrowing for finding.* and survey.*, while voc.* stays unchanged.
it.each([
  ['finding.manage', ['task', 'archived-task'], { ...task, primary_managed_system_id: B }, ['tasks', 'backlog', undefined, 'pages', {}]],
  ['survey.read', ['surveys', survey.id], { data: { ...survey, primary_managed_system_id: B }, readStartedAt: 1 }, ['surveys']],
] as const)('treats an unlisted system on scope narrowing as verify without repeated reads (%s)', async (authority, recordKey, payload, allListKey) => {
  const capScopeKey = ['permission-scope', authority];
  client.setQueryData(recordKey, payload);
  client.setQueryData(allListKey, 'all-list');

  const readRecord = vi.fn<() => Promise<unknown>>(async () => payload);
  mount(recordKey, readRecord);

  // Initial approved point for unlisted system B + workspace-wide scope.
  await holdAnswer(point(authority, B))(approved);
  await holdAnswer(capScopeKey)({ scope: { kind: 'all' } });
  expect(readRecord).not.toHaveBeenCalled();

  // Scope narrows from all to finite [A] (B was never listed): record stays mounted and re-asks once, all-system list clears.
  let finishVerify!: (value: unknown) => void;
  readRecord.mockImplementationOnce(() => new Promise((resolve) => { finishVerify = resolve; }));
  await act(async () => { await holdAnswer(capScopeKey)(scoped(A)); });
  expect(client.getQueryData(recordKey)).toEqual(payload);
  expect(client.getQueryData(allListKey)).toBeUndefined();
  expect(readRecord).toHaveBeenCalledTimes(1);
  await act(async () => finishVerify(payload));

  // Repeated arrivals of the same finite scope and approved point cause no further reads and no blank.
  for (let i = 0; i < 3; i += 1) {
    await act(async () => {
      await holdAnswer(point(authority, B))(approved);
      await holdAnswer(capScopeKey)(scoped(A));
    });
  }
  expect(readRecord).toHaveBeenCalledTimes(1);
  expect(client.getQueryData(recordKey)).toEqual(payload);

  // A real point denial for B still clears at once.
  let finishAfterLoss!: (value: unknown) => void;
  readRecord.mockImplementationOnce(() => new Promise((resolve) => { finishAfterLoss = resolve; }));
  await act(async () => { await holdAnswer(point(authority, B))(denied); });
  expect(client.getQueryData(recordKey)).toBeUndefined();
  expect(readRecord).toHaveBeenCalledTimes(2);
  await act(async () => finishAfterLoss(payload));
});

// Decision 9 (edge 1): a 403 or 404 from the follow-up read removes the cached value.
it.each([403, 404] as const)('removes a cached value when a follow-up read is refused (%i)', async (status) => {
  const highlightsKey = ['finding', finding.id, 'evidence-highlights'];
  client.setQueryData(['finding', finding.id], finding);
  client.setQueryData(highlightsKey, [{ id: 'h1' }]);

  const read = vi.fn(async () => {
    throw new ApiError(status, { code: status === 403 ? 'permission.denied' : 'not_found.record', message: 'Refused' });
  });
  function PlainReader() {
    useQuery({ queryKey: highlightsKey, queryFn: read, staleTime: Infinity, retry: false });
    return null;
  }
  render(<QueryClientProvider client={client}><PlainReader /></QueryClientProvider>);

  // First denial triggers a follow-up read without pre-clearing the mounted value.
  await act(async () => { await holdAnswer(point('finding.read', A))(denied); });
  await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
  expect(client.getQueryData(highlightsKey)).toBeUndefined();
});

// Decision 9 (edge 2): a failed follow-up read (5xx, network) removes nothing and retries on the next normal trigger, never in a loop.
it.each([
  ['5xx', () => new ApiError(503, { code: 'internal.unexpected', message: 'Unavailable' })],
  ['network', () => new TypeError('Failed to fetch')],
] as const)('keeps a cached value on transient follow-up failure and retries on focus (%s)', async (_kind, makeError) => {
  const recordKey = ['task', 'archived-transient'];
  const payload = { ...task, primary_managed_system_id: B };
  client.setQueryData(recordKey, payload);

  let attempt = 0;
  const read = vi.fn(async () => {
    attempt += 1;
    if (attempt === 1) throw makeError();
    return { ...payload, title: 'Updated' };
  });
  function FocusReader() {
    useQuery({ queryKey: recordKey, queryFn: read, staleTime: Infinity, retry: false, refetchOnWindowFocus: true });
    return null;
  }
  render(<QueryClientProvider client={client}><FocusReader /></QueryClientProvider>);

  await holdAnswer(scopeKey)({ scope: { kind: 'all' } });
  await act(async () => { await holdAnswer(scopeKey)(scoped(A)); });

  // Failed follow-up read keeps the value and does not loop.
  await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
  expect(client.getQueryData(recordKey)).toEqual(payload);
  expect(client.getQueryState(recordKey)?.isInvalidated).toBe(true);

  // Next normal trigger (window focus) asks again once and updates.
  await act(async () => { client.getQueryCache().onFocus(); });
  await waitFor(() => expect(client.getQueryData(recordKey)).toEqual({ ...payload, title: 'Updated' }));
  expect(read).toHaveBeenCalledTimes(2);
});

// Decision 10: an unobserved cached value is dropped on an unclear signal while an observed one stays.
it('drops unobserved cached values on an unclear signal while keeping observed ones', async () => {
  const observedCounts = ['nav-counts', A];
  const unobservedCounts = ['nav-counts', undefined];
  const countsPayload = { counts: { 'findings.all': 3, 'voc.my': 1 } };
  client.setQueryData(observedCounts, countsPayload);
  client.setQueryData(unobservedCounts, countsPayload);

  let finish!: (value: unknown) => void;
  const read = vi.fn(() => new Promise((resolve) => { finish = resolve; }));
  mount(observedCounts, read);

  // First denial is an unclear signal (verify): unobserved is dropped, observed stays and asks once.
  await act(async () => { await holdAnswer(point('finding.read', A))(denied); });
  expect(client.getQueryData(unobservedCounts)).toBeUndefined();
  expect(client.getQueryData(observedCounts)).toEqual(countsPayload);
  expect(read).toHaveBeenCalledTimes(1);
  await act(async () => finish(countsPayload));
});

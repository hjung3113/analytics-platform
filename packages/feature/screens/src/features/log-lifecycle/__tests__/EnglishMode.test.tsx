import { computeAccessibleName, getRole } from 'dom-accessibility-api';
import { createPortal } from 'react-dom';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MenuQueryHost } from '../../../lib/host/MenuQueryHost';
import type { Attempt, DiagnosticItem, DiagnosticList, GateDecision, LifecycleApi, Model, Project, QueueStatus, ReadState, RequestDetail, RequestRow, Round, RoundDetail, RuleResult, ScreenProps, ValidationIssueDetail, ValidationIssueRow } from '../contracts';
import { LifecycleForm } from '../forms';
import { GatePanel } from '../GatePanel';
import { ModelsScreen } from '../ModelsScreen';
import { ProjectScreen } from '../ProjectScreen';
import { RequestDrawer, RequestRegister, RequestsScreen } from '../RequestsScreen';
import { RoundScreen } from '../RoundScreen';
import { vfCopy } from '../VfReview.messages';
import { fakeUi } from './presentation';

const ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ID_2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const AT = '2026-11-08T11:40:00Z';
const HANGUL = /[\uAC00-\uD7A3\u3131-\u318E]/;
const MOCK_VALUES = ['한빛설비', '식각', '김개발'] as const;

const model: Model = { id: ID, code: 'ETCH-300', name: '식각', vendorName: '한빛설비', vendorId: ID, processes: [{ id: ID, name: '식각' }], updatedAt: AT, validation: 'incomplete', pendingRequests: 1, gateDecision: 'rejected', project: { projectId: ID, stage: 'alpha', latestRound: { id: ID, seq: 3, status: 'open' } } };
const unclassifiedModel: Model = { ...model, id: ID_2, code: 'CMP-120', processes: [], project: null };
const requestRow: RequestRow = { id: ID, roundId: ID, roundSeq: 3, projectId: ID, modelId: ID, modelCode: 'ETCH-300', softwareLabel: null, priority: 2, immediate: true, state: 'queued', attemptCount: 0, maxAttempts: 3, leaseExpiresAt: AT, lastHeartbeatAt: null, requestedBy: { id: ID, displayName: '김개발' }, createdAt: AT, endedAt: null, latestVerdict: null, version: '1' };
const unknownRequesterRow: RequestRow = { ...requestRow, id: ID_2, requestedBy: { id: ID_2, displayName: '' } };
const requestDetail: RequestDetail = { ...requestRow, state: 'succeeded', attempts: [{ id: 'a1', attemptNo: 1, outcome: 'succeeded', workerActorId: 'w1', verdict: 'incomplete', manifestMatches: false, counts: {}, requiredUnchecked: 1, ruleCount: 3, startedAt: AT, endedAt: AT, ruleSetRevision: 'r1', inputManifestDigest: '', ruleSet: { state: 'matched', ruleSetKey: 'core', revision: 'r1', isCurrent: false, status: 'retired' } }], cancelReason: null };
const roundDetail: RoundDetail = { id: ID, projectId: ID, seq: 3, stage: 'alpha', status: 'open', version: '1', createdAt: AT, specPin: null, sampleManifestDigest: '', note: null, sampleSet: { sourceOwner: 'team', files: [] }, gateDecisions: [], gateAvailability: { targetStage: 'beta', projectVersion: '1', reasons: [], decisions: { approved: { allowed: true, reasons: [] }, rejected: { allowed: true, reasons: [] }, exception: { allowed: true, reasons: [] } }, basis: {} } };
const queueStatus: QueueStatus = { runWindow: { timezone: 'Asia/Seoul', weekday: { fromHour: 9, toHour: 18 }, weekendAllDay: false }, immediateLimit: 2, serverAt: AT, withinWindow: false };
const rounds: Round[] = [{ id: ID, projectId: ID, seq: 3, stage: 'alpha', status: 'open', sampleManifestDigest: '', specPin: null, note: null, version: '1', createdAt: AT }];

function makeProps(data: Record<string, unknown>): ScreenProps {
  const api: LifecycleApi = { useRead: <T,>(name: string): ReadState<T> => ({ status: 'done', data: (data[name] ?? null) as T | null, retry: vi.fn() }), useAction: () => ({ pending: false, run: vi.fn() }) };
  return { api, ui: fakeUi({ sourceView: () => <p>Source view</p>, drawer: p => createPortal(<section role="dialog" aria-labelledby="test-drawer-title"><h2 id="test-drawer-title">{p.title}</h2>{p.subtitle}{p.body}<button type="button" onClick={p.requestClose}>Close</button></section>, document.body) }), canProject: true, canRound: true, actorId: ID, setSelection: vi.fn() };
}

function assertNoHangulUi(allowCScopeVfTab = false) {
  const elements = [document.body, ...document.body.querySelectorAll('*')];
  const exceptions = new Map<Text, string>();
  for (const el of elements) {
    for (const node of el.childNodes) {
      if (!(node instanceof Text)) continue;
      const value = node.data.trim();
      const dataCell = el.closest('td, dd, [role="option"], [role="cell"]');
      const opinionAuthor = el.matches('[role="dialog"] ol li .text-text-secondary > span') && value === '김개발';
      const gateAuthor = el.matches('section[aria-label="Gate decision"] > div > p') && el.querySelector('time') && value === '김개발';
      const mock = opinionAuthor || gateAuthor || (dataCell && MOCK_VALUES.some(mockValue => mockValue === value));
      const vfTab = allowCScopeVfTab && el.matches('[role="tab"][id$="-trigger-vf-review"]') && value === vfCopy.title;
      if (mock || vfTab) exceptions.set(node, node.data);
    }
  }
  const styleCache = new Map<Element, CSSStyleDeclaration>();
  const nameOptions = {
    computedStyleSupportsPseudoElements: false,
    getComputedStyle(el: Element) {
      const cached = styleCache.get(el);
      if (cached) return cached;
      const style = window.getComputedStyle(el);
      styleCache.set(el, style);
      return style;
    },
  };
  const leaks: string[] = [];
  const check = (el: Element, kind: string, text: string) => {
    if (HANGUL.test(text)) leaks.push(`${kind} "${text}" on ${el.tagName}`);
  };
  try {
    for (const node of exceptions.keys()) node.data = '';
    for (const el of elements) {
      const text = [...el.childNodes].filter(node => node instanceof Text).map(node => node.textContent).join('');
      check(el, 'Text', text);
      if (getRole(el) || el.hasAttribute('aria-labelledby')) {
        check(el, 'Accessible name', computeAccessibleName(el, nameOptions));
      }
      for (const attr of ['aria-label', 'placeholder', 'title', 'alt']) {
        check(el, attr, el.getAttribute(attr) ?? '');
      }
    }
    expect(leaks).toEqual([]);
  } finally {
    for (const [node, value] of exceptions) node.data = value;
  }
}

afterEach(cleanup);

describe('Scope A screens in English mode (#3722)', () => {
  it.each([
    [
      'ModelsScreen',
      () => <ModelsScreen {...makeProps({ models: { rows: [model, unclassifiedModel], total: 2 }, vendors: { rows: [{ id: ID, name: '한빛설비' }], total: 1 }, processes: { rows: [{ id: ID, name: '식각' }], total: 1 } })} />,
      () => {
        const search = screen.getByRole('searchbox', { name: 'Search model code or name' });
        expect(search).toHaveAttribute('placeholder', 'Search model code or name');
        fireEvent.click(screen.getByRole('button', { name: 'Filter & sort models' }));
        expect(screen.getByRole('button', { name: 'New project' })).toBeTruthy();
        expect(screen.getByText('Unclassified')).toBeTruthy();
      },
    ],
    [
      'RequestsScreen',
      () => <RequestsScreen {...makeProps({ requests: { rows: [requestRow, unknownRequesterRow], total: 2 }, queueStatus })} />,
      () => {
        expect(screen.getByRole('group', { name: 'Request state' })).toBeTruthy();
        expect(screen.getByRole('button', { name: 'Run window details' })).toBeTruthy();
        fireEvent.click(screen.getByRole('button', { name: 'More filters (0)' }));
        expect(screen.getByRole('textbox', { name: 'Model ID' })).toBeTruthy();
        expect(screen.getByLabelText('Requested from')).toBeTruthy();
        expect(screen.getByLabelText('Requested to (exclusive)')).toBeTruthy();
        expect(screen.getByText('Name unavailable')).toBeTruthy();
      },
    ],
    [
      'RequestRegister',
      () => <RequestRegister {...makeProps({ models: { rows: [{ ...model, name: 'ETCH-300' }], total: 1 }, rounds: { rows: rounds }, queueStatus })} onClose={vi.fn()} />,
      () => {
        expect(screen.getByRole('dialog', { name: 'Register request' })).toBeTruthy();
        expect(screen.getByRole('textbox', { name: 'Search models' })).toBeTruthy();
        expect(screen.getByRole('checkbox', { name: 'Allow outside the run window' })).toBeTruthy();
        expect(screen.getByRole('button', { name: 'Register request' })).toBeTruthy();
      },
    ],
    [
      'RequestDrawer',
      () => <RequestDrawer {...makeProps({ requestDetail, roundDetail })} requestId={ID} onClose={vi.fn()} />,
      () => {
        expect(screen.getByRole('dialog', { name: 'Request detail' })).toBeTruthy();
        expect(screen.getByRole('region', { name: 'Attempt history' })).toBeTruthy();
        expect(screen.getByRole('button', { name: 'Open Round results' })).toBeTruthy();
        expect(screen.getByText(/Ended requests cannot be re-run/)).toBeTruthy();
      },
    ],
  ] as const)('%s leaves no Hangul UI copy (including fallback cells) and exposes English accessible names', (_name, renderScreen, verify) => {
    const time = { list: (at: string) => at, summary: (at: string) => at, feed: (at: string) => ({ text: at }) };
    const { container } = render(<MenuQueryHost navigate={vi.fn()} time={time} lang="en">{renderScreen()}</MenuQueryHost>);
    verify();
    expect(container).toBeTruthy();
    assertNoHangulUi();
  });

  it('re-renders RequestRegister validation errors in the new language when lang switches while open (#3722)', async () => {
    const user = userEvent.setup();
    const time = { list: (at: string) => at, summary: (at: string) => at, feed: (at: string) => ({ text: at }) };
    const screenProps = makeProps({ models: { rows: [{ ...model, name: 'ETCH-300' }], total: 1 }, rounds: { rows: rounds }, queueStatus });
    const ui = (lang: 'ko' | 'en') => (
      <MenuQueryHost navigate={vi.fn()} time={time} lang={lang}>
        <RequestRegister {...screenProps} onClose={vi.fn()} />
      </MenuQueryHost>
    );
    const { rerender } = render(ui('ko'));
    await user.click(screen.getByRole('button', { name: '요청 등록' }));
    expect(screen.getByText('개발 건을 선택해 주세요.')).toBeTruthy();
    expect(document.getElementById('request-project')).toHaveFocus();

    rerender(ui('en'));
    expect(screen.queryByText('개발 건을 선택해 주세요.')).toBeNull();
    expect(screen.getByText('Select a development project.')).toBeTruthy();
    expect(document.getElementById('request-project')).toHaveAttribute('aria-invalid', 'true');
  });

  it('re-renders LifecycleForm validation errors in the new language when lang switches while open (#3722)', async () => {
    const user = userEvent.setup();
    const screenProps = makeProps({});
    const ui = (lang: 'ko' | 'en') => (
      <MenuQueryHost navigate={vi.fn()} lang={lang}>
        <LifecycleForm {...screenProps} name="projectUpdate" title={lang === 'ko' ? '개발 건 수정' : 'Update project'} initial={{ id: ID, ownerActorId: '', softwareId: '', targetDate: '' }} version="1" onClose={vi.fn()} />
      </MenuQueryHost>
    );
    const { rerender } = render(ui('ko'));
    await user.click(screen.getByRole('button', { name: '개발 건 수정' }));
    const control = screen.getByRole('textbox', { name: '담당 Actor ID' });
    expect(screen.getByText('담당 Actor ID를 입력해 주세요.')).toBeTruthy();
    expect(control).toHaveFocus();

    rerender(ui('en'));
    expect(screen.queryByText('담당 Actor ID를 입력해 주세요.')).toBeNull();
    expect(screen.getByText('Enter an owner Actor ID.')).toBeTruthy();
    expect(screen.getByRole('textbox', { name: 'Owner Actor ID' })).toHaveAttribute('aria-invalid', 'true');
  });
});

const SHA = 'a'.repeat(64);
const bProject: Project = { id: ID, modelId: ID, model: { code: 'ETCH-300', name: '식각', vendorName: '한빛설비' }, softwareId: null, softwareLabel: null, stage: 'alpha', kind: 'new', owner: { id: ID, displayName: '김개발' }, targetDate: null, nextStages: ['beta', 'cancelled'], reopenTo: 'alpha', openRound: null, gateTarget: 'beta', gate: { latest: null }, version: '7' };
const bDecision: GateDecision = { id: 'g1', decision: 'rejected', targetStage: 'beta', reason: 'Need recheck', selfApproved: true, decidedBy: { id: ID, displayName: '김개발' }, at: AT, exception: { riskAcceptedBy: ID, scope: 'Round 3 only', until: '2026-12-01' }, basis: {}, basisSummary: { attemptCount: 1, decisiveVerdict: 'fail', evidenceLinkCount: 1 } };
const bAttempt: Attempt = { id: 'a1', attemptNo: 1, outcome: 'succeeded', workerActorId: 'w1', verdict: 'fail', manifestMatches: false, counts: { FAIL: 1, NOT_CHECKED: 1, PASS: 1 }, requiredUnchecked: 1, ruleCount: 3, startedAt: AT, endedAt: AT, ruleSetRevision: 'r1', inputManifestDigest: SHA, opinionCount: 1, ruleSet: { state: 'matched', ruleSetKey: 'core', revision: 'r1', isCurrent: false, status: 'retired' } };
const bRequest: RequestDetail = { ...requestRow, state: 'succeeded', attempts: [bAttempt], cancelReason: null };
const bRound: RoundDetail = { ...roundDetail, sampleSet: { sourceOwner: 'team', files: [{ fileRef: 'sample.log', order: 1, sha256: SHA }] }, gateDecisions: [bDecision], gateAvailability: { targetStage: 'beta', projectVersion: '7', reasons: ['verdict_not_pass'], decisions: { approved: { allowed: false, reasons: ['verdict_not_pass'] }, rejected: { allowed: true, reasons: [] }, exception: { allowed: true, reasons: [] } }, basis: { decisiveAttemptId: 'a1', attempts: [{ attemptId: 'a1', requestId: ID, attemptNo: 1, verdict: 'fail', ruleSetRevision: 'r1', endedAt: AT }], specPin: { revisionId: 'spec-1', changeSetDigest: SHA }, sampleManifestDigest: SHA, evidenceLinks: [{ attachmentId: 'att-1', linkedAt: AT }] } } };
const bRule: RuleResult = { id: 'r1', ruleId: 'SYN-R001', result: 'FAIL', required: true, expected: 'Match', observed: 'Mismatch', evidence: [{ fileRef: 'sample.log', line: 10, fileSha256: SHA, hasExcerpt: true }], hasExcerpt: true, opinion: { grade: { key: 'g1', label: 'G1' }, mark: null, hasNote: true, at: AT, count: 2 } };
const bIssueRow: ValidationIssueRow = { id: ID_2, projectId: ID, firstRoundId: ID, title: 'Sample issue', reporterActorId: ID, createdAt: AT, lastActivityAt: AT, commentCount: 1, occurrenceCount: 1, roundCount: 1 };
const bIssueDetail: ValidationIssueDetail = { ...bIssueRow, body: 'Issue body', expected: 'Exp', actual: 'Act', repro: 'Repro', occurrences: { rows: [{ id: 'occ-1', roundId: ID, attemptId: 'a1', ruleResultId: 'r1', linkerActorId: ID, createdAt: AT, evidence: [{ fileRef: 'sample.log', line: 10, fileSha256: SHA }] }] } };
const bDiagList: DiagnosticList = { access: 'granted', documents: [{ producer: 'prod-1', producerVersion: '1.0', schemaVersion: 1, itemCount: 1, createdAt: AT }], rows: [{ producer: 'prod-1', itemKey: 'diag-1', origin: 'rule', ruleResultId: 'r1', bodyState: 'live', title: 'Timing diff', evidenceCount: 1, tableCount: 1, rowCounts: [1] }], total: 1 };
const bDiagItem: DiagnosticItem = { producer: 'prod-1', itemKey: 'diag-1', origin: 'rule', ruleResultId: 'r1', bodyState: 'live', title: 'Timing diff', explanation: 'Explanation text', evidenceRefs: [{ fileRef: 'sample.log', line: 10, fileSha256: SHA }], tables: [{ tableKey: 't1', title: 'Table 1', columns: [{ key: 'c1', label: 'Col 1', type: 'string' }], totalRows: 1, rowOffset: 0, rows: [{ c1: 'val' }] }] };

function makeRoundData(): Record<string, unknown> {
  return {
    projectDetail: bProject, rounds: { rows: [bRound] }, projectEvents: { rows: [], total: 0 },
    roundDetail: bRound, requests: { rows: [requestRow], total: 1 }, requestDetail: bRequest, queueStatus,
    ruleResults: { rows: [bRule], total: 1 }, opinionScale: { grades: [{ key: 'g1', label: 'G1' }], marks: [] },
    opinions: { rows: [{ id: 'op1', itemKey: 'SYN-R001', grade: { key: 'g1', label: 'G1' }, mark: null, at: AT, ruleResultId: 'r1', note: 'Query note', evidence: [{ fileRef: 'sample.log', line: 10, fileSha256: SHA }], inputRevision: 'r1', producer: 'p1', author: { id: ID, displayName: '김개발' } }], total: 1 },
    evidenceStates: { rows: [{ ruleResultId: 'r1', evidenceIndex: 0, evidenceRef: { fileRef: 'sample.log', line: 10, fileSha256: SHA }, excerptState: 'not_loaded', sourceState: 'not_checked' }] },
    excerpt: { deleted: false, excerpt: 'log line 10' },
    validationIssues: { rows: [bIssueRow] }, validationIssueDetail: bIssueDetail,
    validationIssueThread: { rows: [{ id: 'c1', authorActorId: ID, body: 'Thread note', correctsCommentId: null, createdAt: AT }] },
    validationIssueHistory: { rows: [{ id: 'h1', kind: 'field_corrected', field: 'body', body: 'Updated body', correctsEventId: null, actorId: ID, createdAt: AT }] },
    roundDiscussion: { rows: [{ id: 'd1', authorActorId: ID, body: 'Round note', correctsCommentId: null, createdAt: AT }] },
    diagnostics: bDiagList, diagnosticItem: { item: bDiagItem },
  };
}

describe('Scope B screens in English mode (#3722)', () => {
  const time = { list: (at: string) => at, summary: (at: string) => at, feed: (at: string) => ({ text: at }) };

  it('updates the open Round drawer title and submit button when the host language changes', async () => {
    const user = userEvent.setup();
    const props = makeProps(makeRoundData());
    const navigate = vi.fn();
    const view = (lang: 'ko' | 'en') => (
      <MenuQueryHost navigate={navigate} time={time} lang={lang}>
        <ProjectScreen {...props} projectId={ID} />
      </MenuQueryHost>
    );
    const { rerender } = render(view('ko'));
    await user.click(screen.getByRole('button', { name: 'Round 열기' }));
    const dialog = screen.getByRole('dialog', { name: 'Round 열기' });
    await user.type(within(dialog).getByRole('textbox', { name: '원본 소유자' }), 'team');

    rerender(view('en'));
    const translated = screen.getByRole('dialog', { name: 'Open Round' });
    expect(within(translated).getByRole('button', { name: 'Open Round' })).toHaveAttribute('type', 'submit');
    expect(within(translated).getByRole('textbox', { name: 'Source owner' })).toHaveValue('team');
  });

  it('ProjectScreen and roundOpen form render without Hangul UI copy', async () => {
    const user = userEvent.setup();
    render(
      <MenuQueryHost navigate={vi.fn()} time={time} lang="en">
        <ProjectScreen {...makeProps(makeRoundData())} projectId={ID} />
      </MenuQueryHost>,
    );
    expect(screen.getByRole('button', { name: 'Move to Beta' })).toBeTruthy();
    expect(screen.getByRole('list', { name: 'Stage' })).toBeTruthy();
    expect(screen.getByRole('tablist', { name: 'Development project detail' })).toBeTruthy();
    expect(screen.getByRole('columnheader', { name: 'Latest execution' })).toBeTruthy();
    assertNoHangulUi();

    await user.click(screen.getByRole('button', { name: 'Open Round' }));
    const dialog = screen.getByRole('dialog', { name: 'Open Round' });
    expect(screen.getByRole('textbox', { name: 'Source owner' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add sample' })).toBeTruthy();
    const submit = dialog.querySelector('button[type="submit"]');
    expect(submit).not.toBeNull();
    if (submit) await user.click(submit);
    expect(screen.getByText('Enter a source owner.')).toBeTruthy();
    assertNoHangulUi();
  });

  it('RoundScreen verify tab, rule/excerpt/opinion/issue drawers render without Hangul UI copy', async () => {
    const user = userEvent.setup();
    render(
      <MenuQueryHost navigate={vi.fn()} time={time} lang="en">
        <RoundScreen {...makeProps({ ...makeRoundData(), requests: { rows: [requestRow], total: 1 } })} project={bProject} roundId={ID} canGate canContribute canLink />
      </MenuQueryHost>,
    );
    expect(screen.getByLabelText('Selected attempt server verdict')).toBeTruthy();
    expect(screen.getByRole('tablist', { name: 'Round detail views' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Results · Issues' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Jump to human-reported items' })).toBeTruthy();
    expect(screen.getByRole('columnheader', { name: 'Rule · Detail' })).toBeTruthy();
    expect(screen.getByRole('columnheader', { name: 'Human-reported item · Detail' })).toBeTruthy();
    assertNoHangulUi(true);

    await user.click(screen.getByRole('button', { name: 'SYN-R001 open detail' }));
    expect(screen.getByRole('dialog', { name: /Rule detail/ })).toBeTruthy();
    expect(screen.getByText('Excerpt not loaded')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'View diagnostics for this rule' })).toBeTruthy();
    assertNoHangulUi(true);

    await user.click(screen.getByRole('button', { name: 'View excerpt' }));
    expect(screen.getByRole('dialog', { name: 'Log excerpt' })).toBeTruthy();
    assertNoHangulUi(true);
    await user.click(screen.getByRole('button', { name: 'Close' }));

    await user.click(within(screen.getByRole('table', { name: 'Rule results' })).getByRole('button', { name: 'SYN-R001 opinion history' }));
    expect(screen.getByRole('dialog', { name: 'Opinion history' })).toBeTruthy();
    assertNoHangulUi(true);
    await user.click(screen.getByRole('button', { name: 'Close' }));

    await user.click(screen.getByRole('button', { name: 'Sample issue' }));
    expect(screen.getByRole('dialog', { name: /Sample issue/ })).toBeTruthy();
    expect(screen.getByRole('list', { name: 'Occurrences · Linked evidence' })).toBeTruthy();
    assertNoHangulUi(true);
    await user.click(screen.getByRole('button', { name: 'Close' }));

    await user.click(screen.getByRole('button', { name: 'Register item' }));
    expect(screen.getByRole('dialog', { name: 'Register item' })).toBeTruthy();
    assertNoHangulUi(true);
  });

  it('RoundScreen diagnostics, discussion, source, history tabs, roundClose and fixed RequestRegister render without Hangul UI copy', async () => {
    const user = userEvent.setup();
    render(
      <MenuQueryHost navigate={vi.fn()} time={time} lang="en">
        <RoundScreen {...makeProps(makeRoundData())} project={bProject} roundId={ID} canGate canContribute />
      </MenuQueryHost>,
    );
    for (const tabName of ['Diagnostics', 'Round discussion', 'Source', 'Settings · History']) {
      fireEvent.mouseDown(screen.getByRole('tab', { name: tabName }), { button: 0 });
      assertNoHangulUi(true);
    }
    expect(screen.getByRole('table', { name: 'Attempt history' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Attempt 1' })).toBeTruthy();
    expect(screen.getByRole('columnheader', { name: 'Server verdict' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Register request' }));
    expect(screen.getByText('Round 3 · Selection locked')).toBeTruthy();
    assertNoHangulUi(true);
    await user.click(screen.getByRole('button', { name: 'Close' }));
    await user.click(screen.getByRole('button', { name: 'Close Round' }));
    expect(screen.getByText(/Closing a Round cannot be undone/)).toBeTruthy();
    assertNoHangulUi(true);
  });

  it('GatePanel renders and validates in English without Hangul UI copy', async () => {
    const user = userEvent.setup();
    render(
      <MenuQueryHost navigate={vi.fn()} time={time} lang="en">
        <GatePanel {...makeProps(makeRoundData())} round={bRound} selectedAttempt={{ id: 'other', attemptNo: 2 }} />
      </MenuQueryHost>,
    );
    expect(screen.getByRole('region', { name: 'Gate decision' })).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Server decision basis' })).toBeTruthy();
    expect(screen.getByRole('radio', { name: 'Exception' })).toBeTruthy();
    await user.click(screen.getByRole('radio', { name: 'Exception' }));
    await user.click(screen.getByRole('button', { name: 'Record Gate decision' }));
    expect(screen.getByText('Enter a decision reason.')).toBeTruthy();
    assertNoHangulUi();
  });
});

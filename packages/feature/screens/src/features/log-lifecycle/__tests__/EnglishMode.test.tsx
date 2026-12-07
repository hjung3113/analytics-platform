import { useState } from 'react';
import { computeAccessibleName, getRole } from 'dom-accessibility-api';
import { createPortal } from 'react-dom';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MenuQueryHost } from '../../../lib/host/MenuQueryHost';
import type { Attempt, DiagnosticItem, DiagnosticList, GateDecision, LifecycleApi, Model, Project, QueueStatus, ReadState, RequestDetail, RequestRow, Round, RoundDetail, RuleResult, ScreenProps, ValidationIssueDetail, ValidationIssueRow } from '../contracts';
import { LifecycleForm } from '../forms';
import { GatePanel } from '../GatePanel';
import { ModelsScreen } from '../ModelsScreen';
import { ProjectScreen } from '../ProjectScreen';
import { RequestDrawer, RequestRegister, RequestsScreen } from '../RequestsScreen';
import { RoundFrame, RoundScreen } from '../RoundScreen';
import type { VfBinding, VfDetail, VfFollowup, VfReview, VfRow } from '../VfReview.types';
import { VfReviewDrawer } from '../VfReviewDrawer';
import { VfReviewPanel } from '../VfReviewPanel';
import { useVfWriteController } from '../VfWriteController';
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

function assertNoHangulUi() {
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
      if (mock) exceptions.set(node, node.data);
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
    assertNoHangulUi();

    await user.click(screen.getByRole('button', { name: 'SYN-R001 · Match open detail' }));
    expect(screen.getByRole('dialog', { name: /Rule detail/ })).toBeTruthy();
    expect(screen.getByText('Excerpt not loaded')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'View diagnostics for this rule' })).toBeTruthy();
    assertNoHangulUi();

    await user.click(screen.getByRole('button', { name: 'View excerpt' }));
    expect(screen.getByRole('dialog', { name: 'Log excerpt' })).toBeTruthy();
    assertNoHangulUi();
    await user.click(screen.getByRole('button', { name: 'Close' }));

    await user.click(within(screen.getByRole('table', { name: 'Rule results' })).getByRole('button', { name: 'SYN-R001 opinion history' }));
    expect(screen.getByRole('dialog', { name: 'Opinion history' })).toBeTruthy();
    assertNoHangulUi();
    await user.click(screen.getByRole('button', { name: 'Close' }));

    await user.click(screen.getByRole('button', { name: 'Sample issue' }));
    expect(screen.getByRole('dialog', { name: /Sample issue/ })).toBeTruthy();
    expect(screen.getByRole('list', { name: 'Occurrences · Linked evidence' })).toBeTruthy();
    assertNoHangulUi();
    await user.click(screen.getByRole('button', { name: 'Close' }));

    await user.click(screen.getByRole('button', { name: 'Register item' }));
    expect(screen.getByRole('dialog', { name: 'Register item' })).toBeTruthy();
    assertNoHangulUi();
  });

  it.each<{ lang: 'ko' | 'en'; name: string; wrap: boolean }>([
    { lang: 'en', name: 'Round detail views', wrap: true },
    { lang: 'ko', name: 'Round 상세 보기', wrap: false },
  ])('wraps the Round tab list only in English ($lang)', ({ lang, name, wrap }) => {
    render(
      <MenuQueryHost navigate={vi.fn()} time={time} lang={lang}>
        <RoundScreen {...makeProps(makeRoundData())} project={bProject} roundId={ID} />
      </MenuQueryHost>,
    );
    expect(screen.getByRole('tablist', { name }).classList.contains('flex-wrap')).toBe(wrap);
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
      assertNoHangulUi();
    }
    expect(screen.getByRole('table', { name: 'Attempt history' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Attempt 1' })).toBeTruthy();
    expect(screen.getByRole('columnheader', { name: 'Server verdict' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Register request' }));
    expect(screen.getByText('Round 3 · Selection locked')).toBeTruthy();
    assertNoHangulUi();
    await user.click(screen.getByRole('button', { name: 'Close' }));
    await user.click(screen.getByRole('button', { name: 'Close Round' }));
    expect(screen.getByText(/Closing a Round cannot be undone/)).toBeTruthy();
    assertNoHangulUi();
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

const vfBinding: VfBinding = {
  verdictRevision: 'rev-1', snapshotDigest: 'a'.repeat(64), claimDigest: 'b'.repeat(64),
  membershipDigest: 'c'.repeat(64), evidenceDigest: 'd'.repeat(64), ruleDigest: 'e'.repeat(64),
};
const vfProject: Project = {
  id: ID, modelId: ID, model: { code: 'ETCH-300', name: '식각', vendorName: '한빛설비' },
  softwareId: null, stage: 'alpha', kind: 'new', owner: { id: ID, displayName: '김개발' },
  targetDate: null, nextStages: ['beta'], reopenTo: null, openRound: { id: ID, seq: 3 },
  gateTarget: 'beta', gate: { latest: null }, version: '1',
};
const vfAttempt = {
  id: ID, attemptNo: 1, outcome: 'succeeded', workerActorId: ID, verdict: 'incomplete', manifestMatches: true,
  counts: {}, requiredUnchecked: 0, ruleCount: 1, startedAt: AT, endedAt: AT, ruleSetRevision: 'r1', inputManifestDigest: '',
};
const vfRequest: RequestDetail = {
  ...requestRow, id: ID, roundId: ID, attempts: [vfAttempt], cancelReason: null,
};
const vfRow = (itemId: string, overrides: Partial<VfRow> = {}): VfRow => ({
  roundId: ID, requestId: ID, attemptId: ID, projectId: ID, modelId: ID, modelCode: 'ETCH-300',
  softwareLabel: '1.0', roundSeq: 3, itemId, itemKind: 'single', reviewKind: 'defect_candidate',
  reviewState: 'decidable', stale: false, pending: true, waitingReason: 'undecided',
  currentDecision: null, previousDecision: null, decisionVersion: 0, validationIssueId: null,
  confirmedDefect: false, staleReconfirmEligible: false, applyState: 'unapplied',
  ...overrides,
});
const vfDetail = (itemId: string, overrides: Partial<VfDetail> = {}): VfDetail => ({
  ...vfRow(itemId, overrides), binding: vfBinding, reason: null,
  candidateReasonCode: 'end_event_missing',
  evidenceRefs: [{ artifactId: 'vf-review', sha256: 'a'.repeat(64), locator: `artifact:vf-review.${itemId}`, contentClass: 'synthetic', mediaType: 'application/json' }],
  ruleResultIds: ['rule-1'], checkIds: [itemId], memberCount: 1, decisions: [], hasMoreDecisions: false,
  ...overrides,
});
const vfFollowup = (overrides: Partial<VfFollowup> = {}): VfFollowup => ({
  followupId: 'f-1', kind: 'apply', state: 'succeeded', verdictRevision: 'rev-1',
  decisionSetDigest: 'f'.repeat(64), createdAt: AT, requestedByActorId: 'actor-1',
  cancelledAt: null, cancelledByActorId: null, attemptNo: 1, failureCode: null,
  unchanged: false, late: false, exportDigest: null,
  reportRef: { artifactId: 'rep-1', sha256: '9'.repeat(64), mediaType: 'text/html', locator: 'artifact:rep-1', contentClass: 'synthetic' },
  frozenDecisions: null,
  ...overrides,
});

function makeVfReview(overrides: Partial<VfReview> = {}): VfReview {
  const decA = { decisionId: 'd-1', choice: 'confirm' as const, actor: { id: 'a-1', displayName: '검토자 A' }, recordedAt: AT, version: 1 };
  const decB = { decisionId: 'd-2', choice: 'close_unverified' as const, actor: { id: 'a-2', displayName: '검토자 B' }, recordedAt: AT, version: 1 };
  return {
    verdictRevision: 'rev-1', decisionSetDigest: 'f'.repeat(64),
    counts: { all: 4, pending: 2, stale: 1, hold: 1, missing: 1 },
    rows: [
      vfRow('VF-001', { pending: false, waitingReason: null, currentDecision: decA, decisionVersion: 1 }),
      vfRow('VF-002'),
      vfRow('VF-003', { reviewState: 'hold', pending: false, waitingReason: null }),
      vfRow('VF-004', { stale: true, previousDecision: decB, reviewKind: 'review_candidate' }),
    ],
    selected: null, nextCursor: 'page-2',
    followups: {
      open: null,
      lastSuccessfulApply: vfFollowup(),
      history: [
        vfFollowup({ followupId: 'f-1', kind: 'apply', state: 'succeeded', unchanged: true, late: true }),
        vfFollowup({ followupId: 'f-2', kind: 'remerge', state: 'failed', failureCode: 'worker_export_io', reportRef: null }),
      ],
      hasMoreHistory: true, updateNeeded: true,
    },
    apply: {
      included: [{ itemId: 'VF-001', itemKind: 'single', reviewKind: 'defect_candidate', decision: decA }],
      excluded: [{ itemId: 'VF-002', itemKind: 'single', reviewKind: 'defect_candidate', reason: 'pending' }],
      missingCount: 1,
    },
    canDecide: true, canRequestFollowup: true,
    ...overrides,
  };
}

function assertNoHangulInTree(mockValues = new Map<Element, string[]>()) {
  const original = new Map<Text, string>();
  try {
    for (const [element, values] of mockValues) {
      for (const node of element.childNodes) {
        if (!(node instanceof Text)) continue;
        original.set(node, node.data);
        node.data = values.reduce((text, value) => text.replace(value, ''), node.data);
      }
    }
    expect(document.body.textContent).not.toMatch(HANGUL);
    // jest-dom computes accessible names, including names assembled via labels or descendant text.
    for (const element of document.body.querySelectorAll('*')) {
      expect(element).not.toHaveAccessibleName(HANGUL);
    }
  } finally {
    for (const [node, text] of original) node.data = text;
  }
}

function reviewActorCells() {
  return new Map<Element, string[]>(['검토자 A', '검토자 B'].map(actor => [screen.getByText(actor, { selector: 'td' }), [actor]]));
}

function VfPanelHost({ review, initialItem = 'VF-002' }: { review: VfReview; initialItem?: string }) {
  const [itemId, setItemId] = useState(initialItem);
  const props = makeProps({ vfReviewItems: review });
  const read = props.api.useRead;
  const missingPage = { ...review, rows: [vfRow('VF-005', { reviewState: 'missing' })], nextCursor: null };
  const api: LifecycleApi = {
    ...props.api,
    useRead: <T,>(name: string, params: Record<string, unknown>) => name === 'vfReviewItems'
      && Array.isArray(params.exceptions) && params.exceptions.includes('missing')
      ? { status: 'done', data: missingPage as T, retry: vi.fn() }
      : read<T>(name, params),
  };
  const drawer = props.ui.drawer;
  const ui = { ...props.ui, drawer: (panel: Parameters<typeof drawer>[0]) => createPortal(drawer(panel), document.body) };
  const target = { roundId: ID, requestId: ID, attemptId: ID };
  const writes = useVfWriteController({
    api, target, sessionGeneration: 'gen-en', workspaceId: 'ws-1', epoch: 0, onWithdraw: vi.fn(),
  });
  return <>
    {writes.slot}
    <VfReviewPanel
      api={api} ui={ui} writes={writes} target={target}
      itemId={itemId} roundSeq={3} attemptNo={1} roundOpen
      ruleLabels={{ 'rule-1': 'HEAD-005' }} drawerAvailable
      resolveVfReport={ref => `https://reports.internal.example/vf/${ref.artifactId}`}
      onItem={setItemId} onOpenRule={vi.fn()} onAnswer={vi.fn()} onWithdraw={vi.fn()}
    />
  </>;
}

describe('Scope C screens in English mode (#3722)', () => {
  const time = { list: (at: string) => at, summary: (at: string) => at, feed: (at: string) => ({ text: at }) };

  it('VfReviewPanel renders table, filters, pagination and follow-up summary without Hangul (#3722)', () => {
    const review = makeVfReview();
    render(
      <MenuQueryHost navigate={vi.fn()} time={time} lang="en">
        <VfPanelHost review={review} initialItem="" />
      </MenuQueryHost>,
    );
    expect(screen.getByRole('table', { name: 'Log validation items' })).toBeTruthy();
    expect(screen.getByRole('group', { name: 'Log validation items' })).toBeTruthy();
    expect(screen.getByRole('radiogroup', { name: 'Waiting reason' })).toBeTruthy();
    expect(screen.getByRole('radio', { name: 'All 4' })).toBeTruthy();
    expect(screen.getByRole('radio', { name: 'Decision needed 2' })).toBeTruthy();
    // A segment is an inline-flex item: a space between label and count as its direct children collapses («All4»), so both sit in one inline box.
    for (const name of ['All 4', 'Decision needed 2']) {
      const segment = screen.getByRole('radio', { name });
      expect([...segment.childNodes].map(node => node.nodeType)).toEqual([Node.ELEMENT_NODE]);
      expect(segment.firstElementChild?.textContent).toBe(name);
    }
    expect(screen.getByRole('button', { name: 'Evidence changed 1' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'On hold 1' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Missing 1' })).toBeTruthy();
    expect(screen.getByText('Log validation item')).toBeTruthy();
    expect(screen.getByText('Current decision')).toBeTruthy();
    expect(screen.getByText('Kind')).toBeTruthy();
    expect(screen.getByText('Decided by')).toBeTruthy();
    expect(screen.getByText('Decided at')).toBeTruthy();
    expect(screen.getByText('Close unverified (prev)')).toBeTruthy();
    expect(screen.getByText('Evidence changed · Re-decide')).toBeTruthy();
    expect(screen.getAllByText('Defect candidate').length).toBeGreaterThan(0);
    expect(screen.getByText('Review candidate')).toBeTruthy();
    expect(screen.getByText('Page 1')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Previous' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Next' })).toBeEnabled();
    assertNoHangulInTree(reviewActorCells());
  });

  it('VfReviewDrawer renders detail, decide form, validation errors and switches lang cleanly (#3722)', async () => {
    const user = userEvent.setup();
    const detail = vfDetail('VF-002', {
      decisions: [{ decisionId: 'd-0', choice: 'reject', actor: { id: 'a-1', displayName: '검토자 A' }, recordedAt: AT, version: 1, reason: '기존 사유' }],
      hasMoreDecisions: true,
    });
    const review = makeVfReview({ selected: detail });
    const ui = (lang: 'ko' | 'en') => (
      <MenuQueryHost navigate={vi.fn()} time={time} lang={lang}>
        <VfPanelHost review={review} initialItem="VF-002" />
      </MenuQueryHost>
    );
    const { rerender } = render(ui('ko'));
    const koDrawer = within(screen.getByRole('dialog', { name: '로그 검증 항목 상세' }));
    await user.click(koDrawer.getByRole('button', { name: '결정 기록' }));
    expect(koDrawer.getByText('결정을 선택해 주세요.')).toBeTruthy();
    expect(koDrawer.getByText('결정 사유를 입력해 주세요.')).toBeTruthy();

    rerender(ui('en'));
    const enDrawer = within(screen.getByRole('dialog', { name: 'Item detail' }));
    expect(enDrawer.getByText('Round 3 · attempt #1')).toBeTruthy();
    expect(enDrawer.getByRole('region', { name: 'Log validation evidence' })).toBeTruthy();
    expect(enDrawer.getByRole('button', { name: 'Open HEAD-005' })).toBeTruthy();
    expect(enDrawer.getByRole('radiogroup', { name: 'Decision' })).toBeTruthy();
    expect(enDrawer.getByRole('radio', { name: 'Confirm' })).toBeTruthy();
    expect(enDrawer.getByRole('radio', { name: 'Reject' })).toBeTruthy();
    expect(enDrawer.getByRole('radio', { name: 'Close unverified' })).toBeTruthy();
    expect(enDrawer.getByText('Confirmed defect (shown in Log validation defects)')).toBeTruthy();
    expect(enDrawer.getByText(/Reason \(one line\)/)).toBeTruthy();
    expect(enDrawer.getByText('· Required')).toBeTruthy();
    expect(enDrawer.getByText('Select a decision.')).toBeTruthy();
    expect(enDrawer.getByText('Enter a decision reason.')).toBeTruthy();
    expect(enDrawer.getByRole('button', { name: 'Record decision' })).toBeTruthy();
    expect(enDrawer.getByRole('button', { name: 'Decision history' })).toBeTruthy();
    assertNoHangulInTree(reviewActorCells());
  });

  it('VfReviewDrawer renders conflict, hold and missing states without Hangul (#3722)', () => {
    const conflictItem = vfDetail('VF-001', {
      decisionVersion: 1,
      currentDecision: { decisionId: 'd-1', choice: 'reject', actor: { id: 'a-1', displayName: '검토자 A' }, recordedAt: AT, version: 1 },
      reason: '기존 사유',
    });
    const holdItem = vfDetail('VF-003', { reviewState: 'hold', pending: false, waitingReason: null, holdReasonCode: 'synthetic_hold' });
    const missingItem = vfDetail('VF-006', { reviewState: 'missing', pending: false, waitingReason: null });
    render(
      <MenuQueryHost navigate={vi.fn()} time={time} lang="en">
        <VfReviewDrawer
          item={conflictItem} ruleLabels={{}} onOpenRule={vi.fn()} canDecide
          draft={{ choice: 'confirm', reason: 'My reason', baseVersion: 0, baseBinding: vfBinding }}
          onChangeDraft={vi.fn()} onDismissDraft={vi.fn()} onSubmit={vi.fn()}
        />
        <VfReviewDrawer item={holdItem} ruleLabels={{}} onOpenRule={vi.fn()} />
        <VfReviewDrawer item={missingItem} ruleLabels={{}} onOpenRule={vi.fn()} />
      </MenuQueryHost>,
    );
    const superseded = screen.getByText('검토자 A already recorded ‘Reject’.');
    const latest = screen.getByText('Latest decision: Reject · 검토자 A · 기존 사유');
    expect(screen.getByText('Your selection: Confirm · Reason: My reason')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Re-record my decision' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy();
    expect(screen.getByText('Hold reason')).toBeTruthy();
    expect(screen.getByText(/Cannot decide now\. You can review again after log validation remerge\./)).toBeTruthy();
    expect(screen.getByText(/missing from the current log validation results/)).toBeTruthy();
    assertNoHangulInTree(new Map([
      [screen.getByText('검토자 A', { selector: 'dd' }), ['검토자 A']],
      [screen.getByText('기존 사유', { selector: 'dd' }), ['기존 사유']],
      [superseded, ['검토자 A']],
      [latest, ['검토자 A', '기존 사유']],
    ]));
  });

  it('VfFollowupSection renders status, history, apply confirm and cancel dialog without Hangul (#3722)', async () => {
    const user = userEvent.setup();
    const open = vfFollowup({ followupId: 'f-open', kind: 'remerge', state: 'claimed', reportRef: null });
    const reviewWithOpen = makeVfReview({
      followups: {
        open,
        lastSuccessfulApply: null,
        history: [open, vfFollowup({ followupId: 'f-fail', kind: 'apply', state: 'failed', failureCode: 'worker_export_io', reportRef: null })],
        hasMoreHistory: true, updateNeeded: false,
      },
    });
    const { rerender } = render(
      <MenuQueryHost navigate={vi.fn()} time={time} lang="en">
        <VfPanelHost review={makeVfReview()} initialItem="" />
      </MenuQueryHost>,
    );
    const section = within(screen.getByRole('region', { name: 'Log validation follow-up requests' }));
    expect(section.getByText('Decisions changed after apply · Re-apply needed')).toBeTruthy();
    expect(section.getAllByRole('link', { name: 'Open report' }).length).toBeGreaterThan(0);
    expect(section.getByText(/Worker error code: worker_export_io/)).toBeTruthy();
    expect(section.getByText('Applied late')).toBeTruthy();
    expect(section.getByText('More earlier follow-up history exists.')).toBeTruthy();

    await user.click(section.getByRole('button', { name: 'Apply review set' }));
    const applyDialog = within(screen.getByRole('alertdialog'));
    expect(applyDialog.getByText('1 included decision')).toBeTruthy();
    expect(applyDialog.getByText('2 excluded items')).toBeTruthy();
    expect(applyDialog.getByRole('button', { name: 'Create request' })).toBeTruthy();
    assertNoHangulInTree(reviewActorCells());
    await user.click(applyDialog.getByRole('button', { name: 'Cancel' }));

    await user.click(section.getByRole('button', { name: 'Request remerge' }));
    const remergeDialog = within(screen.getByRole('alertdialog', { name: 'Request remerge' }));
    assertNoHangulInTree(reviewActorCells());
    await user.click(remergeDialog.getByRole('button', { name: 'Cancel' }));

    rerender(
      <MenuQueryHost navigate={vi.fn()} time={time} lang="en">
        <VfPanelHost review={reviewWithOpen} initialItem="" />
      </MenuQueryHost>,
    );
    await user.click(within(screen.getByTestId('vf-followups')).getByRole('button', { name: 'Cancel request' }));
    const cancelDialog = within(screen.getByRole('alertdialog'));
    expect(cancelDialog.getByText('Cancel log validation follow-up request')).toBeTruthy();
    expect(cancelDialog.getByText(/Cancellation reason \(one line\)/)).toBeTruthy();
    expect(cancelDialog.getByText('· Required')).toBeTruthy();
    await user.click(cancelDialog.getByRole('button', { name: 'Cancel request' }));
    expect(cancelDialog.getByText('Enter a cancellation reason.')).toBeTruthy();
    assertNoHangulInTree(reviewActorCells());
  });

  it('RoundScreen vfCopy call sites render in English when lang="en" (#3722)', async () => {
    const user = userEvent.setup();
    const review = makeVfReview();
    const props = makeProps({
      roundDetail,
      requests: { rows: [requestRow], total: 1 },
      requestDetail: vfRequest,
      ruleResults: { rows: [], total: 0 },
      validationIssues: { rows: [] },
      vfReviewItems: review,
    });
    props.canGate = true;
    props.ui = { ...props.ui, page: ({ primaryAction, children }) => <>
      {primaryAction && <button type="button" onClick={primaryAction.onSelect}>Open primary action</button>}
      {children}
    </> };
    const { rerender } = render(
      <MenuQueryHost navigate={vi.fn()} time={time} lang="en">
        <RoundFrame {...props} roundId={ID} projectId={ID} projectQuery={{ status: 'done', data: vfProject, retry: vi.fn() }} />
      </MenuQueryHost>,
    );
    const summaryBtn = screen.getByRole('button', { name: 'Log validation · Decision needed 2 · Evidence changed 1 · Apply update needed' });
    expect(summaryBtn).toBeTruthy();
    const vfTab = screen.getByRole('tab', { name: 'Log validation items 2' });
    expect(vfTab.textContent).not.toMatch(HANGUL);
    await user.click(screen.getByRole('button', { name: 'Open primary action' }));
    const gateDialog = within(screen.getByRole('dialog'));
    expect(gateDialog.getByRole('button', { name: 'Log validation items · Decision needed 2 · On hold 1 · Apply update needed · Separate from Gate decision' })).toBeTruthy();

    const noSnapshotProps = makeProps({
      roundDetail,
      requests: { rows: [requestRow], total: 1 },
      requestDetail: vfRequest,
      ruleResults: { rows: [], total: 0 },
      validationIssues: { rows: [] },
      vfReviewItems: { ...review, verdictRevision: null },
    });
    noSnapshotProps.state = { view: 'vf-review', request: ID, attempt: ID };
    rerender(
      <MenuQueryHost navigate={vi.fn()} time={time} lang="en">
        <RoundFrame {...noSnapshotProps} roundId={ID} projectId={ID} projectQuery={{ status: 'done', data: vfProject, retry: vi.fn() }} />
      </MenuQueryHost>,
    );
    await waitFor(() => expect(screen.getByText('No log validation items for this attempt.')).toBeTruthy());
  });
});

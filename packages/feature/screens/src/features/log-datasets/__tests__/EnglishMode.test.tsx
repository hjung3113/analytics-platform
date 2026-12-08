// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import type { HostSeam } from '../../../lib/host/host-seam';
import { MenuQueryHost } from '../../../lib/host/MenuQueryHost';
import { BaselinePanel } from '../BaselinePanel';
import { ComparisonPanel, RerunPanel } from '../ComparisonPanel';
import type { Baseline, Comparison, Dataset, DatasetDetail, DatasetApi, DatasetListParts, Page, Presentation, Revision, Run, ScreenProps, SuiteDetail, WriteResult } from '../contracts';
import { DatasetScreen } from '../DatasetScreen';
import { DatasetsScreen } from '../DatasetsScreen';
import { ReadView, WriteError } from '../presentation';
import { RequestDrawer, RunsPanel } from '../RunsPanel';

/** English mode (#3761): every string of the dataset screens comes from `messages.ts`; fixtures are ASCII, so any Hangul is a leak. */
beforeAll(() => {
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.scrollIntoView ??= () => {};
});
afterEach(cleanup);

const AT = '2026-11-08T11:40:00Z';
const HANGUL = /[\uAC00-\uD7A3\u3131-\u318E]/;
const time: NonNullable<HostSeam['time']> = { list: () => 'list-time', summary: () => 'summary-time', feed: () => ({ text: 'feed-time', title: 'feed-time' }) };
const ui: Presentation = {
  page: ({ children, primaryAction, crumbs }) => <nav aria-label={crumbs?.map(c => c.label).join(',')}>{primaryAction}{children}</nav>,
  cellLink: ({ children, onClick, label }) => <button type="button" aria-label={label} onClick={onClick}>{children}</button>,
  table: ({ title, rows, columns, search, pageControls, summary, pagination, loading, rowAction }) => <section aria-label={title}>{search}{pageControls}{loading ? <p>Loading…</p> : summary}<table><thead><tr>{columns.map(c => <th key={c.id}>{c.header}</th>)}</tr></thead><tbody>{rows.map(r => <tr key={r.id}>{columns.map(c => <td key={c.id}>{c.cell(r)}</td>)}<td><button type="button" onClick={() => rowAction?.open(r)}>{rowAction?.label(r)}</button></td></tr>)}</tbody></table>{pagination}</section>,
  drawer: ({ title, body, footer, requestClose }) => <div role="dialog" aria-label={String(title)}>{body}{footer}<button type="button" onClick={requestClose}>Close</button></div>,
  timeline: events => <div>{events.map(e => <p key={e.id}>{e.kind} {e.selfApproved ? 'Self-approved' : ''}</p>)}</div>,
  trust: reasons => <div>{reasons.join(' ')}</div>,
};
const owner = { id: 'me', displayName: 'Kim Review' };
const dataset: DatasetDetail = { id: 'ds', name: 'Power recovery boundary 01', purpose: null, owner, shareScope: 'private', modelIds: [], scenarioTags: ['normal', 'partial_support'], status: 'active', synthetic: true, revisionCount: 1, latestRevisionSeq: 3, version: '1', createdAt: AT, updatedAt: AT, revisions: [] };
const revision: Revision = { id: 'rev', seq: 3, sourceOwner: 'team', fileCount: 2, digest: 'sha256:abc', inputMeta: {}, note: null, createdBy: owner, createdAt: AT, availability: 'available', availabilityChecked: true, files: [{ fileRef: 'file-1', order: 1, sha256: 'abc', state: 'available' }], baselines: { draftCount: 1, supersededCount: 0, approved: null } };
const baseline: Baseline = { id: 'b', datasetId: 'ds', datasetRevisionId: 'rev', revisionSeq: 3, seq: 2, status: 'draft', profilePin: {}, expectationCount: 1, scopeCount: 1, author: owner, approvedBy: null, approvedAt: null, version: '4', stale: null, expectedScope: ['R-01'], expectations: [{ ruleId: 'R-01', expected: 'PASS', exception: { reason: 'input exception', scope: 'whole scenario' }, evidence: [{ fileRef: 'file-1', line: 120 }] }], events: [{ id: 'e', kind: 'created', actor: owner, before: null, after: null, reason: 'initial', selfApproved: true, at: AT }] };
const suite: SuiteDetail = { id: 'suite', name: 'Regression bundle', engineProfileRef: null, items: [{ ordinal: 1, restricted: false, datasetId: 'ds', datasetName: dataset.name, datasetRevisionId: 'rev', baselineId: 'b', resolvesTo: { ok: true, revisionId: 'rev', revisionSeq: 3, baselineId: 'b', baselineSeq: 2 } }], version: '1' };
const run: Run = { id: 'run', suiteId: 'suite', state: 'succeeded', createdAt: AT, engineProfileRef: null, items: [{ ordinal: 1, restricted: false, datasetId: 'ds', revisionSeq: 3, baselineSeq: 2, requestState: 'succeeded', attemptCount: 1, latestVerdict: null }] };
const comparison: Comparison = { run: { id: 'run', suiteId: 'suite', state: 'succeeded', createdAt: AT }, items: [{ ordinal: 1, restricted: false, datasetId: 'ds', datasetName: dataset.name, datasetRevisionId: 'rev', revisionSeq: 3, baselineId: 'b', baselineSeq: 2, requestState: 'succeeded', baselineStale: null, observed: { attemptId: 'attempt', attemptNo: 1, ruleSetRevision: 'rs-12' }, counts: { regressed: 0, new: 0, fixed: 0, not_comparable: 1, missing: 0, unchanged: 0 }, coverage: { scopeCount: 1, executedCount: 0, notExecutedCount: 1, requiredGapCount: 1, ratio: 0, notExecuted: [{ ruleId: 'R-01', reason: 'not_checked', required: true }] }, labelCount: 0 }], rules: { total: 1, rows: [{ ordinal: 1, ruleId: 'R-01', expected: 'PASS', observed: 'NOT_CHECKED', required: true, classification: 'not_comparable', label: null }] }, labels: { total: 0 } };
function props(data: Record<string, unknown> = {}, result?: WriteResult) {
  const runAction = vi.fn().mockResolvedValue(result ?? { outcome: 'ok', data: {}, version: null, fieldErrors: [] });
  const api: DatasetApi = { useRead: <T,>(name: string, _params: Params, enabled = true) => ({ status: enabled && data[name] ? 'done' : 'loading', data: (enabled ? data[name] : null) as T | null, completedAt: Date.parse(AT), retry: vi.fn() }), useAction: () => ({ pending: false, run: runAction }) };
  const renderList = (parts: DatasetListParts) => {
    const page = data.datasets as Page<Dataset> | undefined;
    return <>{ui.table({ ...parts, rows: page?.rows ?? [], loading: !page })}{page?.total === 0 && parts.emptyText && <div role="status">{parts.emptyText}{parts.emptyBody && <p>{parts.emptyBody}</p>}</div>}</>;
  };
  return { api, ui, renderList, actorId: 'me', canManage: true, canApprove: true, canRun: true, navigate: vi.fn() } satisfies ScreenProps & { renderList: typeof renderList };
}
type Params = Record<string, unknown>;
function mount(node: ReactNode, lang: 'ko' | 'en' = 'en') { return render(<MenuQueryHost time={time} lang={lang}>{node}</MenuQueryHost>); }
/** Every text node, name attribute and placeholder in the document must be English: fixtures are ASCII, so any Hangul is a leak. */
function assertNoHangulUi() {
  const leaks: string[] = [];
  for (const el of document.body.querySelectorAll('*')) {
    const text = [...el.childNodes].filter(node => node instanceof Text).map(node => node.textContent).join('');
    if (HANGUL.test(text)) leaks.push(`text "${text}" on ${el.tagName}`);
    for (const attr of ['aria-label', 'placeholder', 'title', 'alt']) {
      const value = el.getAttribute(attr) ?? '';
      if (HANGUL.test(value)) leaks.push(`${attr} "${value}" on ${el.tagName}`);
    }
  }
  expect(leaks).toEqual([]);
}

describe('dataset screens in English mode (#3761)', () => {
  it('names the list search, filters, headers and badges in English', () => {
    mount(<DatasetsScreen {...props({ datasets: { rows: [dataset, { ...dataset, id: 'ds2', name: 'Archived set', status: 'archived', synthetic: false, scenarioTags: [], modelIds: [], latestRevisionSeq: null, owner: { id: 'x', displayName: '' } }], total: 2 } })} />);
    const table = screen.getByRole('region', { name: 'Test datasets' });
    const search = screen.getByRole('searchbox', { name: 'Search datasets' });
    expect(search).toHaveAttribute('placeholder', 'Search dataset name or purpose');
    expect(screen.getByRole('combobox', { name: 'State' })).toBeTruthy();
    expect(screen.getByRole('combobox', { name: 'Sort' })).toBeTruthy();
    for (const header of ['Name', 'Tags', 'Model scope', 'Latest Revision', 'Owner', 'Updated']) expect(within(table).getByRole('columnheader', { name: header })).toBeTruthy();
    expect(within(table).getByText('Synthetic')).toBeTruthy();
    expect(within(table).getByText('Normal · Partly unsupported Rules')).toBeTruthy();
    expect(within(table).getAllByText('None').length).toBeGreaterThan(0);
    expect(within(table).getAllByText('Any model').length).toBeGreaterThan(0);
    expect(within(table).getByText('Name unavailable')).toBeTruthy();
    expect(within(table).getByRole('button', { name: 'Open Power recovery boundary 01' })).toBeTruthy();
    assertNoHangulUi();
  });
  it('explains an empty list and its filters in English', async () => {
    mount(<DatasetsScreen {...props({ datasets: { rows: [], total: 0 } })} />);
    expect(screen.getByText('No active Test dataset.')).toBeTruthy();
    expect(screen.getByText('Set the state to All to see archived datasets.')).toBeTruthy();
    const user = userEvent.setup();
    await user.click(screen.getByRole('combobox', { name: 'State' }));
    await user.click(screen.getByRole('option', { name: 'All states' }));
    expect(screen.getByText('No registered Test dataset.')).toBeTruthy();
    expect(screen.getByText(/No Test dataset is registered in this Workspace yet/)).toBeTruthy();
    assertNoHangulUi();
  });
  it('reads the detail overview, the file list and the Revision history in English', async () => {
    mount(<DatasetScreen {...props({ datasetDetail: { ...dataset, revisions: [revision, { ...revision, id: 'old', seq: 2, availability: 'unverified' }] } })} datasetId="ds" />);
    expect(document.querySelector('nav')?.getAttribute('aria-label')).toBe('Test datasets');
    expect(screen.getByRole('tablist', { name: 'Test dataset detail tabs' })).toBeTruthy();
    for (const name of ['Overview', 'Revision', 'Baseline', 'Regression runs', 'Comparison']) expect(screen.getByRole('tab', { name })).toBeTruthy();
    expect(screen.getByText('Synthetic')).toBeTruthy();
    expect(screen.getAllByText('Source verified').length).toBeGreaterThan(0);
    expect(screen.getByText('Dataset overview')).toBeTruthy();
    expect(screen.getByText('No registered purpose.')).toBeTruthy();
    expect(screen.getByText('Private · Owner only')).toBeTruthy();
    expect(screen.getByText('Sample list · r3 · fixed order')).toBeTruthy();
    expect(screen.getByText('Encoding not set · Format not set · Manifest digest')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Open file-1 in Explore' })).toBeDisabled();
    assertNoHangulUi();
    await userEvent.setup().click(screen.getByRole('tab', { name: 'Revision' }));
    expect(await screen.findByText((_, el) => el?.tagName === 'P' && el.textContent === 'r3 · 2 files · feed-time')).toBeTruthy();
    expect(screen.getAllByText('No note').length).toBeGreaterThan(0);
    expect(screen.getByText('Source unverified')).toBeTruthy();
    assertNoHangulUi();
  });
  it('shows the Baseline tab with its approval block, pin and history in English', () => {
    mount(<BaselinePanel {...props({ baselines: { rows: [baseline, { ...baseline, id: 'ok', seq: 1, status: 'approved', approvedBy: owner, approvedAt: AT, profilePin: { specPinHidden: true, ruleSetRevision: 'approved-rules' }, stale: { state: 'stale', reasons: ['file_hash_changed', 'spec_pin_changed'], unknown: ['parser'] } }] }, baselineDetail: baseline }, { outcome: 'forbidden', data: null, version: null, fieldErrors: [] })} canApprove={false} dataset={dataset} revisionId="rev" />);
    expect(screen.getByRole('combobox', { name: 'Select Baseline' })).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Baseline b2 expectations' })).toBeTruthy();
    for (const header of ['Rule', 'Expected', 'Exception', 'Evidence location']) expect(screen.getByRole('columnheader', { name: header })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'View R-01 full exception' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'View R-01 all evidence locations' })).toBeTruthy();
    expect(screen.getByText(/^Approved b1 · Draft b2 · r3 pinned/)).toBeTruthy();
    expect(screen.getByText('Stale')).toBeTruthy();
    expect(screen.getByText('File hash changed')).toBeTruthy();
    expect(screen.getByText('Spec pin changed')).toBeTruthy();
    expect(screen.getByText(/Unknown: Parser/)).toBeTruthy();
    expect(screen.getByText(/Spec Unavailable \(no read permission\) · RuleSet approved-rules · Parser Unpinned · Execution profile Unpinned/)).toBeTruthy();
    expect(screen.getAllByText(/You do not have permission to approve a Baseline/).length).toBeGreaterThan(0);
    expect(screen.getByLabelText('Approval reason')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Approve draft b2' })).toBeDisabled();
    expect(screen.getByText(/Self-approval is allowed and recorded in the history/)).toBeTruthy();
    assertNoHangulUi();
  });
  it('names the Regression runs tab, a run row and the request drawer in English', async () => {
    mount(<RunsPanel {...props({ suites: { rows: [suite], total: 1 }, suiteDetail: suite, suiteRuns: { rows: [run, { ...run, id: 'failed-run', state: 'failed', items: [{ ordinal: 1, restricted: false, datasetId: 'ds', requestState: 'failed', attemptCount: 2, latestVerdict: null, revisionSeq: 3, baselineSeq: 2 }] }], total: 2 } })} dataset={dataset} />);
    expect(screen.getByRole('combobox', { name: 'Regression Suite' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reload run state' })).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Regression run requests' })).toBeTruthy();
    expect(screen.getByText('run', { selector: '.font-mono' })).toBeTruthy();
    expect(screen.getAllByText('Completed').length).toBeGreaterThan(0);
    expect(screen.getAllByRole('button', { name: 'Open comparison' }).length).toBe(2);
    expect(screen.getByText(/r3 · Baseline b2 · profile not set pinned · Attempt 2/)).toBeTruthy();
    expect(screen.getByText(/The Validation request failed/)).toBeTruthy();
        await userEvent.setup().click(screen.getByRole('button', { name: 'Request Regression run' }));     const drawer = screen.getByRole('dialog', { name: 'Regression run request' });
    expect(await within(drawer).findByRole('region', { name: 'Items pinned by the request' })).toBeTruthy();
    expect(within(drawer).getByText('r3 · Baseline b2')).toBeTruthy();
    expect(within(drawer).getByText('Execution profile: Not set')).toBeTruthy();
    expect(within(drawer).getByRole('button', { name: 'Register Regression run request' })).toBeEnabled();
    assertNoHangulUi();
  });
  it('reads the comparison with its coverage, table, review label drawer and rerun choice in English', async () => {
    mount(<ComparisonPanel {...props({ comparison })} datasetId="ds" suiteRunId="run" />);
    expect(screen.getByRole('region', { name: 'Execution coverage' })).toBeTruthy();
    expect(screen.getByText('Executed 0')).toBeTruthy();
    expect(screen.getByText('Unchecked 1')).toBeTruthy();
    expect(screen.getByText('Required unchecked 1')).toBeTruthy();
    expect(screen.getByText('Required unchecked: R-01')).toBeTruthy();
    expect(screen.getByRole('group', { name: 'Comparison classification' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'All 1' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'unchanged 0' })).toBeTruthy();
    expect(screen.getByText('Compared target pins')).toBeTruthy();
    expect(screen.getByText(/Power recovery boundary 01 · r3 · Baseline b2 · Regression run run · Attempt 1 completed · rs-12/)).toBeTruthy();
    const table = screen.getByRole('region', { name: 'Rule results against Baseline' });
    for (const header of ['Rule', 'Baseline expectation', 'Script verdict', 'Classification', 'Comparison reason', 'Review label']) expect(within(table).getByRole('columnheader', { name: header })).toBeTruthy();
    expect(within(table).getByText('Not checked, not comparable')).toBeTruthy();
    await userEvent.setup().click(within(table).getByRole('button', { name: 'R-01 Not reviewed' }));
    const drawer = screen.getByRole('dialog', { name: 'Review label' });
    expect(within(drawer).getByRole('region', { name: 'Rule result' })).toBeTruthy();
    expect(within(drawer).getByText('Expected: PASS')).toBeTruthy();
    expect(within(drawer).getByRole('combobox', { name: 'Review label' })).toBeTruthy();
    expect(within(drawer).getByLabelText('Review reason')).toBeTruthy();
    expect(within(drawer).getByText('No review label yet.')).toBeTruthy();
    expect(within(drawer).getByRole('button', { name: 'Add review label' })).toBeDisabled();
    assertNoHangulUi();
  });
  it('names the rerun comparison and its table in English', async () => {
    const p = props({ rerunDiff: { from: { id: 'old' }, to: { id: 'run' }, revisions: [{ datasetRevisionId: 'rev', revisionSeq: 3, status: 'not_compared' }], diffs: { total: 1, rows: [{ ordinal: 1, datasetRevisionId: 'rev', ruleId: 'R-01', kind: 'changed', from: { observed: 'PASS', classification: 'unchanged' }, to: { observed: 'FAIL', classification: 'regressed' } }] } } });
    mount(<RerunPanel {...p} datasetId="ds" suiteRunId="run" options={[[ 'old', 'old' ]]} />);
    await userEvent.setup().click(screen.getByRole('combobox', { name: 'Compare rerun of the same Revision' }));
    await userEvent.setup().click(screen.getByRole('option', { name: 'old' }));
    expect(await screen.findByText('Rerun comparison: old → run')).toBeTruthy();
    expect(screen.getByText(/Some Revisions cannot be compared because they have no successful attempt/)).toBeTruthy();
    for (const header of ['Rule', 'Revision ID', 'Change', 'Previous observed', 'Current observed']) expect(screen.getByRole('columnheader', { name: header })).toBeTruthy();
    assertNoHangulUi();
  });
  it('says a comparison is unavailable in English', () => {
    const c = { ...comparison, items: comparison.items.map(i => i.restricted ? i : { ...i, requestState: 'queued', coverage: null, observed: null }), rules: { rows: [], total: 0 } };
    mount(<ComparisonPanel {...props({ comparison: c })} datasetId="ds" suiteRunId="run" />);
    expect(screen.getByText('Not computed')).toBeTruthy();
    expect(screen.getByText('Executed — · Unchecked — · Required unchecked —')).toBeTruthy();
    expect(document.body.textContent).toContain('Validation request: Queued');
    expect(screen.getByText(/No successful attempt, so execution coverage/)).toBeTruthy();
    expect(screen.getByText('Queued')).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Comparison results are unavailable.' })).toBeTruthy();
    assertNoHangulUi();
  });
  it('says a dataset has no Regression Suite, and names the missing run permission in English', () => {
    mount(<RunsPanel {...props({ suites: { rows: [suite], total: 1 }, suiteDetail: suite, suiteRuns: { rows: [], total: 0 } })} dataset={dataset} canRun={false} />);
    expect(screen.getByText(/You do not have permission to request a Regression run/)).toBeTruthy();
    expect(screen.getByText('No Regression run requests yet.')).toBeTruthy();
    assertNoHangulUi();
    cleanup();
    mount(<RunsPanel {...props({ suites: { rows: [], total: 0 } })} dataset={dataset} />);
    expect(screen.getByText('No Regression Suite includes this dataset.')).toBeTruthy();
    assertNoHangulUi();
  });
  it('reads read states in English', () => {
    const view = mount(<DatasetsScreen {...props()} />);
    expect(screen.getAllByText('Loading…').length).toBeGreaterThan(0);
    assertNoHangulUi();
    view.unmount();
    const q = (state: object) => ({ status: 'error', data: null, retry: vi.fn(), ...state }) as never;
    const denied = mount(<ReadView query={q({ denied: true })}>{() => null}</ReadView>);
    expect(screen.getByText('You do not have permission to read this. Ask an administrator for access.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
    assertNoHangulUi(); denied.unmount();
    const failed = mount(<ReadView query={q({})}>{() => null}</ReadView>);
    expect(screen.getByText('Could not load data.')).toBeTruthy();
    assertNoHangulUi(); failed.unmount();
    const missing = mount(<ReadView query={{ status: 'done', data: null, retry: vi.fn() }}>{() => null}</ReadView>);
    expect(screen.getByText('Item not found or unreadable.')).toBeTruthy();
    assertNoHangulUi(); missing.unmount();
    const same = mount(<ReadView query={q({ data: { fieldErrors: [{ path: ['toRunId'], code: 'same_run' }] } })}>{() => null}</ReadView>);
    expect(screen.getByText('The same run cannot be compared with itself. Select another run.')).toBeTruthy();
    assertNoHangulUi(); same.unmount();
    const revisionMismatch = mount(<ReadView query={q({ data: { fieldErrors: [{ path: ['toRunId'], code: 'revision_mismatch' }] } })}>{() => null}</ReadView>);
    expect(revisionMismatch.getByText(/Runs of different dataset Revisions cannot be compared/)).toBeTruthy();
    assertNoHangulUi();
  });
  it.each(['same_run', 'revision_mismatch'])('explains the comparison code %s without an ineffective Retry', code => {
    const view = mount(<ReadView query={{ status: 'error', data: { fieldErrors: [{ path: ['toRunId'], code }] }, retry: vi.fn() }}>{() => null}</ReadView>);
    expect(view.queryByRole('button', { name: 'Retry' })).toBeNull();
    view.unmount();
  });
  it.each(['denied', 'loadError', 'retry', 'notFound', 'unknown_code'])('keeps the Retry for a failed read whose code is the UI message key %s', code => {
    mount(<ReadView query={{ status: 'error', data: { fieldErrors: [{ path: ['toRunId'], code }] }, retry: vi.fn() }}>{() => null}</ReadView>);
    expect(screen.getByText('Could not load data.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
  });
  it.each([
    ['the run limit', { outcome: 'invalid', data: null, version: null, fieldErrors: [{ path: ['suiteId'], code: 'suite.run_limit' }] }, 'The limit of 3 concurrent runs was reached. Request again after the running requests finish.'],
    ['a conflict', { outcome: 'conflict', data: null, version: '1', fieldErrors: [] }, 'Another change was saved first. Check the latest content and write again.'],
    ['a missing permission', { outcome: 'forbidden', data: null, version: null, fieldErrors: [] }, 'You do not have permission for this action. Ask an administrator.'],
    ['an unknown result', { outcome: 'unknown', data: null, version: null, fieldErrors: [{ path: ['suiteId'], code: 'x' }], retry: async () => ({ outcome: 'ok', data: null, version: null, fieldErrors: [] }) }, 'The result could not be confirmed. Check the result with the same request.'],
    ['a failure', { outcome: 'error', data: null, version: null, fieldErrors: [] }, 'The request failed. Check the input and the current state of the target.'],
  ] as const)('explains %s in English', (_, result, message) => {
    mount(<WriteError result={result} onRetry={vi.fn()} />);
    expect(screen.getByRole('alert').textContent).toContain(message);
    assertNoHangulUi();
  });
  it('explains request drawer blocks in English', () => {
    const blocked = { ...suite, items: [{ ordinal: 1, restricted: true as const }, { ordinal: 2, restricted: false as const, datasetId: 'ds', datasetName: dataset.name, datasetRevisionId: 'rev', baselineId: null, resolvesTo: { ok: false as const, problem: 'no_approved_baseline' } }] };
    mount(<RequestDrawer {...props()} suite={blocked} datasetId="ds" onClose={vi.fn()} />);
    const drawer = screen.getByRole('dialog');
    expect(within(drawer).getByText('This item cannot be read.')).toBeTruthy();
    expect(within(drawer).getByText('Cannot request: No approved Baseline.')).toBeTruthy();
    expect(within(drawer).getByText(/Check your permissions and the approved Baseline of every item/)).toBeTruthy();
    assertNoHangulUi();
  });
  it('keeps Korean as the default language', () => {
    mount(<DatasetsScreen {...props({ datasets: { rows: [dataset], total: 1 } })} />, 'ko');
    expect(screen.getByRole('region', { name: '테스트 데이터셋 목록' })).toBeTruthy();
    expect(screen.getByRole('searchbox', { name: '데이터셋 검색' })).toBeTruthy();
    expect(screen.getByText('합성')).toBeTruthy();
  });
});

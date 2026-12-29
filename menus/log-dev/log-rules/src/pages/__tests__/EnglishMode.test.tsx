// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Ruler } from 'lucide-react';
import { groupId, spaceId, type ApiResponse } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider, useI18n } from '@ap/kernel';
import { memoryStorage, testAdapter, testSession } from '@ap/kernel/testing';
import { stubCompactTableGeometry } from '@ap/components/testing';
import { DetailPanelSlotProvider, useDetailPanelSlotHost } from '@ap/ui';
import { manifests } from '../../index';
import { DATASET_APPROVE, DATASET_MANAGE, DATASET_RUN, NOT_COMPUTABLE_REASONS, datasetEndpoints, type CatalogStatus, type CoverageData, type RuleDetail } from '../../endpoints';
import DatasetsPage from '../DatasetsPage';
import RulesScreen from '../RulesScreen';

/** English mode (#3761): every menu-owned string comes from `messages.ts`; mock data stays as the server sent it. */
const modelId = '00000003-0000-4000-8000-000000000001';
const softwareId = '00000004-0000-4000-8000-000000000001';
const HANGUL = /[\uAC00-\uD7A3\u3131-\u318E]/;
const status: CatalogStatus = { received: true, lastReportedAt: null, sourceSystem: null, validatorVersion: null, sources: [], ruleSetCount: 1, ruleCount: 1, requirementIdsDeclared: true };
const detail: RuleDetail = { ruleSetKey: 'core', ruleKey: 'R-001', revision: 'r2', title: 'Rule title', summary: 'Rule summary', support: 'supported', scope: null, requiredDefault: null, inCurrentRevision: true, sourceSystem: 'validator', lastReportedAt: '2026-11-08T11:30:00Z', targets: [{ position: 0, format: 'original', target: 'ready when idle', requirementIds: ['ROBOT/READY', 'ORPHAN'] }], revisions: [{ revision: 'r2', status: 'active', retired: false, isCurrent: true, support: 'supported' }] };
const row = { ...detail, firstTarget: detail.targets[0], targetCount: 2, requirementIdCount: 2 };
const coverage: CoverageData = { computable: true, specPin: { revisionId: 'rev-1', changeSetDigest: 'digest' }, coverageDigest: 'coverage-digest', counts: { no_rule: 0, unsupported: 0, unknown: 0, partial: 0, covered: 1, total: 1 }, ruleSetRevisions: [], rows: [{ key: 'ROBOT/READY', state: 'covered', declaredCount: 1, declaredBy: [{ ruleSetKey: 'core', revision: 'r2', ruleKey: 'R-001', support: 'supported' }] }], total: 1, page: 0, pageSize: 50 };
const setDetail = { ruleSetKey: 'core', sourceSystem: 'validator', validatorVersion: 'v0', lastReportedAt: '2026-11-08T11:30:00Z', currentRevision: null, ambiguousCurrent: false, revisions: [{ revision: 'r1', resultRef: 'ref', status: 'retired', retired: true, supersedes: null, isCurrent: false, ruleCount: 1, supportCounts: { supported: 1, partial: 0, unsupported: 0, unknown: 0, total: 1 }, previousRevision: null, changes: null }, { revision: 'r2', resultRef: 'ref', status: 'active', retired: false, supersedes: 'r1', isCurrent: true, ruleCount: 1, supportCounts: { supported: 1, partial: 0, unsupported: 0, unknown: 0, total: 1 }, previousRevision: 'r1', changes: { added: ['R-002'], removed: ['R-003'], supportChanged: [{ ruleKey: 'R-001', from: 'unknown', to: 'supported' }], addedCount: 1, removedCount: 1, supportChangedCount: 1, truncated: false } }] };
const registry = createRegistry({ spaces: [{ id: spaceId('logDev'), label: { ko: '로그', en: 'Log' }, description: { ko: '목적', en: 'Purpose' }, homeMenuId: 'log-rules' }], groups: [{ id: groupId('logRules'), label: { ko: '기준', en: 'Rules' }, icon: Ruler, space: spaceId('logDev') }], menus: [...manifests, { ...manifests[0]!, id: 'log-knowledge-spec', path: '/log/knowledge/models/:modelId/spec', pageKeys: ['module', 'event', 'software', 'returnTo'], repeatedPageKeys: [], hiddenPageKeys: [], contextResetKeys: [], primary: false }] });
const ok = (value: unknown) => ({ outcome: 'ok', data: value, assessments: [], trust: null, correlationId: 'fixture' }) as ApiResponse<never>;
let data: CoverageData | null = coverage;
const searchedModel = { id: '00000003-0000-4000-8000-000000000009', code: 'MX-9', name: 'Retired tool', vendorName: 'ACME', active: false };
// One session per adapter: `session()` is a store snapshot, a fresh object per read loops the provider.
const session = testSession(['platform:view']);
const adapter = testAdapter({ session: () => session, menuQuery: async req => {
  if (req.endpoint === 'logRules.catalogStatus') return ok(status);
  if (req.endpoint === 'logRules.rules') return ok({ rows: [row, { ...row, ruleKey: 'R-002', support: 'partial', scope: { logTypes: ['A'], processes: ['P1', 'P2'] }, firstTarget: null, targetCount: 0 }], total: 2 });
  if (req.endpoint === 'logRules.ruleSets') return ok({ rows: [{ ruleSetKey: 'core' }], total: 1 });
  if (req.endpoint === 'logRules.ruleDetail') return ok(detail);
  if (req.endpoint === 'logRules.ruleSetDetail') return ok(setDetail);
  if (req.endpoint === 'logRules.coverage') return ok(data);
  if (req.endpoint === 'logRules.coverageSummary') return ok({ rows: [{ modelId, computable: true, counts: coverage.counts, coverageDigest: 'coverage-digest' }] });
  // A server search answers rows the unfiltered first page does not hold (C1).
  if (req.endpoint === 'logRules.modelOptions' && (req.params as { q?: string | null }).q) return ok({ rows: [searchedModel], total: 1, page: 0, pageSize: 20 });
  if (req.endpoint === 'logRules.modelOptions') return ok({ rows: [{ id: modelId, code: 'MX-1', name: 'Etch tool', vendorName: 'ACME', active: true }, { id: 'other', code: 'MX-2', name: '', vendorName: '', active: false }], total: 2, page: 0, pageSize: 20 });
  if (req.endpoint === 'logRules.softwareOptions') return ok({ rows: [{ id: softwareId, versionLabel: '2.1', name: '', active: true }] });
  return ok(null);
} });
function Slot() { const slot = useDetailPanelSlotHost(); return <aside ref={slot.ref} />; }
const mount = (search = '') => {
  window.history.replaceState(null, '', `/logDev/log-rules?v=1${search}`);
  return render(<I18nProvider><PlatformProvider registry={registry} adapter={adapter}><DetailPanelSlotProvider><RulesScreen params={{}} /><Slot /></DetailPanelSlotProvider></PlatformProvider></I18nProvider>);
};
/** Every text node, name attribute and placeholder in the document (drawers portal to body) must be language-neutral or English. */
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
  expect(HANGUL.test(document.title)).toBe(false);
  expect(leaks).toEqual([]);
}
let storage: ReturnType<typeof memoryStorage>;
let restore: () => void;
beforeEach(() => {
  storage = memoryStorage();
  storage.setItem('platform:lang', 'en');
  vi.stubGlobal('localStorage', storage);
  data = coverage;
  restore = stubCompactTableGeometry();
});
afterEach(() => { cleanup(); restore(); vi.unstubAllGlobals(); });

describe('validation rules screens in English mode (#3761)', () => {
  it('names the tabs, the catalog table and its badges in English', async () => {
    mount();
    expect(await screen.findByRole('button', { name: 'View R-001 detail' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Rules' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Specification coverage' })).toBeTruthy();
    expect(screen.getByRole('tablist', { name: 'Validation rules tabs' })).toBeTruthy();
    expect(screen.getByRole('searchbox', { name: 'Search Rule, name or summary' })).toBeTruthy();
    for (const header of ['Short name', 'Support', 'Support scope summary', 'Declared targets', 'Requirement IDs']) expect(screen.getByRole('columnheader', { name: header })).toBeTruthy();
    expect(screen.getAllByText('Supported').length).toBeGreaterThan(0);
    expect(screen.getByText('Partial')).toBeTruthy();
    expect(screen.getByText('1 log type · 2 processes')).toBeTruthy();
    expect(screen.getByText(/ready when idle · 1 more/)).toBeTruthy();
    expect(screen.getByText('Validator did not report a support scope')).toBeTruthy();
    expect(document.body.textContent).toContain('Validator Not received · Last report None');
    assertNoHangulUi();
  });
  it('gives the «Requirement IDs» header room to show whole at 1440×900 in both languages', async () => {
    const width = async (name: string) => (await screen.findByRole('columnheader', { name })).style.width;
    mount();
    expect(await width('Requirement IDs')).toBe('160px');
    cleanup();
    storage.setItem('platform:lang', 'ko');
    mount();
    expect(await width('요구사항 ID 수')).toBe('130px');
  });
  it('gives the «Revision» header (the same word in both languages) room to show whole at 1440×900', async () => {
    const width = async () => (await screen.findByRole('columnheader', { name: 'Revision' })).style.width;
    mount();
    expect(await width()).toBe('110px');
    cleanup();
    storage.setItem('platform:lang', 'ko');
    mount();
    expect(await width()).toBe('110px');
  });
  it('says the catalog is pending without a table', async () => {
    status.received = false;
    try {
      mount();
      expect(await screen.findByText('The catalog has not been received yet')).toBeTruthy();
      expect(screen.getByText('A Validator report is required to view the rule catalog.')).toBeTruthy();
      expect(screen.queryByRole('table')).toBeNull();
      assertNoHangulUi();
    } finally { status.received = true; }
  });
  it('reads a Rule drawer with its requirement match against the selected model', async () => {
    mount(`&ruleSetKey=core&ruleKey=R-001&modelId=${modelId}`);
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByRole('link', { name: /ROBOT\/READY · View specification/ })).toBeTruthy();
    expect(within(dialog).getByText('Requirement ID not in the specification')).toBeTruthy();
    for (const title of ['Summary', 'Support scope', 'Declared targets', 'Requirement ID', 'Support changes by Revision']) expect(within(dialog).getByText(title)).toBeTruthy();
    expect(within(dialog).getByText('Current')).toBeTruthy();
    expect(within(dialog).queryByText('Select a model to check the match with specification requirements.')).toBeNull();
    assertNoHangulUi();
  });
  it('asks for a model before judging requirement IDs', async () => {
    mount('&ruleSetKey=core&ruleKey=R-001');
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByText('Select a model to check the match with specification requirements.')).toBeTruthy();
    expect(within(dialog).queryByText('Requirement ID not in the specification')).toBeNull();
    assertNoHangulUi();
  });
  it('reads the RuleSet history with its Revision diff', async () => {
    mount('&ruleSetKey=core');
    const history = await screen.findByRole('dialog', { name: 'RuleSet history' });
    expect(await within(history).findByText('R-002')).toBeTruthy();
    expect(within(history).getByRole('button', { name: 'View this RuleSet’s Rules' })).toBeTruthy();
    expect(within(history).getByText('r1 · Retired')).toBeTruthy();
    expect(within(history).getByText('No previous Revision to compare.')).toBeTruthy();
    expect(within(history).getByText('1 added')).toBeTruthy();
    expect(within(history).getByText('1 removed')).toBeTruthy();
    expect(within(history).getByText('1 support change')).toBeTruthy();
    assertNoHangulUi();
  });
  it('asks to choose a model on the coverage tab', async () => {
    mount('&tab=coverage');
    expect((await screen.findAllByText('Select a model')).length).toBeGreaterThan(0);
    expect(screen.getByRole('combobox', { name: 'Model' })).toBeTruthy();
    expect(screen.getByText('SW version (optional)')).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
    assertNoHangulUi();
  });
  it('lists model options with their inactive mark', async () => {
    mount('&tab=coverage');
    await waitFor(() => expect(document.body.textContent).not.toContain('Loading…'));
    fireEvent.focus(screen.getByRole('combobox', { name: 'Model' }));
    fireEvent.keyDown(screen.getByRole('combobox', { name: 'Model' }), { key: 'ArrowDown' });
    expect(await screen.findByRole('option', { name: 'MX-2 (Inactive)' })).toBeTruthy();
    assertNoHangulUi();
  });
  it('shows computed coverage and its requirement drawer', async () => {
    mount(`&tab=coverage&modelId=${modelId}&softwareId=${softwareId}&focus=ROBOT%2FREADY`);
    expect(await screen.findByRole('link', { name: 'Model specification' })).toBeTruthy();
    expect(await screen.findByText('Model basis: 1 specification requirement')).toBeTruthy();
    expect(await screen.findByText('Specification coverage 100% · Composition information, not a pass result')).toBeTruthy();
    expect(await screen.findByRole('button', { name: 'View ROBOT/READY detail' })).toBeTruthy();
    expect(screen.getByRole('columnheader', { name: 'Declaring Rules' })).toBeTruthy();
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByText('1 declaring Rule')).toBeTruthy();
    expect(within(dialog).getAllByText('Covered').length).toBeGreaterThan(0);
    assertNoHangulUi();
  });
  it.each(NOT_COMPUTABLE_REASONS)('explains the not-computable reason %s in English', async reason => {
    data = reason === 'model_unknown' ? null : { computable: false, reason, specPin: null };
    mount(`&tab=coverage&modelId=${modelId}`);
    expect(await screen.findByText('Not computable')).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
    assertNoHangulUi();
  });
  it('reports a stale requirement selection in English', async () => {
    mount(`&tab=coverage&modelId=${modelId}&focus=MISSING`);
    const alert = await screen.findByRole('alert');
    expect(screen.getByRole('dialog').contains(alert)).toBe(true);
    expect(alert.textContent).toContain('Specification requirement not found');
    assertNoHangulUi();
  });
  it('keeps the page copy English after switching tabs', async () => {
    mount();
    await screen.findByRole('button', { name: 'View R-001 detail' });
    await act(async () => {});
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Specification coverage' }), { button: 0, ctrlKey: false });
    expect((await screen.findAllByText('Select a model')).length).toBeGreaterThan(0);
    assertNoHangulUi();
  });
});

/** The dataset routes (`/log/datasets`, `/log/datasets/:datasetId`) draw the feature package's screens through `DatasetsPage`; fixtures are ASCII, so any Hangul is a leak. */
const DS_ID = '00000005-0000-4000-8000-000000000001';
const DS_AT = '2026-11-08T11:40:00Z';
const dsOwner = { id: 'owner', displayName: 'Owner Kim' };
const dsRow = { id: DS_ID, name: 'Power recovery 01', purpose: 'Regression samples', owner: dsOwner, shareScope: 'private', modelIds: [], scenarioTags: ['normal'], status: 'active', synthetic: true, revisionCount: 1, latestRevisionSeq: 3, version: '1', createdAt: DS_AT, updatedAt: DS_AT };
const dsRevision = { id: '00000005-0000-4000-8000-000000000002', seq: 3, sourceOwner: 'team', fileCount: 2, digest: 'sha256:abc', inputMeta: {}, note: null, createdBy: dsOwner, createdAt: DS_AT, availability: 'available', availabilityChecked: true, baselines: { draftCount: 0, supersededCount: 0, approved: null } };
const dsSuite = { id: '00000005-0000-4000-8000-000000000003', name: 'Regression bundle', itemCount: 1, engineProfileRef: null, lastRunAt: DS_AT, version: '1' };
const dsReads: Record<string, unknown> = {
  datasets: { rows: [dsRow], total: 1 },
  datasetDetail: { ...dsRow, revisions: [dsRevision] },
  suites: { rows: [dsSuite], total: 1 },
  suiteDetail: { ...dsSuite, items: [] },
  suiteRuns: { rows: [{ id: '00000005-0000-4000-8000-000000000004', suiteId: dsSuite.id, state: 'succeeded', createdAt: DS_AT, engineProfileRef: null, items: [] }], total: 1 },
  baselines: { rows: [], total: 0 },
};
const dsEndpointName = Object.fromEntries(Object.entries(datasetEndpoints).map(([name, spec]) => [spec.id, name]));
function mountDatasets(params: { datasetId?: string } = {}) {
  const menu = manifests.find(m => m.id === (params.datasetId ? 'log-dataset' : 'log-datasets'))!;
  window.history.replaceState(null, '', menu.path.replace(':datasetId', params.datasetId ?? ''));
  const registry = createRegistry({ permissions: [DATASET_APPROVE, DATASET_MANAGE, DATASET_RUN], spaces: [{ id: spaceId('logDev'), label: { ko: '로그', en: 'Log' }, description: { ko: '목적', en: 'Purpose' }, homeMenuId: 'log-datasets' }], groups: [{ id: groupId('logRules'), label: { ko: '기준', en: 'Rules' }, icon: Ruler, space: spaceId('logDev') }], menus: manifests });
  const session = testSession(['platform:view', DATASET_APPROVE, DATASET_MANAGE, DATASET_RUN]);
  const adapter = testAdapter({ session: () => session, menuQuery: async req => ok(dsReads[dsEndpointName[req.endpoint] ?? req.endpoint] ?? null) });
  Element.prototype.scrollIntoView = vi.fn();
  return render(<I18nProvider><PlatformProvider registry={registry} adapter={adapter}><DetailPanelSlotProvider><DatasetsPage params={params} /><Slot /></DetailPanelSlotProvider></PlatformProvider></I18nProvider>);
}
describe('dataset routes in English mode (#3761)', () => {
  it('names the dataset list and its row action in English', async () => {
    mountDatasets();
    expect(await screen.findByRole('link', { name: 'Power recovery 01' })).toBeTruthy();
    const table = screen.getByRole('table', { name: 'Test datasets' });
    for (const header of ['Name', 'Tags', 'Model scope', 'Latest Revision', 'Owner', 'Updated']) expect(within(table).getAllByRole('columnheader', { name: header }).length).toBeGreaterThan(0);
    expect(within(table).getByText('Synthetic')).toBeTruthy();
    expect(screen.getByRole('searchbox', { name: 'Search datasets' })).toBeTruthy();
    expect(screen.getByText('1 result · page 1/1')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Previous' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Next' })).toBeTruthy();
    assertNoHangulUi();
  });
  it('names the dataset detail, its tabs and the Baseline tab in English without a duplicate crumb', async () => {
    mountDatasets({ datasetId: DS_ID });
    expect(await screen.findByRole('tablist', { name: 'Test dataset detail tabs' })).toBeTruthy();
    for (const name of ['Overview', 'Revision', 'Baseline', 'Regression runs', 'Comparison']) expect(screen.getByRole('tab', { name })).toBeTruthy();
    expect(screen.getAllByRole('link', { name: 'Test datasets' })).toHaveLength(1);
    const breadcrumb = screen.getByRole('navigation', { name: 'Breadcrumb' });
    expect(within(breadcrumb).getAllByText('Test datasets')).toHaveLength(1);
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Baseline' }), { button: 0, ctrlKey: false });
    expect(await screen.findByText('No draft · No Baseline is registered for this Revision.')).toBeTruthy();
    assertNoHangulUi();
  });
  it('relabels a selected model that is off the first page after a live language switch', async () => {
    storage.setItem('platform:lang', 'ko');
    function Switch() { const { setLang } = useI18n(); return <button type="button" onClick={() => setLang('en')}>switch</button>; }
    window.history.replaceState(null, '', `/logDev/log-rules?v=1&tab=coverage`);
    render(<I18nProvider><PlatformProvider registry={registry} adapter={adapter}><DetailPanelSlotProvider><Switch /><RulesScreen params={{}} /><Slot /></DetailPanelSlotProvider></PlatformProvider></I18nProvider>);
    await waitFor(() => expect(document.body.textContent).not.toContain('불러오는 중'));
    const picker = screen.getByRole('combobox', { name: '모델' }) as HTMLElement;
    fireEvent.focus(picker);
    fireEvent.keyDown(picker, { key: 'ArrowDown' });
    const search = await screen.findByPlaceholderText("모델 코드·이름 검색");
    fireEvent.change(search, { target: { value: 'Retired' } });
    await waitFor(() => expect(screen.queryByRole('listbox')?.textContent).not.toContain('Etch tool'));
    fireEvent.click(await screen.findByRole('option', { name: 'Retired tool · ACME (비활성)' }));
    await waitFor(() => expect(picker.textContent).toBe('Retired tool · ACME (비활성)'));
    fireEvent.click(screen.getByRole('button', { name: 'switch' }));
    expect(picker.textContent).toBe('Retired tool · ACME (Inactive)');
    assertNoHangulUi();
  });
  it('keeps the retained off-page model label after reselection and a live language switch', async () => {
    storage.setItem('platform:lang', 'ko');
    function Switch() { const { setLang } = useI18n(); return <button type="button" onClick={() => setLang('en')}>switch</button>; }
    window.history.replaceState(null, '', '/logDev/log-rules?v=1&tab=coverage');
    render(<I18nProvider><PlatformProvider registry={registry} adapter={adapter}><DetailPanelSlotProvider><Switch /><RulesScreen params={{}} /><Slot /></DetailPanelSlotProvider></PlatformProvider></I18nProvider>);
    const picker = await screen.findByRole('combobox', { name: '모델' });
    const retainedLabel = 'Retired tool · ACME (비활성)';
    fireEvent.focus(picker);
    fireEvent.keyDown(picker, { key: 'ArrowDown' });
    const search = await screen.findByPlaceholderText('모델 코드·이름 검색');
    fireEvent.change(search, { target: { value: 'Retired' } });
    fireEvent.click(await screen.findByRole('option', { name: retainedLabel }));

    fireEvent.keyDown(picker, { key: 'ArrowDown' });
    await screen.findByRole('option', { name: 'Etch tool · ACME' });
    fireEvent.click(screen.getByRole('option', { name: retainedLabel }));
    expect(picker.textContent).toBe(retainedLabel);

    fireEvent.click(screen.getByRole('button', { name: 'switch' }));
    expect(picker.textContent).toBe('Retired tool · ACME (Inactive)');
  });
});

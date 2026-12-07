// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Ruler } from 'lucide-react';
import { groupId, spaceId, type ApiResponse } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider } from '@ap/kernel';
import { memoryStorage, testAdapter, testSession } from '@ap/kernel/testing';
import { stubCompactTableGeometry } from '@ap/components/testing';
import { DetailPanelSlotProvider, useDetailPanelSlotHost } from '@ap/ui';
import { manifests } from '../../index';
import { NOT_COMPUTABLE_REASONS, type CatalogStatus, type CoverageData, type RuleDetail } from '../../endpoints';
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
let restore: () => void;
beforeEach(() => {
  const storage = memoryStorage();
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
    expect(within(history).getByText('1 support changes')).toBeTruthy();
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
    expect(screen.getByText('Specification coverage 100% · Composition information, not a pass result')).toBeTruthy();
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

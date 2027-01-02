// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { computeAccessibleName, getRole } from 'dom-accessibility-api';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { ScrollText } from 'lucide-react';
import { groupId, menuPermission, spaceId, type ApiResponse, type PlatformAdapter } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider, useI18n } from '@ap/kernel';
import { memoryStorage, testAdapter, testSession } from '@ap/kernel/testing';
import { stubCompactTableGeometry } from '@ap/components/testing';
import { DetailPanelSlotProvider, useDetailPanelSlotHost } from '@ap/ui';
import { manifests } from '../../index';
import type { Investigation, SourceRow } from '../../endpoints';
import { RoundSourceView } from '../../view';
import { SampleDialog } from '../ExplorerPanels';
import LogExplorer, { InvestigationScreen } from '../LogExplorer';

const HANGUL = /[\uAC00-\uD7A3\u3131-\u318E]/;
const MOCK_VALUES = ['합성 샘플', '식각 설비', '제어 SW', '초기화 이후 응답 지연 확인'] as const;
const ID = '14730000-0000-4000-8000-000000000001';
const ROUND_ID = '14740000-0000-4000-8000-000000000001';
const MODEL_ID = '14740000-0000-4000-8000-000000000010';
const SOFTWARE_ID = '14740000-0000-4000-8000-000000000011';
const SET = { sourceOwner: 'synthetic-ok', files: [{ fileRef: 'source-b', order: 1, sha256: 'b'.repeat(64) }, { fileRef: 'source-a', order: 2, sha256: 'a'.repeat(64) }] };
const ROW: SourceRow = { fileRef: 'source-b', fileOrder: 1, line: 1, text: '1 Module 1 Start Job-1', timestamp: '2026-11-08T09:00:01', truncated: false, timeReversal: true, synthetic: true };
const ok = <T,>(data: T): ApiResponse<T> => ({ outcome: 'ok', data, assessments: [], trust: null, correlationId: 'test' });

let investigation: Investigation;
let restoreTable: () => void;

const read = vi.fn<PlatformAdapter['menuQuery']>(async request => {
  const base = { state: 'ok' as const, synthetic: true, label: '합성', reason: null };
  if (request.endpoint === 'logExplorer.investigations') return ok({ rows: [{ ...investigation, evidenceCount: investigation.evidence.length }], total: 1 });
  if (request.endpoint === 'logExplorer.investigationDetail') return ok(structuredClone(investigation));
  if (request.endpoint === 'logExplorer.records') return ok({ ...base, rows: [ROW], nextCursor: null, partial: false, truncated: false });
  if (request.endpoint === 'logExplorer.window') return ok({ ...base, rows: [ROW], truncated: false });
  if (request.endpoint === 'logExplorer.parsed') return ok({ ...base, extractedFields: { Module: 'Module 1' }, parserIn: 'source-b:1', parserOut: '{"module":"Module 1"}', truncated: false });
  if (request.endpoint === 'logExplorer.periods') return ok({ ...base, rows: [{ fileRef: 'source-b', startLine: 1, endLine: 10, state: 'period', incomplete: false, synthetic: true }], nextCursor: null });
  if (request.endpoint === 'logExplorer.handoffCheck') {
    const selectedRef = (request.params as { ref?: { fileRef: string; line: number } }).ref;
    if (selectedRef) {
      return ok({ state: 'ok', refs: [{ fileRef: selectedRef.fileRef, line: selectedRef.line, status: selectedRef.line === 2 ? 'unresolved' : 'ok' }] });
    }
    return ok({ state: 'ok', refs: investigation.evidence.map(({ ref }) => ({ fileRef: ref.fileRef, line: ref.line, status: ref.line === 2 ? 'unresolved' : ref.fileRef === 'source-a' ? 'hash_mismatch' : 'ok' })) });
  }
  if (request.endpoint === 'logExplorer.handoffRoundModel') return ok({ roundModel: null });
  if (request.endpoint === 'logExplorer.handoffDrafts') return ok({ rows: [{ draftId: '14740000-0000-4000-8000-000000000020', title: '초기화 이후 응답 지연 확인', ownerLabel: 'MX-100', status: 'draft', evidenceCount: 4, version: '1', updatedAt: '2026-11-08T00:45:00.000Z' }] });
  if (request.endpoint === 'logExplorer.handoffModels') return ok({ rows: [{ id: MODEL_ID, code: 'MX-100', name: '식각 설비', vendorName: 'Vendor', active: true }], total: 1 });
  if (request.endpoint === 'logExplorer.handoffSoftware') return ok([{ id: SOFTWARE_ID, versionLabel: '3.2', name: '제어 SW', active: true }]);
  return ok(null);
});

const write = vi.fn<PlatformAdapter['menuAction']>(async req => {
  if (req.action === 'logExplorer.evidenceAdd') {
    const input = req.input as { ref: Investigation['evidence'][number]['ref'] };
    investigation = { ...investigation, version: '2', evidence: [...investigation.evidence, { ref: input.ref, state: { code: 'available' }, sourceAccess: 'unchecked' }] };
    return { outcome: 'ok', data: { version: '2' }, version: '2', fieldErrors: [], replayed: false, correlationId: 'test' };
  }
  if (req.action === 'logExplorer.evidenceHandoff') {
    const input = req.input as { target: { kind: string } };
    if (input.target.kind === 'round') return { outcome: 'ok', data: { targetKind: 'round', targetId: ROUND_ID, handedOff: 1, alreadyAttached: 0, byStatus: { match: 1, hash_mismatch: 0, unresolved: 0 } }, version: investigation.version, fieldErrors: [], replayed: false, correlationId: 'test' };
    return { outcome: 'ok', data: { targetKind: 'knowledgeDraft', targetId: 'd-1', handedOff: 1, draftVersion: '1' }, version: investigation.version, fieldErrors: [], replayed: false, correlationId: 'test' };
  }
  return { outcome: 'ok', data: { version: '2' }, version: '2', fieldErrors: [], replayed: false, correlationId: 'test' };
});

function Slot() { const slot = useDetailPanelSlotHost(); return <aside aria-label="Details" ref={slot.ref} />; }
function LangSwitch() { const { lang, setLang } = useI18n(); return <button type="button" onClick={() => setLang(lang === 'ko' ? 'en' : 'ko')}>Switch lang</button>; }

const session = testSession(['platform:view', menuPermission('explorer:investigate'), menuPermission('explorer:handoff')]);
function mountEn(body?: React.ReactNode, hostKeys: string[] = []) {
  const registry = createRegistry({
    permissions: [menuPermission('explorer:investigate'), menuPermission('explorer:handoff')],
    spaces: [{ id: spaceId('log-dev'), label: { ko: '로그', en: 'Logs' }, description: { ko: '조사', en: 'Investigations' }, homeMenuId: 'log-explorer' }],
    groups: [{ id: groupId('logAnalysis'), label: { ko: '로그 분석', en: 'Log analysis' }, icon: ScrollText, space: spaceId('log-dev') }],
    menus: hostKeys.length ? manifests.map(m => ({ ...m, pageKeys: [...(m.pageKeys ?? []), ...hostKeys] })) : manifests,
  });
  const adapter = testAdapter({ session: () => session, menuQuery: read, menuAction: write });
  return render(<I18nProvider><PlatformProvider registry={registry} adapter={adapter}><DetailPanelSlotProvider>{body ?? <LogExplorer params={{}} />}<Slot /></DetailPanelSlotProvider></PlatformProvider></I18nProvider>);
}

/** Every element's own text, attributes and computed accessible name carry no Hangul; a mock value is blanked only where an element shows exactly that value. */
function assertNoHangulInTextOrAccessibleNames() {
  const elements = [document.body, ...document.body.querySelectorAll('*')];
  const mocks = new Map<Text, string>();
  for (const el of elements) {
    for (const node of el.childNodes) {
      if (node instanceof Text && MOCK_VALUES.includes(node.data.trim() as typeof MOCK_VALUES[number])) mocks.set(node, node.data);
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
    for (const node of mocks.keys()) node.data = '';
    for (const el of elements) {
      check(el, 'Text', [...el.childNodes].filter(node => node instanceof Text).map(node => node.textContent).join(''));
      if (getRole(el) || el.hasAttribute('aria-labelledby')) check(el, 'Accessible name', computeAccessibleName(el, nameOptions));
      for (const attr of ['aria-label', 'placeholder', 'title', 'alt']) check(el, attr, el.getAttribute(attr) ?? '');
    }
    expect(leaks).toEqual([]);
  } finally {
    for (const [node, data] of mocks) node.data = data;
  }
}

beforeEach(() => {
  restoreTable = stubCompactTableGeometry(1200);
  const storage = memoryStorage();
  storage.setItem('platform:lang', 'en');
  storage.setItem('platform:page-head-collapsed:log-explorer', 'false');
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(new Proxy({ measureText: () => ({ width: 30 }) }, { get: (target, key) => key in target ? target[key as keyof typeof target] : () => undefined }) as unknown as CanvasRenderingContext2D);
  window.history.replaceState(null, '', '/log/explorer?v=1');
  read.mockClear();
  write.mockClear();
  investigation = {
    id: ID, title: '합성 샘플', origin: 'round', roundId: ROUND_ID, status: 'open', version: '1',
    createdAt: '2026-11-08T00:00:00Z', updatedAt: '2026-11-08T00:00:00Z', sampleSet: SET, sampleSetState: 'round',
    canInvestigate: true, handoff: { round: true, knowledgeDraft: true }, filters: {}, evidence: [],
  };
});

afterEach(() => { cleanup(); restoreTable(); vi.restoreAllMocks(); });

describe('Log explorer English mode (#3722)', () => {
  it('renders explorer table, filters, drawers, and sample creation in English with singular counts', async () => {
    mountEn();
    expect(await screen.findByRole('button', { name: 'Evidence basket · 0' })).toBeTruthy();
    expect(screen.getByRole('combobox', { name: 'Sample set' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'New investigation' })).toBeTruthy();
    expect(await screen.findByText('Synthetic data')).toBeTruthy();
    expect(screen.getByText('2 files · File order → Line number · Top View not linked').closest('[data-platform-page-content]')).toBeTruthy();

    const table = screen.getByRole('table', { name: 'Source events' });
    for (const col of ['Order', 'File', 'Line', 'Time', 'Type', 'Summary']) expect(within(table).getByRole('columnheader', { name: col })).toBeTruthy();
    expect(await within(table).findByText('Unknown')).toBeTruthy();
    expect(screen.getByText('Loaded range · 1 row · up to 200 rows per request')).toBeTruthy();
    expect(screen.getByRole('searchbox', { name: 'Search summary' }).getAttribute('placeholder')).toBe('Search summary');

    fireEvent.click(screen.getByRole('button', { name: /^Query conditions/ }));
    expect(await screen.findByRole('dialog', { name: 'Query conditions' })).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Context key'), { target: { value: 'job' } });
    expect(screen.getByText('Enter both a Context key and value.')).toBeTruthy();
    assertNoHangulInTextOrAccessibleNames();
    fireEvent.keyDown(document.body, { key: 'Escape' });

    fireEvent.click(screen.getByRole('button', { name: 'source-b:1 details' }));
    expect(await screen.findByRole('heading', { name: 'Source line' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Add evidence location' }));
    expect(await screen.findByText('Added evidence location.')).toBeTruthy();
    assertNoHangulInTextOrAccessibleNames();

    fireEvent.click(screen.getByRole('button', { name: 'New investigation' }));
    const createDialog = await screen.findByRole('dialog', { name: 'New investigation' });
    fireEvent.click(within(createDialog).getByRole('button', { name: 'New investigation' }));
    expect(await within(createDialog).findByText('Enter an investigation title.')).toBeTruthy();
    assertNoHangulInTextOrAccessibleNames();
  });

  it('reads Cancel and Close of the create dialog from the Kernel words (#3761)', async () => {
    mountEn();
    fireEvent.click(await screen.findByRole('button', { name: 'New investigation' }));
    const createDialog = await screen.findByRole('dialog', { name: 'New investigation' });
    expect(within(createDialog).getByRole('button', { name: 'Cancel' })).toBeTruthy();
    expect(within(createDialog).getByRole('button', { name: 'Close' })).toBeTruthy();
  });  it('renders the sequence view in English with singular counts', async () => {
    mountEn();
    fireEvent.keyDown(await screen.findByRole('tab', { name: 'Sequence' }), { key: 'Enter' });
    expect(await screen.findByRole('region', { name: 'Sequence' })).toBeTruthy();
    expect(screen.getByText('Loaded period range · 1 period')).toBeTruthy();
    assertNoHangulInTextOrAccessibleNames();
  });

  it('exports through the explorer More menu in English with the condition summary and the range error', async () => {
    mountEn();
    expect(await screen.findByRole('table', { name: 'Source events' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Export current range…' }));
    const exportDialog = await screen.findByRole('dialog', { name: 'Export current range' });
    expect(within(exportDialog).getByText('Log type All · Module All · Event All · Context key All · Context value All · Search None')).toBeTruthy();
    fireEvent.change(within(exportDialog).getByLabelText('First N rows in file order → line order'), { target: { value: '0' } });
    expect(within(exportDialog).getByText('Enter a range of 1–10,000 rows. Larger ranges are not truncated.')).toBeTruthy();
    assertNoHangulInTextOrAccessibleNames();
  });

  it('renders Round handoff and Knowledge handoff dialogs (including owner fields) in English', async () => {
    investigation = {
      ...investigation,
      evidence: [
        { ref: { fileRef: 'source-b', line: 1, fileSha256: 'b'.repeat(64) }, state: { code: 'available' }, sourceAccess: 'unchecked' },
        { ref: { fileRef: 'source-a', line: 2, fileSha256: 'a'.repeat(64) }, state: { code: 'available' }, sourceAccess: 'unchecked' },
        { ref: { fileRef: 'source-a', line: 1, fileSha256: 'a'.repeat(64), note: 'Kept note' }, state: { code: 'available' }, sourceAccess: 'unchecked' },
      ],
    };
    mountEn(<InvestigationScreen investigation={investigation} picker={null} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Evidence basket · 3' }));
    expect(await screen.findByRole('heading', { name: 'Evidence basket' })).toBeTruthy();
    expect(screen.getByText('Collected 3/100')).toBeTruthy();

    fireEvent.keyDown(screen.getByRole('button', { name: 'Hand off' }), { key: 'Enter' });
    fireEvent.keyDown(await screen.findByRole('menuitem', { name: 'Round' }), { key: 'Enter' });
    const roundDialog = await screen.findByRole('alertdialog', { name: 'Hand off 3 evidence locations to Round' });
    expect(within(roundDialog).getByText('Transfers evidence locations only · Official FAIL and knowledge are confirmed separately')).toBeTruthy();
    assertNoHangulInTextOrAccessibleNames();
    fireEvent.click(within(roundDialog).getByRole('button', { name: 'Send references' }));
    expect(await screen.findByText('Handed off 1 to Round · 0 already attached · 0 with missing source')).toBeTruthy();

    fireEvent.keyDown(screen.getByRole('button', { name: 'Hand off' }), { key: 'Enter' });
    fireEvent.keyDown(await screen.findByRole('menuitem', { name: 'Knowledge draft' }), { key: 'Enter' });
    const knowledgeDialog = await screen.findByRole('dialog', { name: 'Hand off to knowledge draft' });
    expect(await within(knowledgeDialog).findByText('Eligible 2 · Excluded 1 · Hash mismatch 1')).toBeTruthy();
    expect(within(knowledgeDialog).getByText('Check results by location · 3 locations')).toBeTruthy();
    expect(within(knowledgeDialog).getByText('Included · Hash mismatch')).toBeTruthy();
    expect(within(knowledgeDialog).getByText('Notes for locations with a hash mismatch are marked during handoff.')).toBeTruthy();
    // The preview shows the stored note as sent; the Korean marker the server adds is not claimed in English.
    expect(within(knowledgeDialog).getByText('Kept note')).toBeTruthy();
    expect(within(knowledgeDialog).queryByText(/Hash mismatch\]/)).toBeNull();
    expect(within(knowledgeDialog).getByText('Use 200 characters or fewer for the title.')).toBeTruthy();
    expect(within(knowledgeDialog).getByText('Use 20,000 characters or fewer for the observation.')).toBeTruthy();
    expect(within(knowledgeDialog).getByLabelText(/^Title/)).toBeTruthy();
    expect(within(knowledgeDialog).getByLabelText(/^Observation/)).toBeTruthy();
    expect(within(knowledgeDialog).getByRole('radiogroup', { name: 'Owner kind' })).toBeTruthy();
    fireEvent.click(within(knowledgeDialog).getByRole('radio', { name: 'Software version' }));
    expect(within(knowledgeDialog).getByRole('combobox', { name: 'Software version' })).toBeTruthy();
    assertNoHangulInTextOrAccessibleNames();

    fireEvent.keyDown(within(knowledgeDialog).getByRole('tab', { name: 'Append to my draft' }), { key: 'Enter' });
    expect(await within(knowledgeDialog).findByText(/1 open draft you authored/)).toBeTruthy();
    assertNoHangulInTextOrAccessibleNames();
  });

  it('renders RoundSourceView slot and its RecordDrawer in English without Hangul', async () => {
    mountEn(<RoundSourceView roundId={ROUND_ID} sampleSet={SET} />, ['sourceTab', 'sourceFocus', 'sourceDrawer']);
    expect(await screen.findByRole('table', { name: 'Source events' })).toBeTruthy();
    const table = screen.getByRole('table', { name: 'Source events' });
    for (const col of ['Order', 'File', 'Line', 'Time', 'Type', 'Summary']) expect(within(table).getByRole('columnheader', { name: col })).toBeTruthy();
    expect(screen.getByRole('searchbox', { name: 'Search summary' }).getAttribute('placeholder')).toBe('Search summary');
    expect(screen.getByRole('button', { name: 'Start investigation from this Round' })).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: 'source-b:1 details' }));
    expect(await screen.findByRole('heading', { name: 'Record detail' })).toBeTruthy();
    assertNoHangulInTextOrAccessibleNames();
  });

  it('updates open validation errors when switching language from Korean to English', async () => {
    const storage = memoryStorage();
    storage.setItem('platform:lang', 'ko');
    vi.stubGlobal('localStorage', storage);
    mountEn(<><SampleDialog open onOpenChange={vi.fn()} /><LangSwitch /></>);
    fireEvent.click(await screen.findByRole('button', { name: '조사 만들기' }));
    expect(await screen.findByText('조사 이름을 입력하세요.')).toBeTruthy();
    fireEvent.click(screen.getByText('Switch lang'));
    expect(await screen.findByText('Enter an investigation title.')).toBeTruthy();
    expect(screen.queryByText('조사 이름을 입력하세요.')).toBeNull();
    assertNoHangulInTextOrAccessibleNames();
  });

  it('shows the paused-save reason and detail retry in English (C11)', async () => {
    mountEn();
    fireEvent.click(await screen.findByRole('button', { name: 'source-b:1 details' }));
    const action = await screen.findByRole('button', { name: 'Write an observation about this line' }) as HTMLButtonElement;
    await waitFor(() => expect(action.disabled).toBe(false));
    const base = read.getMockImplementation()!;
    let finish: ((value: ApiResponse<unknown>) => void) | undefined;
    read.mockImplementation((request, signal) => request.endpoint === 'logExplorer.investigationDetail'
      ? new Promise(resolve => { finish = resolve; })
      : base(request, signal));
    onTestFinished(() => { read.mockImplementation(base); });
    fireEvent.click(action);
    const dialog = await screen.findByRole('dialog', { name: 'Hand off to knowledge draft' });
    fireEvent.change(within(dialog).getByLabelText(/^Observation/), { target: { value: 'Observed delay' } });
    await waitFor(() => expect(finish).toBeDefined());
    await act(async () => finish!({ ...ok(null), outcome: 'error', recovery: { retryable: true } }));
    expect(await within(dialog).findByText('Reload the investigation before saving.')).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: 'Retry' })).toBeTruthy();
    expect(within(dialog).getByLabelText(/^Observation/)).toHaveProperty('value', 'Observed delay');
  });

  it('shows the English draft-list guidance when closing after an unknown save (C8)', async () => {
    mountEn();
    fireEvent.click(await screen.findByRole('button', { name: 'source-b:1 details' }));
    const action = await screen.findByRole('button', { name: 'Write an observation about this line' }) as HTMLButtonElement;
    await waitFor(() => expect(action.disabled).toBe(false));
    fireEvent.click(action);
    const dialog = await screen.findByRole('dialog', { name: 'Hand off to knowledge draft' });
    fireEvent.click(within(dialog).getByRole('combobox', { name: /Owner/ }));
    fireEvent.click(await screen.findByRole('option', { name: /MX-100/ }));
    fireEvent.change(within(dialog).getByLabelText(/^Title/), { target: { value: 'Draft title' } });
    fireEvent.change(within(dialog).getByLabelText(/^Observation/), { target: { value: 'Observed delay' } });
    const submit = within(dialog).getByRole('button', { name: 'Hand off to new draft' }) as HTMLButtonElement;
    await waitFor(() => expect(submit.disabled).toBe(false));
    write.mockResolvedValueOnce({ outcome: 'unknown', data: null, version: null, fieldErrors: [], replayed: false, correlationId: 'save-unknown' });
    fireEvent.click(submit);
    await within(dialog).findByRole('button', { name: 'Retry the same request' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    const confirm = await screen.findByRole('alertdialog');
    expect(within(confirm).getByText('We could not confirm the save. Check the draft list before saving again.')).toBeTruthy();
  });

  it.each(['fresh', 'held'] as const)('shows the English basket-on-save note for a fresh line only and uses the standard dirty-close message (%s) (#4038 b)', async kind => {
    if (kind === 'held') {
      investigation = {
        ...investigation,
        evidence: [{ ref: { fileRef: 'source-b', line: 1, fileSha256: 'b'.repeat(64) }, state: { code: 'available' }, sourceAccess: 'unchecked' }],
      };
    }
    mountEn(<LogExplorer params={{}} />);
    fireEvent.click(await screen.findByRole('button', { name: 'source-b:1 details' }));
    const action = await screen.findByRole('button', { name: 'Write an observation about this line' }) as HTMLButtonElement;
    await waitFor(() => expect(action.disabled).toBe(false));
    fireEvent.click(action);

    const dialog = await screen.findByRole('dialog', { name: 'Hand off to knowledge draft' });
    if (kind === 'fresh') {
      expect(within(dialog).getByText('Saving also adds this line to the evidence basket.')).toBeTruthy();
    } else {
      expect(within(dialog).queryByText('Saving also adds this line to the evidence basket.')).toBeNull();
    }
    assertNoHangulInTextOrAccessibleNames();

    fireEvent.change(within(dialog).getByLabelText(/^Observation/), { target: { value: 'Observed delay' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    const confirm = await screen.findByRole('alertdialog', { name: 'Unsaved changes will be lost. Close anyway?' });
    expect(within(confirm).getByText('Closing discards what you entered or selected here. Evidence locations stay in the basket.')).toBeTruthy();
    assertNoHangulInTextOrAccessibleNames();
    fireEvent.click(within(confirm).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Hand off to knowledge draft' })).toBeNull());
    expect(write).not.toHaveBeenCalled();
  });

  it('renders read-only empty state in English without create CTA or Hangul (#4037 6-01)', async () => {
    read.mockImplementationOnce(async () => ok({ rows: [], total: 0 }));
    const registry = createRegistry({
      permissions: [menuPermission('explorer:investigate'), menuPermission('explorer:handoff')],
      spaces: [{ id: spaceId('log-dev'), label: { ko: '로그', en: 'Logs' }, description: { ko: '조사', en: 'Investigations' }, homeMenuId: 'log-explorer' }],
      groups: [{ id: groupId('logAnalysis'), label: { ko: '로그 분석', en: 'Log analysis' }, icon: ScrollText, space: spaceId('log-dev') }],
      menus: manifests,
    });
    const readOnlySession = testSession(['platform:view']);
    const adapter = testAdapter({ session: () => readOnlySession, menuQuery: read, menuAction: write });
    render(<I18nProvider><PlatformProvider registry={registry} adapter={adapter}><DetailPanelSlotProvider><LogExplorer params={{}} /><Slot /></DetailPanelSlotProvider></PlatformProvider></I18nProvider>);
    expect(await screen.findByText('You can only open your own investigations. Investigation write permission is required to create one.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'New investigation' })).toBeNull();
    assertNoHangulInTextOrAccessibleNames();
  });
});

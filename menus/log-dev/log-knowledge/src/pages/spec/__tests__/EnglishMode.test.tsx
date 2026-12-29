// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { stubCompactTableGeometry } from '@ap/components/testing';
import type { ActionResponse, ApiResponse, FieldError, MenuAction, MenuQuery } from '@ap/contracts';
import { useI18n } from '@ap/kernel';
import { testAdapter, testSession } from '@ap/kernel/testing';
import type { ConceptMappingRow, ModelSpecData, SpecChangeRow } from '../../../endpoints';
import { knowledgeRegistry, mountWith } from '../../test-support';
import SpecScreen from '../SpecScreen';

const modelId = '00000003-0000-4000-8000-000000000008';
const revisionId = '00000007-0000-4000-8000-000000000001';
const changeId = '00000007-0000-4000-8000-000000000002';
const softwareId = '00000004-0000-4000-8000-00000000000e';
const at = '2026-11-01T00:00:00Z';
const spec: ModelSpecData = {
  revision: { id: revisionId, modelId, revisionNo: 1, state: 'published', schemaVersion: 1, sourceDocRef: { docLabel: 'Spec', docVersion: '1' }, contentSha256: 'a'.repeat(64), publishedAt: at, publishedBy: 'admin' },
  modules: [{ id: 'm1', moduleKey: 'ARM', name: 'Arm', parentModuleId: null }],
  events: [{ id: 'e1', moduleId: 'm1', eventKey: 'MOVE', name: 'Move', fields: [], triggerRule: null, detailDocRef: null }],
  relations: [],
};
const change: SpecChangeRow = {
  id: changeId, softwareId, softwareLabel: 'v1.0', endsBeforeSoftwareId: null, endsBeforeLabel: null,
  targetKind: 'event', targetKey: 'ARM/MOVE', changeKind: 'behavior', change: {}, note: 'Timing', evidenceRef: null,
  basedOnRevNo: 1, needsRevalidation: true, revalidationRevNo: 2, retiredAt: null, retiredBy: null,
  retiredByChangeId: null, createdAt: at, createdBy: 'admin', version: 1,
};
const proposal: ConceptMappingRow = {
  id: 'mapping', conceptId: 'concept', conceptLabel: '로봇 이동', kind: 'event', modelId,
  modelName: 'A-100', targetKind: 'event', targetKey: 'ARM/MOVE', targetName: 'Move', targetState: 'present',
  relationKind: 'equivalent', reviewState: 'proposed', origin: 'human', similarityScore: null, similarityBasis: null,
  rejectReason: null, proposedBy: 'admin', proposedAt: at, reviewedBy: null, reviewedAt: null, version: 1,
};
const registry = knowledgeRegistry(['knowledge:spec-publish', 'knowledge:catalog-manage'], { description: { ko: '로그 개발', en: 'Log development' }, homeMenuId: 'log-knowledge-models' });
const ok = (data: unknown): ApiResponse<never> => ({ outcome: 'ok', data, assessments: [], trust: null, correlationId: 'spec-test' }) as ApiResponse<never>;
const rows = (...values: unknown[]) => ok({ rows: values, total: values.length });

let restoreGeometry: () => void;
const preferences = new Map<string, string>();
Object.defineProperty(window, 'localStorage', { configurable: true, value: {
  getItem: (key: string) => preferences.get(key) ?? null,
  setItem: (key: string, value: string) => preferences.set(key, value),
  removeItem: (key: string) => preferences.delete(key),
} });
beforeEach(() => {
  preferences.set('platform:lang', 'en');
  restoreGeometry = stubCompactTableGeometry();
});
afterEach(() => {
  cleanup();
  restoreGeometry();
  preferences.clear();
});

function LanguageSwitch() {
  const { setLang } = useI18n();
  return <button onClick={() => setLang('ko')}>Switch language</button>;
}

function mount(search = '', { withProposal = false, fieldErrors = [] }: { withProposal?: boolean; fieldErrors?: FieldError[] } = {}) {
  window.history.replaceState(null, '', `/log/knowledge/models/${modelId}/spec?v=1${search}`);
  const query = vi.fn((request: MenuQuery) => {
    switch (request.endpoint) {
      case 'logKnowledge.modelSpec': return ok(spec);
      case 'logKnowledge.specDraft': return ok({ ...spec, revision: { ...spec.revision, state: 'draft', version: 1 } });
      case 'logKnowledge.specChanges': return rows(change);
      case 'logKnowledge.softwareVersions': return rows({ id: softwareId, versionLabel: 'v1.0', releaseOrder: 1 });
      case 'logKnowledge.modelSpecRevisions': return rows({ ...spec.revision, eventCount: 1 });
      case 'logKnowledge.conceptSuggestions': return ok({ rows: [], total: 0, truncated: false });
      case 'logKnowledge.conceptMappings': {
        const params = request.params as { reviewState?: string; conceptId?: string };
        return withProposal && (params.reviewState === 'proposed' || params.conceptId === proposal.conceptId) ? rows(proposal) : rows();
      }
      case 'logKnowledge.specCoverage': return ok({ computable: true, counts: { no_rule: 1, unsupported: 0, unknown: 0, partial: 0, covered: 0, total: 1 }, coverageDigest: 'coverage' });
      case 'logKnowledge.specSubjectItems': return rows();
      default: return ok(null);
    }
  });
  const session = testSession(['platform:view', 'knowledge:spec-publish']);
  const write = vi.fn(async (_request: MenuAction): Promise<ActionResponse<never>> => ({
    outcome: 'invalid', data: null, version: null, fieldErrors, replayed: false, correlationId: 'spec-test',
  }));
  const adapter = testAdapter({
    session: () => session,
    menuQuery: async request => query(request),
    menuAction: write,
  });
  mountWith({ registry, adapter, slot: true, head: <LanguageSwitch />, ui: <SpecScreen params={{ modelId }} /> });
  return { query, write };
}

function describedBy(field: HTMLElement) {
  const id = (field.getAttribute('aria-describedby') ?? '').split(' ').find(part => part.endsWith('-error'));
  return id ? document.getElementById(id)?.textContent : undefined;
}

function expectEnglishDocument({ fixtureHeading }: { fixtureHeading?: HTMLElement } = {}) {
  const hangul = /[\u1100-\u11ff\u3130-\u318f\uac00-\ud7a3]/u;
  for (const element of [document.body, ...document.body.querySelectorAll('*')]) {
    for (const node of element.childNodes) {
      if (node instanceof Text && !(element === fixtureHeading && node.data === proposal.conceptLabel)) {
        expect(node.data).not.toMatch(hangul);
      }
    }
    for (const name of ['aria-label', 'title', 'placeholder']) expect(element.getAttribute(name) ?? '').not.toMatch(hangul);
  }
}

it('names the Event view in English and relabels loaded rows without fetching again', async () => {
  const { query } = mount();
  await screen.findByRole('button', { name: 'Move' });
  expect(await screen.findByRole('combobox', { name: 'SW version' })).toBeTruthy();
  expect(await screen.findByText('1 without a rule · 1 requirement')).toBeTruthy();
  expect(screen.getByRole('columnheader', { name: 'Concepts' }).style.width).toBe('280px');
  expect(screen.getByRole('columnheader', { name: 'SW changes' }).style.width).toBe('190px');
  expectEnglishDocument();
  const readCount = query.mock.calls.length;
  fireEvent.click(screen.getByRole('button', { name: 'Switch language' }));
  expect((await screen.findByRole('columnheader', { name: '개념' })).style.width).toBe('190px');
  expect(screen.getByRole('columnheader', { name: 'SW 차이' }).style.width).toBe('150px');
  expect(screen.getByRole('button', { name: 'Move' })).toBeTruthy();
  expect(query).toHaveBeenCalledTimes(readCount);
});

it('names the Event detail and concept proposal controls in English', async () => {
  mount('&drawer=event&event=ARM%2FMOVE');
  fireEvent.click(await screen.findByRole('button', { name: 'Propose a concept' }));
  expect(screen.getByRole('combobox', { name: 'Concept relation' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Add proposal' }));
  const field = screen.getByRole('textbox', { name: 'New concept name' });
  expect(describedBy(field)).toBe('Name the new concept.');
  expectEnglishDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Switch language' }));
  expect(await screen.findByRole('combobox', { name: '개념 관계' })).toBeTruthy();
  expect(describedBy(field)).toBe('새 개념 이름을 써 주세요.');
});

it('uses the shared invalid-input wording for a concept rejection from the server', async () => {
  mount('&drawer=event&event=ARM%2FMOVE', { fieldErrors: [{ path: ['label'], code: 'unrecognized' }] });
  fireEvent.click(await screen.findByRole('button', { name: 'Propose a concept' }));
  const field = screen.getByRole('textbox', { name: 'New concept name' });
  fireEvent.change(field, { target: { value: 'Movement' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add proposal' }));
  await waitFor(() => expect(describedBy(field)).toBe('Check the input.'));
});

it('keeps the Module tree toggle short with the Event drawer open', async () => {
  mount();
  const switchLanguage = screen.getByRole('button', { name: 'Switch language' });
  fireEvent.click(await screen.findByRole('button', { name: 'Move' }));
  await screen.findByRole('dialog', { name: 'Move' });
  const collapseName = 'Collapse Module tree';
  const collapse = screen.getByRole('button', { name: collapseName });
  expect(collapseName).toContain(collapse.textContent);
  expect(collapse.textContent).toBe('Collapse');
  fireEvent.click(collapse);
  const expandName = 'Expand Module tree';
  const expand = screen.getByRole('button', { name: expandName });
  expect(expandName).toContain(expand.textContent);
  expect(expand.textContent).toBe('Expand');
  fireEvent.click(switchLanguage);
  const expandKo = screen.getByRole('button', { name: 'Module 트리 펼치기' });
  expect(expandKo.textContent).toBe('Module 트리 펼치기');
  expect(expandKo.hasAttribute('aria-label')).toBe(false);
  fireEvent.click(expandKo);
  const collapseKo = screen.getByRole('button', { name: 'Module 트리 접기' });
  expect(collapseKo.textContent).toBe('Module 트리 접기');
  expect(collapseKo.hasAttribute('aria-label')).toBe(false);
});

it('localizes the concept rejection marker and retained validation', async () => {
  const { write } = mount('&tab=concept', { withProposal: true });
  expect(await screen.findByRole('heading', { name: 'Concept mapping review' })).toBeTruthy();
  const card = await screen.findByRole('article', { name: 'Review mapping' });
  expect(within(card).getByRole('button', { name: 'Confirm as same concept' })).toBeTruthy();
  fireEvent.click(within(card).getByRole('button', { name: 'Reject' }));
  expect(within(card).getByText('· Required')).toBeTruthy();
  fireEvent.click(within(card).getByRole('button', { name: 'Reject proposal' }));
  expect(within(card).getByText('Enter a rejection reason.')).toBeTruthy();
  expectEnglishDocument({ fixtureHeading: within(card).getByRole('heading', { name: proposal.conceptLabel }) });
  fireEvent.click(screen.getByRole('button', { name: 'Switch language' }));
  expect(within(card).getByText('· 필수')).toBeTruthy();
  expect(within(card).getByText('거절하려면 사유를 써 주세요.')).toBeTruthy();
  expect(write).not.toHaveBeenCalled();
});

it('names release state and singular Event count in Revision history', async () => {
  mount('&tab=history');
  expect(await screen.findByRole('tab', { name: 'Revision history' })).toBeTruthy();
  expect(await screen.findByText('r1 · Released · 1 Event')).toBeTruthy();
  expectEnglishDocument();
});

it.each([
  { mode: 'add', title: 'Add change', action: 'Add', endpoint: 'specChangeAdd', path: ['note'] },
  { mode: 'retire', title: 'Retire or replace change', action: 'Confirm', endpoint: 'specChangeRetire', path: ['replacement', 'note'] },
])('relabels the rejected $mode change without losing input or writing again', async ({ mode, title, action, endpoint, path }) => {
  const note = 'Updated timing';
  const target = { module: 'ARM', event: 'MOVE' };
  const drawerParams = mode === 'retire' ? `&drawer=retire&change=${changeId}` : '';
  const { write } = mount(`&tab=changes${drawerParams}`, {
    fieldErrors: [{ path, code: 'too_long' }, { path: ['range'], code: 'unrecognized' }],
  });
  const switchLanguage = screen.getByRole('button', { name: 'Switch language' });
  expect(await screen.findByRole('checkbox', { name: 'Needs revalidation only' })).toBeTruthy();
  if (mode === 'add') {
    await screen.findByRole('combobox');
    fireEvent.click(screen.getByRole('button', { name: title }));
  }
  const dialog = await screen.findByRole('dialog', { name: title });
  const editor = within(dialog);
  if (mode === 'retire') {
    fireEvent.click(editor.getByRole('checkbox', { name: 'Replace with a new change for the same target' }));
  } else {
    fireEvent.change(editor.getByRole('textbox', { name: 'Target (JSON)' }), { target: { value: JSON.stringify(target) } });
  }
  const field = editor.getByRole<HTMLTextAreaElement>('textbox', { name: 'Note' });
  fireEvent.change(field, { target: { value: note } });
  fireEvent.click(editor.getByRole('button', { name: action }));
  await waitFor(() => expect(describedBy(field)).toBe('This value is too long.'));
  const summary = await editor.findByRole('alert');
  expect(summary.textContent).toBe('Check the highlighted fields.\nrange: Check the input.');
  const changeInput = expect.objectContaining({ note, target });
  expect(write).toHaveBeenCalledWith(expect.objectContaining({
    action: `logKnowledge.${endpoint}`,
    input: mode === 'retire' ? expect.objectContaining({ changeId, replacement: changeInput }) : changeInput,
  }));
  expect(editor.getByRole('combobox', { name: 'Starts from SW' })).toBeTruthy();
  await waitFor(expectEnglishDocument);
  fireEvent.click(switchLanguage);
  const localizedField = await editor.findByRole<HTMLTextAreaElement>('textbox', { name: '메모' });
  expect(describedBy(localizedField)).toBe('너무 깁니다.');
  expect(editor.getByRole('alert').textContent).toBe('입력 값을 확인해 주세요.\nrange: 입력을 확인해 주세요.');
  expect(localizedField.value).toBe(note);
  expect(write).toHaveBeenCalledTimes(1);
});

it('names the revalidation confirmation in English', async () => {
  mount(`&tab=changes&drawer=confirm&change=${changeId}`);
  expect(await screen.findByRole('checkbox', { name: 'Needs revalidation only' })).toBeTruthy();
  const dialog = await screen.findByRole('dialog', { name: 'Confirm change revalidation' });
  expect(within(dialog).getByRole('button', { name: 'Confirm' })).toBeTruthy();
  await waitFor(expectEnglishDocument);
});

it('names the draft editor and its release confirmation portal in English', async () => {
  mount(`&drawer=draft&revision=${revisionId}`);
  const editor = await screen.findByRole('region', { name: 'Edit spec draft' });
  const publish = await within(editor).findByRole<HTMLButtonElement>('button', { name: 'Publish' });
  await waitFor(() => expect(publish.disabled).toBe(false));
  fireEvent.click(publish);
  const dialog = await screen.findByRole('dialog', { name: 'Publish specification?' });
  expect(within(dialog).getByRole('button', { name: 'Confirm publication' })).toBeTruthy();
  expectEnglishDocument();
});

it('relabels a rejected draft save without losing input or writing again', async () => {
  const { write } = mount(`&drawer=draft&revision=${revisionId}`, {
    fieldErrors: [{ path: ['text', 'line 2', 'column module'], code: 'required' }],
  });
  const switchLanguage = screen.getByRole('button', { name: 'Switch language' });
  const editor = within(await screen.findByRole('region', { name: 'Edit spec draft' }));
  const field = await editor.findByRole<HTMLTextAreaElement>('textbox', { name: 'Specification TSV' });
  const tsv = 'kind\tmodule\nmodule\tArm';
  fireEvent.change(field, { target: { value: tsv } });
  fireEvent.click(editor.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(describedBy(field)).toBe('Line 2 · module: This field is required.'));
  const summary = await editor.findByRole('alert');
  expect(summary.textContent).toBe('Check the highlighted fields.');
  expect(write).toHaveBeenCalledWith(expect.objectContaining({
    action: 'logKnowledge.specDraftSave',
    input: expect.objectContaining({ revisionId, text: tsv }),
  }));
  fireEvent.click(switchLanguage);
  const localizedField = await editor.findByRole<HTMLTextAreaElement>('textbox', { name: '명세 TSV' });
  expect(describedBy(localizedField)).toBe('2행 · module: 필수 값입니다.');
  expect(editor.getByRole('alert').textContent).toBe('입력 값을 확인해 주세요.');
  expect(localizedField.value).toBe(tsv);
  expect(write).toHaveBeenCalledTimes(1);
});

// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { stubCompactTableGeometry } from '@ap/components/testing';
import type { ApiResponse, MenuQuery } from '@ap/contracts';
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

function mount(search = '', { withProposal = false } = {}) {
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
  const adapter = testAdapter({
    session: () => session,
    menuQuery: async request => query(request),
  });
  mountWith({ registry, adapter, slot: true, head: <LanguageSwitch />, ui: <SpecScreen params={{ modelId }} /> });
  return query;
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
  const query = mount();
  await screen.findByRole('button', { name: 'Move' });
  expect(screen.getByRole('combobox', { name: 'SW version' })).toBeTruthy();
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
  expect(document.getElementById(field.getAttribute('aria-describedby') ?? '')?.textContent).toBe('Name the new concept.');
  expectEnglishDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Switch language' }));
  expect(await screen.findByRole('combobox', { name: '개념 관계' })).toBeTruthy();
  expect(document.getElementById(field.getAttribute('aria-describedby') ?? '')?.textContent).toBe('새 개념 이름을 써 주세요.');
});

it('names the concept review and its proposal actions in English', async () => {
  mount('&tab=concept', { withProposal: true });
  expect(await screen.findByRole('heading', { name: 'Concept mapping review' })).toBeTruthy();
  const card = await screen.findByRole('article', { name: 'Review mapping' });
  expect(within(card).getByRole('button', { name: 'Confirm as same concept' })).toBeTruthy();
  expect(within(card).getByRole('button', { name: 'Reject' })).toBeTruthy();
  expectEnglishDocument({ fixtureHeading: within(card).getByRole('heading', { name: proposal.conceptLabel }) });
});

it('names release state and singular Event count in Revision history', async () => {
  mount('&tab=history');
  expect(await screen.findByRole('tab', { name: 'Revision history' })).toBeTruthy();
  expect(await screen.findByText('r1 · Released · 1 Event')).toBeTruthy();
  expectEnglishDocument();
});

it.each([
  ['add', 'Add change', 'Add'],
  ['retire', 'Retire or replace change', 'Confirm'],
  ['confirm', 'Confirm change revalidation', 'Confirm'],
])('names the %s change drawer and its action in English', async (mode, title, action) => {
  mount(`&tab=changes&drawer=${mode}&change=${changeId}`);
  expect(await screen.findByRole('checkbox', { name: 'Needs revalidation only' })).toBeTruthy();
  const dialog = await screen.findByRole('dialog', { name: title });
  expect(within(dialog).getByRole('button', { name: action })).toBeTruthy();
  await waitFor(expectEnglishDocument);
});

it('names the draft editor and its release confirmation portal in English', async () => {
  mount(`&drawer=draft&revision=${revisionId}`);
  const editor = await screen.findByRole('region', { name: 'Edit spec draft' });
  fireEvent.click(await within(editor).findByRole('button', { name: 'Publish' }));
  const dialog = await screen.findByRole('dialog', { name: 'Publish specification?' });
  expect(within(dialog).getByRole('button', { name: 'Confirm publication' })).toBeTruthy();
  expectEnglishDocument();
});

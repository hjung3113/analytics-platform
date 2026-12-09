// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { stubCompactTableGeometry } from '@ap/components/testing';
import { testAdapter, testSession } from '@ap/kernel/testing';
import { encodeFilterParams, type ActionResponse, type ApiResponse } from '@ap/contracts';
import { CATALOG_MANAGE_PERMISSION, ITEM_PUBLISH_PERMISSION, type ImportDetail, type ItemDetail as ItemDetailData } from '../../endpoints';
import CatalogManagement from '../CatalogManagement';
import ItemDetail from '../items/ItemDetail';
import ItemList from '../items/ItemList';
import { knowledgeRegistry, mountWith } from '../test-support';
import { useI18n } from '@ap/kernel';

const id = '00000005-0000-4000-8000-000000000001';
const at = '2026-10-01T09:00:00.000Z';
const detail: ItemDetailData = {
  item: { id, itemNo: 1, title: 'Log delay', typeCode: 'anomaly', owner: { kind: 'model', modelId: id, modelName: 'MX-100' }, verificationState: 'observed', processingState: 'under_investigation', publicationState: 'published', latestRevisionNo: 1, updatedAt: at, version: '1', createdBy: 'admin', createdAt: at },
  revision: { revisionNo: 1, title: 'Log delay', typeCode: 'anomaly', observation: 'The log arrived late.', expected: null, analysisOpinion: null, improvement: null, changeNote: null, publishedBy: 'admin', publishedAt: at, evidence: [{ ordinal: 1, sourceKind: 'log_file', sourceOwner: 'MX-100', sourceRef: 'a.log', sourceVersion: null, contentHash: null, locator: 'L2', note: null }] },
  revisions: [{ revisionNo: 1, title: 'Log delay', publishedBy: 'admin', publishedAt: at, changeNote: null }],
  assessments: [{ id, dimension: 'verification', priorState: 'not_checked', newState: 'observed', rationale: 'Reproduced twice', actorId: 'admin', observedAt: at, basedOnRevisionNo: 1 }],
  links: [], subjects: [], relations: [], files: [],
};
const permissions = [CATALOG_MANAGE_PERMISSION, ITEM_PUBLISH_PERMISSION];
const registry = knowledgeRegistry(permissions, { homeMenuId: 'log-knowledge-items', description: { ko: '목적', en: 'Purpose' } });
const session = testSession(['platform:view', ...permissions]);
const ok = (data: unknown) => ({ outcome: 'ok', data, assessments: [], trust: null, correlationId: 'fixture' }) as ApiResponse<never>;
let listReads = 0;
const adapter = testAdapter({
  session: () => session,
  menuQuery: async query => {
    if (query.endpoint === 'logKnowledge.itemDetail') return ok(detail);
    if (query.endpoint === 'logKnowledge.items') { listReads++; return ok({ rows: [detail.item], total: 1 }); }
    return ok({ rows: [], total: 0 });
  },
});
const applyCounts = { applied: 0, unchanged: 0, skipped: 1, excluded: 0, unresolved: 0, conflict: 0, failed: 0, remaining: 0 };
let skipped = false;
let applied = false;
function importDetail(): ImportDetail {
  const status = applied ? 'completed' : 'review_required';
  return {
    job: { id, status, entityType: 'model', fileName: 'catalog.csv', fileSize: 42, fileType: 'csv', fileSha256: 'fixture',
      headers: ['vendor_name', 'model_name'], mapping: null, planVersion: 1, rowVersion: skipped ? 2 : 1, createdAt: at, updatedAt: at },
    rows: [{ rowNo: 1, raw: { vendor_name: 'Maker A', model_name: 'Model A' }, normalized: null, errors: [],
      planState: 'conflict', targetId: id, targetVersion: null, resolution: skipped ? 'skip' : null, mapTargetId: null,
      applyStatus: applied ? 'skipped' : null, applyError: null, resultTargetId: null, creates: null }],
    total: 1, applyCounts,
  };
}
const accepted = (data: unknown): ActionResponse<never> => ({
  outcome: 'ok', data: data as never, version: '2', replayed: false, fieldErrors: [], correlationId: 'fixture',
});
const importAdapter = testAdapter({
  session: () => session,
  menuQuery: async query => ok(query.endpoint === 'logKnowledge.importDetail' ? importDetail() : { rows: [], total: 0 }),
  menuAction: async action => {
    switch (action.action) {
      case 'logKnowledge.importPaste': return accepted({ jobId: id, rowCount: 1, status: 'mapped' });
      case 'logKnowledge.importValidate': return accepted({ jobId: id, status: 'review_required', planVersion: 1 });
      case 'logKnowledge.importResolve':
        skipped = true;
        return accepted({ jobId: id, status: 'review_required', planVersion: 1, resolved: 1 });
      case 'logKnowledge.importApply':
        applied = true;
        return accepted({ outcome: 'progress', jobId: id, status: 'completed', planVersion: 1, remaining: 0, counts: applyCounts });
      default:
        throw new Error(`Unexpected action ${action.action}`);
    }
  },
});
const slow = { timeout: 8000 };
vi.setConfig({ testTimeout: 20000 });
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
  listReads = 0;
  skipped = false;
  applied = false;
});
afterEach(() => {
  cleanup();
  preferences.clear();
  restoreGeometry();
});

function LanguageSwitch() {
  const { lang, setLang } = useI18n();
  return <button onClick={() => setLang(lang === 'en' ? 'ko' : 'en')}>Change language</button>;
}
function expectNoHangul() {
  expect(document.body.textContent).not.toMatch(/[\uAC00-\uD7A3\u3131-\u318E]/);
  for (const el of document.body.querySelectorAll('[aria-label], [placeholder], [title]')) {
    for (const attr of ['aria-label', 'placeholder', 'title']) expect(el.getAttribute(attr) ?? '').not.toMatch(/[\uAC00-\uD7A3\u3131-\u318E]/);
  }
}
const detailPath = `/log/knowledge/items/${id}?v=1`;
function mountList(suffix = '') {
  const filter = encodeFilterParams([{ id: 'publicationState', op: 'in', value: ['published'] }])[0]!;
  window.history.replaceState(null, '', `/log/knowledge/items?v=1&filter=${encodeURIComponent(filter)}${suffix}`);
  mountWith({ registry, adapter, ui: <ItemList />, slot: true, head: <LanguageSwitch /> });
}

it('shows the Item list in English and updates labels and column width without another read', async () => {
  mountList();
  await screen.findByRole('link', { name: 'KI-1' }, slow);
  await screen.findByRole('button', { name: 'New technical Item' }, slow);
  const width = (name: string) => screen.getByRole('columnheader', { name }).style.width;
  expect(['Type', 'Verification', 'Processing'].map(width)).toEqual(['126px', '180px', '216px']);
  expectNoHangul();
  expect(document.body.textContent).toContain('Publication state');
  expect(document.body.textContent).not.toMatch(/\b(ownerKind|publicationState|ownerModelId)\b/);
  const reads = listReads;
  fireEvent.click(screen.getByRole('button', { name: 'Change language' }));
  await waitFor(() => expect(['유형', '검증', '처리'].map(width)).toEqual(['92px', '130px', '130px']), slow);
  expect(listReads).toBe(reads);
});

it('shows Item detail in English', async () => {
  window.history.replaceState(null, '', detailPath);
  mountWith({ registry, adapter, ui: <ItemDetail params={{ itemId: id }} />, slot: true });
  await screen.findByRole('heading', { name: 'Log delay' }, slow);
  await screen.findByRole('button', { name: 'Change verification state' }, slow);
  expect(screen.getByRole('region', { name: 'Observation' })).toBeTruthy();
  expect(screen.getByText('Log file')).toBeTruthy();
  expectNoHangul();
});

it('shows the write drawer and discard confirmation in English', async () => {
  mountList('&focus=new');
  await screen.findByRole('heading', { name: 'New technical Item' }, slow);
  fireEvent.click(screen.getByRole('button', { name: 'Register' }));
  expect(await screen.findByText('Select an owner.', {}, slow)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Change language' }));
  expect(await screen.findByText('소유 대상을 골라 주세요.', {}, slow)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Change language' }));
  expect(await screen.findByText('Select an owner.', {}, slow)).toBeTruthy();
  fireEvent.change(screen.getByRole('textbox', { name: /^Title/ }), { target: { value: 'New observation' } });
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  await screen.findByRole('button', { name: 'Keep editing' }, slow);
  expectNoHangul();
});

it.each([
  ['revise', 'Edit technical Item', /^Reason for change/],
  ['derive', 'Create related Item', /^Observation/],
] as const)('shows the %s drawer in English', async (mode, title, field) => {
  window.history.replaceState(null, '', `${detailPath}&drawer=${mode}`);
  mountWith({ registry, adapter, ui: <ItemDetail params={{ itemId: id }} />, slot: true });
  await screen.findByRole('heading', { name: title }, slow);
  await screen.findByRole('textbox', { name: field }, slow);
  expectNoHangul();
});

// #3808: `drawer=assess` opens the inline 검증 상태 control that replaced the assessment drawer.
it('shows the assess control in English', async () => {
  window.history.replaceState(null, '', `${detailPath}&drawer=assess`);
  mountWith({ registry, adapter, ui: <ItemDetail params={{ itemId: id }} />, slot: true });
  const control = await screen.findByRole('group', { name: 'Change verification state' }, slow);
  fireEvent.click(within(control).getByRole('radio', { name: 'Verified' }));
  await screen.findByRole('textbox', { name: /^Reason/ }, slow);
  expectNoHangul();
});

it('shows the model import wizard in English', async () => {
  window.history.replaceState(null, '', '/log/knowledge/catalog?v=1&tab=model');
  mountWith({ registry, adapter: importAdapter, ui: <CatalogManagement />, head: <LanguageSwitch /> });
  fireEvent.click(await screen.findByRole('button', { name: 'Import' }, slow));
  await screen.findByRole('heading', { name: 'Import models' }, slow);
  expectNoHangul();
  const grid = await screen.findByRole('table', { name: 'List to paste' }, slow);
  expect(within(grid).getAllByRole('columnheader').map(header => header.textContent)).toEqual(['Maker nameRequired', 'Process name', 'Model nameRequired']);
  const maker = within(grid).getByRole('textbox', { name: '1 · Maker name' });
  fireEvent.paste(maker, { clipboardData: { getData: (type: string) => type === 'text/plain' ? 'vendor_name\tmodel_name\nMaker A\tModel A' : '' } });
  expect(screen.getByRole<HTMLInputElement>('textbox', { name: '1 · Model name' }).value).toBe('Model A');
  fireEvent.click(screen.getByRole('button', { name: 'Check' }));
  await screen.findByRole('heading', { name: '2. Check results' }, slow);
  const width = async (name: string) => (await screen.findByRole('columnheader', { name }, slow)).style.width;
  expect(await width('Check results')).toBe('146px');
  fireEvent.click(screen.getByRole('button', { name: 'Change language' }));
  expect(await width('검사 결과')).toBe('116px');
  fireEvent.click(screen.getByRole('button', { name: 'Change language' }));
  expectNoHangul();
  fireEvent.click(screen.getByRole('button', { name: 'Next step' }));
  expect(await screen.findByText('1 row needs review', {}, slow)).toBeTruthy();
  expectNoHangul();
  fireEvent.click(screen.getByRole('button', { name: 'Skip row 1' }));
  const next = screen.getByRole<HTMLButtonElement>('button', { name: 'Next step' });
  await waitFor(() => expect(next.disabled).toBe(false), slow);
  fireEvent.click(next);
  fireEvent.click(await screen.findByRole('button', { name: 'Apply' }, slow));
  await screen.findByRole('button', { name: 'Back to catalog' }, slow);
  expect(await width('Apply results')).toBe('146px');
  expectNoHangul();
  fireEvent.click(screen.getByRole('button', { name: 'Change language' }));
  expect(await width('적용 결과')).toBe('116px');
});

function refusingAdapter(fieldErrors: ActionResponse<never>['fieldErrors']) {
  const menuAction = vi.fn<typeof adapter.menuAction>().mockResolvedValue({
    ...accepted(null), outcome: 'invalid', data: null, version: null, fieldErrors,
  });
  return { adapter: { ...adapter, menuAction }, menuAction };
}

it.each([
  {
    drawer: 'revise', field: /^Reason for change/, koField: /^변경 사유/, button: 'Save new Revision', action: 'logKnowledge.itemRevise', key: 'changeNote',
    open: () => screen.findByRole('heading', { name: 'Edit technical Item' }, slow),
  },
  {
    // #3808: the assessment drawer became the inline control; `drawer=assess` opens it and the state is chosen before the reason shows.
    drawer: 'assess', field: /^Reason/, koField: /^사유/, button: 'Verified', action: 'logKnowledge.itemAssess', key: 'rationale',
    open: async () => fireEvent.click(within(await screen.findByRole('group', { name: 'Change verification state' }, slow)).getByRole('radio', { name: 'Verified' })),
  },
])('relabels a server refusal in the $drawer drawer without another write', async ({ drawer, open, field, koField, button, action, key }) => {
  const refused = refusingAdapter([{ path: [key], code: 'too_long' }]);
  window.history.replaceState(null, '', `${detailPath}&drawer=${drawer}`);
  mountWith({ registry, adapter: refused.adapter, ui: <ItemDetail params={{ itemId: id }} />, slot: true, head: <LanguageSwitch /> });
  await open();
  const input = await screen.findByRole<HTMLInputElement | HTMLTextAreaElement>('textbox', { name: field }, slow);
  const draft = 'Confirmed on a second machine';
  fireEvent.change(input, { target: { value: draft } });
  fireEvent.click(within(input.closest('form')!).getByRole('button', { name: button }));
  await screen.findByText('The input is too long.', {}, slow);
  expect(refused.menuAction).toHaveBeenCalledTimes(1);
  expect(refused.menuAction.mock.calls[0]?.[0]).toMatchObject({ action, input: { [key]: draft } });

  fireEvent.click(screen.getByRole('button', { name: 'Change language' }));
  await screen.findByText('입력 길이가 너무 깁니다.', {}, slow);
  expect(screen.getByRole('textbox', { name: koField })).toBe(input);
  expect(input.value).toBe(draft);
  if (drawer === 'assess') expect(screen.getByRole('radio', { name: '검증됨', checked: true })).toBeTruthy();
  expect(refused.menuAction).toHaveBeenCalledTimes(1);
});

it('names only the missing import field and relabels the refusal without another write', async () => {
  const refused = refusingAdapter([
    { path: ['text'], code: 'missing_header' },
    { path: ['text', 'headers', '설비사명'], code: 'missing_header' },
  ]);
  window.history.replaceState(null, '', '/log/knowledge/catalog?v=1&tab=model');
  mountWith({ registry, adapter: refused.adapter, ui: <CatalogManagement />, head: <LanguageSwitch /> });
  fireEvent.click(await screen.findByRole('button', { name: 'Import' }, slow));
  const draft = 'model_code\nMX-100';
  const file = Object.assign(new File([], 'missing-maker.csv'), { text: async () => draft });
  fireEvent.change(screen.getByLabelText('Select CSV file'), { target: { files: [file] } });
  const fileName = await screen.findByText('· File missing-maker.csv', {}, slow);
  const grid = screen.getByRole('table', { name: 'List to paste' });
  const originalFileName = fileName.textContent?.trim().replace(/^· File /, '');
  const originalRows = pasteTableRows(grid);
  expect(originalFileName).toBe(file.name);
  fireEvent.click(screen.getByRole('button', { name: 'Check' }));
  await screen.findByText('Missing required header for Maker. Use vendor_name, vendor_code, or another accepted alias.', {}, slow);
  expect(refused.menuAction).toHaveBeenCalledTimes(1);
  expect(refused.menuAction.mock.calls[0]?.[0]).toMatchObject({ action: 'logKnowledge.importPaste', input: { text: draft, sourceName: file.name } });

  fireEvent.click(screen.getByRole('button', { name: 'Change language' }));
  await screen.findByText('‘설비사명’ 머리글이 없습니다. 첫 줄에 설비사명, 모델명(공정명은 선택) 머리글이 있어야 합니다.', {}, slow);
  expect(pasteTableRows(screen.getByRole('table', { name: '붙여넣을 목록' }))).toEqual(originalRows);
  expect(screen.getByText('· 파일 missing-maker.csv').textContent?.trim().replace(/^· 파일 /, '')).toBe(originalFileName);
  expect(refused.menuAction).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: '검사' }));
  await waitFor(() => expect(refused.menuAction).toHaveBeenCalledTimes(2), slow);
  expect(refused.menuAction.mock.calls[1]?.[0]).toMatchObject({ action: 'logKnowledge.importPaste', input: { text: draft, sourceName: file.name } });
});

function pasteTableRows(table: HTMLElement) {
  return Array.from(table.querySelectorAll('tbody tr'), row =>
    Array.from(row.querySelectorAll('td'), cell => cell.querySelector('input')?.value ?? cell.textContent));
}

it('preserves the file name and CSV preview cell values across a language change', async () => {
  window.history.replaceState(null, '', '/log/knowledge/catalog?v=1&tab=model');
  mountWith({ registry, adapter: refusingAdapter([]).adapter, ui: <CatalogManagement />, head: <LanguageSwitch /> });
  fireEvent.click(await screen.findByRole('button', { name: 'Import' }, slow));
  const draft = 'model_name,vendor_name\nModel A,Maker A\nModel B,Maker B';
  const file = Object.assign(new File([], 'models.csv'), { text: async () => draft });
  fireEvent.change(screen.getByLabelText('Select CSV file'), { target: { files: [file] } });
  const fileName = await screen.findByText('· File models.csv', {}, slow);
  const originalFileName = fileName.textContent?.trim().replace(/^· File /, '');
  const originalRows = pasteTableRows(screen.getByRole('table', { name: 'List to paste' }));
  expect(originalFileName).toBe(file.name);
  expect(originalRows).toEqual([['Maker A', 'Model A', ''], ['Maker B', 'Model B', '']]);

  fireEvent.click(screen.getByRole('button', { name: 'Change language' }));
  expect(screen.getByText('· 파일 models.csv').textContent?.trim().replace(/^· 파일 /, '')).toBe(originalFileName);
  expect(pasteTableRows(screen.getByRole('table', { name: '붙여넣을 목록' }))).toEqual(originalRows);
});

it('shows the same import template columns in both languages', async () => {
  window.history.replaceState(null, '', '/log/knowledge/catalog?v=1&tab=model');
  mountWith({ registry, adapter: importAdapter, ui: <CatalogManagement />, head: <LanguageSwitch /> });
  fireEvent.click(await screen.findByRole('button', { name: 'Import' }, slow));
  const grid = await screen.findByRole('table', { name: 'List to paste' }, slow);
  const headers = within(grid).getAllByRole('columnheader');
  expect(headers.map(header => header.textContent)).toEqual(['Maker nameRequired', 'Process name', 'Model nameRequired']);
  fireEvent.click(screen.getByRole('button', { name: 'Change language' }));
  expect(screen.getByRole('table', { name: '붙여넣을 목록' })).toBe(grid);
  expect(headers.map(header => header.textContent)).toEqual(['설비사명필수', '공정명', '모델명필수']);
});

it('shows a complete picker failure sentence in English and keeps the Korean alert', async () => {
  const pickerFailureAdapter = {
    ...adapter,
    menuQuery: async (query: Parameters<typeof adapter.menuQuery>[0]) =>
      query.endpoint === 'logKnowledge.models'
        ? { ...ok(null), outcome: 'error' as const, data: null }
        : adapter.menuQuery(query),
  };
  window.history.replaceState(null, '', '/log/knowledge/items?v=1&focus=new');
  mountWith({ registry, adapter: pickerFailureAdapter, ui: <ItemList />, slot: true, head: <LanguageSwitch /> });
  await screen.findByText('Could not load the model list.', {}, slow);
  fireEvent.click(screen.getByRole('button', { name: 'Change language' }));
  expect(await screen.findByText('모델 목록을 불러오지 못했습니다', {}, slow)).toBeTruthy();
});

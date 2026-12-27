// @vitest-environment jsdom
import { act, type ReactElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PageFilterField, PanelWorkspaceProps, QueryBarExtension, TreeMatrixProps } from '@ap/components';
import { Settings } from 'lucide-react';
import { encodeFilterParams, parseQuery, buildQuery, emptyGlobal, groupId, menuPermission, spaceId, type MatrixColumn } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider } from '@ap/kernel';
import { testAdapter, testSpace } from '@ap/kernel/testing';
import { DEFAULT_LEVELS, LEGACY_EQUIPMENT_KEY, PAGE_KEYS, SAVED_VIEW_SUPPORT, HW_DAYS_KEY, HW_TREND_ITEM_KEY, STRUCTURAL_COLUMN, TREND_ITEM_KEY, type TreeRow } from '../endpoints';
import { manifests } from '../index';
import Configuration from './Configuration';

const EQ_A = 'PHOTO0103';
const EQ_B = 'PHOTO0105';
const EQ_C = 'PHOTO0108';
const state = vi.hoisted(() => ({ page: {} as Record<string, string | string[]>, matrix: null as unknown as TreeMatrixProps<TreeRow>, fields: [] as PageFilterField[], setPage: vi.fn(), support: vi.fn(), draftSet: vi.fn(), draftApply: vi.fn(), cancelExport: vi.fn(), equipment: ['PHOTO0103', 'PHOTO0105'] as string[] }));
let extension: QueryBarExtension;
const leaf: TreeRow = { id: 'cfg-000000', label: 'Pressure', level: 4, kind: 'leaf', expanded: false, hasChildren: false, differences: 1, item: { id: 'cfg-000000', key: 'PM1 / Gas / Pressure / config.cfg', module: 'PM1', category: 'Gas', item: 'Pressure', filename: 'config.cfg', group: 'PM1 / Gas', coreKnown: true, diff: true, violation: false, missing: false, notComparable: false, source: 'CFG', collectedAt: '2026-11-17T00:00:00Z', values: { PHOTO0103: { value: 120, state: 'equal' }, PHOTO0105: { value: 125, state: 'diff' } } } };
vi.mock('@ap/kernel', async original => ({ ...await original<object>(),
  useLentPanel: () => ({ allowed: false, reason: { kind: 'not-registered' } }),
  useQueryContext: () => emptyGlobal,
  usePlatform: () => ({ page: Object.entries(state.page), pageParam: (key: string) => state.page[key] ?? null, pageParams: (key: string) => state.page[key] ?? [], setPage: state.setPage, session: { user: { id: 'test' } }, revision: 1, global: { scopeId: 'MEM', roomNames: ['PHOTO'] } }),
  useMessages: () => (key: string, values?: Record<string, unknown>) => ({ allIncluding: '일치 포함 전체', hiddenEqual: `일치 ${values?.count}건 숨김`, hideSame: '차이 없는 설비 숨기기', groupValues: '같은 값 묶기', sameValue: '같은 값 강조' }[key] ?? key),
  useSavedViewSupport: (support: unknown) => state.support(support),
  useQueryDraft: () => ({ draft: { page: Object.entries(state.page) }, dirty: [], canApply: true, applying: false, apply: state.draftApply, setDraftPage: state.draftSet }),
  useMenuQuery: (endpoint: { id: string }) => ({ status: 'success', response: { outcome: 'ok', data: endpoint.id.endsWith('detail') ? leaf.item : { equipment: state.equipment, nodes: [leaf], offset: 0, totalVisible: 1, totalItems: 10, counts: { all: 100, review: 10, diff: 10, violation: 0, missing: 0 }, sameColumns: [EQ_B], expanded: [], firstItem: leaf.id }, trust: null, assessments: [] } }),
  useMenuFetch: () => ({ fetch: vi.fn() }),
}));
vi.mock('@ap/components', async original => ({ ...await original<object>(),
  PlatformPage: ({ children, contextExtension, notice, queryBarExtension }: { children: ReactNode; contextExtension: ReactNode; notice?: ReactNode; queryBarExtension: QueryBarExtension }) => { extension = queryBarExtension; return <main>{notice}{contextExtension}{children}</main>; },
  PanelWorkspace: ({ panels }: Pick<PanelWorkspaceProps, 'panels'>) => panels[0]?.render(),
  PageFilterBar: ({ fields, actions }: { fields: PageFilterField[]; actions: ReactNode }) => { state.fields = fields; return <div>{actions}</div>; },
  QueryView: ({ query, children }: { query: { response: { data: unknown } }; children: (data: unknown, response: unknown) => ReactNode }) => children(query.response.data, query.response),
  TreeMatrix: (props: TreeMatrixProps<TreeRow>) => { state.matrix = props; return <div data-matrix />; },
  usePageKeyRules: () => ({ invalid: false, sentences: [], recover: vi.fn() }),
  useWorkbookExport: () => ({ canExport: false, exporting: false, cancel: state.cancelExport }),
}));
let root: Root;
let host: HTMLDivElement;
const registry = createRegistry({
  permissions: [menuPermission('analytics:view')], spaces: [testSpace({ homeMenuId: 'configuration' })],
  groups: [{ id: groupId('configuration'), space: spaceId('mars'), label: { ko: '설정', en: 'Configuration' }, icon: Settings }], menus: manifests,
});
const adapter = testAdapter();
const draw = () => act(() => root.render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}><Configuration /></PlatformProvider></I18nProvider>));
beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); state.page = {}; state.equipment = [EQ_A, EQ_B]; vi.clearAllMocks(); host = document.createElement('div'); document.body.append(host); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); });
describe('Configuration page', () => {
  it('labels toolbar keys and formats arbitrary history candidates without capturing current values', () => {
    state.page = { mode: 'reference', ref: EQ_A, core: '1', levels: 'category,module', hideSameCols: '1', q: 'Pressure', status: 'all', filter: ['module:eq:PM1'] };
    draw();
    expect(extension.appliedPageSummary?.map(item => item.key)).toEqual(expect.arrayContaining(PAGE_KEYS.filter(key => key !== TREND_ITEM_KEY && key !== HW_TREND_ITEM_KEY && key !== HW_DAYS_KEY && key !== LEGACY_EQUIPMENT_KEY)));
    expect(extension.appliedPageSummary?.find(item => item.key === 'levels')?.value).toBe('Category › Module');
    expect(extension.appliedPageSummary?.find(item => item.key === 'mode')?.value).toBe('referenceMode');
    expect(extension.appliedPageSummary?.find(item => item.key === 'hideSameCols')).toEqual({ key: 'hideSameCols', label: '차이 없는 설비 숨기기', value: 'enabled' });
    const candidate = extension.historyPageSummary!(emptyGlobal, [['mode', 'all']]);
    expect(candidate.find(item => item.key === 'mode')?.value).toBe('allMode');
    expect(candidate.some(item => item.key === 'hideSameCols')).toBe(false);
    expect(candidate.some(item => item.key === 'ref')).toBe(false);
  });
  it('omits any menu-owned equipment picker and derives column headers and reference options from response equipment', () => {
    state.page = { mode: 'reference', ref: EQ_B };
    draw();
    expect(state.fields.map(field => field.key)).toEqual(['mode', 'ref', 'asOf']);
    expect(state.matrix.columns.filter(column => column.width === 'value').map(column => column.id)).toEqual([EQ_B, EQ_A]);
    const refField = state.fields.find(field => field.key === 'ref');
    if (!refField || refField.kind !== 'custom') throw new Error('Reference field missing');
    const select = refField.content as ReactElement<{ value: string; onValueChange: (value: string) => void }>;
    expect(select.props.value).toBe(EQ_B);
    act(() => select.props.onValueChange(EQ_A));
    expect(state.draftSet).toHaveBeenCalledWith({ ref: EQ_A });
  });
  it('C7 marks a carried reference inactive in applied and history summaries after switching modes', () => {
    state.page = { mode: 'reference', ref: EQ_C };
    const reference = (summary: typeof extension.appliedPageSummary) => summary?.find(item => item.key === 'ref');
    const history = () => extension.historyPageSummary!(emptyGlobal, Object.entries(state.page) as [string, string][]);
    draw();
    expect(reference(extension.appliedPageSummary)).toEqual({ key: 'ref', label: 'referenceEquipment', value: EQ_C });
    expect(reference(history())).toEqual(reference(extension.appliedPageSummary));
    state.page.mode = 'all';
    draw();
    expect(reference(extension.appliedPageSummary)).toEqual({ key: 'ref', label: 'inactiveReferenceEquipment', value: EQ_C });
    expect(reference(history())).toEqual(reference(extension.appliedPageSummary));
  });
  it('edits the kernel draft without writing applied page keys or adding a Run button', () => {
    draw();
    expect(state.fields.some(field => field.key === 'equipment')).toBe(false);
    const mode = state.fields.find(field => field.key === 'mode');
    if (!mode || mode.kind !== 'custom') throw new Error('Mode field missing');
    const select = mode.content as ReactElement<{ onValueChange: (value: string) => void }>;
    act(() => select.props.onValueChange('reference'));
    expect(state.draftSet).toHaveBeenCalledWith({ mode: 'reference' });
    expect(state.setPage).not.toHaveBeenCalled();
    expect([...host.querySelectorAll('button')].find(button => button.textContent === 'apply')).toBeUndefined();
    expect(state.draftApply).not.toHaveBeenCalled();
  });
  it('labels all items including matches and reports hidden matches', () => {
    draw(); expect(host.textContent).toContain('일치 포함 전체'); expect(host.textContent).toContain('일치 90건 숨김');
    state.page.status = 'all'; draw(); expect(host.textContent).not.toContain('일치 90건 숨김');
  });
  it('prints the status and navigation counts in the screen language, not the browser locale (#2181)', () => {
    const locales: unknown[] = [];
    const descriptor = Object.getOwnPropertyDescriptor(Intl.NumberFormat.prototype, 'format')!;
    Object.defineProperty(Intl.NumberFormat.prototype, 'format', { ...descriptor, get(this: Intl.NumberFormat) { locales.push(this.resolvedOptions().locale); return descriptor.get!.call(this); } });
    const toLocaleString = Number.prototype.toLocaleString;
    const spy = vi.spyOn(Number.prototype, 'toLocaleString').mockImplementation(function (this: number, ...args: Parameters<number['toLocaleString']>) { locales.push(args[0]); return toLocaleString.apply(this, args); });
    try {
      state.page.status = 'review'; draw();
      expect(host.textContent).toContain('일치 90건 숨김');
      expect(locales.length).toBeGreaterThan(0);
      expect(new Set(locales)).toEqual(new Set(['ko-KR']));
    } finally {
      Object.defineProperty(Intl.NumberFormat.prototype, 'format', descriptor);
      spy.mockRestore();
    }
  });
  it('browses statuses with arrow keys without re-keying the comparison (#2552)', async () => {
    draw();
    const group = host.querySelector('[aria-label="status"]')!;
    const checked = group.querySelector<HTMLElement>('[aria-checked="true"]')!;
    act(() => { checked.focus(); checked.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })); });
    await act(() => new Promise(resolve => setTimeout(resolve, 10)));
    expect(state.setPage).not.toHaveBeenCalled();
    expect(checked.getAttribute('aria-checked')).toBe('true');
  });
  it('passes whole-result unchanged columns only when the page toggle is enabled', () => {
    draw(); expect(state.matrix.hiddenColumns).toEqual([]);
    const toggle = [...host.querySelectorAll('button')].find(button => button.textContent === '차이 없는 설비 숨기기')!;
    act(() => toggle.click()); expect(state.setPage).toHaveBeenCalledWith({ hideSameCols: '1' });
    state.page.hideSameCols = '1'; draw(); expect(state.matrix.hiddenColumns).toEqual([EQ_B]);
    state.page.mode = 'reference'; state.page.ref = EQ_B; draw(); expect(state.matrix.hiddenColumns).toEqual([]);
  });
  it('registers saved-view keys with Kernel Apply and round-trips repeated filters and levels', () => {
    // The manifest owns Saved View support (resolved before the screen mounts); the screen does not register it again.
    draw(); expect(manifests[0].savedViewSupport).toBe(SAVED_VIEW_SUPPORT); expect(state.support).not.toHaveBeenCalled();
    expect(manifests[0].pageKeys).toEqual(PAGE_KEYS); expect(manifests[0].repeatedPageKeys).toEqual(['filter']);
    expect(manifests[0].query?.mode).toBe('apply');
    const filters = encodeFilterParams([{ id: 'module', op: 'equals', value: 'PM1' }, { id: `value.${EQ_B}.number`, op: 'gt', value: 120 }]);
    const pairs: [string, string][] = [['levels', 'filename,module'], ['hideSameCols', '1'], ...filters.map(value => ['filter', value] as [string, string])];
    const result = parseQuery(buildQuery(emptyGlobal, pairs), PAGE_KEYS, { repeated: ['filter'] });
    expect(result.page).toEqual(pairs);
    expect(SAVED_VIEW_SUPPORT.pageKeys).toEqual(PAGE_KEYS);
    expect(PAGE_KEYS).not.toContain('focus'); expect(PAGE_KEYS).not.toContain('emphasis');
  });
  it('wires selected-cell same-value emphasis and keeps selection transient', () => {
    draw(); expect(state.matrix.fill).toBe(true); expect(state.matrix.emphasis).toEqual([]);
    expect(state.matrix.valueOf(leaf, { id: EQ_B } as MatrixColumn)).toBe(125);
    expect(state.matrix.valueOf(leaf, { id: STRUCTURAL_COLUMN.status } as MatrixColumn)).toBeNull();
    act(() => state.matrix.onSelectCell({ row: leaf.id, column: EQ_B }));
    const button = [...host.querySelectorAll('button')].find(button => button.textContent === '같은 값 강조')!;
    act(() => button.click()); expect(state.matrix.emphasis).toEqual([{ row: leaf.id, match: { kind: 'values', values: [125] } }]);
    act(() => state.matrix.onEmphasisChange!([])); expect(state.matrix.emphasis).toEqual([]);
    expect(state.setPage).not.toHaveBeenCalled(); expect(state.matrix.generation).toBeDefined();
    expect(state.matrix.columns.slice(0, 2).map(column => column.pin)).toEqual(['left', 'left']);
    expect(state.matrix.activateOn).toBe('doubleClick'); expect(DEFAULT_LEVELS).toEqual(['module', 'category']);
    act(() => state.matrix.onEmphasisChange!([{ row: leaf.id, match: { kind: 'values', values: [120] } }]));
    state.page.levels = 'filename,module'; draw();
    expect(state.matrix.emphasis).toEqual([]); expect(state.matrix.selectedCell).toBeNull();
  });
});

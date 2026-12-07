// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, assert, beforeEach, describe, expect, it, vi } from 'vitest';
import { Settings } from 'lucide-react';
import { contextCapabilities, defineEndpoint, groupId, menuPermission, spaceId, type ApiResponse, type GlobalContext } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider, useMenuQuery, type LentPanelProps } from '@ap/kernel';
import { registerLentPanel, settleQueries, testAdapter, testMenu, testSession, testSpace } from '@ap/kernel/testing';
import type { PageFilterField } from '@ap/components';
import { configurationHistoryEndpoint, configurationLendingEndpoint, TREE_WINDOW, type ConfigurationLending, type LendingParams, type TreePage, type TreeParams, type TreeRow } from '../../endpoints';
import { manifests } from '../../index';
import Configuration from '../Configuration';

const EQUIPMENT = ['PHOTO0103', 'PHOTO0108'];
await vi.hoisted(async () => (await import('@ap/components/testing/engines')).mockEchartsCanvas());
vi.mock('@ap/components', async original => ({
  ...await original<object>(),
  PageFilterBar: ({ actions }: { fields: readonly PageFilterField[]; actions: ReactNode }) => <div>{actions}</div>,
}));

const linkedMotionForItem = (id: string) => (id === 'cfg-000000' ? { moduleType: 'LK', module: 'LK1', motion: 'Pump' } : null);

function windowPage(params: TreeParams, equipment: readonly string[] = EQUIPMENT): TreePage {
  const nodes: TreeRow[] = Array.from({ length: Math.min(TREE_WINDOW, 2 - params.offset) }, (_, local) => {
    const id = `cfg-${String(params.offset + local).padStart(6, '0')}`;
    const item = {
      id, linkedMotion: linkedMotionForItem(id), key: id, module: 'PM1', category: 'Gas', item: 'Pressure',
      filename: 'config.cfg', group: 'PM1 / Gas', coreKnown: true, diff: true, violation: false, missing: false,
      notComparable: false, source: 'synthetic', collectedAt: '2026-11-17T00:00:00Z',
      values: Object.fromEntries(equipment.map(eq => [eq, { value: eq === 'PHOTO0108' ? 125 : 120, state: 'diff' as const }])),
    };
    return { id, item, label: item.item, level: 2, kind: 'leaf', hasChildren: false, expanded: false, differences: 1 };
  });
  return {
    equipment: [...equipment], nodes, offset: params.offset, totalVisible: 2, totalItems: 2,
    expanded: ['fixture-group'], sameColumns: [], firstItem: nodes[0]?.id ?? null,
    counts: { all: 2, review: 2, diff: 2, missing: 0, violation: 0 },
  };
}

const analytics = menuPermission('analytics:view');
const sourceGroup = groupId('hwTime');
const sourceTitle = { ko: 'HW Time', en: 'HW Time' };
const sourceRuns = defineEndpoint<{ equipment: readonly string[] | null; moduleType: unknown; module: unknown; motion: unknown }, string>({
  id: 'hwTime.runs', menuId: 'hw-time', permission: analytics, requiresScope: true,
  paramKeys: { equipment: true, moduleType: true, module: true, motion: true }, kinds: [], mergeTimeDomain: false,
  context: { time: 'apply', selection: 'apply', roomNames: 'apply', line: 'apply', prcGroup: 'apply', condition: 'apply' },
});
const sourcePageKeys = ['moduleType', 'drillModule', 'drillMotion'];
const sourceMenu = testMenu({
  id: 'hw-time', path: '/hw-time', group: sourceGroup, permission: analytics, requiresScope: true,
  context: contextCapabilities(sourceRuns.context), pageKeys: [...sourcePageKeys, 'trendRange'], contextResetKeys: ['trendRange'],
  panels: [{
    id: 'trend', title: sourceTitle, grain: 'dailyStat', endpoints: [sourceRuns], displayInputs: {},
    outputs: [{ key: 'trendRange', action: 'select', selection: { dimension: 'date', shape: 'range' } }],
    queryInputs: { context: ['scopeId', 'time', 'selection', 'roomNames', 'line', 'prcGroup', 'condition'], page: sourcePageKeys.map(key => ({ key, required: true })) },
  }],
});
const registry = createRegistry({
  permissions: [analytics],
  spaces: [testSpace({ homeMenuId: 'configuration' })],
  groups: [
    { id: groupId('configuration'), label: { ko: '설정', en: 'Configuration' }, icon: Settings, space: spaceId('mars') },
    { id: sourceGroup, label: sourceTitle, icon: Settings, space: spaceId('mars') },
  ],
  menus: [...manifests, sourceMenu],
});

function SourceTrend({ inputs, actions }: LentPanelProps) {
  const query = useMenuQuery(sourceRuns, {
    equipment: inputs.context.selection, moduleType: inputs.page.moduleType, module: inputs.page.drillModule, motion: inputs.page.drillMotion,
  });
  return <>{actions}<output data-test-source-result>{query.response?.data}</output></>;
}

const ok = <T,>(data: T): ApiResponse<T> => ({
  outcome: 'ok', data,
  assessments: [{ kind: 'collection', state: 'unknown', reason: 'source_unavailable' }, { kind: 'coverage', state: 'unknown', reason: 'source_unavailable' }],
  trust: null, correlationId: 'configuration-focus-test',
});

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

async function mountPage(url: string, { wrapMain = false } = {}) {
  registerLentPanel('hw-time/trend', SourceTrend);
  window.history.replaceState(null, '', url);
  const session = testSession(['analytics:view']);
  const menuQuery = vi.fn(async ({ endpoint, params }: { endpoint: string; params: unknown; context?: Partial<GlobalContext> }): Promise<ApiResponse<unknown>> => {
    if (endpoint === configurationLendingEndpoint.id) return ok<ConfigurationLending>({ linkedMotion: linkedMotionForItem((params as LendingParams).itemId) });
    if (endpoint === sourceRuns.id) return { ...ok('linked motion'), assessments: [] };
    if (endpoint === configurationHistoryEndpoint.id) return { ...ok(null), outcome: 'empty' as const };
    return ok(windowPage(params as TreeParams));
  });
  const adapter = testAdapter({ session: () => session, menuQuery });
  const page = <I18nProvider><PlatformProvider adapter={adapter} registry={registry}><Configuration /></PlatformProvider></I18nProvider>;
  await act(async () => root.render(wrapMain ? <main id="platform-main" tabIndex={-1} ref={node => { if (node) node.scrollTo = () => {}; }}>{page}</main> : page));
  await settleQueries();
  await vi.waitFor(() => expect(host.querySelector('[data-matrix-viewport]')).not.toBeNull());
}

const recipeBack = () => [...host.querySelectorAll<HTMLButtonElement>('[data-dock-panel="matrix"] button')]
  .find(button => (button.getAttribute('aria-label') ?? button.textContent)?.includes('앞면으로'));

async function openMatrixRecipe() {
  const trigger = await vi.waitFor(() => {
    const found = host.querySelector<HTMLElement>('[data-dock-group-actions][data-dock-active="matrix"] [data-dock-group-menu]');
    expect(found).not.toBeNull();
    return found!;
  });
  await act(async () => trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
  const item = await vi.waitFor(() => {
    const found = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(node => node.textContent?.includes('이 패널 만든 방법'));
    expect(found).toBeDefined();
    return found!;
  });
  await act(async () => item.click());
  await vi.waitFor(() => expect(recipeBack()).toBeDefined());
  expect(host.querySelector('[data-matrix-viewport]')).toBeNull();
}

const BASE_URL = '/mars/configuration?v=1&scopeId=MEM&roomNames=PHOTO&from=2026-11-16T00:00:00&to=2026-11-18T00:00:00&status=all&trendItem=cfg-000000';

describe('Configuration lent HW Time trend focus fallback with recipe face (#3532)', () => {
  it('falls back to page content when closing the lent HW Time trend while the matrix shows its recipe face', async () => {
    await mountPage(BASE_URL);
    await vi.waitFor(() => expect(host.querySelector('button[aria-label="HW Time 추세 닫기"]')).not.toBeNull());
    await openMatrixRecipe();

    const close = host.querySelector<HTMLButtonElement>('button[aria-label="HW Time 추세 닫기"]')!;
    await act(async () => { close.focus(); close.click(); });

    expect(host.querySelector('[data-configuration-lent-hwtime]')).toBeNull();
    expect(document.activeElement).toBe(host.querySelector('[data-platform-page-content]'));
  });

  it('falls back to main landmark when mounted inside AppShell main and the matrix shows its recipe face', async () => {
    await mountPage(BASE_URL, { wrapMain: true });
    await vi.waitFor(() => expect(host.querySelector('button[aria-label="HW Time 추세 닫기"]')).not.toBeNull());
    await openMatrixRecipe();

    const close = host.querySelector<HTMLButtonElement>('button[aria-label="HW Time 추세 닫기"]')!;
    await act(async () => { close.focus(); close.click(); });

    expect(host.querySelector('[data-configuration-lent-hwtime]')).toBeNull();
    expect(document.activeElement).toBe(host.querySelector('main#platform-main'));
  });
});

describe('Configuration trend body close focus return (#3705 item 1)', () => {
  it('returns focus to the selected matrix cell when closing the trend via body button', async () => {
    await mountPage(BASE_URL);
    await vi.waitFor(() => expect(host.querySelector('button[aria-label="추세 닫기"]')).not.toBeNull());

    const cell = host.querySelector<HTMLElement>('[data-matrix-row="cfg-000000"] [data-matrix-column="PHOTO0108"]')!;
    await act(async () => { cell.focus(); cell.click(); });
    expect(cell.getAttribute('aria-selected')).toBe('true');

    const close = host.querySelector<HTMLButtonElement>('button[aria-label="추세 닫기"]')!;
    await act(async () => { close.focus(); close.click(); });

    expect(host.querySelector('[data-configuration-trend]')).toBeNull();
    expect(document.activeElement).toBe(cell);
  });

  it('keeps the HW Time target when closing the trend returns focus to a different row', async () => {
    await mountPage(BASE_URL);
    const cell = host.querySelector<HTMLElement>('[data-matrix-row="cfg-000001"] [data-matrix-column="PHOTO0108"]');
    assert(cell);
    await act(async () => { cell.focus(); cell.click(); });
    await act(async () => {
      const url = new URL(window.location.href);
      url.searchParams.set('hwTrendItem', 'cfg-000000');
      window.history.replaceState(window.history.state, '', url);
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await settleQueries();
    await vi.waitFor(() => expect(host.querySelector('[data-test-source-result]')?.textContent).toBe('linked motion'));
    expect(cell.getAttribute('aria-selected')).toBe('true');

    const close = host.querySelector<HTMLButtonElement>('button[aria-label="추세 닫기"]');
    assert(close);
    const previousAddress = window.location.pathname + window.location.search;
    const push = vi.spyOn(window.history, 'pushState');
    const replace = vi.spyOn(window.history, 'replaceState');
    try {
      await act(async () => { close.focus(); close.click(); });

      expect(document.activeElement).toBe(cell);
      const page = new URLSearchParams(window.location.search);
      expect(page.has('trendItem')).toBe(false);
      expect(page.get('hwTrendItem')).toBe('cfg-000000');
      expect(push).toHaveBeenCalledTimes(1);
      // The first push stamps the previous entry without changing its URL.
      expect(replace).toHaveBeenCalledExactlyOnceWith(expect.anything(), '', previousAddress);
    } finally {
      push.mockRestore();
      replace.mockRestore();
    }
  });

  it('falls back to page content when closing the trend with no selected matrix cell', async () => {
    await mountPage(BASE_URL);
    await vi.waitFor(() => expect(host.querySelector('button[aria-label="추세 닫기"]')).not.toBeNull());
    expect(host.querySelector('[role="gridcell"][aria-selected="true"]')).toBeNull();

    const close = host.querySelector<HTMLButtonElement>('button[aria-label="추세 닫기"]')!;
    await act(async () => { close.focus(); close.click(); });

    expect(host.querySelector('[data-configuration-trend]')).toBeNull();
    expect(document.activeElement).toBe(host.querySelector('[data-platform-page-content]'));
  });

  it('falls back to page content when closing the trend while the matrix shows its recipe face and keeps the recipe open', async () => {
    await mountPage(BASE_URL);
    await vi.waitFor(() => expect(host.querySelector('button[aria-label="추세 닫기"]')).not.toBeNull());
    await openMatrixRecipe();

    const close = host.querySelector<HTMLButtonElement>('button[aria-label="추세 닫기"]')!;
    await act(async () => { close.focus(); close.click(); });

    expect(host.querySelector('[data-configuration-trend]')).toBeNull();
    expect(recipeBack()).toBeDefined();
    expect(document.activeElement).toBe(host.querySelector('[data-platform-page-content]'));
  });
});

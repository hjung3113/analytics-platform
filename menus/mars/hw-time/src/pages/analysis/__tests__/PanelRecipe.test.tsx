// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider, PlatformProvider, createRegistry } from '@ap/kernel';
import { testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { groupId, menuPermission } from '@ap/contracts';
import { LayoutDashboard } from 'lucide-react';
import { manifests } from '../../../index';
import HwTimePage from '../../../HwTimePage';
import { hwTimeOverview } from '../../../endpoints';
import { fixtureHierarchy } from '../hierarchy.fixtures';
import { panelDeclarations } from '../panelDeclaration';
import { panelRecipe } from '../recipeModel';
import { PanelRecipeBack } from '@ap/components';
import declarationSource from '../../../panels.ts?raw';
import trendChartSource from '../RunTrendChart.tsx?raw';

vi.mock('@ap/components', async original => {
  const actual = await original<typeof import('@ap/components')>();
  return { ...actual, PanelWorkspace: (p: import('@ap/components').PanelWorkspaceProps) => <div>
    {p.panels.map(panel => {
      const open = p.panelRecipe?.(panel.declarationId ?? panel.id, panel.id);
      return <section key={panel.id} aria-label={`panel ${panel.id}`}>
        {open && <button onClick={open}>{actual.PANEL_RECIPE_ITEM.ko}</button>}
        {panel.render()}
      </section>;
    })}
  </div> };
});
await vi.hoisted(async () => { (await import('@ap/components/testing/engines')).mockEchartsCanvas(); });
afterEach(cleanup);
const recipeRegistry = createRegistry({ permissions: [menuPermission('analytics:view')], spaces: [{ ...testSpace(), homeMenuId: 'hw-time' }], groups: [{ id: groupId('hwTime'), label: { ko: 'HW', en: 'HW' }, icon: LayoutDashboard, space: testSpace().id }], menus: manifests });
const recipeOf = (id: string, primary = false) => panelRecipe(recipeRegistry.panels('hw-time').find(panel => panel.id === id), {}, { primary });
const session = testSession(['analytics:view', 'platform:view']);
const adapter = testAdapter({ session: () => session, menuQuery: async request => {
  const response = {
    assessments: hwTimeOverview.hierarchy.kinds.map(kind => ({ kind, state: 'clear' as const })),
    trust: null,
    correlationId: 'recipe-test',
  };
  if (request.endpoint === hwTimeOverview.hierarchy.id) return { ...response, outcome: 'ok', data: fixtureHierarchy };
  return { ...response, outcome: 'empty', data: null };
} });

describe('panel recipe', () => {
  it('counts the shared RunTrendChart source in the trend recipe', () => {
    const lines = trendChartSource.split(/\r?\n/).filter(line => line.trim()).length;
    expect(recipeOf('trend')?.code?.files).toContainEqual({ name: 'RunTrendChart.tsx', lines });
  });

  it('gives the trend a recipe and none of the answers the manifest also declares', async () => {
    window.history.replaceState(null, '', '/mars/hw-time?v=1&scopeId=MEM&roomNames=PHOTO&moduleType=PM&drillModule=PM1&drillMotion=Chuck');
    render(<I18nProvider><PlatformProvider adapter={adapter} registry={recipeRegistry}><HwTimePage params={{}} /></PlatformProvider></I18nProvider>);
    const recipes = async (id: string) => within(await screen.findByRole('region', { name: `panel ${id}` })).queryAllByRole('button', { name: '이 패널 만든 방법' });
    expect(await recipes('default-trend')).toHaveLength(1);
    for (const id of ['motion-breakdown', 'motion-distribution', 'motion-equipment']) expect(await recipes(id)).toHaveLength(0);
  });

  it.each(['inside', 'outside'] as const)('restores the same panel root only when focus is %s the recipe', async focus => {
    window.history.replaceState(null, '', '/mars/hw-time?v=1&scopeId=MEM&roomNames=PHOTO&moduleType=PM&drillModule=PM1&drillMotion=Chuck&pins=trend');
    render(<I18nProvider><PlatformProvider adapter={adapter} registry={recipeRegistry}><button>외부 대상</button><HwTimePage params={{}} /></PlatformProvider></I18nProvider>);
    const panel = await screen.findByRole('region', { name: 'panel default-trend' });
    fireEvent.click(within(panel).getByRole('button', { name: '이 패널 만든 방법' }));
    const back = await within(panel).findByRole('button', { name: '앞면으로' });
    const root = back.closest<HTMLElement>('[tabindex="-1"]');
    const outside = screen.getByRole('button', { name: '외부 대상' });
    (focus === 'inside' ? back : outside).focus();
    fireEvent.click(back);
    expect(within(panel).queryByRole('heading', { name: '이 패널 만든 방법' })).toBeNull();
    if (focus === 'inside') {
      expect(root).not.toBeNull();
      expect(root?.isConnected).toBe(true);
      expect(document.activeElement).toBe(root);
    } else expect(document.activeElement).toBe(outside);
  });
  it('counts CSV only for panels that actually offer export', () => {
    const motion = recipeOf('motionTable')!;
    expect(motion.platform.find(feature => feature.id === 'csv')?.state).toBe('off');
    expect(motion.platform.filter(feature => feature.state === 'on')).toHaveLength(8);
    expect(recipeOf('table')!.platform.find(feature => feature.id === 'csv')?.state).toBe('on');
    expect(recipeOf('trend')!.platform.find(feature => feature.id === 'csv')?.state).toBe('on');
  });
  it.each(Object.keys(panelDeclarations))('%s has generated pieces and a rendered shape', id => {
    const recipe = recipeOf(id)!;
    expect(recipe.panel).toMatchObject({ id, menuId: 'hw-time', pieces: panelDeclarations[id as keyof typeof panelDeclarations].pieces });
    expect(recipe.pieces.length).toBeGreaterThan(0);
    expect(recipe.shape.ko).not.toBe('—');
    expect(recipe.code?.files.length).toBeGreaterThan(0);
    expect(recipe.code?.declaration).toBeGreaterThan(0);
  });
  it('renders ordered columns and source-derived summary with counting rules and chart kind', () => {
    const recipe = recipeOf('trend')!;
    render(<I18nProvider><PanelRecipeBack recipe={recipe} onClose={() => {}} /></I18nProvider>);
    const block = declarationSource.split('  trend: {')[1]!.split('  scatter: {')[0]!;
    const lines = block.split(/\r?\n/).filter(line => line.trim()).length;
    expect(screen.getByText(`직접 선언 ${lines}줄(공유 정의 제외) · SDK 조각 ${panelDeclarations.trend.pieces.length}개 · 플랫폼 기능 10/13개 제공`)).toBeTruthy();
    expect(screen.getAllByRole('heading', { level: 4 }).map(node => node.textContent)).toEqual(['① 메뉴가 선언한 것', '② 가져다 쓴 SDK 조각', '③ 플랫폼이 붙여 준 것']);
    expect(screen.getByText('선 차트')).toBeTruthy();
    expect(screen.getAllByText(/빈 줄 제외·주석 포함/).length).toBeGreaterThan(0);
    expect(screen.getByText(/메뉴가 안 켬/)).toBeTruthy();
    expect(document.querySelector('p[title]')).toBeNull();
  });
  it('offers the item on each declared panel and restores its front without a variant key', async () => {
    const pins = Object.keys(panelDeclarations).map(id => `&pins=${id}`).join('');
    window.history.replaceState(null, '', `/mars/hw-time?v=1&scopeId=MEM&roomNames=PHOTO&moduleType=PM&drillModule=PM1&drillMotion=Chuck&trend=PM2/Chuck${pins}`);
    render(<I18nProvider><PlatformProvider adapter={adapter} registry={recipeRegistry}><HwTimePage params={{}} /></PlatformProvider></I18nProvider>);
    const region = await screen.findByRole('region', { name: 'panel default-trend' });
    fireEvent.click(within(region).getByRole('button', { name: '이 패널 만든 방법' }));
    expect(await within(region).findByRole('heading', { name: '이 패널 만든 방법' })).toBeTruthy();
    fireEvent.click(within(region).getByRole('button', { name: '앞면으로' }));
    expect(within(region).queryByRole('heading', { name: '이 패널 만든 방법' })).toBeNull();
    for (const id of Object.keys(panelDeclarations)) {
      const slot = id === 'trend' ? 'default-trend' : id;
      expect(within(screen.getByRole('region', { name: `panel ${slot}` })).getByRole('button', { name: '이 패널 만든 방법' })).toBeTruthy();
    }
    expect(manifests[0]!.pageKeys).not.toContain('variant');
  });
});

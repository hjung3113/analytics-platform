import { describe, expect, it } from 'vitest';
import { EQUIPMENT_SELECTION_DIMENSION, buildQuery, contextCapabilities, groupId, parseQuery, menuPermission, NO_FEATURES, spaceId, type SpaceDef } from '@ap/contracts';
import { createRegistry, type GroupDef } from '@ap/kernel';
import { manifests } from './index';
import { HW_TIME_CONTEXT, hwTime, hwTimeOverview } from './endpoints';
import { CHART_MARK_PAGE_KEYS } from './shared/chartMarkKeys';

describe('manifest', () => {
  it('accepts the explicit return address as navigation state outside saved views', () => {
    expect(manifests[0]?.pageKeys).toContain('returnTo');
    expect(manifests[0]?.savedViewSupport?.pageKeys).not.toContain('returnTo');
  });

  it('makes HW Time discoverable by 가동 and runtime', () => {
    expect(manifests.find(menu => menu.id === 'hw-time')?.keywords)
      .toMatchObject({ ko: expect.arrayContaining(['가동']), en: expect.arrayContaining(['runtime']) });
  });

  it('declares moduleMotions as the writer of the repeated equipment selection consumed by the raw table, and trend as the date range output', () => {
    const menu = manifests[0]!;
    expect(menu.pageKeys).toContain('motionEquipment');
    expect(menu.repeatedPageKeys).toContain('motionEquipment');
    expect(menu.contextResetKeys).toContain('motionEquipment');
    expect(menu.panels?.flatMap(panel => panel.outputs.filter(output => output.selection).map(output => [panel.id, output.key, output.selection])))
      .toEqual([
        ['trend', 'trendRange', { dimension: 'date', shape: 'range', label: { ko: '날짜', en: 'Date' } }],
        ['moduleMotions', 'motionEquipment', { dimension: EQUIPMENT_SELECTION_DIMENSION, shape: 'set', label: { ko: '설비', en: 'Equipment' }, objectKind: 'equipment' }],
      ]);
    expect(menu.panels?.find(panel => panel.id === 'table')?.queryInputs.page).toContainEqual({ key: 'motionEquipment', selection: 'filter' });
  });

  it('keeps lent equipment labels out of the URL: not a page key, dropped by applied parsing and the share query (#2490)', () => {
    const menu = manifests.find(entry => entry.id === 'hw-time')!;
    expect(menu.pageKeys).not.toContain('equipmentLabels');
    expect(menu.hiddenPageKeys ?? []).not.toContain('equipmentLabels');
    // The shell parses applied page pairs over declared keys and shares only those pairs (shareLink.ts).
    const parsed = parseQuery('?v=1&scopeId=MEM&moduleType=LK&equipmentLabels=x', menu.pageKeys, { repeated: menu.repeatedPageKeys });
    expect(parsed.page.map(([key]) => key)).toEqual(['moduleType']);
    const shared = new URLSearchParams(buildQuery(parsed.global, parsed.page));
    expect(shared.get('scopeId')).toBe('MEM');
    expect(shared.has('equipmentLabels')).toBe(false);
  });

  it('declares one linked-panel menu and passes createRegistry', () => {
    // The four menus it replaced are retired in the app assembly (#2330), not hidden entries here.
    expect(manifests.map(menu => menu.id)).toEqual(['hw-time']);
    const menu = manifests.find(menu => menu.id === 'hw-time')!;
    expect(menu.id).toBe('hw-time');
    expect(menu.primary).toBe(true);
    expect(menu.label).toEqual({ ko: 'HW Time', en: 'HW Time' });
    expect(menu.pageType).toBe('analysis');
    expect(menu.group).toBe('hwTime');
    expect(menu.permission).toBe(menuPermission('analytics:view'));
    expect(menu.requiresScope).toBe(true);
    expect(menu.component).toBeDefined();
    expect(menu.pageKeys).toEqual(expect.arrayContaining(['moduleType', 'module', 'motion', 'split', 'drillModule', 'drillMotion', 'row', 'sort', 'align', 'page', 'focus']));
    expect(menu.navViews).toBeUndefined();
    expect(menu.carrySet).toBeUndefined();
    for (const entry of manifests) {
      expect(entry.pageKeys).toEqual(menu.pageKeys);
      expect(entry.pageKeys).not.toEqual(expect.arrayContaining(['view']));
      expect(entry.pageKeys).toEqual(expect.arrayContaining(['trend', 'pins', 'barsSort', 'barsGroup', 'barsMinMax']));
      expect(entry.pageKeys).not.toEqual(expect.arrayContaining(['minmax']));
    }
    expect(menu.contextResetKeys).toEqual(['date', 'moduleType', 'drillMotion', 'motionBasis', 'drillModule', 'row', 'sort', 'page', 'focus', 'trend', 'motionEquipment', 'trendRange', ...CHART_MARK_PAGE_KEYS, 'compareSource', 'compareActive', 'distributionLink', 'tableView']);
    expect(menu.drill?.levels.map(level => level.key)).toEqual(['moduleType', 'drillMotion', 'drillModule']);
    expect(menu.drill?.resetKeys).toEqual(['row', 'focus', 'sort', 'page', 'trend', 'trendRange', ...CHART_MARK_PAGE_KEYS, 'distributionLink', 'tableView']);
    expect(menu.drill?.viewKeys).toEqual(['tableView']);
    // The runs are those of a drilled Module or of a trend target, so a page without either is not named after them, nor is one whose trend the page refuses (#4748).
    expect([[], [['drillModule', '1']], [['trend', 'PM1/Chuck']], [['trend', 'PM1']], [['drillModule', 'PM1'], ['trend', 'PM1']], [['drillModule', 'PM1'], ['trend', 'PM1/Chuck']]].map(steps => menu.drill?.viewLabel?.([...steps, ['tableView', 'runs']] as [string, string][], 'ko'))).toEqual([undefined, '회차 원본', '회차 원본', undefined, undefined, '회차 원본']);
    expect(menu.savedViewSupport?.pageKeys).not.toContain('tableView');
    expect(menu.repeatedPageKeys).toContain('pins');
    expect(menu.hiddenPageKeys).toEqual(expect.arrayContaining(['pins', 'trend', 'barsSort', 'barsGroup', 'barsMinMax']));
    const spaces: SpaceDef[] = [{ id: spaceId('mars'), label: { ko: '공간', en: 'Space' }, description: { ko: '목적', en: 'Purpose' }, homeMenuId: menu.id }];
    const groups: GroupDef[] = [{ id: groupId('hwTime'), label: { ko: 'g', en: 'g' }, icon: menu.icon, space: spaceId('mars') }];
    const registry = createRegistry({  spaces, groups, menus: manifests, permissions: [menuPermission('analytics:view')] });
    expect(registry.menuById('hw-time').path).toBe('/mars/hw-time');
    expect(registry.spaceOf(menu)?.id).toBe('mars');
  });

  it('declares every endpoint against the unified menu and the analytics Context', () => {
    const menu = manifests.find(menu => menu.id === 'hw-time')!;
    for (const endpoint of [hwTime.levelRows, hwTime.trend, hwTime.tableRows, hwTime.exportRows]) expect(endpoint.menuId).toBe(menu.id);
    expect(hwTime.levelRows.context).toEqual(HW_TIME_CONTEXT);
    expect(menu.context).toEqual(contextCapabilities(HW_TIME_CONTEXT));
    expect(menu.features).toEqual({ ...NO_FEATURES, board: true, export: true });
  });
});

it('applies Line in HW Time so the target picker offers it, and preserves it in Saved Views (#3346)', () => {
  const menu = manifests.find(entry => entry.id === 'hw-time')!;
  expect(menu.context.line).toBe('apply');
  expect(menu.savedViewSupport?.contextKeys).toContain('line');
  for (const endpoint of [...Object.values(hwTime), ...Object.values(hwTimeOverview)]) expect(endpoint.context.line).toBe('apply');
});

it('applies PRC groups in HW Time and preserves them in Saved Views', () => {
  const menu = manifests.find(entry => entry.id === 'hw-time')!;
  expect(menu.context.prcGroup).toBe('apply');
  expect(menu.savedViewSupport?.contextKeys).toContain('prcGroup');
  for (const endpoint of Object.values(hwTime)) expect(endpoint.context.prcGroup).toBe('apply');
});

it('requires a target on entry and mirrors the alternatives across its endpoints', () => {
  const keys = ['roomNames', 'line', 'prcGroup', 'condition', 'selection'];
  expect(manifests[0]?.query).toMatchObject({
    mode: 'apply', autoApplyDefault: true, applyPeriodOnLegacyEntry: true, required: { anyContext: keys },
  });
  for (const endpoint of [...Object.values(hwTime), ...Object.values(hwTimeOverview)]) {
    expect(endpoint.requiredAnyContext).toEqual(keys);
  }
});

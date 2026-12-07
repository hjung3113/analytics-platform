import { describe, expect, it } from 'vitest';
import { menuPermission, spaceId, type SpaceDef } from '@ap/contracts';
import { createRegistry, type GroupDef } from '@ap/kernel';
import { manifests } from '../index';
import { waferRuns } from '../endpoints';

describe('manifest', () => {
  it('is the only menu of its group and passes createRegistry', () => {
    expect(manifests).toHaveLength(1);
    const menu = manifests[0];
    expect(menu.primary).toBe(true);
    expect(menu.pageType).toBe('analysis');
    expect(menu.group).toBe('waferRuns');
    const spaces: SpaceDef[] = [{ id: spaceId('mars'), label: { ko: '공간', en: 'Space' }, description: { ko: '목적', en: 'Purpose' }, homeMenuId: menu.id }];
    const groups: GroupDef[] = [{ id: menu.group, label: { ko: 'g', en: 'g' }, icon: menu.icon, space: spaceId('mars') }];
    const registry = createRegistry({ spaces, groups, menus: manifests, permissions: [menuPermission('analytics:view')] });
    expect(registry.menuById('wafer-run-count').path).toBe('/mars/wafer-run-count');
    expect(registry.spaceOf(menu)?.id).toBe('mars');
  });

  it('declares one drill step whose key a Context change clears (P8)', () => {
    const menu = manifests[0];
    expect(menu.drill?.levels.map(level => level.key)).toEqual(['drillEquipment']);
    expect(menu.pageKeys).toEqual(['drillEquipment']);
    expect(menu.contextResetKeys).toEqual(['drillEquipment']);
  });

  it('owns its endpoints, which read only the Context the menu applies (#126)', () => {
    const menu = manifests[0];
    for (const endpoint of Object.values(waferRuns)) {
      expect(endpoint.menuId).toBe(menu.id);
      expect(endpoint.id.startsWith('waferRuns.')).toBe(true);
      expect(endpoint.permission).toBe(menu.permission);
      for (const key of Object.keys(endpoint.context)) expect(menu.context[key as keyof typeof menu.context]).toBe('apply');
    }
  });
  it('marks itself as a sample in its name and description (owner condition, #3770)', () => {
    const menu = manifests[0];
    expect(menu.label).toEqual({ ko: 'Wafer 실행 건수 (견본)', en: 'Wafer run count (sample)' });
    expect(menu.description.ko.startsWith('견본 메뉴:')).toBe(true);
    expect(menu.description.en.startsWith('Sample menu:')).toBe(true);
  });
});

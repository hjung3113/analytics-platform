import { describe, expect, it } from 'vitest';
import { type SpaceDef } from '@ap/contracts';
import { createRegistry, type GroupDef } from '@ap/kernel';
import { manifests } from '../index';
import { MENU_IDS } from '../menu-ids';
import { SCREENS, type ScreenId } from '../messages';

describe('manifest', () => {
  const lessons = manifests[0];
  const spaces: SpaceDef[] = [];
  const groups: GroupDef[] = [{ id: lessons.group, label: { ko: 'g', en: 'g' }, icon: lessons.icon, space: null }];
  const registry = createRegistry({ spaces, groups, menus: manifests });

  it('declares the seven screens of the group and passes createRegistry', () => {
    expect(manifests.map(menu => menu.id)).toEqual(Object.values(MENU_IDS));
    expect(manifests.every(menu => menu.group === 'devGuide')).toBe(true);
    expect(manifests.filter(menu => menu.primary === true).map(menu => menu.id)).toEqual(['dev-guide']);
    expect(registry.spaceOf(lessons)).toBeNull();
  });

  it('puts every screen under /dev-guide and hides only the lesson detail from the sidebar', () => {
    expect(manifests.every(menu => menu.path === '/dev-guide' || menu.path.startsWith('/dev-guide/'))).toBe(true);
    expect(registry.menuById('dev-guide-lesson').path).toBe('/dev-guide/lessons/:lessonId');
    expect(manifests.filter(menu => menu.navHidden === true).map(menu => menu.id)).toEqual(['dev-guide-lesson']);
  });

  it('shows every screen to every signed-in user and needs no Scope or server query', () => {
    for (const menu of manifests) {
      expect(menu.permission).toBe('platform:view');
      expect(menu.requiresScope).toBe(false);
      expect(menu.component).toBeDefined();
    }
  });

  it('keeps each sidebar label and description equal to the screen text the pages show', () => {
    for (const [screen, id] of Object.entries(MENU_IDS) as [ScreenId, string][]) {
      const menu = registry.menuById(id);
      expect(menu.label).toEqual(SCREENS[screen].label);
      expect(menu.description).toEqual(SCREENS[screen].description);
    }
  });
});

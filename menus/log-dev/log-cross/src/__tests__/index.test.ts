import { expect, it } from 'vitest';
import { groupId, spaceId } from '@ap/contracts';
import { createRegistry, type GroupDef } from '@ap/kernel';
import { manifests } from '../index';

const GROUP: GroupDef = { id: groupId('logCross'), label: { ko: '전체 모아 보기', en: 'Across models' }, icon: manifests[0]!.icon, space: spaceId('log-dev') };
const registry = () => createRegistry({
  spaces: [{ id: spaceId('log-dev'), label: { ko: '표준 로그 개발', en: 'Standard log development' }, description: { ko: '조사', en: 'Investigations' }, homeMenuId: 'log-defects' }],
  groups: [GROUP],
  menus: manifests,
});

it('keeps the planned partner-reviews menu out of the navigation but routable by direct URL (#3689)', () => {
  const nav = registry().menus.filter(menu => !menu.navHidden && menu.group === GROUP.id).map(menu => menu.id);
  expect(nav).toEqual(['log-defects']);
  expect(registry().matchRoute('/log/partner-reviews')?.menu.id).toBe('log-partner-reviews');
});

it('names the defect queue with one bilingual title the menu label and the screen share, and keeps the former name searchable (#3690, UX3-1)', () => {
  const menu = manifests.find(m => m.id === 'log-defects')!;
  expect(menu.label).toEqual({ ko: '결함 목록', en: 'Defects' });
  expect(menu.keywords).toEqual({ ko: ['결함 큐', '로그 검증 결함 큐'], en: ['Defect queue', 'Log validation defects'] });
});

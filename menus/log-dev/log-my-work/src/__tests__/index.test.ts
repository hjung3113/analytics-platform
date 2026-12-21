import { expect, it } from 'vitest';
import { groupId, spaceId } from '@ap/contracts';
import { createRegistry, type GroupDef } from '@ap/kernel';
import { messages } from '../messages';
import { manifests } from '../index';

it('names the personal queue apart from the validation request queue in English (#3553)', () => {
  const queue = manifests.find(menu => menu.id === 'log-my-queue');
  expect(queue?.label).toEqual({ ko: '검수 대기', en: 'Review queue' });
});

const GROUP: GroupDef = { id: groupId('logMyWork'), label: { ko: '내 작업', en: 'My work' }, icon: manifests[0]!.icon, space: spaceId('log-dev') };
const registry = () => createRegistry({
  spaces: [{ id: spaceId('log-dev'), label: { ko: '표준 로그 개발', en: 'Standard log development' }, description: { ko: '조사', en: 'Investigations' }, homeMenuId: 'log-my-queue' }],
  groups: [GROUP],
  menus: manifests,
});

it('keeps the planned recent-models menu out of the navigation but routable by direct URL (#3689)', () => {
  const nav = registry().menus.filter(menu => !menu.navHidden && menu.group === GROUP.id).map(menu => menu.id);
  expect(nav).toEqual(['log-my-queue']);
  expect(registry().matchRoute('/log/recent-models')?.menu.id).toBe('log-recent-models');
});

it('keeps the former queue names searchable (UX3-1)', () => {
  expect(manifests.find(menu => menu.id === 'log-my-queue')?.keywords).toEqual({ ko: ['내 검증 대기', '내 로그 검증 대기', '내가 검수할 것'], en: ['My VF review queue', 'My log validation queue', 'My review work'] });
});

// #3722: the denied notice names the permission as the permission screen shows it, so the two cannot drift.
it('quotes the decide permission by its display name in the denied notice (#3722)', () => {
  // The permission screen shows this exact name (guarded in feature-screens VfReviewCopy.node.test.ts).
  expect(messages.deniedBody.ko).toContain('‘로그 검증 항목 결정’ 권한을 요청해 주세요.');
});

// #3728: the notice has no retry button (lane decision), so it must name the ways back once the permission is granted.
it('tells a denied reader how the list returns after the permission is granted, in Korean and English (#3728)', () => {
  expect(messages.deniedBody.ko).toContain('권한 정보가 갱신될 때까지 기다리거나 메뉴를 다시 열어 주세요.');
  expect(messages.deniedBody.en).toContain('wait for the permission refresh or reopen this menu');
  expect(messages.deniedBody.en).toContain('‘Decide log validation items’');
});

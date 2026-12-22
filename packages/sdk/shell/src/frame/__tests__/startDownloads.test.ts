import { expect, it, vi } from 'vitest';
import { groupId } from '@ap/contracts';
import type { MenuEntry } from '@ap/kernel';
import { noContext } from '@ap/kernel/testing';
import { RouteOutlet } from '../../index';

// #4380: the Host finds the shell's start chunks under this key on `RouteOutlet` (`@ap/app-host` `start.tsx`).
const loaded = vi.hoisted(() => ({ frame: vi.fn(), bar: vi.fn() }));
vi.mock('../../routing/ModuleScreen', () => { loaded.frame(); return { ModuleScreen: () => null, PlannedPage: () => null }; });
vi.mock('../../context/LazyGlobalContextBar', async () => {
  const actual = await vi.importActual<typeof import('../../context/LazyGlobalContextBar')>('../../context/LazyGlobalContextBar');
  return { ...actual, loadContextBar: () => { loaded.bar(); return Promise.resolve('bar'); } };
});

it('downloads nothing by being imported; the Host\'s call starts the page frame and the condition bar, one promise each', async () => {
  const start = Reflect.get(RouteOutlet, Symbol.for('platform:shell-start-downloads')) as () => readonly Promise<unknown>[];
  await new Promise(resolve => { setTimeout(resolve, 0); });
  expect(loaded.frame).not.toHaveBeenCalled();
  expect(loaded.bar).not.toHaveBeenCalled();
  const downloads = start();
  expect(downloads).toHaveLength(2);
  expect(await downloads[0]).toHaveProperty('ModuleScreen');
  expect(await downloads[1]).toBe('bar');
  expect(loaded.frame).toHaveBeenCalledOnce();
  expect(loaded.bar).toHaveBeenCalledOnce();
});

const baseMenu = (over: Partial<MenuEntry> = {}) => ({
  id: 'fixture',
  group: groupId('fixture'),
  path: '/fixture',
  primary: true,
  label: { ko: 'Fixture', en: 'Fixture' },
  description: { ko: '', en: '' },
  icon: () => null,
  permission: 'platform:view',
  requiresScope: false,
  context: noContext,
  pageType: 'management',
  features: { export: false, savedView: false, annotate: false, compare: false },
  pageKeys: [],
  component: (() => null) as unknown as MenuEntry['component'],
  ...over,
}) as MenuEntry;

it.each([
  ['implemented plain screen', baseMenu(), false, false],
  ['implemented context-key screen', baseMenu({ context: { ...noContext, time: 'apply' } }), false, true],
  ['implemented query-apply screen', baseMenu({ query: { mode: 'apply' } }), false, true],
  ['planned screen', baseMenu({ component: undefined }), true, false],
  ['module screen without context', baseMenu({ component: undefined, module: 'fixture', moduleScreen: () => null } as Partial<MenuEntry>), true, false],
  ['module screen with context', baseMenu({ component: undefined, module: 'fixture', moduleScreen: () => null, context: { ...noContext, time: 'apply' } } as Partial<MenuEntry>), true, true],
])('starts only the shell chunks a route draws (%s)', async (_label, menu, expectFrame, expectBar) => {
  const start = Reflect.get(RouteOutlet, Symbol.for('platform:shell-start-downloads')) as (menu?: MenuEntry) => readonly Promise<unknown>[];
  const downloads = start(menu);
  const values = await Promise.all(downloads);
  expect(values.some(value => typeof value === 'object' && value !== null && 'ModuleScreen' in value)).toBe(expectFrame);
  expect(values.includes('bar')).toBe(expectBar);
  expect(downloads).toHaveLength((expectFrame ? 1 : 0) + (expectBar ? 1 : 0));
});

it('for a link rest, lists only parts that nothing has started', async () => {
  const start = Reflect.get(RouteOutlet, Symbol.for('platform:shell-start-downloads')) as (menu?: MenuEntry, idleOnly?: boolean) => readonly Promise<unknown>[];
  const planned = baseMenu({ component: undefined });
  await Promise.all(start(planned));
  expect(start(planned, true)).toEqual([]);
});

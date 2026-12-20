import { NO_FEATURES, contextCapabilities, groupId } from '@ap/contracts';
import type { MenuEntry } from '@ap/kernel';
import { House } from 'lucide-react';
import { lazy } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { RouteOutlet } from '../RouteOutlet';

vi.mock('../../context/LazyGlobalContextBar', () => ({ loadContextBar: async () => 'context bar' }));
vi.mock('../ModuleScreen', () => ({}));

const basicMenu: MenuEntry = {
  id: 'synthetic', path: '/synthetic', group: groupId('synthetic'), icon: House,
  label: { ko: '합성', en: 'Synthetic' }, description: { ko: '', en: '' },
  permission: 'platform:view', requiresScope: false, context: contextCapabilities(),
  pageType: 'management', features: NO_FEATURES, pageKeys: [],
};
const component = lazy(async () => ({ default: () => null }));
const startDownloads: (menu?: MenuEntry) => readonly Promise<unknown>[] =
  Reflect.get(RouteOutlet, Symbol.for('platform:shell-start-downloads'));

describe('early shell downloads for the initial route', () => {
  it.each([
    ['a plain implemented screen', { ...basicMenu, component }, []],
    ['a screen with Context', { ...basicMenu, component, context: contextCapabilities({ time: 'reference' }) }, ['context bar']],
    ['an Apply screen', { ...basicMenu, component, query: { mode: 'apply' } }, ['context bar']],
    ['a planned screen', basicMenu, [{}]],
    ['an unmatched or special platform route', undefined, [{}, 'context bar']],
  ] satisfies [string, MenuEntry | undefined, unknown[]][])('starts the required shell chunks for %s', async (_name, menu, chunks) => {
    expect(await Promise.all(startDownloads(menu))).toEqual(chunks);
  });
});

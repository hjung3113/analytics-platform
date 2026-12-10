import { House } from 'lucide-react';
import { describe, expect, it } from 'vitest';
import { groupId, spaceId, type GlobalContext } from '@ap/contracts';
import { buildShareLink } from '../../context/shareLink';
import { createRegistry, pathFor, type MenuEntry, type PlatformMenuEntry } from '../registry';

// #3510: a route parameter may be named `__proto__` or `constructor`; its record is made of own keys only.
const none = { time: 'unsupported', roomNames: 'unsupported', line: 'unsupported', prcGroup: 'unsupported', condition: 'unsupported', selection: 'unsupported', lot: 'unsupported', ppid: 'unsupported', recipe: 'unsupported', metric: 'unsupported' } as const;
const features = { export: false, savedView: false, annotate: false, compare: false };
const menu = (id: string, path: string, extra: Partial<PlatformMenuEntry> = {}): MenuEntry => ({
  id, group: groupId('metrics'), label: { ko: id, en: id }, description: { ko: '', en: '' }, path, icon: House,
  permission: 'platform:view', requiresScope: false, context: none, pageType: 'catalog', features, pageKeys: [], ...extra,
});
const protoMenu = menu('proto', '/x/:__proto__');
const ctorMenu = menu('ctor', '/y/:constructor');
const registry = createRegistry({
  spaces: [{ id: spaceId('mars'), label: { ko: '분석', en: 'Analytics' }, description: { ko: '목적', en: 'Purpose' }, homeMenuId: 'home' }],
  groups: [{ id: groupId('metrics'), label: { ko: '지표', en: 'Metrics' }, icon: House, space: spaceId('mars') }],
  menus: [{ ...menu('home', '/home'), primary: true }, protoMenu, ctorMenu],
});
/** An own `__proto__` key: an object literal cannot declare one. */
const own = (key: string, value: string): Record<string, string> => JSON.parse(`{"${key}":"${value}"}`);

describe('route params named after Object.prototype members (#3510)', () => {
  it.each([['/x/abc', 'proto', '__proto__', 'abc'], ['/y/abc', 'ctor', 'constructor', 'abc']] as const)('matchRoute("%s") keeps %s as an own key', (path, menuId, key, value) => {
    const route = registry.matchRoute(path)!;
    expect(route.menu.id).toBe(menuId);
    expect(Object.hasOwn(route.params, key)).toBe(true);
    expect(Object.getOwnPropertyDescriptor(route.params, key)?.value).toBe(value);
    // Consumers keep an ordinary record: Object.prototype methods (`hasOwnProperty`) still work on route params.
    expect(Object.getPrototypeOf(route.params)).toBe(Object.prototype);
  });

  // Reading an inherited member would make a missing route parameter appear present.
  it('pathFor writes an own `__proto__` value and round-trips it', () => {
    expect(pathFor(protoMenu, own('__proto__', 'abc'))).toBe('/x/abc');
    const params = registry.matchRoute(pathFor(protoMenu, own('__proto__', 'a b')))?.params;
    expect(Object.getOwnPropertyDescriptor(params, '__proto__')?.value).toBe('a b');
    expect(pathFor(protoMenu, params!)).toBe('/x/a%20b');
  });

  it('pathFor reads own keys only, so an inherited member never stands in for a missing param', () => {
    expect(pathFor(ctorMenu, own('constructor', 'abc'))).toBe('/y/abc');
    expect(() => pathFor(ctorMenu, {})).toThrow('Missing route param :constructor');
    expect(() => pathFor(ctorMenu, { other: 'abc' })).toThrow('Missing route param :constructor');
    // An ordinary route.params record inherits `constructor`; it is still a missing param.
    const unrelated = registry.matchRoute('/x/abc')!.params;
    expect(() => pathFor(ctorMenu, unrelated)).toThrow('Missing route param :constructor');
  });

  it.each([['ctor', '/y/:constructor'], ['proto', '/x/:__proto__']] as const)('a share link for %s without its own param is missing-param, not a serialize failure', (_, path) => {
    const route = { menu: path === '/x/:__proto__' ? protoMenu : ctorMenu, params: {} };
    expect(buildShareLink({ kind: 'menu', route, global: {} as GlobalContext, page: [], absoluteUrl: url => url })).toEqual({ ok: false, reason: 'missing-param' });
  });
});

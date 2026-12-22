import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { groupId, spaceId } from '@ap/contracts';
import { mountModule, PlatformLink, type MenuEntry } from '@ap/kernel';
import { noContext, testAdapter, testSession } from '@ap/kernel/testing';
import { removeStaleChunkNotice } from '../stale-chunk-notice';
import { startAppHost } from '../start';
import { AXES, QUERY_HISTORY, testAssembly, testDeclarations, testMenu } from '../test-support';

/** The real `@ap/shell` list, watched: `fail` swaps its downloads for failing ones, in Vite's event-then-reject order. */
const shell = vi.hoisted(() => ({ linked: [] as [string, number][], fail: undefined as undefined | (() => Promise<unknown>) }));
vi.mock('@ap/shell', async original => {
  const actual = await original<typeof import('@ap/shell')>();
  const key = Symbol.for('platform:shell-start-downloads');
  const own = Reflect.get(actual.RouteOutlet, key) as (menu?: MenuEntry, idleOnly?: boolean) => readonly Promise<unknown>[];
  const Outlet = () => <actual.RouteOutlet />;
  Object.defineProperty(Outlet, key, { value: (menu?: MenuEntry, idleOnly?: boolean) => {
    if (!idleOnly) return [];
    const downloads = shell.fail ? [shell.fail()] : own(menu, idleOnly);
    shell.linked.push([menu!.id, downloads.length]);
    return downloads;
  } });
  return { ...actual, RouteOutlet: Outlet };
});

const House = (() => null) as never;
const module = mountModule(
  { module: { id: 'fx', label: { ko: 'fx', en: 'fx' }, contract: 1, languages: ['ko'] }, requires: [], groups: [{ id: 'fx:main', label: { ko: 'fx', en: 'fx' } }],
    screens: [{ id: 'list', path: '', group: 'fx:main', label: { ko: 'list', en: 'list' }, description: { ko: '', en: '' }, permission: 'fx:view', pageType: 'management', requiresScope: false, primary: true, context: noContext, features: { export: false, savedView: false, annotate: false, compare: false }, pageKeys: [] }] },
  { list: () => null },
  { prefix: '/fx', groupSpace: { 'fx:main': spaceId('mars') }, config: {}, icons: { groups: { 'fx:main': House }, screens: { list: House } }, features: [] },
);

const session = testSession(['platform:view', 'fx:view' as never]);

let container: HTMLElement;
beforeEach(() => {
  container = document.createElement('div');
  document.body.append(container);
  window.history.replaceState(null, '', '/first');
  shell.linked.length = 0;
});
afterEach(() => { cleanup(); container.remove(); removeStaleChunkNotice(); });

const declarations = () => testDeclarations({
  groups: [{ id: groupId('work'), label: { ko: '업무', en: 'Work' }, icon: House, space: spaceId('mars') }, ...module.groups],
  menus: [testMenu('first'), testMenu('plain', { primary: false }), ...module.menus],
});
const start = (href: string) => startAppHost({ container, declarations: declarations(), createAssembly: () => testAssembly({ adapter: testAdapter({ session: () => session }) }), equipmentAxes: AXES, queryHistory: QUERY_HISTORY, children: () => <PlatformLink data-testid="link" href={href}>go</PlatformLink> });
const restAndWait = async () => {
  const link = await screen.findByTestId('link');
  act(() => { fireEvent.pointerEnter(link); });
  await act(() => new Promise(resolve => { setTimeout(resolve, 80); }));
};

describe('a rest on a menu link downloads the shell parts that menu draws', () => {
  // Order matters: the page frame is one module for the whole file, so the failing download runs before the real one.
  it('a failed shell download shows no new-version notice', async () => {
    const error = new TypeError('Failed to fetch dynamically imported module: /assets/ModuleScreen.js');
    shell.fail = async () => {
      await Promise.resolve();
      window.dispatchEvent(Object.assign(new Event('vite:preloadError', { cancelable: true }), { payload: error }));
      throw error;
    };
    onTestFinished(() => { shell.fail = undefined; });
    await start('/fx');
    await restAndWait();
    await act(() => new Promise(resolve => { setTimeout(resolve, 5); }));
    expect(shell.linked).toEqual([['fx:list', 1]]);
    expect(document.querySelector('[data-stale-chunk-notice]')).toBeNull();
  });

  it('a plain-screen menu starts none', async () => {
    await start('/plain');
    await restAndWait();
    expect(shell.linked).toEqual([['plain', 0]]);
  });

  it('a module-screen menu starts its page frame, once', async () => {
    await start('/fx');
    await restAndWait();
    expect(shell.linked).toEqual([['fx:list', 1]]);
  });
});

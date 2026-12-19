import { expect, it, vi } from 'vitest';
import { RouteOutlet } from '../../index';

// #4380: the Host finds the shell's start chunks under this key on `RouteOutlet` (`@ap/app-host` `start.tsx`).
const loaded = vi.hoisted(() => ({ frame: vi.fn(), bar: vi.fn() }));
vi.mock('../../routing/ModuleScreen', () => { loaded.frame(); return { ModuleScreen: () => null, PlannedPage: () => null }; });
vi.mock('../../context/LazyGlobalContextBar', () => ({ GlobalContextBar: () => null, loadContextBar: () => { loaded.bar(); return Promise.resolve('bar'); } }));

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

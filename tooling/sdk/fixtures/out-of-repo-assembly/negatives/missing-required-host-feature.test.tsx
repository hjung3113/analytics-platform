// Negative check fixture — missing-required-host-feature: a module requiring a host feature the host does not provide
// is rejected at registration (HostFeature, §10.5).
import { expect, it, vi } from 'vitest';
import { startAppHost } from '@ap/app-host';
import type { ModuleManifest } from '@ap/contracts';
import { mountModule } from '@ap/kernel';
import { createAssembly as createKitAssembly } from '#kit-assembly';
import { declarations, KIT_AXES } from '../../menus';
import { inMemoryQueryHistory } from '../start';

const manifest: ModuleManifest = {
  module: { id: 'negatives', label: { ko: '부정 시험', en: 'negatives' }, contract: 1, languages: ['ko', 'en'] },
  requires: ['write'],
  groups: [],
  screens: [],
};
const mount = () => mountModule(manifest, {}, { prefix: '/negatives', groupSpace: {}, config: {}, icons: { groups: {}, screens: {} }, features: ['query'] });

it('missing-required-host-feature: mountModule rejects a module requiring "write" on a host without it', () => {
  expect(mount).toThrow(/requires host feature "write" which this host does not provide/);
});

// A module is mounted while the assembler builds the declarations, so the refusal comes before the Host has anything to render.
it('missing-required-host-feature: an entry that mounts the module never starts the Host', async () => {
  const container = document.createElement('div');
  const createAssembly = vi.fn(createKitAssembly);
  const start = async () => {
    const mounted = mount();
    await startAppHost({
      container, createAssembly, equipmentAxes: KIT_AXES, queryHistory: inMemoryQueryHistory(),
      declarations: { ...declarations, menus: [...declarations.menus, ...mounted.menus], groups: [...declarations.groups, ...mounted.groups] },
    });
  };
  await expect(start()).rejects.toThrow(/requires host feature "write" which this host does not provide/);
  expect(createAssembly).not.toHaveBeenCalled();
  expect(container.hasChildNodes()).toBe(false);
});

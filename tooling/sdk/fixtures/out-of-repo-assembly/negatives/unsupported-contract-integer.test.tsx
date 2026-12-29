// Negative check fixture — unsupported-contract-integer: a module manifest with a contract integer this host does not
// accept is rejected at registration (HOST_CONTRACTS = [1], fail closed).
import { expect, it, vi } from 'vitest';
import { startAppHost } from '@ap/app-host';
import type { ModuleManifest } from '@ap/contracts';
import { mountModule } from '@ap/kernel';
import { createAssembly as createKitAssembly } from '#kit-assembly';
import { declarations, KIT_AXES } from '../../menus';
import { inMemoryQueryHistory } from '../start';

const manifest: ModuleManifest = {
  module: { id: 'negatives', label: { ko: '부정 시험', en: 'negatives' }, contract: 99 as unknown as ModuleManifest['module']['contract'], languages: ['ko', 'en'] },
  requires: [],
  groups: [],
  screens: [],
};
const mount = () => mountModule(manifest, {}, { prefix: '/negatives', groupSpace: {}, config: {}, icons: { groups: {}, screens: {} } });

it('unsupported-contract-integer: mountModule rejects a manifest with contract 99', () => {
  expect(mount).toThrow(/declares unsupported contract 99/);
});

// A module is mounted while the assembler builds the declarations, so the refusal comes before the Host has anything to render.
it('unsupported-contract-integer: an entry that mounts the module never starts the Host', async () => {
  const container = document.createElement('div');
  const createAssembly = vi.fn(createKitAssembly);
  const start = async () => {
    const mounted = mount();
    await startAppHost({
      container, createAssembly, equipmentAxes: KIT_AXES, queryHistory: inMemoryQueryHistory(),
      declarations: { ...declarations, menus: [...declarations.menus, ...mounted.menus], groups: [...declarations.groups, ...mounted.groups] },
    });
  };
  await expect(start()).rejects.toThrow(/declares unsupported contract 99/);
  expect(createAssembly).not.toHaveBeenCalled();
  expect(container.hasChildNodes()).toBe(false);
});

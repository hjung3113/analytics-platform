// @vitest-environment node
import { expect, it, vi } from 'vitest';
import { CircleGauge } from 'lucide-react';
import { NO_FEATURES, contextCapabilities } from '@ap/contracts';
import { declarations, realDeclarations } from '../../menus';
import { menuDeclarationSnapshot } from '../../../scripts/menu-declaration-snapshot';

type SnapshotInputs = {
  registry: string;
  declarationModules: readonly string[];
  load(path: string): Promise<unknown>;
};

vi.mock('@ap/contracts/build', async (importOriginal) => ({
  ...await importOriginal<Record<string, unknown>>(),
  menuDeclarationSnapshotPlugin: (options: SnapshotInputs) => ({
    async generateBundle() {
      const sample = options.declarationModules.find(path => path.endsWith('/wafer-runs/src/endpoints.ts'));
      if (!sample) throw new Error('Wafer Runs is missing from the declaration modules');
      expect(await options.load(sample)).toEqual({});
      const mcc = options.declarationModules.find(path => path.endsWith('/mcc/src/endpoints.ts'));
      if (!mcc) throw new Error('MCC is missing from the declaration modules');
      expect(await options.load(mcc)).toEqual({});
      expect(await options.load(options.registry)).toHaveProperty('realDeclarations');
    },
  }),
}));

it('keeps the planned MCC entry in real and opens the synthetic screen in mock', () => {
  expect(realDeclarations.menus.find(menu => menu.id === 'mcc')).toEqual({
    id: 'mcc', primary: true, group: 'mcc', label: { ko: 'MCC', en: 'MCC' },
    description: { ko: '설비 사이클 분석 (예정)', en: 'Equipment cycle (planned)' },
    path: '/mcc', icon: CircleGauge, permission: 'analytics:view', requiresScope: false, pageType: 'analysis',
    context: contextCapabilities(), query: { mode: 'live' }, features: NO_FEATURES, pageKeys: [],
  });
  expect(declarations.menus.find(menu => menu.id === 'mcc')?.component).toBeDefined();
});

// Loads the real Registry and declaration modules through Vite, like the build (same budget as the real snapshot test).
it('filters a declaration even when the SDK asks for it before the Registry', { timeout: 60_000 }, async () => {
  await menuDeclarationSnapshot().generateBundle.call({ emitFile: vi.fn() });
});

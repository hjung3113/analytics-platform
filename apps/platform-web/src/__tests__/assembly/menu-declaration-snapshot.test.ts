// @vitest-environment node
import { expect, it, vi } from 'vitest';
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
      expect(await options.load(options.registry)).toHaveProperty('realDeclarations');
    },
  }),
}));

// Loads the real Registry and declaration modules through Vite, like the build (same budget as the real snapshot test).
it('filters a declaration even when the SDK asks for it before the Registry', { timeout: 60_000 }, async () => {
  await menuDeclarationSnapshot().generateBundle.call({ emitFile: vi.fn() });
});

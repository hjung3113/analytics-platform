// @vitest-environment node
import { createRegistry } from '@ap/kernel';
import { describe, expect, it } from 'vitest';
import { createAssembly as createMockAssembly } from '#platform-assembly';
import { createAssembly as createHttpAssembly } from '../../real/http-assembly';
import { realDeclarations } from '../../menus';

describe('Wafer run count assembly', () => {
  it.each([
    { mode: 'http', assembly: createHttpAssembly, available: false },
    { mode: 'mock', assembly: createMockAssembly, available: true },
  ])('resolves the sample route and group only in mock mode ($mode)', ({ assembly, available }) => {
    const registry = createRegistry(assembly.configureDeclarations?.(realDeclarations) ?? realDeclarations);
    expect(registry.matchRoute('/mars/wafer-run-count')?.menu.id).toBe(available ? 'wafer-run-count' : undefined);
    expect(registry.groups.some(group => group.id === 'waferRuns')).toBe(available);
  });
});

it('omits the sample and its endpoints from the real server declaration snapshot', async () => {
  const { menuDeclarationSnapshot } = await import('../../../scripts/menu-declaration-snapshot');
  const emitted: string[] = [];
  await menuDeclarationSnapshot().generateBundle.call({
    emitFile: asset => String(emitted.push(asset.source)),
  });
  const snapshot = JSON.parse(emitted[0]!) as { menus: { id: string }[]; endpoints: { menuId: string }[] };
  expect(snapshot.menus.some(menu => menu.id === 'hw-time')).toBe(true);
  expect(snapshot.menus.some(menu => menu.id === 'wafer-run-count')).toBe(false);
  expect(snapshot.endpoints.some(endpoint => endpoint.menuId === 'wafer-run-count')).toBe(false);
});

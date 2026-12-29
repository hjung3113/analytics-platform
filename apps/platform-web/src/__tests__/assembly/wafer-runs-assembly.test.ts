// @vitest-environment node
import { createRegistry } from '@ap/kernel';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createAssembly as createMockAssembly } from '#platform-assembly';
import { createAssembly as createHttpAssembly } from '../../real/http-assembly';
import { startupDeclarations } from '../../menus';

describe('Wafer run count assembly', () => {
  it.each([
    { mode: 'http', assembly: createHttpAssembly, available: false },
    { mode: 'mock', assembly: createMockAssembly, available: true },
  ])('resolves the sample route and group only in mock mode ($mode)', ({ assembly, available }) => {
    const declarations = startupDeclarations(assembly);
    const menuIds = declarations.menus.map(menu => menu.id);
    const groupIds = declarations.groups.map(group => group.id);
    expect(new Set(menuIds).size).toBe(menuIds.length);
    expect(new Set(groupIds).size).toBe(groupIds.length);
    const registry = createRegistry(declarations);
    expect(registry.matchRoute('/mars/wafer-run-count')?.menu.id).toBe(available ? 'wafer-run-count' : undefined);
    expect(registry.groups.some(group => group.id === 'waferRuns')).toBe(available);
  });

  // The menu list imports every menu package; through the mock assembly it would put every menu page into the assembly type check
  // (typecheck-assembly, 1,499 → 2,587 files). The assembly says it carries the mock-only menus, and the app picks the declarations.
  it('keeps the app menu list out of the mock assembly import graph', () => {
    const source = readFileSync(new URL('../../dev/mock-assembly.tsx', import.meta.url), 'utf8');
    expect(source).not.toMatch(/from '\.\.\/menus'/);
  });
});

// The real snapshot loads the Registry and all declaration modules through Vite.
it('emits real endpoints and actions and omits mock-only reads', { timeout: 60_000 }, async () => {
  const { menuDeclarationSnapshot } = await import('../../../scripts/menu-declaration-snapshot');
  const emitted: string[] = [];
  await menuDeclarationSnapshot().generateBundle.call({
    emitFile: asset => String(emitted.push(asset.source)),
  });
  const snapshot = JSON.parse(emitted[0]!) as {
    menus: { id: string }[];
    endpoints: { id: string; menuId: string }[];
    actions: { id: string; menuId: string; permission: string }[];
  };
  expect(snapshot.menus.some(menu => menu.id === 'hw-time')).toBe(true);
  expect(snapshot.menus.some(menu => menu.id === 'wafer-run-count')).toBe(false);
  expect(snapshot.endpoints.some(endpoint => endpoint.menuId === 'wafer-run-count')).toBe(false);
  expect(snapshot.menus.some(menu => menu.id === 'mcc')).toBe(true);
  expect(snapshot.endpoints.filter(endpoint => endpoint.menuId === 'mcc')).toEqual([]);
  expect(snapshot.endpoints).toContainEqual(expect.objectContaining({ id: 'hwTime.levelRows', menuId: 'hw-time' }));
  expect(snapshot.actions).toContainEqual(expect.objectContaining({
    id: 'improvement.itemCreate',
    menuId: 'improvement-items',
    permission: 'improvement:manage',
  }));
  expect(snapshot.endpoints.some(endpoint => endpoint.id === 'improvement.itemCreate')).toBe(false);
});

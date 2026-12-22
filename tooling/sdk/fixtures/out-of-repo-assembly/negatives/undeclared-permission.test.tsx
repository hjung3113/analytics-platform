// Negative check fixture — undeclared-permission: a menu naming a permission the assembly never declared is rejected (§10.5).
import { screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { buildRegistry, startAppHost } from '@ap/app-host';
import { menuPermission } from '@ap/contracts';
import { createAssembly as createKitAssembly } from '#kit-assembly';
import { declarations, KIT_AXES } from '../../menus';
import { inMemoryQueryHistory } from '../start';

const undeclared = {
  ...declarations,
  menus: declarations.menus.map((menu) => (menu.id === 'kit-overview' ? { ...menu, permission: menuPermission('kit:not-declared') } : menu)),
};

it('undeclared-permission: createRegistry rejects a menu permission that was never declared', () => {
  expect(() => buildRegistry(undeclared)).toThrow(/permission "kit:not-declared" is not a platform permission/);
});

it('undeclared-permission: startAppHost shows the failure screen and never builds the assembly', async () => {
  const container = document.createElement('div');
  document.body.append(container);
  const createAssembly = vi.fn(createKitAssembly);
  const onStartupError = vi.fn();
  await startAppHost({ container, declarations: undeclared, createAssembly, equipmentAxes: KIT_AXES, queryHistory: inMemoryQueryHistory(), onStartupError });
  expect(await screen.findByText('화면을 시작할 수 없습니다')).toBeTruthy();
  expect(onStartupError).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message: expect.stringMatching(/permission "kit:not-declared" is not a platform permission/) }));
  expect(createAssembly).not.toHaveBeenCalled();
});

// Negative check fixture — duplicate-menu-id: the same menu id registered twice is rejected at startup (§10.5).
// Copied into the consumer project's src/negatives/ by sdk-consumer-negatives.mjs; never part of the kit asset.
import { screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { buildRegistry, startAppHost } from '@ap/app-host';
import { createAssembly as createKitAssembly } from '#kit-assembly';
import { declarations, KIT_AXES } from '../../menus';
import { inMemoryQueryHistory } from '../start';

const duplicated = { ...declarations, menus: [...declarations.menus, { ...declarations.menus[0]! }] };

it('duplicate-menu-id: createRegistry rejects a second menu with the same id', () => {
  expect(() => buildRegistry(duplicated)).toThrow(/Duplicate menu id "kit-overview"/);
});

it('duplicate-menu-id: startAppHost shows the failure screen and never builds the assembly', async () => {
  const container = document.createElement('div');
  document.body.append(container);
  const createAssembly = vi.fn(createKitAssembly);
  const onStartupError = vi.fn();
  await startAppHost({ container, declarations: duplicated, createAssembly, equipmentAxes: KIT_AXES, queryHistory: inMemoryQueryHistory(), onStartupError });
  expect(await screen.findByText('화면을 시작할 수 없습니다')).toBeTruthy();
  expect(onStartupError).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message: expect.stringMatching(/Duplicate menu id "kit-overview"/) }));
  expect(createAssembly).not.toHaveBeenCalled();
});

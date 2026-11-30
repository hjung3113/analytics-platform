import { addressStateId } from '@ap/contracts';
import { expect, it } from 'vitest';
import { registry } from '../../menus';
import { createAssembly } from '../mock-assembly';

it('enables state addresses with the mock server store', async () => {
  const assembly = await createAssembly({ registry });
  expect(assembly).toMatchObject({ addressMode: 'state', addressStates: { put: expect.any(Function), open: expect.any(Function) } });
  if (!('adapter' in assembly) || !assembly.addressStates) throw new Error('Expected the mock address store');
  const href = '/mars/hw-time?v=1&scopeId=MEM';
  const id = addressStateId(href);
  await expect(assembly.addressStates.put(href, { id })).resolves.toEqual({ ok: true, value: { id } });
  await expect(assembly.addressStates.open(id)).resolves.toEqual({ ok: true, value: { href } });
});

it('ignores a persisted legacy test preference when booting the mock app', async () => {
  const key = 'platform:test:address-mode';
  localStorage.setItem(key, 'v1');
  try {
    expect(await createAssembly({ registry })).toMatchObject({ addressMode: 'state' });
  } finally {
    localStorage.removeItem(key);
  }
});

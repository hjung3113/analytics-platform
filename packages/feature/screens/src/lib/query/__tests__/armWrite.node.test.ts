import { expect, it, vi } from 'vitest';
import { armWrite } from '../armWrite';
import { fromConfirmed } from '../use-read';

it('arms a write only when the selected record is in a confirmed answer and permission is confirmed', () => {
  const save = vi.fn();
  const prepare = (registry: { id: string }[] | undefined, permission: boolean | undefined) =>
    armWrite({
      registry: fromConfirmed({ registry: { confirmed: registry } }, ({ registry }) => registry),
      permission: fromConfirmed({ permission: { confirmed: permission } }, ({ permission }) => permission),
    }, ({ registry, permission }) => {
      const target = registry.find(row => row.id === 'selected');
      return target && permission ? (name: string) => save(target.id, name) : undefined;
    });
  expect(prepare(undefined, true)).toBeUndefined();
  expect(prepare([{ id: 'selected' }], undefined)).toBeUndefined();
  expect(prepare([{ id: 'selected' }], false)).toBeUndefined();
  expect(prepare([{ id: 'elsewhere' }], true)).toBeUndefined();
  expect(save).not.toHaveBeenCalled();
  const write = prepare([{ id: 'selected' }], true);
  expect(write).toBeTypeOf('function');
  write?.('Draft');
  expect(save).toHaveBeenCalledExactlyOnceWith('selected', 'Draft');
});

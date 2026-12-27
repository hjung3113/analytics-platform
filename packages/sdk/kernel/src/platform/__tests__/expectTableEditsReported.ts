import { expect } from 'vitest';
import { jsonEqual } from '../../json-equal';
import type { UpdatingPreferenceController } from '../preferenceController';

/** At settled checkpoints, compare the effective table value with the confirmed one. */
export function expectTableEditsReported(controller: UpdatingPreferenceController, ...tableKeys: string[]) {
  if (tableKeys.some(key => !jsonEqual(controller.get(key), controller.confirmed(key)))) {
    expect(controller.state().failure).toBe('write');
  }
}

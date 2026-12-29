import { expect } from 'vitest';
import { jsonEqual } from '../../json-equal';
import type { UpdatingPreferenceController } from '../preferenceController';

/** At settled checkpoints, compare the effective table value with the confirmed one. */
export function expectTableEditsReported(controller: UpdatingPreferenceController, ...tableKeys: string[]) {
  if (tableKeys.some(key => !jsonEqual(controller.get(key), controller.confirmed(key)))) {
    const { status, failure } = controller.state();
    if (status === 'failed') {
      expect(['read', 'import', 'import_unavailable']).toContain(failure);
    } else {
      expect({ status, failure }).toEqual({ status: 'ready', failure: 'write' });
    }
  }
}

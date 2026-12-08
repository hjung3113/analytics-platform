// #3837: the supported-scope policy and the permission request screen read one declaration of which Managed System a
// capability takes (`CAPABILITY_MANAGED_SYSTEM_SCOPE`). This pins the policy's answer for every platform capability to
// that declaration, so a hand list on either side cannot drift from it again.
import { CAPABILITIES, CAPABILITY_MANAGED_SYSTEM_SCOPE, type ManagedSystemScopedCapability } from '@ap/feature-shared';
import { describe, expect, it, vi } from 'vitest';
import type { Tx } from '../../../db/tx.js';
import { supportedScopeCandidates } from '../supported-scope-policy.js';

vi.mock('../../managed-systems/read-projections.js', () => ({ allManagedSystemIds: async () => ['ms-a', 'ms-b'] }));

const NEVER_WITH_A_SYSTEM = new Set(['scope.read', 'saved_view.approve']);
const SYSTEMS = [{ managed_system_id: 'ms-a' }, { managed_system_id: 'ms-b' }];
const expected = {
  none: [{ managed_system_id: null }],
  optional: [{ managed_system_id: null }, ...SYSTEMS],
  required: SYSTEMS,
} as const;

describe('supported scope follows the one Managed System scope declaration', () => {
  it.each(CAPABILITIES.filter((capability): capability is ManagedSystemScopedCapability => !NEVER_WITH_A_SYSTEM.has(capability)))('%s', async capability => {
    expect(await supportedScopeCandidates({} as Tx, 'workspace', capability)).toEqual(expected[CAPABILITY_MANAGED_SYSTEM_SCOPE[capability]]);
  });

  it('keeps the person-registered item rights workspace-wide (#3837)', () => {
    for (const capability of ['lifecycle.issue.contribute', 'lifecycle.issue.link', 'lifecycle.issue.triage'] as const) {
      expect(CAPABILITY_MANAGED_SYSTEM_SCOPE[capability]).toBe('none');
    }
  });
});

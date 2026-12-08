// #3837: the permission request screen offers a platform capability exactly when the shared declarations say an ordinary
// request may name it (`isOrdinarilyRequestable`, `roleLevelMayHold`, not token-only), and a denial suggests a request
// (`requestable`) on the same terms. This pins those declarations to what the server enforces, so neither the screen nor
// a denial ever offers a request that is always refused.
import { CAPABILITIES, isOrdinarilyRequestable, isTokenOnlyCapability, managedSystemScopeOf, roleLevelMayHold } from '@ap/feature-shared';
import { describe, expect, it, vi } from 'vitest';
import type { Tx } from '../../../db/tx.js';
import { decideFromRows } from '../check-service.js';
import { validateSupportedScope } from '../supported-scope-policy.js';

vi.mock('../../managed-systems/read-projections.js', () => ({ allManagedSystemIds: async () => ['ms-a'] }));

const cases = (['user', 'developer', 'admin'] as const).flatMap(role =>
  CAPABILITIES.filter(capability => !isTokenOnlyCapability(capability)).map(capability => ({ role, capability })));

describe('an ordinary request is accepted exactly when the shared declarations offer it', () => {
  it.each(cases)('$role requests $capability', async ({ role, capability }) => {
    const offered = isOrdinarilyRequestable(capability) && roleLevelMayHold(capability, role);
    const system = managedSystemScopeOf(capability) === 'required' ? 'ms-a' : null;
    const request = validateSupportedScope({} as Tx, 'ws', capability, system, null, null, { recipientRole: role });
    if (offered) await expect(request).resolves.toBeUndefined();
    else await expect(request).rejects.toMatchObject({ code: 'validation.failed' });
  });
});

describe('a denial suggests a request exactly when an ordinary request would be accepted', () => {
  it.each(cases)('$role without a grant of $capability', ({ role, capability }) => {
    const offered = isOrdinarilyRequestable(capability) && roleLevelMayHold(capability, role);
    const decision = decideFromRows({ actor_id: 'actor', workspace_id: 'ws', role_level: role }, capability, { workspace_id: 'ws' }, { denyRows: [], grantRows: [] }, new Date());
    if (decision.allow) return; // allowed by the Role Level itself: there is no denial to suggest a request from
    expect(decision.requestable).toEqual(offered ? [{ workspace_id: 'ws' }] : null);
  });
});

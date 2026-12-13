import { expect, it } from 'vitest';

import { runAsToken } from '../../../lib/auth-context.js';
import { defined } from '../../../test-support/defined.js';
import { roundActions } from '../round-actions.js';

it('refuses a token before reading capability or target', async () => {
  const trap = new Proxy({}, { get(_value, key) { throw new Error(`Unexpected lookup ${String(key)}`); } }) as never;
  const action = defined(roundActions({ checkService: trap, knowledgeLookup: trap, entityLinks: trap })
    .find(({ spec }) => spec.id === 'logLifecycle.roundResultSend'));
  const id = '00000000-0000-4000-8000-000000000001';
  const actor = { actor_id: id, workspace_id: id, role_level: 'admin' as const };
  await runAsToken(id, ['workspace.read'], async () => {
    expect(await action.authorize(actor, trap, { roundId: id, recipient: 'Equipment team' })).toBe(false);
  });
});

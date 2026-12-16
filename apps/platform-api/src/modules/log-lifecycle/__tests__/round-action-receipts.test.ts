import type { RoundResultSendReceipt } from '@ap/contract-schemas';
import type { RoundLogFileDeleteReceipt } from '@ap/contract-schemas/log-archive-inspector';
import { expect, expectTypeOf, it } from 'vitest';

import { defined } from '../../../test-support/defined.js';
import { hasTypedHandler } from '../../menu-dispatch/types.js';
import type { LogLifecycleDeps } from '../deps.js';
import { roundActions } from '../round-actions.js';
import { roundLogFileDeleteAction } from '../round-log-file-delete.js';

function unusedDependency(): never {
  throw new Error('Inspecting a Round action must not use its dependencies');
}

const deps: LogLifecycleDeps = {
  get db() { return unusedDependency(); },
  get checkService() { return unusedDependency(); },
  get knowledgeLookup() { return unusedDependency(); },
  get entityLinks() { return unusedDependency(); },
  get ruleCoverage() { return unusedDependency(); },
};

type RoundResultSend = Extract<ReturnType<typeof roundActions>[number], {
  spec: { id: 'logLifecycle.roundResultSend' };
}>;

it('registers a typed Round result send receipt', () => {
  type Result = Awaited<ReturnType<RoundResultSend['handle']>>;
  expectTypeOf<Result>().toEqualTypeOf<{ data: RoundResultSendReceipt; version: null }>();
  const action = defined(roundActions(deps).find(({ spec }) => spec.id === 'logLifecycle.roundResultSend'));
  expect(hasTypedHandler(action)).toBe(true);
});

it('registers a typed Round log file delete receipt', () => {
  const action = roundLogFileDeleteAction(deps);
  type Result = Awaited<ReturnType<typeof action.handle>>;
  expectTypeOf<Result>().toEqualTypeOf<{ data: RoundLogFileDeleteReceipt; version: null }>();
  expect(action.spec.id).toBe('logLifecycle.roundLogFileDelete');
  expect(hasTypedHandler(action)).toBe(true);
});

import type { RoundResultSendReceipt } from '@ap/contract-schemas';
import type { RoundLogFileDeleteReceipt } from '@ap/contract-schemas/log-archive-inspector';
import { expect, expectTypeOf, it } from 'vitest';

import { builtInMenuContributions } from '../../../menu-contributions.js';
import { defined } from '../../../test-support/defined.js';
import { createMenuDispatchRegistry } from '../../menu-dispatch/registry.js';
import { hasTypedHandler } from '../../menu-dispatch/types.js';
import type { LogLifecycleDeps } from '../deps.js';
import type { buildLogLifecycleContribution } from '../index.js';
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

type LifecycleAction = ReturnType<typeof buildLogLifecycleContribution>['actions'][number];
type RoundReceipt<Id extends string> = Awaited<ReturnType<Extract<LifecycleAction, { spec: { id: Id } }>['handle']>>;

it('preserves the exact Round write receipts in the Lifecycle contribution', () => {
  expectTypeOf<RoundReceipt<'logLifecycle.roundOpen'>>()
    .toEqualTypeOf<{ data: { roundId: string; seq: number; version: string }; version: null }>();
  expectTypeOf<RoundReceipt<'logLifecycle.roundClose'>>()
    .toEqualTypeOf<{ data: { version: string }; version: string }>();
  expectTypeOf<RoundReceipt<'logLifecycle.roundEvidenceAttach'>>()
    .toEqualTypeOf<{ data: { roundId: string; count: number }; version: null }>();
});

it.each([
  'logLifecycle.roundOpen',
  'logLifecycle.roundClose',
  'logLifecycle.roundEvidenceAttach',
])('registers a typed handler for %s', id => {
  const registry = createMenuDispatchRegistry(builtInMenuContributions({
    logExplorer: { db: {}, checkService: {}, lifecycleEvidence: {} },
  } as never));
  expect(hasTypedHandler(defined(registry.action(id), id))).toBe(true);
});

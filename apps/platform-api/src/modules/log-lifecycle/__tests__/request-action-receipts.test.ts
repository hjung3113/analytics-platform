import { expect, expectTypeOf, it } from 'vitest';

import { defined } from '../../../test-support/defined.js';
import { stubCheckService } from '../../../test-support/platform-route-stubs.js';
import { createMenuDispatchRegistry } from '../../menu-dispatch/registry.js';
import { hasTypedHandler } from '../../menu-dispatch/types.js';
import type { LogLifecycleContributionDeps } from '../deps.js';
import { buildLogLifecycleContribution } from '../index.js';
import type { QueueSettings } from '../repositories/queue-write.js';

type RequestData = { requestId: string; version: string };
type Receipt<Data, Version> = { data: Data; version: Version };
type ExpectedReceipts = {
  'logLifecycle.requestCreate': Receipt<RequestData, null>;
  'logLifecycle.requestCancel': Receipt<RequestData, string>;
  'logLifecycle.requestRestore': Receipt<RequestData, string>;
  'logLifecycle.queueSettingsUpdate': Receipt<{ changed: (keyof QueueSettings)[] }, null>;
  'logLifecycle.excerptAccessSet': Receipt<{ allowed: boolean }, null>;
  'logLifecycle.excerptDelete': Receipt<{ count: number }, null>;
};

type Declaration = ReturnType<typeof buildLogLifecycleContribution>['actions'][number];
type RegisteredReceipts = {
  [Id in keyof ExpectedReceipts]: Awaited<ReturnType<Extract<Declaration, { spec: { id: Id } }>['handle']>>;
};

const actionIds = [
  'logLifecycle.requestCreate',
  'logLifecycle.requestCancel',
  'logLifecycle.requestRestore',
  'logLifecycle.queueSettingsUpdate',
  'logLifecycle.excerptAccessSet',
  'logLifecycle.excerptDelete',
] as const satisfies readonly (keyof ExpectedReceipts)[];

function unusedDependency(): never {
  throw new Error('Registering Lifecycle actions must not call their dependencies');
}

const deps: LogLifecycleContributionDeps = {
  get db() { return unusedDependency(); },
  checkService: stubCheckService(false),
  get knowledgeLookup() { return unusedDependency(); },
  get entityLinks() { return unusedDependency(); },
  get ruleCoverage() { return unusedDependency(); },
  get attachmentPreview() { return unusedDependency(); },
};

it('preserves the exact Lifecycle request action receipts and versions', () => {
  expectTypeOf<RegisteredReceipts>().toEqualTypeOf<ExpectedReceipts>();
});

it.each(actionIds)('registers a typed handler for %s', (id) => {
  const registry = createMenuDispatchRegistry([buildLogLifecycleContribution(deps)]);
  expect(hasTypedHandler(defined(registry.action(id), id)), id).toBe(true);
});

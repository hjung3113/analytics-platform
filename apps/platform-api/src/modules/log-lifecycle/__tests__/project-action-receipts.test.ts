import { expect, expectTypeOf, it } from 'vitest';

import { defined } from '../../../test-support/defined.js';
import { hasTypedHandler } from '../../menu-dispatch/types.js';
import type { LogLifecycleContributionDeps } from '../deps.js';
import type { Stage } from '../domain/stage-transitions.js';
import { type buildLogLifecycleContribution, logLifecycleContribution } from '../index.js';

type RegisteredAction = ReturnType<typeof buildLogLifecycleContribution>['actions'][number];
type Receipt<Id extends string> = Awaited<ReturnType<
  Extract<RegisteredAction, { spec: { id: `logLifecycle.${Id}` } }>['handle']
>>;
type VersionedProjectReceipt = { data: { version: string }; version: string };

it('retains the successful result types of the registered Project, material and Gate handlers', () => {
  expectTypeOf<Receipt<'projectCreate'>>().toEqualTypeOf<{ data: { projectId: string; version: string }; version: null }>();
  expectTypeOf<Receipt<'projectSetStage'>>().toEqualTypeOf<VersionedProjectReceipt>();
  expectTypeOf<Receipt<'projectReopen'>>().toEqualTypeOf<VersionedProjectReceipt>();
  expectTypeOf<Receipt<'projectUpdate'>>().toEqualTypeOf<VersionedProjectReceipt>();
  expectTypeOf<Receipt<'projectMaterialAttach'>>().toEqualTypeOf<{ data: { attachmentIds: string[] }; version: null }>();
  expectTypeOf<Receipt<'projectMaterialDelete'>>().toEqualTypeOf<{ data: { attachmentId: string; eventId: string }; version: null }>();
  expectTypeOf<Receipt<'gateDecide'>>().toEqualTypeOf<{
    data: { gateDecisionId: string; stage: Exclude<Stage, 'cancelled'>; selfApproved: boolean; version: string };
    version: string;
  }>();
});

it.each([
  'projectCreate', 'projectSetStage', 'projectReopen', 'projectUpdate',
  'projectMaterialAttach', 'projectMaterialDelete', 'gateDecide',
])('registers the actual %s handler with its typed receipt marker', (name) => {
  const id = `logLifecycle.${name}`;
  const { actions } = logLifecycleContribution({} as LogLifecycleContributionDeps);
  const action = defined(actions?.find(({ spec }) => spec.id === id), id);
  expect(hasTypedHandler(action)).toBe(true);
});

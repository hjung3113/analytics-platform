import { expect, expectTypeOf, it } from 'vitest';

import { datasetEndpoints } from '../../../../../../menus/log-dev/log-rules/src/endpoints.js';
import { defined } from '../../../test-support/defined.js';
import { createMenuDispatchRegistry } from '../../menu-dispatch/registry.js';
import type { WireDrift } from '../../menu-dispatch/types.js';
import { suiteEndpoints } from '../suite-endpoints.js';

type SuiteRead = ReturnType<typeof suiteEndpoints>[number];
type SuiteReadId = SuiteRead['spec']['id'];
type SuccessfulData<Id extends SuiteReadId> =
  Extract<Awaited<ReturnType<Extract<SuiteRead, { spec: { id: Id } }>['handle']>>, { outcome: 'ok' }>['data'];
type MenuData<Spec extends { readonly _types?: { data: unknown } }> = NonNullable<Spec['_types']>['data'];
type ShapeDrift<Id extends SuiteReadId, Spec extends { readonly _types?: { data: unknown } }> =
  | WireDrift<MenuData<Spec>, SuccessfulData<Id>>
  | WireDrift<SuccessfulData<Id>, MenuData<Spec>>;

it('suite read drift suites shape', () => {
  expectTypeOf<ShapeDrift<'logDataset.suites', typeof datasetEndpoints.suites>>().toBeNever();
});

it('suite read drift suiteDetail shape', () => {
  expectTypeOf<ShapeDrift<'logDataset.suiteDetail', typeof datasetEndpoints.suiteDetail>>().toBeNever();
});

it('suite read drift suiteRuns shape', () => {
  expectTypeOf<ShapeDrift<'logDataset.suiteRuns', typeof datasetEndpoints.suiteRuns>>().toBeNever();
});

it('suite read drift keeps rejected params data null', () => {
  type ErrorData = Extract<Awaited<ReturnType<SuiteRead['handle']>>, { outcome: 'error' }>['data'];
  expectTypeOf<ErrorData>().toEqualTypeOf<null>();
});

const suiteId = '00000000-0000-4000-8000-000000000001';
const reads = {
  'logDataset.suites': { spec: datasetEndpoints.suites, params: { datasetId: suiteId, sorting: [{ id: 'name', desc: false }], filters: [] } },
  'logDataset.suiteDetail': { spec: datasetEndpoints.suiteDetail, params: { suiteId } },
  'logDataset.suiteRuns': { spec: datasetEndpoints.suiteRuns, params: { suiteId, page: 1, pageSize: 50 } },
} satisfies Record<SuiteReadId, { spec: { id: string; paramKeys: Record<string, true> }; params: Record<string, unknown> }>;

const registry = createMenuDispatchRegistry([{ endpoints: suiteEndpoints({} as never) }]);

it('suite read drift covers each registered suite read ID', () => {
  expect([...registry.endpointIds].sort()).toEqual(Object.keys(reads).sort());
});

it.each(Object.entries(reads))('suite read drift %s uses the declared allowlist and accepts the menu params', (id, { spec, params }) => {
  const declaration = defined(registry.endpoint(id), id);
  expect(spec.id).toBe(id);
  expect([...declaration.spec.paramKeys].sort()).toEqual(Object.keys(spec.paramKeys).sort());
  expect(declaration.validate(params)).toMatchObject({ ok: true });
});

import { expect, expectTypeOf, it } from 'vitest';

import * as home from '../../../../../../platform/home/src/endpoints.js';
import { defined } from '../../../test-support/defined.js';
import { createMenuDispatchRegistry } from '../../menu-dispatch/registry.js';
import type { ClosedWire } from '../../menu-dispatch/types.js';
import { homeNoticesContribution } from '../home-notices.js';

type Data<Spec extends { readonly _types?: { data: unknown } }> = NonNullable<Spec['_types']>['data'];
type Params<Spec extends { readonly _types?: { params: unknown } }> = NonNullable<Spec['_types']>['params'];
type Wire<D extends { spec: { readonly _wireInput?: unknown } }> = NonNullable<D['spec']['_wireInput']>;
type Read<D extends { handle: (...args: never[]) => Promise<{ data: unknown }> }> =
  Extract<Awaited<ReturnType<D['handle']>>, { outcome: 'ok' }>['data'];

type Contribution = ReturnType<typeof homeNoticesContribution>;
type ReadById<Id extends Contribution['endpoints'][number]['spec']['id']> =
  Extract<Contribution['endpoints'][number], { spec: { id: Id } }>;

it('the menu can consume the closed response shapes for every typed menu-query read', () => {
  type Notices = Read<ReadById<'home.notices'>>;
  expectTypeOf<Notices>().toExtend<ClosedWire<Data<typeof home.noticesEndpoint>, Notices>>();
});

it('every typed menu-query read sends no data with an empty or error outcome', () => {
  type TypedRead = ReadById<Contribution['endpoints'][number]['spec']['id']>;
  type NotOk = Exclude<Awaited<ReturnType<TypedRead['handle']>>, { outcome: 'ok' }>;
  expectTypeOf<NotOk['data']>().toEqualTypeOf<null>();
});

it('the registered input contracts admit the menu wire value types', () => {
  expectTypeOf<Params<typeof home.noticesEndpoint>>().toExtend<Wire<ReadById<'home.notices'>>>();
});

it('the registered allow-lists have exactly the declared menu keys', () => {
  type ParamsById<Id extends Contribution['endpoints'][number]['spec']['id']> = ReadById<Id>['spec']['paramKeys'][number];
  expectTypeOf<ParamsById<'home.notices'>>().toEqualTypeOf<keyof typeof home.noticesEndpoint.paramKeys>();
});

const registry = createMenuDispatchRegistry([
  homeNoticesContribution({
    db: {} as never,
    checkService: {} as never,
  }),
]);

const requiredNoticesInput = { targetScopeId: null };

const menuQueryReads = [
  [home.noticesEndpoint, requiredNoticesInput],
] as const;

it('the registry has every menu-query read represented in the menu drift check', () => {
  expect([...registry.endpointIds].sort()).toEqual(menuQueryReads.map(([spec]) => spec.id).sort());
});

it.each(menuQueryReads.map(([spec, input]) => ({ id: spec.id, spec, input })))(
  'the registered read $id uses the menu keys and accepts its input', ({ spec, input }) => {
    const declaration = defined(registry.endpoint(spec.id), spec.id);
    expect([...declaration.spec.paramKeys].sort()).toEqual(Object.keys(spec.paramKeys).sort());
    expect(declaration.validate(input)).toEqual({ ok: true });
  },
);

type RequiredKeys<Input> = {
  [Key in keyof Input]-?: Record<never, never> extends Pick<Input, Key> ? never : Key;
}[keyof Input];

expectTypeOf<keyof typeof requiredNoticesInput>().toEqualTypeOf<RequiredKeys<Wire<ReadById<'home.notices'>>>>();

it.each([
  { input: { targetScopeId: 'MEM' } },
  { input: { targetScopeId: null } },
])('the registered read home.notices accepts valid targetScopeId $input', ({ input }) => {
  expect(defined(registry.endpoint(home.noticesEndpoint.id), home.noticesEndpoint.id).validate(input)).toEqual({ ok: true });
});

it.each([
  { input: {}, message: 'targetScopeId must be a string or null' },
  { input: { targetScopeId: 3 }, message: 'targetScopeId must be a string or null' },
  { input: { targetScopeId: 'A\u0000B' }, message: 'targetScopeId must be a string or null' },
])('the registered read home.notices refuses missing or invalid required params $input', ({ input, message }) => {
  expect(defined(registry.endpoint(home.noticesEndpoint.id), home.noticesEndpoint.id).validate(input)).toEqual({ ok: false, message });
});

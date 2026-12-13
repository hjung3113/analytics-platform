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

type TypedReadId = Contribution['endpoints'][number]['spec']['id'];

const requiredNoticesInput = { targetScopeId: null };

// Exhaustive per-ID table: every registered read must appear here so its response, input and keys are checked.
const typedReads = {
  'home.notices': { spec: home.noticesEndpoint, input: requiredNoticesInput },
} as const satisfies Record<TypedReadId, {
  readonly spec: { readonly id: string; readonly paramKeys: Record<string, true>; readonly _types?: { params: unknown; data: unknown } };
  readonly input: Record<string, unknown>;
}>;

type SpecById<Id extends TypedReadId> = (typeof typedReads)[Id]['spec'];
type InputById<Id extends TypedReadId> = (typeof typedReads)[Id]['input'];
type MenuParamKey<Spec extends { readonly paramKeys: Record<string, true> }> =
  string extends keyof Spec['paramKeys'] ? never : keyof Spec['paramKeys'];
type EmptyParamId = { [Id in TypedReadId]: string extends keyof SpecById<Id>['paramKeys'] ? Id : never }[TypedReadId];

it('the menu can consume the closed response shapes for every typed menu-query read', () => {
  type ActualResponses = { [Id in TypedReadId]: Read<ReadById<Id>> };
  type ReadsWithoutOkData = {
    [Id in TypedReadId]: [ActualResponses[Id]] extends [never] ? Id : never;
  }[TypedReadId];
  expectTypeOf<ReadsWithoutOkData>().toBeNever();

  type ClosedResponses = { [Id in TypedReadId]: ClosedWire<Data<SpecById<Id>>, Read<ReadById<Id>>> };
  expectTypeOf<ActualResponses>().toExtend<ClosedResponses>();
});

it('every typed menu-query read sends no data with an empty or error outcome', () => {
  type TypedRead = ReadById<TypedReadId>;
  type NotOk = Exclude<Awaited<ReturnType<TypedRead['handle']>>, { outcome: 'ok' }>;
  expectTypeOf<NotOk['data']>().toEqualTypeOf<null>();
});

it('the registered input contracts admit the menu wire value types', () => {
  type MenuInputs = { [Id in TypedReadId]: Params<SpecById<Id>> };
  type ServerInputs = { [Id in TypedReadId]: Wire<ReadById<Id>> };
  expectTypeOf<MenuInputs>().toExtend<ServerInputs>();
});

it('the registered allow-lists have exactly the declared menu keys', () => {
  type ServerParamKeys = { [Id in TypedReadId]: ReadById<Id>['spec']['paramKeys'][number] };
  type MenuParamKeys = { [Id in TypedReadId]: MenuParamKey<SpecById<Id>> };
  expectTypeOf<ServerParamKeys>().toEqualTypeOf<MenuParamKeys>();

  type EmptyParamValues = { [Id in EmptyParamId]: Params<SpecById<Id>>[string] };
  expectTypeOf<EmptyParamValues>().toEqualTypeOf<{ [Id in EmptyParamId]: never }>();
});

const registry = createMenuDispatchRegistry([
  homeNoticesContribution({
    db: {} as never,
    checkService: {} as never,
  }),
]);

const menuQueryReads = Object.values(typedReads).map(({ spec, input }) => [spec, input] as const);

it('the registry has every menu-query read represented in the menu drift check', () => {
  for (const [id, { spec }] of Object.entries(typedReads)) {
    expect(spec.id).toBe(id);
  }
  expect([...registry.endpointIds].sort()).toEqual(Object.keys(typedReads).sort());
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

type SampleRequiredKeys = { [Id in TypedReadId]: keyof InputById<Id> };
type WireRequiredKeys = { [Id in TypedReadId]: RequiredKeys<Wire<ReadById<Id>>> };
expectTypeOf<SampleRequiredKeys>().toEqualTypeOf<WireRequiredKeys>();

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
